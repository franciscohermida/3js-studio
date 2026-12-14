// The whole site's daily upload budget for a shared scene's files. R2 has no quota per bucket, and anyone with an
// address can upload (accounts come later): the budget, with the bucket's 30-day expiry, holds what it stores to about
// 30 days of it. Uploads (PUT /api/files) and the images rooms fetch for agents both spend from it; once a UTC day's is
// spent, both are refused until the next day. One Durable Object counts it, so every upload in the world goes through
// one place: a few bytes of storage, one call per upload.
import { DurableObject } from "cloudflare:workers";

/** The budget when DAILY_UPLOAD_BYTES isn't set: 5 GB a day. */
const DEFAULT_BUDGET = 5_000_000_000;

const today = () => new Date().toISOString().slice(0, 10);

export class UploadBudget extends DurableObject<Env> {
  /**
   * Takes `bytes` from today's budget: true when it fit. A refusal is logged once a day, as an error, so Workers'
   * Issues shows the day the budget ran out.
   */
  async spend(bytes: number, budget: number): Promise<boolean> {
    const day = today();
    const kept = (await this.ctx.storage.get<{ day: string; used: number; warned?: boolean }>("today")) ?? { day, used: 0 };
    const now = kept.day === day ? kept : { day, used: 0 };
    if (now.used + bytes > budget) {
      if (!now.warned) {
        console.error(`Upload budget spent for ${day}: ${now.used} of ${budget} bytes used; uploads refused until tomorrow (UTC).`);
        await this.ctx.storage.put("today", { ...now, warned: true });
      }
      return false;
    }
    await this.ctx.storage.put("today", { ...now, used: now.used + bytes });
    return true;
  }

  /** Gives back what an upload took and didn't store (its bytes didn't match its hash). */
  async refund(bytes: number): Promise<void> {
    const kept = await this.ctx.storage.get<{ day: string; used: number; warned?: boolean }>("today");
    if (kept?.day === today()) await this.ctx.storage.put("today", { ...kept, used: Math.max(0, kept.used - bytes) });
  }
}

/** What the day's budget is: DAILY_UPLOAD_BYTES in wrangler.jsonc's vars, or 5 GB. */
const budgetOf = (env: Env) => Number(env.DAILY_UPLOAD_BYTES) || DEFAULT_BUDGET;

/** Spends `bytes` of the site's day; false when it's spent. */
export const spendUpload = (env: Env, bytes: number) => env.UPLOAD_BUDGET.get(env.UPLOAD_BUDGET.idFromName("site")).spend(bytes, budgetOf(env));
export const refundUpload = (env: Env, bytes: number) => env.UPLOAD_BUDGET.get(env.UPLOAD_BUDGET.idFromName("site")).refund(bytes);

/** What an upload refused for the budget is told. */
export const BUDGET_SPENT = "Today's uploads for shared scenes are used up; try again tomorrow (UTC).";

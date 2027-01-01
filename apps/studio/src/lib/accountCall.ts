// The one way the page speaks to an account service beside the studio (account.ts): with the cookie, so nothing that comes with a scene, a
// link or an agent reaches this (sceneAddresses.ts, sandbox.ts). No Vue in it: a page that isn't the editor asks too (sync/link.ts).
import { type Account, accountOf } from "./accountAnswers.ts";

/** Never a redirect: a scene's secret would go with it. */
export const call = (path: string, init: RequestInit = {}): Promise<Response> => fetch(__ACCOUNT_SERVICE__ + path, { credentials: "same-origin", cache: "no-store", redirect: "error", ...init });
export const said = (answer: Response): Promise<unknown> => answer.json().catch(() => null);

/** Who is signed in, or where to; null where there is no such service, or it couldn't be asked. */
export async function whoIsHere(): Promise<Account | null> {
  if (!__ACCOUNT_SERVICE__) return null;
  const answer = await call("/me").catch(() => null);
  return answer && accountOf(answer.status, await said(answer), location.href);
}

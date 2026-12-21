// A real-time piece's files, fetched with their bytes counted (so a loading screen can say how far it is) and taken up again where a connection
// broke, and a weight per step so the bar moves evenly across fetching, decoding and warming the shaders.

export interface LoadProgress {
  /** 0 to 1 over everything. */
  share: number;
  /** What it is doing now, in a few words. */
  doing: string;
}

/** A list of steps, each with a weight; the bar is their weighted sum. */
export class LoadPlan {
  readonly #steps = new Map<string, { weight: number; done: number }>();
  #doing = "";
  readonly #onProgress: (p: LoadProgress) => void;
  constructor(steps: Record<string, number>, onProgress: (p: LoadProgress) => void) {
    for (const [k, w] of Object.entries(steps)) this.#steps.set(k, { weight: w, done: 0 });
    this.#onProgress = onProgress;
  }
  /** A step's share done (0 to 1), and what it is doing. */
  set(step: string, done: number, doing?: string): void {
    const s = this.#steps.get(step);
    if (s) s.done = Math.min(1, Math.max(s.done, done));
    if (doing) this.#doing = doing;
    let total = 0;
    let sum = 0;
    for (const v of this.#steps.values()) {
      total += v.weight;
      sum += v.weight * v.done;
    }
    this.#onProgress({ share: total ? sum / total : 1, doing: this.#doing });
  }
}

/** How often a download that broke off is taken up again, and the first wait (seconds), doubled each time. */
const AGAIN = { times: 5, wait: 0.6 };

/**
 * Reads a file of a known length from `from` to its end, handing on each piece as it comes. A connection that breaks is taken up again where it
 * stopped (a Range request); a server that answers with the whole file instead has what is known already passed over.
 */
export async function readOn(url: string, total: number, from: number, each: (piece: Uint8Array) => void): Promise<void> {
  let at = from;
  for (let tries = 0; ; ) {
    const before = at;
    try {
      const res = await fetch(url, at > 0 ? { headers: { range: `bytes=${at}-` } } : undefined);
      // Nothing there, or not for us: asking again won't change it. A server's own trouble may pass.
      if (!res.ok && res.status < 500 && res.status !== 429) throw Object.assign(new Error(`${url}: ${res.status}`), { final: true });
      if (!res.ok || !res.body) throw new Error(`${url}: ${res.status}`);
      let skip = res.status === 206 ? 0 : at;
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const piece = skip ? value.subarray(Math.min(skip, value.byteLength)) : value;
        skip -= Math.min(skip, value.byteLength);
        if (!piece.byteLength) continue;
        at += piece.byteLength;
        each(piece);
      }
      if (at >= total) return;
      throw new Error(`${url}: ended at ${at} of ${total} bytes`);
    } catch (error) {
      if ((error as { final?: boolean }).final) throw error;
      if (at > before) tries = 0;
      if (tries >= AGAIN.times) throw error;
      await new Promise((r) => setTimeout(r, 1000 * AGAIN.wait * 2 ** tries++));
    }
  }
}

/** A whole file of a known length, telling how many of its bytes have come. */
export async function fetchBytes(url: string, total: number, onBytes?: (got: number) => void): Promise<Uint8Array<ArrayBuffer>> {
  const out = new Uint8Array(total);
  let at = 0;
  await readOn(url, total, 0, (piece) => {
    if (at + piece.byteLength > total) throw Object.assign(new Error(`${url}: longer than the ${total} bytes it was said to be`), { final: true });
    out.set(piece, at);
    at += piece.byteLength;
    onBytes?.(at);
  });
  return out;
}

/** What was deflated (raw), inflated by the browser. */
export async function inflate(bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer());
}

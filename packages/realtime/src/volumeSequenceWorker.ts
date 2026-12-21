// The sequence's downloading and decoding, off the page's thread (volumeSequence.ts VolumeSequencePlayer): it fetches every frame's
// file once, then decodes one frame after another from the last it made, a few ahead of the one the page shows, and posts each.
// A sequence in one file is read as it comes: each frame is there to decode once its last byte is.
import { inflate, readOn } from "./assets.ts";
import { VolumeDct } from "./volumeDct.ts";
import { decodeVolumeFrame, frameFileName, isKey, type VolumeFrame, type VolumeSequenceIndex, type VolumeSource } from "./volumeSequence.ts";

type In = { type: "open"; source: VolumeSource; index: VolumeSequenceIndex; ahead: number } | { type: "target"; frame: number };

let index: VolumeSequenceIndex;
let base = "";
let decode: (bytes: Uint8Array, frame: number, before: VolumeFrame | null) => VolumeFrame = decodeVolumeFrame;
let ahead = 6;
const files = new Map<number, Promise<ArrayBuffer>>();
let target = 0;
let cursor: VolumeFrame | null = null;
let running = false;
const sent = new Set<number>();
let received = 0;

const post = (m: unknown, transfer: Transferable[] = []) => (self as unknown as { postMessage(m: unknown, t: Transferable[]): void }).postMessage(m, transfer);

function file(frame: number): Promise<ArrayBuffer> {
  let job = files.get(frame);
  if (!job) {
    job = fetch(base + frameFileName(index, frame)).then(async (res) => {
      if (!res.ok) throw new Error(`volume frame ${frame}: ${res.status}`);
      const b = await res.arrayBuffer();
      received += b.byteLength;
      return b;
    });
    files.set(frame, job);
  }
  return job;
}

const keyOf = (f: number) => f - ((f - index.first) % index.key);

async function run(): Promise<void> {
  for (;;) {
    const f = target;
    const end = Math.min(index.last, f + ahead);
    for (const k of sent) if (k < f - 1 || k > f + ahead) sent.delete(k);
    let ready = true;
    for (let g = f; g <= end && ready; g++) ready = sent.has(g);
    if (ready) return;
    const at = cursor?.frame;
    let next: number;
    if (at !== undefined && at >= keyOf(f) - 1 && at < end) next = at + 1;
    else {
      cursor = null;
      next = keyOf(f);
    }
    const t0 = performance.now();
    const v = decode(await inflate(new Uint8Array(await file(next))), next, isKey(index, next) ? null : cursor);
    const ms = performance.now() - t0;
    cursor = v;
    if (next >= target - 1 && next <= target + ahead && !sent.has(next)) {
      // a copy goes to the page; the decoder keeps its own for the next frame's differences
      const out: VolumeFrame = { frame: v.frame, count: v.count, index: v.index.slice(), codes: v.codes.slice(), most: v.most.slice() };
      post({ type: "frame", frame: out, ms }, [out.index.buffer, out.codes.buffer, out.most.buffer]);
      sent.add(next);
    }
  }
}

function pump(): void {
  if (running) return;
  running = true;
  let failed = false;
  run().catch((e: unknown) => {
    failed = true;
    post({ type: "error", message: e instanceof Error ? e.message : String(e) });
  }).finally(() => {
    running = false;
    // A frame that can't be had isn't asked for again until the page asks for another: at once, it would fail for ever.
    if (failed) return;
    // the page may have moved on while the last frame was decoding
    let ready = true;
    for (let g = target; g <= Math.min(index.last, target + ahead) && ready; g++) ready = sent.has(g);
    if (!ready) pump();
  });
}

async function fetchFiles(from: string, parallel: number): Promise<void> {
  base = from;
  let next = index.first;
  await Promise.all(
    Array.from({ length: parallel }, async () => {
      while (next <= index.last) {
        await file(next++);
        post({ type: "progress", received });
      }
    }),
  );
}

async function fetchStream({ url, header, at }: Extract<VolumeSource, { kind: "stream" }>): Promise<void> {
  const dct = new VolumeDct(header);
  decode = (bytes, frame, before) => dct.decode(bytes, frame, before);
  const sizes = index.bytes;
  const arrived: ((b: ArrayBuffer) => void)[] = [];
  const failed: ((e: unknown) => void)[] = [];
  sizes.forEach((_, i) => {
    const job = new Promise<ArrayBuffer>((yes, no) => {
      arrived.push(yes);
      failed.push(no);
    });
    // One nobody asks for may fail unheard: the download itself says so.
    job.catch(() => undefined);
    files.set(index.first + i, job);
  });
  let i = 0;
  let filled = 0;
  let frame = new Uint8Array(sizes[0]!);
  let told = 0;
  try {
    await readOn(url, at + sizes.reduce((a, b) => a + b, 0), at, (piece) => {
      for (let o = 0; o < piece.byteLength && i < sizes.length; ) {
        const n = Math.min(piece.byteLength - o, frame.byteLength - filled);
        frame.set(piece.subarray(o, o + n), filled);
        o += n;
        filled += n;
        received += n;
        if (filled < frame.byteLength) continue;
        arrived[i++]!(frame.buffer);
        filled = 0;
        frame = new Uint8Array(sizes[i] ?? 0);
      }
      if (performance.now() - told > 100) {
        told = performance.now();
        post({ type: "progress", received });
      }
    });
  } catch (e) {
    for (; i < sizes.length; i++) failed[i]!(e);
    throw e;
  }
}

self.onmessage = (e: MessageEvent<In>) => {
  const m = e.data;
  if (m.type === "open") {
    index = m.index;
    ahead = m.ahead;
    target = index.first;
    const done = m.source.kind === "files" ? fetchFiles(m.source.base, m.source.parallel) : fetchStream(m.source);
    done.then(
      () => post({ type: "loaded", received }),
      (err: unknown) => post({ type: "error", message: err instanceof Error ? err.message : String(err) }),
    );
  } else if (m.type === "target") {
    target = m.frame;
    pump();
  }
};

// boa-ray's GPU renderer in a dedicated worker (WebGPU works in one), driven by GpuRemote (./gpu.ts): reading a scene,
// decoding its maps and building its trees take a minute on a large one, and on the page's own thread they froze it.
// Commands run one after another in the order they came, each once the one before is done (a read holds the renderer
// until its frame is back). Compiling a kernel takes up to a minute: once a scene renders, that goes on beside the commands.
import { Card, type Look, type OnCard } from "./card";
import type { Decoded, Encoded } from "./decode-worker";
import init, { GpuRenderer, GpuOutline, GpuScene, last_panic, look_at_gpu, memory_bytes } from "./wasm/boa_ray_wasm.js";

/** What a trace gives: the passes the frame has, how long it took in ms, and the frame. */
export type GpuPicture = {
  passes: number;
  ms: number;
  picture: Picture | null;
};
export type Planes = { color: Float32Array; alpha: Float32Array; albedo: Float32Array; normal: Float32Array };
/** A picture for the page: drawn where there is a look, its planes empty then; otherwise its planes, and the denoised colour
 *  where there is a denoiser. */
export type Picture = Planes & { clean: Float32Array; denoised: boolean; bitmap: ImageBitmap | null };

export type GpuState = { width: number; height: number; warnings: string; problems: string; interprets: boolean; compiles: boolean; passes: number };

export type ToGpu =
  | { type: "create"; id: number; vrscene: string; names: string[]; sizes: Uint32Array; blob: Uint8Array; maxDepth: number; outright: boolean }
  /** So many passes at this size, going on from what the frame has at it, and the frame (GpuPicture); its picture null where
   *  an interrupt came */
  | { type: "trace"; id: number; width: number; height: number; passes: number; guides: boolean; small: boolean }
  /** The denoiser's networks, .tza weights, or none; answered beside the other commands, once pictures are denoised */
  | { type: "denoiser"; id: number; weights: { whole: Uint8Array; moving: Uint8Array | null } | null }
  /** How pictures are drawn from now on, or that they aren't; answers with the last one drawn so (an ImageBitmap, or null) */
  | { type: "look"; id: number; look: Look | null }
  /** The planes of the last picture (Picture), without guides, its size and passes; null for none */
  | { type: "read"; id: number }
  /** An edit comes: the passes under way are left. Taken at once, not in turn */
  | { type: "interrupt"; id: number }
  /** What the worker asked the page to compile is done, or why it isn't. Taken at once, not in turn */
  | { type: "built"; id: number; error: string | null }
  /** A picture the worker asked the page to have decoded, null where it is to do so itself. Taken at once, not in turn */
  | { type: "decoded"; id: number; index: number; picture: Decoded | null }
  /** Makes an edit ready; answers whether it waits for a kernel ("compiled" then says when), and has been sent otherwise */
  | { type: "update"; id: number; text: string; removed: string[] | undefined; names: string[]; sizes: Uint32Array; blob: Uint8Array }
  /** Answered, beside the other commands, once what the last edit waits for is compiled */
  | { type: "compiled"; id: number }
  /** Sends the edits made ready */
  | { type: "apply"; id: number }
  /** Compiles what the first code map will need; answered beside the other commands, once it has */
  | { type: "ahead"; id: number }
  | { type: "camera"; id: number; transform: Float32Array; fov: number; shiftX: number; shiftY: number }
  | { type: "resolution"; id: number; width: number; height: number };

export type FromGpu =
  | { type: "ok"; id: number; value: unknown; state: GpuState }
  | { type: "error"; id: number; message: string }
  /** Pipelines to compile apart: answered with "built" */
  | { type: "compile"; id: number; source: string; pipelines: string }
  /** Pictures to decode apart: each answered with "decoded" */
  | { type: "decode"; pictures: Encoded[] }
  /** The module ended (a panic, or memory that ran out): nothing more answers */
  | { type: "trapped"; message: string };

let renderer: GpuRenderer | null = null;
// Makes the pictures on the GPU, once a denoiser or a look is asked for
let card: Card | null = null;
let opening: Promise<Card> | null = null;
let look: Look | null = null;
let making: AbortController | null = null;
// The image's own size: the renderer may be on a smaller picture of it
let own = { width: 0, height: 0 };
let queue: Promise<unknown> = Promise.resolve();
const post = (m: FromGpu, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(m, transfer);

const state = (): GpuState => {
  const r = renderer!;
  return { ...own, warnings: r.warnings(), problems: r.problems(), interprets: r.interprets(), compiles: r.compiles() && refused !== version, passes: r.passes() };
};

// A trap inside an async call is thrown where nobody awaits it: it ends up here
const trapped = (error: unknown) => {
  if (!(error instanceof WebAssembly.RuntimeError)) return;
  let panic = "";
  let memory = 0;
  try {
    panic = last_panic();
    memory = memory_bytes();
  } catch {
    // The module may not answer after its trap
  }
  const megabytes = `${Math.round(memory / 2 ** 20)} MB of memory`;
  const cause = panic ? `failed: ${panic}, with ${megabytes}` : `ran out of memory or failed, with ${megabytes}`;
  post({ type: "trapped", message: `boa-ray ${cause} (${error.message})` });
};
self.addEventListener("error", (e) => trapped((e as ErrorEvent).error));
self.addEventListener("unhandledrejection", (e) => trapped((e as PromiseRejectionEvent).reason));

// Compiles asked of the page (./compile-worker.ts), and who waits for each
let asked = 0;
const building = new Map<number, { resolve: () => void; reject: (e: Error) => void }>();

/** What the renderer is about to compile, compiled first by the page's own worker for it. A failure costs nothing but the
 *  wait: the renderer compiles it itself. */
function compileFirst([source, pipelines]: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    building.set(++asked, { resolve, reject });
    post({ type: "compile", id: asked, source: source!, pipelines: pipelines! });
  });
}

// The pictures asked of the page (./decode-worker.ts), by their index, and who waits for each
let decoding: ((picture: Decoded | null) => void)[] = [];

/** The outline's pictures, decoded by workers of the page's, in its order. */
function decodeApart(outline: GpuOutline): Promise<Decoded | null>[] {
  const pictures = Array.from({ length: outline.pictures() }, (_, i): Encoded => {
    const p = outline.picture(i)!;
    const encoded = { path: p.path, space: p.space, gamma: p.gamma, bytes: p.bytes as Uint8Array<ArrayBuffer> };
    p.free();
    return encoded;
  });
  decoding = [];
  const all = pictures.map((_, i) => new Promise<Decoded | null>((resolve) => (decoding[i] = resolve)));
  if (pictures.length) post({ type: "decode", pictures }, pictures.map((p) => p.bytes.buffer));
  return all;
}

/** `work` after the commands that came before it. */
function queued<T>(work: () => T | Promise<T>): Promise<T> {
  const done = queue.then(work);
  queue = done.catch((e: unknown) => (e instanceof WebAssembly.RuntimeError ? trapped(e) : undefined));
  return done;
}

// What the last edit waits for
let awaited: Promise<unknown> = Promise.resolve();
// Raised by each edit: a kernel compiled for the scene before one is dropped
let version = 0;
let pause: ReturnType<typeof setTimeout> | undefined;
let improving = false;
// The edit whose kernel couldn't be compiled: it stays interpreted
let refused = -1;

/** Once no edit has come for a while: compiles the scene's code maps into the kernel, which renders heavy ones many times
 *  faster than interpreting them, and changes over to it. The frame goes on through both. */
function improveSoon() {
  clearTimeout(pause);
  pause = setTimeout(() => void improve(), 1500);
}
async function improve() {
  // One at a time: a browser finishes a compile it has begun, wanted or not
  if (improving) return;
  improving = true;
  let at = version;
  try {
    const wanted = await queued(() => {
      at = version;
      return renderer!.better();
    });
    if (!wanted.length) return;
    await compileFirst(wanted);
    if (at === version) await queued(() => (at === version ? (renderer!.take_better() as Promise<void>) : undefined));
  } catch (e) {
    // The interpreter goes on rendering them
    refused = at;
    console.warn(`boa-ray: the scene's code maps stay interpreted: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    improving = false;
    if (at !== version) improveSoon();
  }
}

// Raised by each interrupt
let interrupts = 0;

// What a step of the passes takes at most, in ms, and the samples that go in one: learned as they go
const STEP_MS = 16;
let room = 1 << 19;

/** Renders until the frame has `passes` more, and stops at an interrupt since `from`: whether it got there. In steps, two on
 *  the GPU at a time: it never waits for the next, and an edit waits for no more than those. */
async function render(r: GpuRenderer, passes: number, from: number): Promise<boolean> {
  // Heavy code maps go a part at a time, each waited for: how long one takes says how large the next can be
  if (r.in_parts() > 1) {
    for (let k = 0; k < passes; k++)
      do if (interrupts !== from) return false;
      while (!((await r.part()) as boolean));
    return true;
  }
  const until = r.passes() + passes;
  const under: Promise<void>[] = [];
  let ended = performance.now();
  while (r.passes() < until) {
    if (interrupts !== from) return false;
    const [size, before] = [room, r.passes()];
    // A lost device ends it too: the read says why
    if (!r.step(until - before, size) || r.passes() === until) break;
    const full = (r.passes() - before) * r.width() * r.height() > size / 2 || r.passes() === before;
    under.push(
      (r.settled() as Promise<void>).then(() => {
        const now = performance.now();
        if (full) room = Math.round(Math.min(Math.max(room * Math.min(Math.max(STEP_MS / Math.max(now - ended, 1), 0.5), 2), 1 << 14), 2 ** 31));
        ended = now;
      }),
    );
    if (under.length > 1) await under.shift();
  }
  return true;
}

async function run(m: ToGpu, from: number): Promise<{ value: unknown; transfer?: Transferable[] }> {
  if (m.type === "create") {
    await init();
    await look_at_gpu();
    // What it compiles is known before its pictures are decoded: workers of the page's are at both meanwhile
    const outline = new GpuOutline(m.vrscene, m.names, m.sizes, m.blob, m.maxDepth, m.outright);
    const pictures = decodeApart(outline);
    const early = pictures.length ? outline.read() : [];
    const compiling = early.length ? compileFirst(early).catch(() => undefined) : undefined;
    for (const [i, picture] of pictures.entries()) {
      const p = await picture;
      if (p) outline.give(i, p.width, p.height, p.float, p.pixels);
    }
    const scene = GpuScene.of(outline);
    const wanted = scene.wanted();
    await (compiling && wanted.every((w, i) => w === early[i]) ? compiling : compileFirst(wanted).catch(() => undefined));
    renderer = await GpuRenderer.open(scene);
    own = { width: renderer.width(), height: renderer.height() };
    improveSoon();
    return { value: null };
  }
  const r = renderer;
  if (!r) throw new Error("boa-ray's GPU renderer isn't made");
  switch (m.type) {
    case "trace": {
      const at = performance.now();
      if (r.width() !== m.width || r.height() !== m.height) r.set_resolution(m.width, m.height);
      if (!(await render(r, m.passes, from))) return { value: { passes: r.passes(), ms: performance.now() - at, picture: null } satisfies GpuPicture };
      const made = await onCard(r, m.small, from);
      if (made === "left") return { value: { passes: r.passes(), ms: performance.now() - at, picture: null } satisfies GpuPicture };
      const picture = made?.bitmap ? { ...NOTHING, ...made } : { ...(await planes(r, m.guides)), ...(await cleanOf()), bitmap: null };
      return { value: { passes: r.passes(), ms: performance.now() - at, picture } satisfies GpuPicture, transfer: carried(picture) };
    }
    case "look": {
      look = m.look;
      const bitmap = look && card ? card.redraw(look) : null;
      return { value: bitmap, transfer: bitmap ? [bitmap] : [] };
    }
    case "read": {
      if (!r.passes()) return { value: null };
      const last = await card?.read();
      const picture: Picture = last
        ? { ...NOTHING, ...split(last.color), clean: last.denoised ? split(last.denoised).color : NOTHING.clean, denoised: !!last.denoised }
        : { ...NOTHING, ...(await planes(r, false)) };
      const { width, height } = (last && card?.made) || { width: r.width(), height: r.height() };
      return { value: { width, height, passes: r.passes(), picture }, transfer: carried(picture) };
    }
    case "update": {
      // The edited scene made ready, and sent at once where its kernel is there: nearly always. Otherwise the renderer goes
      // on with the scene it had until the page, told that the kernel is ready, has the edit sent
      const wanted = r.stage(m.text, m.removed, m.names, m.sizes, m.blob);
      version++;
      if (wanted.length) {
        awaited = compileFirst(wanted).catch(() => undefined);
        return { value: { waits: true, rebuilt: false } };
      }
      const rebuilt = await apply(r);
      return { value: { waits: false, rebuilt } };
    }
    case "apply": {
      version++;
      return { value: await apply(r) };
    }
    case "camera":
      r.set_camera(m.transform, m.fov, m.shiftX, m.shiftY);
      return { value: null };
    case "resolution":
      r.set_resolution(m.width, m.height);
      own = { width: m.width, height: m.height };
      return { value: null };
  }
  return { value: null };
}

const none = new Float32Array(0);
const NOTHING: Picture = { color: none, alpha: none, albedo: none, normal: none, clean: none, denoised: false, bitmap: null };

async function planes(r: GpuRenderer, guides: boolean): Promise<Planes> {
  const [color, alpha, albedo, normal] = (await r.read_planes(guides)) as Float32Array[];
  return { color: color!, alpha: alpha!, albedo: albedo!, normal: normal! };
}

/** The frame's picture made on the GPU, denoised and drawn as asked; null where neither is, "left" where an interrupt came
 *  since `from`. */
async function onCard(r: GpuRenderer, small: boolean, from: number): Promise<{ denoised: boolean; bitmap: ImageBitmap | null } | "left" | null> {
  if (!card) return null;
  if (!look && !card.denoises) {
    card.made = null;
    return null;
  }
  // An image's first picture is finished whatever comes, and nothing interrupts it
  if (interrupts !== from) return "left";
  const { signal } = (making = new AbortController());
  const make = () => card!.make(r.on_card() as OnCard, { width: r.width(), height: r.height() }, small, look, signal);
  try {
    const bitmap = await make().catch((e: unknown) => {
      if (signal.aborted || !card!.denoises) throw e;
      // Too large for it, or the browser refused: as traced, then
      console.warn(`boa-ray: pictures aren't denoised any more: ${e instanceof Error ? e.message : String(e)}`);
      card!.take(null);
      return make();
    });
    return { denoised: card.made!.denoised, bitmap };
  } catch (e) {
    if (signal.aborted) return "left";
    throw e;
  } finally {
    making = null;
  }
}

/** The denoised colour of the picture just made. */
async function cleanOf(): Promise<{ clean: Float32Array; denoised: boolean }> {
  const denoised = card?.made?.denoised ? (await card.read())?.denoised : null;
  return denoised ? { clean: split(denoised).color, denoised: true } : { clean: NOTHING.clean, denoised: false };
}

function split(rgba: Float32Array): { color: Float32Array; alpha: Float32Array } {
  const n = rgba.length / 4;
  const [color, alpha] = [new Float32Array(3 * n), new Float32Array(n)];
  for (let p = 0; p < n; p++) {
    color[3 * p] = rgba[4 * p]!;
    color[3 * p + 1] = rgba[4 * p + 1]!;
    color[3 * p + 2] = rgba[4 * p + 2]!;
    alpha[p] = rgba[4 * p + 3]!;
  }
  return { color, alpha };
}

const carried = (p: Picture): Transferable[] => [
  ...[p.color, p.alpha, p.albedo, p.normal, p.clean].filter((plane) => plane !== none).map((plane) => plane.buffer as ArrayBuffer),
  ...(p.bitmap ? [p.bitmap] : []),
];

/** The networks loaded beside the commands; pictures are denoised from when they are there. */
async function denoiser(weights: Extract<ToGpu, { type: "denoiser" }>["weights"]) {
  if (!weights && !opening) return;
  const c = await opened();
  const networks = weights && (await c.load(weights));
  await queued(() => c.take(networks));
}

/** The card, once: never awaited within a command, which would wait for itself. */
function opened(): Promise<Card> {
  opening ??= queued(async () => (card = await Card.open((renderer!.on_card() as OnCard)[0])));
  return opening;
}

/** Sends the edits made ready; the frame is the scene's own size after. */
async function apply(r: GpuRenderer): Promise<boolean> {
  const rebuilt = (await r.apply()) as boolean;
  own = { width: r.width(), height: r.height() };
  improveSoon();
  return rebuilt;
}

async function ahead() {
  for (let held = false; !held; ) {
    const wanted = await queued(() => renderer!.ahead());
    if (!wanted.length) return;
    await compileFirst(wanted);
    // An edit since may ask for another one, which the renderer would compile itself, holding the page's GPU
    held = await queued(async () => {
      if (renderer!.ahead().join("\n") !== wanted.join("\n")) return false;
      await (renderer!.hold_ahead() as Promise<void>);
      return true;
    });
  }
}

const answer = async (id: number, work: Promise<{ value: unknown; transfer?: Transferable[] }>) => {
  try {
    const { value, transfer = [] } = await work;
    post({ type: "ok", id, value, state: state() }, transfer);
  } catch (error) {
    if (error instanceof WebAssembly.RuntimeError) return trapped(error);
    post({ type: "error", id, message: error instanceof Error ? error.message : String(error) });
  }
};

/** Answers in turn once `work`, which goes on beside the commands, is done: what an answer says of the renderer can't be
 *  asked while a command holds it. */
async function answerAfter(id: number, work: Promise<unknown>) {
  await work.catch(() => undefined);
  queue = queue.then(() => answer(id, work.then(() => ({ value: null }))));
}

self.onmessage = (e: MessageEvent<ToGpu>) => {
  const m = e.data;
  // Beside the commands: these wait for a compile. What the last edit waits for is known once it has been read
  if (m.type === "compiled") void answerAfter(m.id, queued(() => undefined).then(() => awaited));
  else if (m.type === "ahead") void answerAfter(m.id, ahead());
  else if (m.type === "denoiser") void answerAfter(m.id, denoiser(m.weights));
  else if (m.type === "interrupt") {
    interrupts++;
    making?.abort();
  } else if (m.type === "decoded") {
    decoding[m.index]?.(m.picture);
  } else if (m.type === "built") {
    const waits = building.get(m.id);
    building.delete(m.id);
    if (m.error === null) waits?.resolve();
    else waits?.reject(new Error(m.error));
  } else {
    // Asked for drawings, it makes them from the next picture on
    if (m.type === "look" && m.look) void opened();
    const from = interrupts;
    queue = queue.then(() => answer(m.id, run(m, from)));
  }
};

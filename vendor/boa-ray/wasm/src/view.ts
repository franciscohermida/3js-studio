// What the GPU renderer does next, and what each thing asked of it changes: the rules alone, on plain values, apart from
// the page and the GPU. BoaRayRenderer (./renderer.ts) carries them out. So every order things can happen in can be tried on
// this same code.
//
// A view is asked for edits (a camera, a size, a scene) faster than pictures can be made, and has to keep showing them:
// - Of the cameras and sizes that wait, the newest is taken, in one go.
// - An image begins with a small picture, as large as can be made in time (SCALES), and goes on at that size while the view
//   moves. Once it rests, the whole size: shown when it has as many samples as the small one it replaces.
// - Pictures of a moving view wait for the page, when it still works on the last two: more would be passed over, and take the
//   GPU from what it does with those (denoising).
// - The first picture of an image is finished whatever comes. All else under way is left for an edit.

export type Size = { width: number; height: number };
export type Camera = { transform: number[]; fov: number; shift: [number, number] };

/** Something to change before the next pass: the view (camera and size, null for as it is), or a scene edit, which its asker
 *  carries out. */
export type Edit = { id: number; kind: "view"; camera: Camera | null; size: Size | null } | { id: number; kind: "scene" };

/** Passes to trace and show. */
export type Trace = {
  width: number;
  height: number;
  /** 0 to show what the image has: its last passes were left, or are now all it is to have */
  passes: number;
  /** Smaller than the image's own size */
  small: boolean;
  /** The image has no picture yet */
  first: boolean;
  /** The last picture once more, as asked */
  again: boolean;
  /** Left on the way: nothing of it is shown */
  dropped: boolean;
};

export type View = {
  /** The size of the whole picture */
  size: Size;
  /** Passes the whole picture is to have */
  passes: number;
  /** Whether an image begins small */
  small: boolean;
  /** The small picture's size while the view moves, in SCALES, and the smallest for a view at rest, whose whole picture may
   *  be long in coming */
  scale: number;
  still: number;
  /** Small pictures in a row that a larger size would have done for (above 0) or that took too long (below) */
  streak: number;
  /** What a picture took before the last size smaller, in ms; 0 for none */
  slower: number;
  stopped: boolean;
  /** To show what the image has once more, stopped or not */
  again: boolean;
  /** Moved since it last rested; and more than once */
  moved: boolean;
  moving: boolean;
  /** What waits, oldest first, and what is being changed */
  waiting: Edit[];
  editing: Edit | null;
  tracing: Trace | null;
  /** Pictures the page was given and still works on, and whether the last one waited for that */
  held: number;
  waited: boolean;
  /** The image so far: the small picture's passes and its size (`over` once the whole one is begun, which leaves nothing of
   *  it to go on from), the whole one's passes, the next batch of those, and whether
   *  its last picture was shown */
  begun: { passes: number; width: number; height: number; over: boolean } | null;
  done: number;
  batch: number;
  final: boolean;
};

/** The sizes of a small picture, in parts of a side: each about twice the pixels of the next. */
export const SCALES = [1, 0.75, 0.5, 0.375, 0.25, 0.1875, 0.125] as const;
/** What a picture may take while the view moves, in ms, traced and read; and from one to the next where the page works on them. */
export const PICTURE_MS = 20;
const PAGE_MS = 28;
/** Below 1/coarse of the size most of a picture's time isn't its pixels', unless it takes longer than this. */
const HEAVY_MS = 150;
/** Nothing asked for this long: the view rests. */
export const REST_MS = 150;
/** What a batch of the whole picture aims to take, in ms, and may hold. */
const BATCH_MS = 150;
const BATCH_MOST = 256;

/** The small picture a view begins with: 1/coarse of the size, or the nearest there is. */
function smallest(coarse: number): Pick<View, "small" | "scale" | "still"> {
  const at = SCALES.findIndex((s) => s <= 1 / coarse);
  const scale = at < 0 ? SCALES.length - 1 : at;
  return { small: coarse > 1, scale, still: scale };
}

export function viewOf(size: Size, passes: number, coarse: number): View {
  return {
    size,
    passes,
    ...smallest(coarse),
    streak: 0,
    slower: 0,
    stopped: false,
    again: false,
    moved: false,
    moving: false,
    waiting: [],
    editing: null,
    tracing: null,
    held: 0,
    waited: false,
    begun: null,
    done: 0,
    batch: 1,
    final: false,
  };
}

/** Leaves the passes under way, but for an image's first picture where it is kept: whether there is something to leave. */
function leave(v: View, first: boolean): boolean {
  if (!v.tracing || v.tracing.dropped || (v.tracing.first && !first)) return false;
  v.tracing.dropped = true;
  return true;
}

/** A camera or a size is asked for. Joins the view's edit that waits already, unless a scene edit was asked for since.
 *  `edit` is the one it is in, `leaves` whether the passes under way are left. */
export function askView(v: View, id: number, camera: Camera | null, size: Size | null): { edit: number; leaves: boolean } {
  v.stopped = false;
  v.moving = v.moved;
  v.moved = true;
  const last = v.waiting.at(-1);
  if (last?.kind === "view") {
    last.camera = camera ?? last.camera;
    last.size = size ?? last.size;
  } else v.waiting.push({ id, kind: "view", camera, size });
  return { edit: v.waiting.at(-1)!.id, leaves: leave(v, false) };
}

/** A scene edit is asked for; `goesOn` when it is the rest of one asked for before, which starts nothing that was stopped. */
export function askScene(v: View, id: number, goesOn = false): { leaves: boolean } {
  if (!goesOn) {
    v.stopped = false;
    // Something dragged is a view that moves
    v.moving = v.moved;
    v.moved = true;
  }
  v.waiting.push({ id, kind: "scene" });
  return { leaves: leave(v, false) };
}

/** Another number of passes, going on from the ones there are. */
export function askPasses(v: View, passes: number): void {
  v.passes = passes;
  v.stopped = v.final = false;
}

/** The last picture once more: it is to look different. Nothing where there is none. */
export function askAgain(v: View): void {
  v.again = !!v.begun || !!v.done;
}

/** Another smallest picture, or none: an image that has its whole picture goes on as it is. */
export function askCoarse(v: View, coarse: number): void {
  Object.assign(v, smallest(coarse), { streak: 0, slower: 0 });
}

export function askStop(v: View): { leaves: boolean } {
  v.stopped = true;
  return { leaves: leave(v, true) };
}

/** Nothing was asked for REST_MS. */
export function rested(v: View): void {
  v.moved = v.moving = false;
}

/** The page is done with a picture it was given. */
export function released(v: View): void {
  v.held--;
}

export type Next = { do: "edit"; edit: Edit } | { do: "trace"; trace: Trace } | { do: "wait" };

/** What to do now, begun: `edited` or `traced` ends it, and until then this isn't asked again. */
export function next(v: View): Next {
  const edit = v.waiting.shift();
  if (edit) {
    v.editing = edit;
    return { do: "edit", edit };
  }
  const trace = v.again ? againOf(v) : v.stopped ? null : pictureOf(v);
  if (!trace) return { do: "wait" };
  v.tracing = trace;
  return { do: "trace", trace };
}

function againOf(v: View): Trace {
  v.again = false;
  const small = !v.done && !v.begun!.over;
  const { width, height } = small ? v.begun! : v.size;
  return { width, height, passes: small ? 0 : short(v), small, first: false, again: true, dropped: false };
}

/** The passes the whole picture lacks to take the small one's place, with as many samples. */
function short(v: View): number {
  if (!v.begun) return 0;
  const as = Math.ceil((v.begun.passes * v.begun.width * v.begun.height) / (v.size.width * v.size.height));
  return Math.max(0, Math.min(as, v.passes) - v.done);
}

function pictureOf(v: View): Trace | null {
  const { width, height } = v.size;
  const first = !v.begun && !v.done;
  const scale = SCALES[v.moving ? v.scale : Math.min(v.scale, v.still)]!;
  if (v.small && !v.done && (v.begun ? v.moving && !v.begun.over : scale < 1)) {
    if (v.moving && v.held > 1) {
      v.waited = true;
      return null;
    }
    // One size through an image
    if (v.begun) return v.begun.passes < v.passes ? { width: v.begun.width, height: v.begun.height, passes: 1, small: true, first: false, again: false, dropped: false } : null;
    const at = (n: number) => Math.max(1, Math.round(n * scale));
    return { width: at(width), height: at(height), passes: 1, small: true, first: true, again: false, dropped: false };
  }
  const left = Math.max(0, v.passes - v.done);
  if (v.final) return null;
  if (v.begun) v.begun.over = true;
  return { width, height, passes: Math.min(Math.max(v.batch, short(v)), left), small: false, first, again: false, dropped: false };
}

/** The edit is made, or refused: `restarted` when the image starts again, `size` the whole picture's by now. */
export function edited(v: View, restarted: boolean, size: Size): void {
  v.editing = null;
  v.size = size;
  if (!restarted) return;
  v.begun = null;
  v.done = 0;
  v.batch = 1;
  v.final = v.again = false;
}

/** The trace failed, and nothing renders until something is asked for. */
export function failed(v: View): void {
  v.tracing = null;
  v.stopped = true;
  v.again = false;
}

/** The trace ended with the image at `passes` in all, `ms` after it began and `since` after the last picture: whether to show
 *  it, and whether it is the last. One that is shown is `released` once the page has done with it. */
export function traced(v: View, passes: number, ms: number, since: number): { show: boolean; final: boolean } {
  const t = v.tracing!;
  v.tracing = null;
  if (t.small) v.begun = passes ? { passes, width: t.width, height: t.height, over: false } : null;
  else v.done = passes;
  if (t.dropped) {
    // The last picture once more, left: still to come
    v.final = false;
    if (t.again) askAgain(v);
    return { show: false, final: false };
  }
  if (t.small || t.first) pace(v, t.width / v.size.width, v.waited ? Math.max(ms, (since * PICTURE_MS) / PAGE_MS) : ms);
  v.waited = false;
  if (!t.small && t.passes) {
    if (ms < BATCH_MS) v.batch = Math.min(t.passes * 2, BATCH_MOST);
    else if (ms > 2.5 * BATCH_MS) v.batch = Math.max(1, t.passes >> 1);
  }
  v.held++;
  if (!t.small) v.final = v.done >= v.passes;
  return { show: true, final: v.final };
}

/** The small picture's next size, from what one at `scale` took: the largest that fits, or a size smaller, taken after a few
 *  in a row so that one slow picture changes nothing. */
function pace(v: View, scale: number, ms: number): void {
  // What the GPU is waited for whatever the size counts as pixels here, so a larger size is taken a little late
  const fits = SCALES.findIndex((s) => ms * (s / scale) ** 2 <= PICTURE_MS);
  if (fits >= 0 && fits < v.scale) {
    v.streak = Math.max(v.streak, 0) + 1;
    if (v.streak < 3) return;
    v.scale = fits;
    v.slower = 0;
  } else if (ms > (v.scale < v.still ? 1.3 * PICTURE_MS : HEAVY_MS) && v.scale < SCALES.length - 1) {
    v.streak = Math.min(v.streak, 0) - 1;
    // Where the last size less took as long, it isn't the size that takes the time: others have the GPU
    if ((v.streak > -2 && ms < 3 * PICTURE_MS) || (v.slower && ms > 0.75 * v.slower)) return;
    v.scale++;
    v.slower = ms;
  } else if (ms > 1.3 * PICTURE_MS) return;
  v.streak = 0;
}

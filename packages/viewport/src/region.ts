// Max's region selection: the shape a drag draws (Rectangular, Circular, Lasso, Paint; Q cycles
// them in Max) and how it decides (Window takes only what lies wholly inside, Crossing whatever it
// touches). A region is kept as the path the pointer drew, in the view's own pixels, so one test
// (`contains`) serves objects and sub-objects alike.

export type RegionShape = "rectangle" | "circle" | "lasso" | "paint";
export const REGION_SHAPES: RegionShape[] = ["rectangle", "circle", "lasso", "paint"];

export interface Point2 {
  x: number;
  y: number;
}

/** What to draw while dragging, in host pixels. */
export interface RegionDraw {
  shape: RegionShape;
  /** Rectangle and circle: the press and the pointer; lasso and paint: the whole path. */
  points: Point2[];
  /** The circle's radius, or the paint brush's. */
  radius: number;
  window: boolean;
}

/** A finished region, for the app to test its own parts against (sub-objects). */
export interface RegionSelect {
  view: number;
  window: boolean;
  /** Whether a point in the view's pixels (from its top left) lies inside. */
  contains(x: number, y: number): boolean;
}

/** The paint brush's radius in pixels (Max's Paint Selection Brush Size default is 20). */
export const PAINT_RADIUS = 20;

/** The test for a path drawn as a shape, the path in view pixels. */
export function regionTest(shape: RegionShape, path: Point2[]): (x: number, y: number) => boolean {
  const a = path[0]!;
  const b = path.at(-1)!;
  if (shape === "rectangle") {
    const [x0, x1] = [Math.min(a.x, b.x), Math.max(a.x, b.x)];
    const [y0, y1] = [Math.min(a.y, b.y), Math.max(a.y, b.y)];
    return (x, y) => x >= x0 && x <= x1 && y >= y0 && y <= y1;
  }
  if (shape === "circle") {
    const r = Math.hypot(b.x - a.x, b.y - a.y);
    return (x, y) => Math.hypot(x - a.x, y - a.y) <= r;
  }
  if (shape === "paint") {
    return (x, y) => {
      for (let k = 0; k < path.length; k++) {
        const p = path[k]!;
        const q = path[k + 1] ?? p;
        if (segmentDistance(x, y, p, q) <= PAINT_RADIUS) return true;
      }
      return false;
    };
  }
  // Lasso: the closed path, even-odd.
  return (x, y) => {
    let inside = false;
    for (let i = 0, j = path.length - 1; i < path.length; j = i++) {
      const p = path[i]!;
      const q = path[j]!;
      if (p.y > y !== q.y > y && x < ((q.x - p.x) * (y - p.y)) / (q.y - p.y) + p.x) inside = !inside;
    }
    return inside;
  };
}

function segmentDistance(x: number, y: number, p: Point2, q: Point2): number {
  const dx = q.x - p.x;
  const dy = q.y - p.y;
  const length = dx * dx + dy * dy;
  const t = length ? Math.max(0, Math.min(1, ((x - p.x) * dx + (y - p.y) * dy) / length)) : 0;
  return Math.hypot(x - (p.x + t * dx), y - (p.y + t * dy));
}

/** The shape's bounds in view pixels, to skip what can't be inside. */
export function regionBounds(shape: RegionShape, path: Point2[]): { left: number; right: number; top: number; bottom: number } {
  if (shape === "circle") {
    const [a, b] = [path[0]!, path.at(-1)!];
    const r = Math.hypot(b.x - a.x, b.y - a.y);
    return { left: a.x - r, right: a.x + r, top: a.y - r, bottom: a.y + r };
  }
  const pad = shape === "paint" ? PAINT_RADIUS : 0;
  const xs = path.map((p) => p.x);
  const ys = path.map((p) => p.y);
  return { left: Math.min(...xs) - pad, right: Math.max(...xs) + pad, top: Math.min(...ys) - pad, bottom: Math.max(...ys) + pad };
}

/**
 * Whether a region takes a segment on screen, tested every few pixels: `any` of it inside, or `all` of it (Window).
 * Only the part within the view (`width` × `height`) is sampled, so a line running far off-screen costs no more
 * than one across it; with `window`, a part outside the view is outside the region.
 */
export function segmentInRegion(p: Point2, q: Point2, width: number, height: number, contains: (x: number, y: number) => boolean, window = false): { any: boolean; all: boolean } {
  // Liang–Barsky: the part of p→q within the view, as t0..t1.
  const dx = q.x - p.x;
  const dy = q.y - p.y;
  let t0 = 0;
  let t1 = 1;
  for (const [d, n] of [[-dx, p.x], [dx, width - p.x], [-dy, p.y], [dy, height - p.y]] as const) {
    if (d === 0) {
      if (n < 0) return { any: false, all: false };
    } else {
      const t = n / d;
      if (d < 0) t0 = Math.max(t0, t);
      else t1 = Math.min(t1, t);
    }
  }
  if (t0 > t1) return { any: false, all: false };
  let all = t0 === 0 && t1 === 1;
  if (window && !all) return { any: false, all: false };
  let any = false;
  const length = Math.hypot(dx, dy) * (t1 - t0);
  const pieces = Math.max(1, Math.ceil(length / 3));
  for (let j = 0; j <= pieces; j++) {
    const t = t0 + ((t1 - t0) * j) / pieces;
    if (contains(p.x + dx * t, p.y + dy * t)) {
      any = true;
      if (!window) return { any, all };
    } else {
      all = false;
      if (window) return { any, all };
    }
  }
  return { any, all };
}

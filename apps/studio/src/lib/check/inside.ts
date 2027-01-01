// How far one thing goes into another. That two surfaces cross says little: a leg let into a seat, a screw and a mug pushed into a
// desk all do. How deep it goes, and how much of it, tells them apart. By triangles alone, in the parts' own units.
import { Box3, DoubleSide, Ray, Vector3 } from "three";
import { holds, type Solid } from "../partsCheck.ts";

type Vec3 = [number, number, number];

export interface Inside {
  /** How far under the other's surface it reaches at most, and where. */
  depth: number;
  at: Vec3;
  /** How much of its own surface is in there, of what was looked at. */
  share: number;
  /** Whether it goes in at one side and comes out at another. */
  through: boolean;
}

/** Points looked at on a part, at most. */
const POINTS = 3000;

/** Points spread over a part's triangles: its corners, and more along what is long for the part. */
function pointsOn(solid: Solid): Float32Array {
  const from = solid.geometry.getAttribute("position").array;
  const triangles = from.length / 9, fine = solid.box.getSize(new Vector3()).length() / 24;
  const steps = new Uint8Array(triangles);
  let count = 0;
  for (let t = 0; t < triangles; t++) {
    let long = 0;
    for (let e = 0; e < 3; e++) {
      const p = 9 * t + 3 * e, q = 9 * t + 3 * ((e + 1) % 3);
      long = Math.max(long, Math.hypot(from[p]! - from[q]!, from[p + 1]! - from[q + 1]!, from[p + 2]! - from[q + 2]!));
    }
    const n = (steps[t] = Math.max(1, Math.min(24, Math.ceil(long / fine))));
    count += ((n + 1) * (n + 2)) / 2;
  }
  const every = Math.max(1, count / POINTS), out: number[] = [];
  let k = 0, next = 0;
  for (let t = 0; t < triangles; t++) {
    const n = steps[t]!, a = 9 * t;
    for (let u = 0; u <= n; u++)
      for (let v = 0; u + v <= n; v++) {
        if (k++ < next) continue;
        next += every;
        for (let c = 0; c < 3; c++) out.push(from[a + c]! + ((from[a + 3 + c]! - from[a + c]!) * u) / n + ((from[a + 6 + c]! - from[a + c]!) * v) / n);
      }
  }
  return Float32Array.from(out);
}

const points = new WeakMap<Solid, Float32Array>();

/** How far `a` goes into `b`, whose triangles are those of its closed pieces; null when it doesn't, or by less than `tolerance`. */
export function insideOf(a: Solid, b: Solid, tolerance: number): Inside | null {
  const overlap = a.box.clone().intersect(b.box);
  const size = overlap.getSize(new Vector3());
  if (overlap.isEmpty() || Math.min(size.x, size.y, size.z) < tolerance) return null;
  let own = points.get(a);
  if (!own) points.set(a, (own = pointsOn(a)));
  const p = new Vector3(), found = { point: new Vector3(), distance: 0, faceIndex: 0 };
  let depth = 0, inside = 0;
  const at = new Vector3();
  for (let k = 0; k < own.length; k += 3) {
    p.fromArray(own, k).add(a.origin);
    if (!overlap.containsPoint(p) || !holds(b, p, tolerance)) continue;
    inside++;
    b.tree.closestPointToPoint(p.clone().sub(b.origin), found);
    if (found.distance > depth) (depth = found.distance), at.copy(p);
  }
  return depth > tolerance ? { depth, at: at.toArray(), share: (3 * inside) / own.length, through: goesThrough(a, b) } : null;
}

/** Whether edges of `a` cross faces of `b` that look opposite ways: it is through it, where one that only goes in crosses one side. */
function goesThrough(a: Solid, b: Solid): boolean {
  const from = a.geometry.getAttribute("position").array, corners = from.length / 3;
  const near = b.box.clone().translate(b.origin.clone().negate()), shift = a.origin.clone().sub(b.origin);
  const p = new Vector3(), q = new Vector3(), ray = new Ray(), hits: Vector3[] = [];
  const every = Math.max(1, Math.floor(corners / 60_000));
  for (let k = 0; k < corners; k += every) {
    p.fromArray(from, 3 * k).add(shift);
    q.fromArray(from, 3 * (k % 3 === 2 ? k - 2 : k + 1)).add(shift);
    const long = p.distanceTo(q);
    if (!long) continue;
    ray.set(p, q.sub(p).divideScalar(long));
    if (!near.containsPoint(p) && !ray.intersectsBox(near)) continue;
    const hit = b.tree.raycastFirst(ray, DoubleSide);
    if (!hit?.face || hit.distance > long || Math.abs(hit.face.normal.dot(ray.direction)) < 0.3) continue;
    if (hits.some((n) => n.dot(hit.face!.normal) < -0.7)) return true;
    if (!hits.some((n) => n.dot(hit.face!.normal) > 0.9)) hits.push(hit.face.normal.clone());
  }
  return false;
}

/**
 * Whether something fills an opening or closes it off: a window in a wall, the door a knob's open back stands against. Looking in through
 * it, or out, the first thing near is another surface's front; into a hollow thing it is the back of its far side.
 */
export function filled(rim: { at: Vec3; out: Vec3; area: number; edges: number[] }, all: readonly Solid[]): boolean {
  const middle = new Vector3(...rim.at), out = new Vector3(...rim.out), reach = 0.3 * Math.sqrt(rim.area), ray = new Ray();
  const box = new Box3().setFromArray(rim.edges).expandByScalar(reach);
  const near = all.filter((s) => s.box.intersectsBox(box));
  const count = rim.edges.length / 6, looked = Math.min(count, 12);
  let closed = 0;
  const front = (from: Vector3, way: Vector3): boolean => {
    let nearest = reach, seen = false;
    for (const s of near) {
      ray.set(from, way);
      if (!s.box.containsPoint(from) && !ray.intersectsBox(s.box)) continue;
      ray.origin.sub(s.origin);
      const hit = s.tree.raycastFirst(ray, DoubleSide);
      if (hit?.face && hit.distance < nearest) (nearest = hit.distance), (seen = hit.face.normal.dot(way) < 0);
    }
    return seen;
  };
  const p = new Vector3(), inward = out.clone().negate(), hair = 0.01 * reach;
  for (let k = 0; k < looked; k++) {
    // Halfway between the middle and its edge.
    p.fromArray(rim.edges, 6 * Math.floor((k * count) / looked)).lerp(middle, 0.5);
    if (front(p.clone().addScaledVector(out, reach / 2), inward) || front(p.clone().addScaledVector(inward, hair), out)) closed++;
  }
  return closed > 0.6 * looked;
}

/** Whether something of `all` stands within `reach` of a point along a way: what lies there isn't seen. */
export function covered(at: Vector3, way: Vector3, reach: number, all: readonly Solid[], but?: Solid): boolean {
  const ray = new Ray();
  return all.some((s) => {
    if (s === but || !ray.set(at, way).intersectsBox(s.box)) return false;
    ray.origin.sub(s.origin);
    const hit = s.tree.raycastFirst(ray, DoubleSide);
    return !!hit && hit.distance <= reach;
  });
}

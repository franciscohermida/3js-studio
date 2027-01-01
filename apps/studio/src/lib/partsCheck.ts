// Parts of a model held against each other: faces of two parts lying in one plane, one over the other (both are drawn at
// the same depth, so they flicker wherever another part's material doesn't bury them), and parts that touch nothing. `mesh_check` asks it with `parts` (agentTools.ts); this file
// knows only triangles, so it runs in Node as well.
import { Box3, BufferAttribute, BufferGeometry, DoubleSide, Matrix4, Ray, Vector3 } from "three";
import { ExtendedTriangle, MeshBVH } from "three-mesh-bvh";

type Vec3 = [number, number, number];

export interface Part {
  name: string;
  /** Its triangles in the world, nine numbers each, front faces counter-clockwise. */
  triangles: Float64Array;
}

/** A plane two parts share: which way both faces look, a point where they overlap, over what area, and how far apart they are there at most. */
export interface SharedPlane {
  facing: Vec3;
  at: Vec3;
  area: number;
  apart: number;
}

export interface PartsFound {
  /** Two parts with faces in one plane, their planes by area, largest first; the pairs in the same order. */
  samePlane: { between: [number, number]; planes: SharedPlane[]; area: number }[];
  /** Parts joined to each other and to nothing else, and the nearest other part. The largest group is the model, and isn't here. */
  floating: { parts: number[]; nearest: { from: number; to: number; gap: number; at: [Vec3, Vec3] } }[];
  /** Parts that touch nothing of what holds them, and lie inside its material. */
  held: { part: number; in: number }[];
  /** Pairs sharing a plane only inside other parts' material, left out of `samePlane`, and those parts. */
  buried: { pairs: number; in: number[] };
}

/** Two faces look the same way within this (the cosine of 1.8 degrees): small facets are never quite even. */
const SAME_WAY = 0.9995;
/** Leaving the tolerance somewhere over their overlap, two faces cross; under this (0.25 degrees) so slowly that they still flicker where they are within it. */
const SLOWLY = 0.99999;
/** A side of a triangle is cut in this many to look for a part of it nothing buries. */
const STEPS = 8;
/** A tree this small is a single leaf, from which three-mesh-bvh (0.10.1) measures wrongly to another tree (gkjohnson/three-mesh-bvh#1055): read whole instead. */
const LEAF = 10;

export interface Solid {
  /** Its points from `origin`, its own middle: they are kept as 32-bit floats, coarser than the tolerance a kilometre away. */
  geometry: BufferGeometry;
  tree: MeshBVH;
  origin: Vector3;
  /** In the world. */
  box: Box3;
  triangles: number;
  /** Whether every edge is run as often one way as the other: only then has it an inside. Found when first asked. */
  closed?: boolean;
}

export function solidOf(part: Part): Solid {
  const from = part.triangles, points = new Float32Array(from.length);
  const box = new Box3(), point = new Vector3();
  for (let k = 0; k < from.length; k += 3) box.expandByPoint(point.fromArray(from, k));
  const origin = box.getCenter(new Vector3());
  for (let k = 0; k < from.length; k += 3) {
    points[k] = from[k]! - origin.x;
    points[k + 1] = from[k + 1]! - origin.y;
    points[k + 2] = from[k + 2]! - origin.z;
  }
  const geometry = new BufferGeometry().setAttribute("position", new BufferAttribute(points, 3));
  const tree = new MeshBVH(geometry), triangles = points.length / 9;
  if (triangles > LEAF) geometry.boundsTree = tree;
  return { geometry, tree, origin, box, triangles };
}

/** The closest two parts come, if nearer than `limit`. */
function closest(a: Solid, b: Solid, limit: number): { gap: number; at: [Vector3, Vector3] } | null {
  // The larger leads, so a single leaf never measures to a tree.
  const [lead, other] = a.triangles >= b.triangles ? [a, b] : [b, a];
  const p = { point: new Vector3(), distance: 0, faceIndex: 0 }, q = { point: new Vector3(), distance: 0, faceIndex: 0 };
  const hit = lead.tree.closestPointToGeometry(other.geometry, new Matrix4().setPosition(other.origin.clone().sub(lead.origin)), p, q, 0, limit);
  if (!hit || hit.distance >= limit) return null;
  p.point.add(lead.origin);
  q.point.add(other.origin);
  return { gap: hit.distance, at: lead === a ? [p.point, q.point] : [q.point, p.point] };
}

const boxGap = (a: Box3, b: Box3) =>
  Math.hypot(Math.max(0, a.min.x - b.max.x, b.min.x - a.max.x), Math.max(0, a.min.y - b.max.y, b.min.y - a.max.y), Math.max(0, a.min.z - b.max.z, b.min.z - a.max.z));

/** What is left of a flat outline on one side of a plane: where `n · p` is at least `d`. */
function cut(outline: Vector3[], n: Vector3, d: number): Vector3[] {
  const out: Vector3[] = [];
  for (let k = 0; k < outline.length; k++) {
    const p = outline[k]!, q = outline[(k + 1) % outline.length]!;
    const x = n.dot(p) - d, y = n.dot(q) - d;
    if (x >= 0) out.push(p);
    if (x * y < 0) out.push(new Vector3().lerpVectors(p, q, x / (x - y)));
  }
  return out;
}

/** One triangle's overlap with another in one plane. */
interface Piece {
  normal: Vector3;
  middle: Vector3;
  area: number;
  apart: number;
  box: Box3;
}

/** The planes some pieces lie in, largest first. Patches of a plane that don't meet are judged each by itself: one thinner than the tolerance is two parts meeting at an edge. */
function planesOf(pieces: Piece[], tolerance: number): SharedPlane[] {
  type Patch = Piece & { most: number };
  // Found again by the way they look, in cells wider than SAME_WAY lets them differ: a round surface on its double has a plane for every facet.
  const cells = new Map<number, { normal: Vector3; on: Vector3; patches: Patch[] }[]>();
  const cell = (v: number) => Math.round(v * 20) + 21;
  for (const piece of pieces) {
    const { normal, middle } = piece, [x, y, z] = [cell(normal.x), cell(normal.y), cell(normal.z)];
    let plane;
    for (let k = 0; k < 27 && !plane; k++)
      plane = cells.get(((x + (k % 3) - 1) * 43 + y + (Math.floor(k / 3) % 3) - 1) * 43 + z + Math.floor(k / 9) - 1)?.find((s) => s.normal.dot(normal) > SAME_WAY && Math.abs(s.normal.dot(middle) - s.normal.dot(s.on)) <= 2 * tolerance);
    if (!plane) {
      plane = { normal, on: middle, patches: [] };
      const key = (x * 43 + y) * 43 + z;
      cells.set(key, [...(cells.get(key) ?? []), plane]);
    }
    const reach = piece.box.clone().expandByScalar(tolerance);
    const patch: Patch = { ...piece, box: piece.box.clone(), most: piece.area };
    plane.patches = plane.patches.filter((p) => {
      if (!p.box.intersectsBox(reach)) return true;
      patch.area += p.area;
      patch.apart = Math.max(patch.apart, p.apart);
      patch.box.union(p.box);
      // The place given is in the largest piece: the middle of them all can lie beside an L.
      if (p.most > patch.most) (patch.most = p.most), (patch.middle = p.middle);
      return false;
    });
    plane.patches.push(patch);
  }
  return [...cells.values()].flat().flatMap(({ normal, patches }) => {
    const wide = patches.filter((p) => p.area > tolerance * p.box.min.distanceTo(p.box.max)).sort((p, q) => q.area - p.area);
    return wide.length ? [{ facing: normal.toArray(), at: wide[0]!.middle.toArray(), area: wide.reduce((sum, p) => sum + p.area, 0), apart: Math.max(...wide.map((p) => p.apart)) }] : [];
  }).sort((p, q) => q.area - p.area);
}

/**
 * Two parts near each other, by every pair of their triangles whose boxes come within the tolerance: whether they touch (not
 * looked for when `joined` already), and the planes they share, each pair of triangles looking the same way cut to where one
 * lies over the other. `buriedIn` says which part's material a point is in, or -1; `hidden` are the parts burying what is left out.
 */
function meeting(a: Solid, b: Solid, tolerance: number, joined: boolean, buriedIn: (p: Vector3) => number): { touching: boolean; planes: SharedPlane[]; hidden: Set<number> } {
  const [few, many] = a.triangles <= b.triangles ? [a, b] : [b, a];
  // From the larger's middle, the smaller's triangles taken there.
  const move = few.origin.clone().sub(many.origin);
  const near = few.box.clone().expandByScalar(tolerance).intersect(many.box.clone().expandByScalar(tolerance)).translate(few.origin.clone().negate());
  let touching = joined;
  const ours: Vector3[][] = [], whole = new ExtendedTriangle();
  few.tree.shapecast({
    intersectsBounds: (box) => box.intersectsBox(near),
    intersectsTriangle: (t) => {
      ours.push([t.a.clone().add(move), t.b.clone().add(move), t.c.clone().add(move)]);
      return false;
    },
  });
  const seen: Piece[] = [], unseen: Piece[] = [], hidden = new Set<number>();
  const box = new Box3(), normal = new Vector3(), other = new Vector3(), e1 = new Vector3(), e2 = new Vector3(), side = new Vector3(), from = new Vector3();
  /** Which part buries all of an outline, looked at from just in front all over it, or -1: what covers only some of it hides nothing. */
  const burying = (outline: Vector3[]) => {
    let by = -1;
    for (let k = 1; k < outline.length - 1; k++) {
      from.copy(outline[0]!).add(outline[k]!).add(outline[k + 1]!).divideScalar(3);
      e1.subVectors(outline[k]!, outline[0]!);
      e2.subVectors(outline[k + 1]!, outline[0]!);
      for (let u = 0; u <= STEPS; u++)
        for (let v = 0; u + v <= STEPS; v++) {
          side.copy(outline[0]!).addScaledVector(e1, u / STEPS).addScaledVector(e2, v / STEPS);
          // A little in from the outline, where another part's edge may run.
          by = buriedIn(side.lerp(from, 0.02).addScaledVector(normal, 2 * tolerance).add(many.origin));
          if (by < 0) return -1;
        }
    }
    return by;
  };
  for (const mine of ours) {
    normal.crossVectors(e1.subVectors(mine[1]!, mine[0]!), e2.subVectors(mine[2]!, mine[0]!));
    // An empty triangle has no plane, and can still touch.
    const flat = normal.lengthSq() > 0;
    normal.normalize();
    whole.set(mine[0]!, mine[1]!, mine[2]!);
    whole.needsUpdate = true;
    const at = normal.dot(mine[0]!);
    box.setFromPoints(mine).expandByScalar(tolerance);
    many.tree.shapecast({
      intersectsBounds: (b) => b.intersectsBox(box),
      intersectsTriangle: (t) => {
        touching ||= t.distanceToTriangle(whole) < tolerance;
        if (!flat) return false;
        other.crossVectors(e1.subVectors(t.b, t.a), e2.subVectors(t.c, t.a));
        const twice = other.length();
        if (twice === 0 || other.dot(normal) < SAME_WAY * twice) return false;
        let left: Vector3[] = [t.a.clone(), t.b.clone(), t.c.clone()];
        for (let k = 0; k < 3 && left.length > 2; k++) {
          const p = mine[k]!;
          side.crossVectors(normal, e1.subVectors(mine[(k + 1) % 3]!, p)).normalize();
          left = cut(left, side, side.dot(p));
        }
        if (left.some((p) => Math.abs(normal.dot(p) - at) > tolerance)) {
          if (other.dot(normal) < SLOWLY * twice) return false;
          left = cut(cut(left, normal, at - tolerance), side.copy(normal).negate(), -at - tolerance);
        }
        if (left.length < 3) return false;
        other.set(0, 0, 0);
        for (let k = 1; k < left.length - 1; k++) other.add(e1.subVectors(left[k]!, left[0]!).cross(e2.subVectors(left[k + 1]!, left[0]!)));
        const area = other.length() / 2;
        if (area === 0) return false;
        const middle = new Vector3();
        for (const p of left) middle.addScaledVector(p, 1 / left.length);
        const by = burying(left);
        if (by >= 0) hidden.add(by);
        (by < 0 ? seen : unseen).push({ normal: normal.clone(), middle: middle.add(many.origin), area, apart: Math.max(...left.map((p) => Math.abs(normal.dot(p) - at))), box: new Box3().setFromPoints(left) });
        return false;
      },
    });
  }
  const planes = planesOf(seen, tolerance);
  if (planes.length || !planesOf(unseen, tolerance).length) hidden.clear();
  return { touching, planes, hidden };
}

/** Three ways no model's faces are likely to run along: a ray through an edge counts it twice. */
const WAYS = [new Vector3(0.5773, 0.3134, 0.754), new Vector3(-0.7131, 0.6217, 0.3241), new Vector3(0.1931, -0.8317, -0.5206)].map((v) => v.normalize());
/** Whether a part's surface shuts: its corners welded, each edge run as often one way as the other. */
function shuts(solid: Solid, weld: number): boolean {
  const points = solid.geometry.getAttribute("position").array, ids = new Map<string, number>(), edges = new Map<number, number>();
  const corners = new Int32Array(points.length / 3).map((_, k) => {
    const key = `${Math.round(points[3 * k]! / weld)} ${Math.round(points[3 * k + 1]! / weld)} ${Math.round(points[3 * k + 2]! / weld)}`;
    return ids.get(key) ?? (ids.set(key, ids.size), ids.size - 1);
  });
  for (let k = 0; k < corners.length; k++) {
    const i = corners[k]!, j = corners[k % 3 === 2 ? k - 2 : k + 1]!;
    if (i !== j) edges.set(Math.min(i, j) * corners.length + Math.max(i, j), (edges.get(Math.min(i, j) * corners.length + Math.max(i, j)) ?? 0) + Math.sign(j - i));
  }
  return [...edges.values()].every((ways) => ways === 0);
}

/**
 * Whether a point lies in a part's material: every ray out of it leaves more of its pieces than it enters. So a part is no
 * material to what stands in its hollow, nor a room, whose faces look in, to what stands in it; an open one has none.
 */
export function holds(solid: Solid, p: Vector3, tolerance: number): boolean {
  if (!solid.box.containsPoint(p) || solid.closed === false) return false;
  const from = p.clone().sub(solid.origin);
  if (!WAYS.every((way) => solid.tree.raycast(new Ray(from, way), DoubleSide).reduce((ways, hit) => ways + Math.sign(hit.face!.normal.dot(way)), 0) > 0)) return false;
  return (solid.closed ??= shuts(solid, tolerance / 10));
}

/**
 * What is wrong between parts, places and lengths in the parts' own units. Two that come within `tolerance` touch, and two faces within it share a plane.
 * `solids` are the parts read already, and `at` hears the share done.
 */
export function checkParts(parts: readonly Part[], tolerance: number, solids: readonly Solid[] = parts.map(solidOf), at: (done: number) => void = () => {}): PartsFound {

  const group = parts.map((_, k) => k);
  const groupOf = (k: number): number => (group[k] === k ? k : (group[k] = groupOf(group[k]!)));
  // Points come in runs from one place: what held the last one most likely holds the next.
  let last = -1;
  const buriedIn = (p: Vector3) => (last >= 0 && holds(solids[last]!, p, tolerance) ? last : (last = solids.findIndex((s) => holds(s, p, tolerance))));
  const held: PartsFound["held"] = [], buried = { pairs: 0, in: new Set<number>() };
  const samePlane: PartsFound["samePlane"] = [];
  for (let a = 0; a < solids.length; a++, at((0.8 * a) / solids.length))
    for (let b = a + 1; b < solids.length; b++) {
      if (boxGap(solids[a]!.box, solids[b]!.box) >= tolerance) continue;
      const { touching, planes, hidden } = meeting(solids[a]!, solids[b]!, tolerance, groupOf(a) === groupOf(b), buriedIn);
      if (planes.length) samePlane.push({ between: [a, b], planes, area: planes.reduce((sum, p) => sum + p.area, 0) });
      if (hidden.size) buried.pairs++;
      for (const k of hidden) buried.in.add(k);
      if (touching) group[groupOf(b)] = groupOf(a);
    }
  // One buried in another's material (a screw's shank, a core) is held, though no surface meets: any of its pieces, looked at in some sixty places.
  for (let a = 0; a < solids.length; a++) {
    const { triangles } = parts[a]!, step = 3 * Math.ceil(triangles.length / 180), point = new Vector3();
    for (let b = 0; b < solids.length; b++) {
      if (groupOf(a) === groupOf(b) || !solids[a]!.box.intersectsBox(solids[b]!.box)) continue;
      for (let k = 0; k < triangles.length; k += step)
        if (holds(solids[b]!, point.fromArray(triangles, k), tolerance)) {
          group[groupOf(a)] = groupOf(b);
          held.push({ part: a, in: b });
          break;
        }
    }
  }
  const together = new Map<number, number[]>();
  parts.forEach((_, k) => together.set(groupOf(k), [...(together.get(groupOf(k)) ?? []), k]));
  const groups = [...together.values()];
  const sizeOf = (members: number[]) => members.reduce((box, k) => box.union(solids[k]!.box), new Box3()).getSize(new Vector3()).length();
  groups.sort((p, q) => q.length - p.length || sizeOf(q) - sizeOf(p));
  const floating = groups.slice(1).map((members, done) => {
    at(0.8 + (0.2 * done) / groups.length);
    const own = new Set(members);
    let pairs: { from: number; to: number; atLeast: number }[] = [];
    let first: (typeof pairs)[number] | undefined;
    for (const from of members)
      for (let to = 0; to < solids.length; to++) {
        if (own.has(to)) continue;
        const pair = { from, to, atLeast: boxGap(solids[from]!.box, solids[to]!.box) };
        pairs.push(pair);
        if (!first || pair.atLeast < first.atLeast) first = pair;
      }
    let nearest: PartsFound["floating"][number]["nearest"] | undefined;
    const hold = ({ from, to }: { from: number; to: number }) => {
      const found = closest(solids[from]!, solids[to]!, nearest?.gap ?? Infinity);
      if (found) nearest = { from, to, gap: found.gap, at: [found.at[0].toArray(), found.at[1].toArray()] };
    };
    // The nearest box says how near a surface comes at most: only the few boxes nearer than that are put in order.
    if (first) hold(first);
    if (nearest) pairs = pairs.filter((p) => p !== first && p.atLeast < nearest!.gap);
    for (const pair of pairs.sort((p, q) => p.atLeast - q.atLeast)) {
      if (nearest && pair.atLeast >= nearest.gap) break;
      hold(pair);
    }
    return { parts: members, nearest: nearest! };
  });
  samePlane.sort((p, q) => q.area - p.area);
  return { samePlane, floating, held, buried: { pairs: buried.pairs, in: [...buried.in] } };
}

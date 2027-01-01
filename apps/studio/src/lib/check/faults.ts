// What is wrong with one mesh's surface that a person would mend, told from what is meant to be open: a plane, a leaf and a
// cloth are sheets, a tube has two ends. In metres, by triangles alone, so it runs in a worker (check.worker.ts) and in Node.
//
// Every open edge runs as its own face runs it, so an open rim, taken whole, has a direction: the way a flat patch over it would
// face if it went on from those edges. Around a sheet that is the way the sheet faces. Around a hole in a surface it is the
// opposite. Around the end of a tube, or the mouth of a cup, the faces stand across it. That tells the three apart
// without knowing what the thing is.
import { type Surface, surfaceFacts } from "./surface.ts";

type Vec3 = [number, number, number];

export interface Rim {
  /** Its middle, the way out of it, and how much a flat patch over it would cover. */
  at: Vec3;
  out: Vec3;
  area: number;
  /** Its edges, six numbers each: at most `EDGES` of them. */
  edges: number[];
  /** How far its edges leave a flat patch at most, for its size: a cloth's rim waves. */
  bent: number;
  /** The box of the piece it is in, where that faces in: a room, whose openings are doors and windows. */
  room: [Vec3, Vec3] | null;
}

/** Faces to show: where the first is, their triangles (nine numbers each, at most `FACES`), how many there are and their area. */
export interface Faces {
  at: Vec3;
  triangles: number[];
  count: number;
  area: number;
}

export interface SurfaceFaults {
  triangles: number;
  area: number;
  /** Holes in a surface that is closed but for them, largest first. */
  holes: Rim[];
  /** The one mouth of a surface that is closed but for it. */
  mouths: Rim[];
  /** Edges left apart by less than can be seen into: how many, and where. */
  seams: { count: number; at: Vec3; edges: number[] } | null;
  /** Faces wound against the rest of their piece. */
  turned: Faces | null;
  /** Faces wound against the way they are shaded. */
  against: Faces | null;
  /** Closed pieces that face in, and aren't the inner wall of another; with their boxes, since a room does so rightly. */
  inward: (Faces & { box: [Vec3, Vec3] })[];
  /** Faces folded back flat over the one beside them. */
  folded: Faces | null;
  /** Faces with no area. */
  empty: { count: number; at: Vec3 } | null;
  /** The triangles of its closed pieces that face out: what a thing can be inside of. */
  solid: Float64Array;
  /** Parts joined by no edge. */
  pieces: number;
  /** What was taken for meant: pieces that are sheets, and open tubes. */
  sheets: number;
  tubes: number;
}

const EDGES = 400;
const FACES = 300;
/** A rim runs along its faces within 60 degrees: past that they stand across it. */
const ALONG = 0.5;
/** An opening narrower than this for its length (about 1 in 2500), or than a hundredth of a millimetre, is a seam. */
const NARROW = 1e-4;
const HAIR = 1e-5;
/** Two faces back to back within a tenth of a degree: a thin panel's bevel comes within one or two. */
const FOLDED = -0.999998;
/** Faces wound against their own shading over less than this share of a surface are where a smooth normal leans over a thin face. */
const AGAINST = 0.02;

export function surfaceFaults(surface: Surface): SurfaceFaults {
  const { at, corners, triangles, normals, mirrored } = surface;
  const out: SurfaceFaults = { triangles, area: 0, holes: [], mouths: [], seams: null, turned: null, against: null, inward: [], folded: null, empty: null, solid: new Float64Array(0), pieces: 0, sheets: 0, tubes: 0 };
  surfaceFacts(surface, ({ weld, firstOf, lo, hi, forward, backward, face0, face1, faceNormals, counted, root }) => {
    const corner = (k: number): Vec3 => [at[3 * k]!, at[3 * k + 1]!, at[3 * k + 2]!];
    const point = (v: number) => corner(firstOf[v]!);
    const cornersOf = (f: number) => [corner(corners[3 * f]!), corner(corners[3 * f + 1]!), corner(corners[3 * f + 2]!)] as const;
    const areas = new Float64Array(triangles);
    const facesFound = (list: Iterable<number>): Faces | null => {
      const found: Faces = { at: [0, 0, 0], triangles: [], count: 0, area: 0 };
      let most = -1;
      for (const f of list) {
        const t = cornersOf(f);
        if (found.count++ < FACES) found.triangles.push(...t.flat());
        found.area += areas[f]!;
        if (areas[f]! > most) (most = areas[f]!), (found.at = middle(t));
      }
      return found.count ? found : null;
    };

    let empties = 0;
    for (let f = 0; f < triangles; f++) {
      const [a, b, c] = cornersOf(f);
      areas[f] = length(cross(sub(b, a), sub(c, a))) / 2;
      out.area += areas[f]!;
      if (areas[f]! < 1e-12 && !empties++) out.empty = { count: 0, at: a };
    }
    if (out.empty) out.empty.count = empties;

    // Which faces of a piece run against the others: each knows whether it runs as the piece's first face does.
    const up = new Int32Array(triangles).map((_, f) => f), odd = new Uint8Array(triangles);
    const first = (f: number): [number, number] => {
      let r = f, ways = 0;
      while (up[r] !== r) (ways ^= odd[r]!), (r = up[r]!);
      // The way there kept short, each link knowing its own turn to the first.
      for (let g = f, left = ways; up[g] !== g && up[g] !== r; ) {
        const next = up[g]!, turn = odd[g]!;
        up[g] = r;
        odd[g] = left;
        left ^= turn;
        g = next;
      }
      return [r, ways];
    };
    const join = (f: number, g: number, against: number) => {
      const [a, x] = first(f), [b, y] = first(g);
      if (a !== b) (up[a] = b), (odd[a] = x ^ y ^ against);
    };
    // Open edges, joined where they share a vertex: each group one rim.
    const rimUp = new Map<number, number>();
    const rimOf = (v: number): number => {
      let r = v;
      while (rimUp.get(r) !== r) r = rimUp.get(r)!;
      while (v !== r) [v] = [rimUp.get(v)!, rimUp.set(v, r)];
      return r;
    };
    const open: number[] = [], folds: number[] = [];
    for (let h = 0; h < lo.length; h++) {
      if (lo[h] === -1) continue;
      const [go, back] = [forward[h]!, backward[h]!], f = face0[h]!, g = face1[h]!;
      if (go + back === 1) {
        open.push(h);
        for (const v of [lo[h]!, hi[h]!]) if (!rimUp.has(v)) rimUp.set(v, v);
        rimUp.set(rimOf(lo[h]!), rimOf(hi[h]!));
      } else if (go + back === 2) {
        join(f, g, go === back ? 0 : 1);
        if (go === back && dot(normalOf(faceNormals, f), normalOf(faceNormals, g)) < FOLDED) folds.push(h);
      }
    }

    interface Piece {
      faces: number[];
      area: number;
      volume: number;
      box: [Vec3, Vec3];
      rims: { rim: Rim; along: number; length: number }[];
    }
    const pieces = new Map<number, Piece>();
    for (let f = 0; f < triangles; f++) {
      if (!counted[f]) continue;
      const r = root(f);
      let piece = pieces.get(r);
      if (!piece) pieces.set(r, (piece = { faces: [], area: 0, volume: 0, box: [[Infinity, Infinity, Infinity], [-Infinity, -Infinity, -Infinity]], rims: [] }));
      piece.faces.push(f);
      piece.area += areas[f]!;
      for (const p of cornersOf(f))
        for (let k = 0; k < 3; k++) {
          if (p[k]! < piece.box[0][k]!) piece.box[0][k] = p[k]!;
          if (p[k]! > piece.box[1][k]!) piece.box[1][k] = p[k]!;
        }
    }
    for (const piece of pieces.values()) {
      // From its own middle: far from the origin the terms are large and what is left of them is noise.
      const m = middle(piece.box);
      for (const f of piece.faces) {
        const [a, b, c] = cornersOf(f);
        piece.volume += dot(sub(a, m), cross(sub(b, m), sub(c, m))) / 6;
      }
      if (mirrored) piece.volume = -piece.volume;
    }

    const rims = new Map<number, number[]>();
    for (const h of open) {
      const r = rimOf(lo[h]!);
      (rims.get(r) ?? rims.set(r, []).get(r)!).push(h);
    }
    let seams = 0;
    const seamEdges: number[] = [];
    let seamAt: Vec3 | null = null;
    for (const edges of rims.values()) {
      const ends = edges.map((h) => (forward[h] ? [point(lo[h]!), point(hi[h]!)] : [point(hi[h]!), point(lo[h]!)]) as [Vec3, Vec3]);
      const m = middle(ends.map(([a]) => a));
      let patch: Vec3 = [0, 0, 0], long = 0;
      for (const [a, b] of ends) {
        patch = add(patch, cross(sub(a, m), sub(b, m)));
        long += length(sub(b, a));
      }
      const area = length(patch) / 2;
      const drawn = ends.slice(0, EDGES).flatMap(([a, b]) => [...a, ...b]);
      if (area < HAIR * long || area < NARROW * long * long) {
        // A rim that is no opening: a crack between edges that were meant to meet, or a fold of a sheet, which its other rims tell.
        seams += edges.length;
        seamAt ??= middle(ends[0]!);
        if (seamEdges.length < 6 * EDGES) seamEdges.push(...drawn);
        continue;
      }
      const facing = scale(patch, 1 / (2 * area));
      const bent = Math.max(...ends.map(([a]) => Math.abs(dot(sub(a, m), facing)))) / Math.sqrt(area);
      let along = 0;
      for (const [k, h] of edges.entries()) along += dot(normalOf(faceNormals, face0[h]!), facing) * length(sub(...ends[k]!));
      pieces.get(root(face0[edges[0]!]!))?.rims.push({ rim: { at: m, out: scale(facing, mirrored ? 1 : -1), area, edges: drawn, bent, room: null }, along: along / long, length: long });
    }

    out.pieces = pieces.size;
    const solid: number[] = [];
    const closed: { piece: Piece; f: number }[] = [];
    const turned: number[] = [];
    for (const [f, piece] of pieces) {
      const sheet = piece.rims.some((r) => r.along > ALONG) || (piece.rims.length > 0 && flat(piece));
      if (sheet) out.sheets++;
      else if (piece.rims.length) {
        const ends = piece.rims.filter((r) => r.along >= -ALONG);
        for (const r of piece.rims) if (r.along < -ALONG) out.holes.push(piece.volume < 0 ? { ...r.rim, room: piece.box } : r.rim);
        if (ends.length === 1) out.mouths.push(ends[0]!.rim);
        else if (ends.length) out.tubes++;
      } else closed.push({ piece, f });
      // The smaller part of a piece whose faces disagree is the part that is wrong.
      let against = 0;
      const ways = piece.faces.map((g) => first(g)[1]);
      piece.faces.forEach((g, k) => void (ways[k] && (against += areas[g]!)));
      if (against > 0 && against < piece.area) {
        const wrong = against > piece.area / 2 ? 0 : 1;
        for (const [k, g] of piece.faces.entries()) if (ways[k] === wrong) turned.push(g);
      }
    }
    if (seams) out.seams = { count: seams, at: seamAt!, edges: seamEdges };
    out.turned = facesFound(turned);
    out.holes.sort((a, b) => b.area - a.area);
    out.mouths.sort((a, b) => b.area - a.area);

    // A face winding against its piece is told already; and two sheets back to back, closed, fold all along their outline.
    const wrong = new Set(turned);
    const thin = new Set([...pieces].filter(([, p]) => !p.rims.length && flat(p)).map(([f]) => f));
    const folded = new Set(folds.map((h) => (areas[face0[h]!]! < areas[face1[h]!]! ? face0[h]! : face1[h]!)).filter((f) => !thin.has(root(f))));
    out.folded = facesFound(folded);
    for (const { piece } of closed) {
      if (flat(piece)) out.sheets++;
      else if (piece.volume > 0) for (const f of piece.faces) solid.push(f);
      else if (!closed.some((o) => o.piece !== piece && o.piece.volume > 0 && holdsBox(o.piece.box, piece.box))) out.inward.push({ ...facesFound(piece.faces)!, box: piece.box });
    }
    out.solid = new Float64Array(9 * solid.length);
    // Front faces counter-clockwise, as partsCheck.ts takes them.
    for (const [k, f] of solid.entries()) for (let c = 0; c < 3; c++) out.solid.set(corner(corners[3 * f + (mirrored ? 2 - c : c)]!), 9 * k + 3 * c);

    if (normals) {
      const against: number[] = [];
      for (let f = 0; f < triangles; f++) {
        if (!counted[f] || wrong.has(f) || folded.has(f)) continue;
        const [a, b, c] = [corners[3 * f]!, corners[3 * f + 1]!, corners[3 * f + 2]!];
        const shaded: Vec3 = [0, 1, 2].map((k) => normals[3 * a + k]! + normals[3 * b + k]! + normals[3 * c + k]!) as Vec3;
        if (dot(normalOf(faceNormals, f), shaded) * (mirrored ? -1 : 1) < 0) against.push(f);
      }
      const found = facesFound(against);
      if (found && found.area > AGAINST * out.area) out.against = found;
    }
  });
  return out;
}

/** Whether a piece holds next to nothing for its size: a sheet, or two back to back. */
const flat = (p: { area: number; volume: number }) => Math.abs(p.volume) < 1e-4 * p.area ** 1.5;
const holdsBox = (a: [Vec3, Vec3], b: [Vec3, Vec3]) => [0, 1, 2].every((k) => a[0][k]! <= b[0][k]! && a[1][k]! >= b[1][k]!);
const normalOf = (normals: Float32Array, f: number): Vec3 => [normals[3 * f]!, normals[3 * f + 1]!, normals[3 * f + 2]!];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const length = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const middle = (points: readonly Vec3[]): Vec3 => scale(points.reduce(add, [0, 0, 0]), 1 / points.length);

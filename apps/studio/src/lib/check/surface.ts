// What is broken in one surface, and what of it a person has to mend: known by triangles alone, so it runs in a worker, in Node and for an agent's
// `mesh_check` alike (agentTools.ts).
type Vec3 = [number, number, number];

/** A mesh's triangles where it stands. */
export interface Surface {
  /** Its corners, three numbers each. */
  at: Float64Array;
  /** Three to a triangle, into them. */
  corners: ArrayLike<number>;
  triangles: number;
  /** The way each corner is shaded, where the mesh says. */
  normals: Float64Array | null;
  /** Placed by a matrix that turns it inside out, its winding with it. */
  mirrored: boolean;
}

/** What a check reads the surface by, once its corners are welded: for a closer look at what `surfaceFacts` counts. */
interface Tables {
  /** Each corner's welded vertex, and the first corner of each. */
  weld: Int32Array;
  firstOf: Int32Array;
  /** Edges by slot, `lo` -1 where a slot is empty: the two vertices, how many faces run it each way, and the first two faces. */
  lo: Int32Array;
  hi: Int32Array;
  forward: Uint16Array;
  backward: Uint16Array;
  face0: Int32Array;
  face1: Int32Array;
  /** Unit normals by winding, and whether a face has an area and three vertices of its own. */
  faceNormals: Float32Array;
  counted: Uint8Array;
  /** The first face of the piece a face is in. */
  root: (face: number) => number;
}

/** What one mesh's check found: counts, up to six places of each, and the numbers of its shape. */
export interface SurfaceFacts {
  triangles: number;
  openEdges: number;
  nonManifoldEdges: number;
  flippedEdges: number;
  touchingEdges: number;
  degenerate: number;
  slivers: number;
  sliversOnBends: number;
  insideOut: number;
  /** No open, unbalanced or flipped edge. */
  closed: boolean;
  /** Closed with a negative volume: every face faces in. */
  facingIn: boolean;
  volume: number;
  pieces: number;
  /** V − E + F, a vertex counted once on each piece it is on, and an edge where two solids touch once on each. */
  euler: number;
  samples: Record<string, Vec3[]>;
}

/**
 * One pass over a mesh, in the world, on typed arrays: vertices welded by position, each edge counted by the direction
 * its faces run it, faces joined into pieces, and the signed volume. An edge two faces run the opposite ways is whole; one
 * face is a hole; two that run it the same way are faces wound against each other; two each way is two solids touching
 * along it (a Boolean's result where two parts meet at an edge: welding by position joins what the engine kept apart),
 * not a fault; any other count is non-manifold.
 */
export function surfaceFacts({ at, corners, triangles, normals, mirrored }: Surface, keep?: (tables: Tables) => void): SurfaceFacts {
  const n = at.length / 3;
  const samples: Record<string, Vec3[]> = { openEdges: [], nonManifoldEdges: [], flippedEdges: [], degenerate: [], sliversOnBends: [], insideOut: [] };
  const sample = (kind: string, x: number, y: number, z: number) => {
    const s = samples[kind]!;
    if (s.length < 6) s.push([x, y, z]);
  };

  // Welded by position (to 0.01 mm): a surface split for its normals or UVs counts as one. The rounded coordinates are
  // the keys of an open-addressed table, not strings.
  let size = 16;
  while (size < 2 * n) size <<= 1;
  const mask = size - 1;
  const slots = new Int32Array(size).fill(-1);
  const rounded = new Float64Array(3 * n);
  const firstOf = new Int32Array(n);
  const weld = new Int32Array(n);
  let welded = 0;
  for (let i = 0; i < n; i++) {
    const x = Math.round(at[3 * i]! * 1e5), y = Math.round(at[3 * i + 1]! * 1e5), z = Math.round(at[3 * i + 2]! * 1e5);
    let h = (Math.imul(x | 0, 73856093) ^ Math.imul(y | 0, 19349663) ^ Math.imul(z | 0, 83492791)) & mask;
    for (;;) {
      const w = slots[h]!;
      if (w === -1) {
        slots[h] = welded;
        rounded[3 * welded] = x;
        rounded[3 * welded + 1] = y;
        rounded[3 * welded + 2] = z;
        firstOf[welded] = i;
        weld[i] = welded++;
        break;
      }
      if (rounded[3 * w] === x && rounded[3 * w + 1] === y && rounded[3 * w + 2] === z) {
        weld[i] = w;
        break;
      }
      h = (h + 1) & mask;
    }
  }

  // Inside out: a triangle wound against its own normals (glTF's front is counter-clockwise). The views shade it by the
  // normals and draw it, so it passes for right; a path tracer sees its back and a single-sided material renders black
  // (a tree's bark: 93,048 of 93,110 triangles).

  // Edges by their two welded vertices, in another open-addressed table: how many faces run it each way, and the
  // first two faces.
  let edgeSize = 16;
  while (edgeSize < 4 * triangles) edgeSize <<= 1;
  const edgeMask = edgeSize - 1;
  const lo = new Int32Array(edgeSize).fill(-1), hi = new Int32Array(edgeSize);
  const forward = new Uint16Array(edgeSize), backward = new Uint16Array(edgeSize);
  const face0 = new Int32Array(edgeSize), face1 = new Int32Array(edgeSize);
  const edge = (i: number, j: number, f: number): number => {
    const a = i < j ? i : j, b = i < j ? j : i;
    let h = (Math.imul(a, 0x9e3779b1) ^ Math.imul(b, 0x85ebca77)) & edgeMask;
    while (lo[h] !== -1 && (lo[h] !== a || hi[h] !== b)) h = (h + 1) & edgeMask;
    if (lo[h] === -1) {
      lo[h] = a;
      hi[h] = b;
      face0[h] = f;
      face1[h] = -1;
    } else if (face1[h] === -1) face1[h] = f;
    if (i < j) forward[h] = forward[h]! + 1;
    else backward[h] = backward[h]! + 1;
    return h;
  };

  const faceNormals = new Float32Array(3 * triangles);
  // The edge along a sliver's long side, by its slot; -1 for none.
  const sliverEdge = new Int32Array(triangles).fill(-1);
  const counted = new Uint8Array(triangles);
  let volume = 0, totalArea = 0, insideOut = 0, degenerate = 0, faces = 0;
  // Faces whose shading points behind them, and whether it only leans there: a face on a sharp rim shaded round (a graph's
  // own normals) does, and isn't inside out while it is wound as a neighbour that is shaded right.
  const behind = new Map<number, boolean>();
  for (let f = 0; f < triangles; f++) {
    const ia = corners[3 * f]!, ib = corners[3 * f + 1]!, ic = corners[3 * f + 2]!;
    const ax = at[3 * ia]!, ay = at[3 * ia + 1]!, az = at[3 * ia + 2]!;
    const bx = at[3 * ib]!, by = at[3 * ib + 1]!, bz = at[3 * ib + 2]!;
    const cx = at[3 * ic]!, cy = at[3 * ic + 1]!, cz = at[3 * ic + 2]!;
    volume += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
    const ux = bx - ax, uy = by - ay, uz = bz - az, vx = cx - ax, vy = cy - ay, vz = cz - az;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const twice = Math.hypot(nx, ny, nz), area = twice / 2;
    totalArea += area;
    if (normals && area >= 1e-12) {
      const sx = normals[3 * ia]! + normals[3 * ib]! + normals[3 * ic]!, sy = normals[3 * ia + 1]! + normals[3 * ib + 1]! + normals[3 * ic + 1]!, sz = normals[3 * ia + 2]! + normals[3 * ib + 2]! + normals[3 * ic + 2]!;
      const along = nx * sx + ny * sy + nz * sz;
      if (along < 0 !== mirrored) behind.set(f, Math.abs(along) < 0.9 * twice * Math.hypot(sx, sy, sz));
    }
    if (area < 1e-12) {
      degenerate++;
      sample("degenerate", ax, ay, az);
      continue;
    }
    faceNormals[3 * f] = nx / twice;
    faceNormals[3 * f + 1] = ny / twice;
    faceNormals[3 * f + 2] = nz / twice;
    const va = weld[ia]!, vb = weld[ib]!, vc = weld[ic]!;
    if (va === vb || vb === vc || va === vc) continue;
    counted[f] = 1;
    faces++;
    const ab = edge(va, vb, f), bc = edge(vb, vc, f), ca = edge(vc, va, f);
    // A sliver: its height over its longest side under a fiftieth of that side (an angle under about 1°).
    const lab = Math.hypot(ux, uy, uz), lbc = Math.hypot(cx - bx, cy - by, cz - bz), lca = Math.hypot(vx, vy, vz);
    let longest = lab, slot = ab;
    if (lbc > longest) (longest = lbc), (slot = bc);
    if (lca > longest) (longest = lca), (slot = ca);
    if (twice / longest < longest / 50 && longest > 0.001) sliverEdge[f] = slot;
  }

  // Faces joined across whole edges (and across broken ones, which belong to one surface): not where two solids touch.
  const parent = new Int32Array(triangles);
  for (let f = 0; f < triangles; f++) parent[f] = f;
  const root = (f: number) => {
    while (parent[f] !== f) f = parent[f] = parent[parent[f]!]!;
    return f;
  };
  const middle = (h: number, kind: string) => {
    const a = 3 * firstOf[lo[h]!]!, b = 3 * firstOf[hi[h]!]!;
    sample(kind, (at[a]! + at[b]!) / 2, (at[a + 1]! + at[b + 1]!) / 2, (at[a + 2]! + at[b + 2]!) / 2);
  };
  const rims = new Set<number>();
  let openEdges = 0, nonManifoldEdges = 0, flippedEdges = 0, touchingEdges = 0, edges = 0;
  for (let h = 0; h < edgeSize; h++) {
    if (lo[h] === -1) continue;
    const ways = forward[h]! + backward[h]!;
    edges += ways / 2;
    if (ways === 1) {
      openEdges++;
      middle(h, "openEdges");
      continue;
    }
    if (forward[h] === backward[h] && ways > 2) {
      touchingEdges++;
      continue;
    }
    if (forward[h] !== backward[h]) {
      if (ways === 2) (flippedEdges++, middle(h, "flippedEdges"));
      else (nonManifoldEdges++, middle(h, "nonManifoldEdges"));
    }
    if (behind.size && ways === 2 && forward[h] === backward[h])
      for (const [f, other] of [[face0[h]!, face1[h]!], [face1[h]!, face0[h]!]] as const) if (behind.get(f) && !behind.has(other)) rims.add(f);
    const a = root(face0[h]!), b = root(face1[h]!);
    if (a !== b) parent[a] = b;
  }
  for (const f of behind.keys()) {
    if (rims.has(f)) continue;
    insideOut++;
    const a = 3 * corners[3 * f]!;
    sample("insideOut", at[a]!, at[a + 1]!, at[a + 2]!);
  }

  let slivers = 0, sliversOnBends = 0;
  const bend = Math.cos(Math.PI / 180);
  for (let f = 0; f < triangles; f++) {
    const h = sliverEdge[f]!;
    if (h < 0) continue;
    slivers++;
    const other = face0[h] === f ? face1[h]! : face0[h]!;
    if (other >= 0 && faceNormals[3 * f]! * faceNormals[3 * other]! + faceNormals[3 * f + 1]! * faceNormals[3 * other + 1]! + faceNormals[3 * f + 2]! * faceNormals[3 * other + 2]! < bend) {
      sliversOnBends++;
      middle(h, "sliversOnBends");
    }
  }

  // Pieces, and each vertex once on each piece it is on (two solids touching at a corner share it).
  let pieces = 0, vertices = 0;
  const pieceOf = new Int32Array(welded).fill(-1);
  const alsoOn = new Set<number>();
  for (let f = 0; f < triangles; f++) {
    if (!counted[f]) continue;
    const r = root(f);
    if (r === f) pieces++;
    for (let c = 0; c < 3; c++) {
      const v = weld[corners[3 * f + c]!]!;
      if (pieceOf[v] === -1) (pieceOf[v] = r, vertices++);
      else if (pieceOf[v] !== r && !alsoOn.has(v * triangles + r)) (alsoOn.add(v * triangles + r), vertices++);
    }
  }
  keep?.({ weld, firstOf, lo, hi, forward, backward, face0, face1, faceNormals, counted, root });
  const closed = openEdges === 0 && nonManifoldEdges === 0 && flippedEdges === 0;
  volume = (mirrored ? -volume : volume) / 6;
  return {
    triangles,
    openEdges,
    nonManifoldEdges,
    flippedEdges,
    touchingEdges,
    degenerate,
    slivers,
    sliversOnBends,
    insideOut,
    closed,
    // Below a millionth of what its area could hold, a volume is a flat surface's rounding, not a direction.
    facingIn: closed && faces > 0 && volume < -1e-6 * totalArea ** 1.5,
    volume,
    pieces,
    euler: vertices - edges + faces,
    samples,
  };
}

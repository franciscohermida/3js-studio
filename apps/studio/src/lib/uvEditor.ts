// The UV Editor: UV vertices on a page, to move by hand, or laid out again: by which way the polygons face, or by three's
// unwrapper (charts cut and unfolded, then packed; autoLayout). It edits an
// Unwrap UVW modifier, the one on the selected row or else the topmost, which holds its layout in the document; with none,
// an Editable Poly's own UVs. Either way it is undoable, saved and shared as any edit.
import { fromBytes } from "@3js-studio/poly";
import type { PolyMesh } from "@3js-studio/scene";
import * as THREE from "three";
import { unwrapUVs } from "three/addons/utils/unwrapUVs.js";
import { computed, ref, watch } from "vue";

import { actions, docVersion, model, sceneView, selected, selectedRow } from "./studio.ts";

export const uvEditorOpen = ref(false);
/** Picked UV vertices, by their index in the layout. */
export const pickedUvs = ref<Set<number>>(new Set());

interface Layout {
  coords: number[];
  faces: number[][];
}

export interface UvTarget {
  /** The layout as it stands, u and v one after another; null before there is one. */
  uv: Layout | null;
  /** "Unwrap UVW" or "Editable Poly": what is being edited. */
  label: string;
  /** The polygons it lays out, read only when asked: Flatten needs them, a drag doesn't. */
  mesh(): PolyMesh;
  write(uv: Layout, label: string, merge?: string): void;
}

/** What the editor works on, for the one selected object; null with nothing it can edit. */
export const uvTarget = computed<UvTarget | null>(() => {
  void docVersion.value;
  const id = selected.value.length === 1 ? selected.value[0]! : null;
  const objectId = id ? model.doc.nodes[id]?.object : null;
  const o = objectId ? model.doc.objects[objectId] : undefined;
  if (!id || !o) return null;
  // Rows are top first: row k is modifier count − 1 − k.
  const onRow = o.modifiers[o.modifiers.length - 1 - (selectedRow.value.get(id) ?? 0)];
  const isUnwrap = (m: string | undefined) => !!m && model.doc.modifiers[m]?.type === "unwrap";
  const modifier = isUnwrap(onRow) ? onRow : o.modifiers.findLast(isUnwrap);
  if (modifier) {
    const params = model.doc.modifiers[modifier]!.params as { coords?: [number, number][]; faces?: number[][] };
    return {
      label: "Unwrap UVW",
      uv: params.faces?.length ? { coords: (params.coords ?? []).flat(), faces: params.faces } : null,
      mesh: () => fromBytes(sceneView.stackOf(o.id)!.toBytes(o.modifiers.indexOf(modifier) - 1)),
      write(uv, label, merge) {
        const coords = Array.from({ length: uv.coords.length / 2 }, (_, k) => [uv.coords[2 * k]!, uv.coords[2 * k + 1]!]);
        model.transact(
          label,
          () => {
            model.set(`modifier:${modifier}/params/coords`, coords);
            // Only a new layout changes the faces, and then no longer goes by a file's triangles.
            if (uv.faces !== params.faces) {
              model.set(`modifier:${modifier}/params/faces`, uv.faces);
              model.set(`modifier:${modifier}/params/vertices`, null);
            }
          },
          merge ? { merge } : {},
        );
      },
    };
  }
  if (o.base.kind !== "poly") return null;
  const mesh = o.base.mesh;
  return {
    label: "Editable Poly",
    uv: mesh.uv ?? null,
    mesh: () => mesh,
    write: (uv, label, merge) => model.set(`object:${o.id}/base/mesh/uv`, uv as never, { label, merge }),
  };
});

const normalOf = (mesh: PolyMesh, polygon: number[]) => {
  const n = [0, 0, 0];
  const at = (v: number, k: number) => mesh.positions[3 * v + k]!;
  for (let i = 0; i < polygon.length; i++) {
    const [a, b] = [polygon[i]!, polygon[(i + 1) % polygon.length]!];
    n[0]! += (at(a, 1) - at(b, 1)) * (at(a, 2) + at(b, 2));
    n[1]! += (at(a, 2) - at(b, 2)) * (at(a, 0) + at(b, 0));
    n[2]! += (at(a, 0) - at(b, 0)) * (at(a, 1) + at(b, 1));
  }
  return n as [number, number, number];
};

/**
 * Lays the polygons out by which way they face, each of the six directions in its own square of the page, every polygon
 * keeping corners of its own: Max's Flatten Mapping, plainly. Sizes stay in proportion across the page.
 */
export function flattenByFacing(): void {
  const t = uvTarget.value;
  if (!t) return;
  const mesh = t.mesh();
  const coords: number[] = [];
  const faces: number[][] = [];
  const sides = mesh.polygons.map((polygon) => {
    const n = normalOf(mesh, polygon);
    const axis = Math.abs(n[0]) >= Math.abs(n[1]) && Math.abs(n[0]) >= Math.abs(n[2]) ? 0 : Math.abs(n[1]) >= Math.abs(n[2]) ? 1 : 2;
    return { axis, side: axis * 2 + (n[axis]! < 0 ? 1 : 0) };
  });
  let extent = 1e-6;
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < mesh.positions.length; i++) {
    const k = i % 3;
    min[k] = Math.min(min[k]!, mesh.positions[i]!);
    max[k] = Math.max(max[k]!, mesh.positions[i]!);
  }
  for (let k = 0; k < 3; k++) extent = Math.max(extent, max[k]! - min[k]!);
  const CELL = 1 / 3;
  const MARGIN = 0.01;
  mesh.polygons.forEach((polygon, p) => {
    const { axis, side } = sides[p]!;
    const [u, v] = axis === 0 ? [1, 2] : axis === 1 ? [0, 2] : [0, 1];
    const [cx, cy] = [side % 3, Math.floor(side / 3)];
    faces.push(
      polygon.map((vertex) => {
        coords.push(cx * CELL + MARGIN + ((mesh.positions[3 * vertex + u!]! - min[u!]!) / extent) * (CELL - 2 * MARGIN), cy * CELL + MARGIN + ((mesh.positions[3 * vertex + v!]! - min[v!]!) / extent) * (CELL - 2 * MARGIN));
        return coords.length / 2 - 1;
      }),
    );
  });
  t.write({ coords, faces }, "Flatten UVs");
  pickedUvs.value = new Set();
}

/**
 * A layout made by three's unwrapper (`unwrapUVs`, three 0.187): the mesh cut into charts by angle and packed in the
 * page, `normal` unfolding each chart by least squares (LSCM) for texturing, as Max's Flatten and Peel do, `lightmap`
 * keeping charts flatter and uniform in density, for baking. Polygons are triangulated in their own plane for it, and
 * the triangles' UVs read back onto the polygons' corners. Null when the charts don't fit the page.
 */
export function autoLayout(mesh: PolyMesh, mode: "normal" | "lightmap" = "normal"): { coords: number[]; faces: number[][] } | null {
  return autoLayoutSet([{ mesh }], { mode })?.[0] ?? null;
}

/** How a set is laid out: the unwrapper's mode, the atlas's size and gutter in pixels, and a shared density. */
export interface LayoutOptions {
  mode?: "normal" | "lightmap";
  /** The atlas's side in pixels: what the padding is counted in (1024). */
  resolution?: number;
  /** Pixels between charts at that size (4): a bake needs room to dilate into. */
  padding?: number;
  /** One density for every object, in pixels per scene unit; 0 fits the set to the atlas. */
  texelsPerUnit?: number;
}

/**
 * Several objects laid out into one atlas, as a lightmap wants them (Flatiron's job in Max): three's unwrapper reads
 * each mesh where it stands (`matrix`, its object space in the world), so every object takes the same density, and packs
 * all their charts in one page. One layout per object, in order; null when the charts don't fit.
 */
export function autoLayoutSet(items: { mesh: PolyMesh; matrix?: THREE.Matrix4 }[], options: LayoutOptions = {}): ({ coords: number[]; faces: number[][] } | null)[] | null {
  const group = new THREE.Group();
  const prepared = items.map(({ mesh, matrix }) => {
    const made = triangulated(mesh);
    if (matrix) {
      made.object.matrixAutoUpdate = false;
      made.object.matrix.copy(matrix);
    }
    group.add(made.object);
    return made;
  });
  const result = unwrapUVs(group, { attribute: "uv", mode: options.mode ?? "normal", resolution: options.resolution ?? 1024, padding: options.padding ?? 4, texelsPerUnit: options.texelsPerUnit ?? 0 });
  const layouts = result
    ? items.map(({ mesh }, k) => {
        const object = prepared[k]!.object;
        return readLayout(mesh, prepared[k]!.triangles, object.geometry, result.meshes.find((m: { mesh: THREE.Object3D }) => m.mesh === object)?.faceCharts);
      })
    : null;
  for (const p of prepared) {
    p.geometry.dispose();
    p.object.geometry.dispose();
  }
  return layouts;
}

/** A mesh's polygons as triangles (each in its own plane), with each triangle's polygon and corners. */
function triangulated(mesh: PolyMesh) {
  const index: number[] = [];
  /** For each triangle, its polygon and the polygon's corner of each of its three vertices. */
  const triangles: { polygon: number; corners: [number, number, number] }[] = [];
  mesh.polygons.forEach((polygon, p) => {
    if (polygon.length < 3) return;
    let tris: number[][];
    if (polygon.length === 3) tris = [[0, 1, 2]];
    else {
      // In the polygon's own plane, so a concave polygon is filled as it is, not as a fan.
      const n = normalOf(mesh, polygon);
      const len = Math.hypot(...n) || 1;
      const normal = new THREE.Vector3(n[0] / len, n[1] / len, n[2] / len);
      const u = new THREE.Vector3(1, 0, 0);
      if (Math.abs(normal.x) > 0.9) u.set(0, 1, 0);
      u.cross(normal).normalize();
      const v = normal.clone().cross(u);
      const contour = polygon.map((vertex) => {
        const point = new THREE.Vector3().fromArray(mesh.positions, 3 * vertex);
        return new THREE.Vector2(point.dot(u), point.dot(v));
      });
      tris = THREE.ShapeUtils.triangulateShape(contour, []);
      if (!tris.length) tris = polygon.slice(2).map((_, k) => [0, k + 1, k + 2]);
    }
    for (const [a, b, c] of tris) {
      index.push(polygon[a!]!, polygon[b!]!, polygon[c!]!);
      triangles.push({ polygon: p, corners: [a!, b!, c!] });
    }
  });
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(mesh.positions, 3));
  geometry.setIndex(index);
  return { geometry, object: new THREE.Mesh(geometry), triangles };
}

/**
 * A polygon's unplaced corners (-1 in `face`) by the similarity of its own plane that best takes its placed corners to
 * their UVs (least squares; mirrored too, kept if it fits better), written into `coords`. False when fewer than two
 * corners are placed apart, or when the fit strays by more than `tolerance` of the polygon's size (a hundredth: a chart
 * that bends it), and nothing is written: the caller places them another way.
 */
function fitRest(mesh: PolyMesh, polygon: number[], face: number[], coords: number[], tolerance = 0.01): boolean {
  const n = normalOf(mesh, polygon);
  const len = Math.hypot(...n) || 1;
  const normal = new THREE.Vector3(n[0] / len, n[1] / len, n[2] / len);
  const u = new THREE.Vector3(1, 0, 0);
  if (Math.abs(normal.x) > 0.9) u.set(0, 1, 0);
  u.cross(normal).normalize();
  const v = normal.clone().cross(u);
  const z = polygon.map((vertex) => {
    const point = new THREE.Vector3().fromArray(mesh.positions, 3 * vertex);
    return [point.dot(u), point.dot(v)] as [number, number];
  });
  const known = face.flatMap((c, k) => (c >= 0 ? [k] : []));
  if (known.length < 2) return false;
  const size = Math.max(...z.map((q) => Math.hypot(q[0] - z[0]![0], q[1] - z[0]![1])), 1e-12);
  const fit = (mirror: boolean) => {
    const zs = known.map((k) => (mirror ? [z[k]![0], -z[k]![1]] : z[k]!) as [number, number]);
    const ws = known.map((k) => [coords[2 * face[k]!]!, coords[2 * face[k]! + 1]!] as [number, number]);
    const zc = [0, 1].map((i) => zs.reduce((s, q) => s + q[i]!, 0) / zs.length) as [number, number];
    const wc = [0, 1].map((i) => ws.reduce((s, q) => s + q[i]!, 0) / ws.length) as [number, number];
    let re = 0, im = 0, den = 0;
    zs.forEach((q, i) => {
      const [zx, zy] = [q[0] - zc[0], q[1] - zc[1]];
      const [wx, wy] = [ws[i]![0] - wc[0], ws[i]![1] - wc[1]];
      // (w − wc) · conj(z − zc)
      re += wx * zx + wy * zy;
      im += wy * zx - wx * zy;
      den += zx * zx + zy * zy;
    });
    if (den < (size * 1e-3) ** 2) return null;
    const [ar, ai] = [re / den, im / den];
    const map = (q: [number, number]) => {
      const [zx, zy] = [q[0] - zc[0], (mirror ? -q[1] : q[1]) - zc[1]];
      return [wc[0] + ar * zx - ai * zy, wc[1] + ai * zx + ar * zy] as [number, number];
    };
    const error = Math.max(...known.map((k) => Math.hypot(map(z[k]!)[0] - coords[2 * face[k]!]!, map(z[k]!)[1] - coords[2 * face[k]! + 1]!)));
    return { map, error, scale: Math.hypot(ar, ai) };
  };
  const best = [fit(false), fit(true)].filter((f) => f !== null).sort((a, b) => a!.error - b!.error)[0];
  if (!best || best.error > best.scale * size * tolerance) return false;
  face.forEach((c, k) => {
    if (c >= 0) return;
    face[k] = coords.length / 2;
    coords.push(...best.map(z[k]!));
  });
  return true;
}

/** The unwrapper's triangle UVs read back onto the polygons' corners. */
function readLayout(mesh: PolyMesh, triangles: { polygon: number; corners: [number, number, number] }[], made: THREE.BufferGeometry, charts: ArrayLike<number> | undefined): { coords: number[]; faces: number[][] } | null {
  const uvs = made.getAttribute("uv");
  const madeIndex = made.index;
  if (!uvs || !madeIndex) return null;
  // Each polygon corner takes the UV of the vertex its triangle was given; corners sharing a vertex share a coord. The
  // unwrapper charts triangles, so a polygon's triangles can land in two charts (a quad stretched across the page, the
  // teapot's first try, 2026-12-08): a polygon keeps the chart of its first triangle, and a corner only another chart
  // holds is carried into it by the two corners its triangle shares with what is placed (a similarity through them).
  const coords: number[] = [];
  const coordOf = new Map<number, number>();
  const faces: number[][] = mesh.polygons.map((polygon) => Array<number>(polygon.length).fill(-1));
  const uvAt = (vertex: number): [number, number] => [uvs.getX(vertex), uvs.getY(vertex)];
  const coordFor = (vertex: number) => {
    let c = coordOf.get(vertex);
    if (c === undefined) {
      c = coords.length / 2;
      coords.push(...uvAt(vertex));
      coordOf.set(vertex, c);
    }
    return c;
  };
  const byPolygon = new Map<number, number[]>();
  triangles.forEach((triangle, t) => byPolygon.set(triangle.polygon, [...(byPolygon.get(triangle.polygon) ?? []), t]));
  /** A triangle's area in the mesh. */
  const triangleArea = (t: number) => {
    const [a, b, c] = triangles[t]!.corners.map((k) => mesh.polygons[triangles[t]!.polygon]![k]!) as [number, number, number];
    const P = mesh.positions;
    const e1 = [0, 1, 2].map((i) => P[3 * b + i]! - P[3 * a + i]!), e2 = [0, 1, 2].map((i) => P[3 * c + i]! - P[3 * a + i]!);
    return Math.hypot(e1[1]! * e2[2]! - e1[2]! * e2[1]!, e1[2]! * e2[0]! - e1[0]! * e2[2]!, e1[0]! * e2[1]! - e1[1]! * e2[0]!) / 2;
  };
  for (const [p, tris] of byPolygon) {
    const face = faces[p]!;
    // The polygon's chart: the one holding most of its area, a chart the unwrapper kept (a sliver it dropped is -1). Its
    // first triangle's chart, as before, could be a sliver's or a scrap's, and the rest was carried from there.
    const areaIn = new Map<number, number>();
    for (const t of tris) {
      const c = charts?.[t] ?? 0;
      if (c >= 0) areaIn.set(c, (areaIn.get(c) ?? 0) + triangleArea(t));
    }
    const chart = areaIn.size ? [...areaIn].sort((x, y) => y[1] - x[1])[0]![0] : (charts?.[tris[0]!] ?? 0);
    const own = tris.filter((t) => (charts?.[t] ?? 0) === chart);
    for (const t of own) for (let k = 0; k < 3; k++) if (face[triangles[t]!.corners[k]!]! < 0) face[triangles[t]!.corners[k]!] = coordFor(madeIndex.getX(3 * t + k));
    // Its other corners by one similarity fitted on every corner placed (least squares), from the polygon's own plane: a
    // flat polygon in a planar chart is exactly a similarity of its plane. Carried a triangle at a time through two
    // corners, a long thin polygon's (a 25 × 2 cm strip along a model's edge, its triangles in two charts) went
    // through two corners 1 mm apart, and its far end was thrown across the page: 1,660 times its area, overlapping
    // the charts it covered.
    if (tris.length > own.length && fitRest(mesh, mesh.polygons[p]!, face, coords)) continue;
    // A polygon bent out of its plane (an FFD curving a model's front, 2026-12-13) fits no similarity to a hundredth, and
    // carried a triangle at a time its far corners landed in the other chart's frame, over its neighbours. Its plane
    // still places it near enough: a looser fit, the corners staying by the polygon, before carrying.
    if (tris.length > own.length && fitRest(mesh, mesh.polygons[p]!, face, coords, 0.25)) continue;
    let rest = tris.filter((t) => !own.includes(t));
    for (let guard = 0; rest.length && guard < 64; guard++) {
      const left: number[] = [];
      for (const t of rest) {
        const corners = triangles[t]!.corners;
        const known = [0, 1, 2].filter((k) => face[corners[k]!]! >= 0);
        if (known.length < 2) {
          left.push(t);
          continue;
        }
        const [a, b] = known as [number, number];
        // Where a and b are in this triangle's chart, and where they were placed.
        const [a0, b0] = [uvAt(madeIndex.getX(3 * t + a)), uvAt(madeIndex.getX(3 * t + b))];
        const [a1, b1] = [face[corners[a]!]!, face[corners[b]!]!].map((c) => [coords[2 * c]!, coords[2 * c + 1]!] as [number, number]) as [[number, number], [number, number]];
        // The similarity taking a0→a1 and b0→b1, as complex numbers: z ↦ a1 + (z − a0)·(b1 − a1)/(b0 − a0).
        const [dx0, dy0] = [b0[0] - a0[0], b0[1] - a0[1]];
        const [dx1, dy1] = [b1[0] - a1[0], b1[1] - a1[1]];
        const den = dx0 * dx0 + dy0 * dy0 || 1e-12;
        const [qr, qi] = [(dx1 * dx0 + dy1 * dy0) / den, (dy1 * dx0 - dx1 * dy0) / den];
        for (let k = 0; k < 3; k++) {
          if (face[corners[k]!]! >= 0) continue;
          const z = uvAt(madeIndex.getX(3 * t + k));
          const [zx, zy] = [z[0] - a0[0], z[1] - a0[1]];
          face[corners[k]!] = coords.length / 2;
          coords.push(a1[0] + zx * qr - zy * qi, a1[1] + zx * qi + zy * qr);
        }
      }
      if (left.length === rest.length) break;
      rest = left;
    }
    // A corner no placed neighbour reaches keeps its own chart's UV.
    for (const t of rest) for (let k = 0; k < 3; k++) if (face[triangles[t]!.corners[k]!]! < 0) face[triangles[t]!.corners[k]!] = coordFor(madeIndex.getX(3 * t + k));
  }
  // A corner no triangle holds (a quad whose fourth corner lies on a line, triangulated to one triangle: a bent box's
  // side, 2026-12-13) by the polygon's own plane, however loosely it fits: it was put at the page's corner, and the
  // polygon was drawn across the page from there.
  faces.forEach((face, p) => {
    if (face.some((c) => c < 0) && face.filter((c) => c >= 0).length >= 2) fitRest(mesh, mesh.polygons[p]!, face, coords, Infinity);
  });
  // A degenerate polygon (fewer than two corners placed) keeps a corner of its own at the page's corner.
  for (const face of faces) for (let k = 0; k < face.length; k++) if (face[k]! < 0) face[k] = (coords.push(0, 0), coords.length / 2 - 1);
  return { coords, faces };
}

/** Lays the UVs out automatically (autoLayout), in the UV Editor's target. */
export function flattenAutomatic(mode: "normal" | "lightmap" = "normal"): string | null {
  const t = uvTarget.value;
  if (!t) return null;
  const layout = autoLayout(t.mesh(), mode);
  if (!layout) return "The charts didn't fit the page.";
  t.write(layout, mode === "normal" ? "Unwrap UVs" : "Unwrap UVs for baking");
  pickedUvs.value = new Set();
  return null;
}

/** Moves, turns or scales what is picked about its middle. */
export function transformPicked(change: { du?: number; dv?: number; turn?: number; scale?: number }, from?: number[]): void {
  const t = uvTarget.value;
  const uv = t?.uv;
  if (!t || !uv) return;
  const start = from ?? uv.coords;
  const picked = [...pickedUvs.value];
  if (!picked.length) return;
  let [cu, cv] = [0, 0];
  for (const k of picked) {
    cu += start[2 * k]!;
    cv += start[2 * k + 1]!;
  }
  cu /= picked.length;
  cv /= picked.length;
  const coords = [...start];
  const [c, s] = [Math.cos(change.turn ?? 0), Math.sin(change.turn ?? 0)];
  const scale = change.scale ?? 1;
  for (const k of picked) {
    const [x, y] = [(start[2 * k]! - cu) * scale, (start[2 * k + 1]! - cv) * scale];
    coords[2 * k] = cu + x * c - y * s + (change.du ?? 0);
    coords[2 * k + 1] = cv + x * s + y * c + (change.dv ?? 0);
  }
  t.write({ ...uv, coords }, "Move UVs", "move-uvs");
}

/** Registers the action; studio.ts calls it once it has loaded (the two import each other). */
export function registerUvEditor(): void {
  // Picks name UV vertices by number: another object's, or another layout's, aren't these.
  watch(
    // Each compared by value: one getter's new array would clear them on every edit.
    [() => selected.value[0], () => uvTarget.value?.label, () => uvTarget.value?.uv?.faces.length],
    () => (pickedUvs.value = new Set()),
  );
  actions.register("tool.uvEditor", () => (uvEditorOpen.value = !uvEditorOpen.value));
}

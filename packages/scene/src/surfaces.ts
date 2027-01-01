// The exact surfaces an Editable Poly's polygons lie on (`PolyMesh.surfaces`), as open-formats' engine marks them: which
// marks hold for the mesh as it is, what is wrong with a malformed set, and marks taken into another unit.
import type { PolyMesh, SurfaceMarks } from "./document.ts";

/** The numbers in a surface's row: its kind, then the ten the engine keeps for it. */
export const SURFACE_ROW = 11;
/** The kinds in the engine's order: a row starts with the place of its own here. */
export const SURFACE_KINDS = ["plane", "cylinder", "cone", "sphere", "torus"] as const;

/**
 * A number for a mesh's points and polygons, for its marks to name the mesh they were true of. Of the points as 32-bit
 * floats, which the engine reads, so a mesh saved and opened again has the same one (JSON keeps no −0).
 */
export function meshSum(mesh: Pick<PolyMesh, "positions" | "polygons">): number {
  let h = 0x811c9dc5;
  const take = (n: number) => {
    h = Math.imul(h ^ n, 0x01000193);
    h ^= h >>> 15;
  };
  for (const n of new Uint32Array(Float32Array.from(mesh.positions, (p) => p + 0).buffer)) take(n);
  for (const polygon of mesh.polygons) {
    take(polygon.length);
    for (const v of polygon) take(v);
  }
  return h >>> 0;
}

/**
 * A mesh's marks where they hold for it as it is now; undefined with none, or when its points or polygons were changed by
 * something that didn't take the marks along (a studio that doesn't know them, a write to the points alone).
 */
export function marksOf(mesh: PolyMesh): SurfaceMarks | undefined {
  const marks = mesh.surfaces;
  if (!marks || surfacesProblem(marks) || marks.polygons.length !== mesh.polygons.length || !marks.list.every(known) || !marks.polygons.every((m) => m <= marks.list.length)) return undefined;
  return marks.of === meshSum(mesh) ? marks : undefined;
}

/** Whether this engine can take a surface's row: a kind it has, and numbers that are finite as the 32-bit floats it reads. */
const known = (row: number[]) => row.length === SURFACE_ROW && row.every((n) => Number.isFinite(Math.fround(n))) && row[0]! in SURFACE_KINDS;

/**
 * What is malformed in a set of marks by itself, or null. A kind from a later engine, or marks that no longer fit their
 * mesh, is no reason to refuse a scene: `marksOf` leaves those out.
 */
export function surfacesProblem(marks: unknown): string | null {
  const { list, polygons, of } = (marks ?? {}) as Record<string, unknown>;
  if (!Array.isArray(list) || !list.every((row) => Array.isArray(row) && row.every((n) => typeof n === "number" && Number.isFinite(n)))) return "has a malformed exact surface";
  if (!Array.isArray(polygons) || !polygons.every((m) => Number.isInteger(m) && m >= 0)) return "has malformed marks of its exact surfaces";
  return typeof of === "number" ? null : "has exact surfaces of no mesh";
}

/** `mesh` with every length times `k`, its marks with it. */
export function scaledMesh(mesh: PolyMesh, k: number): PolyMesh {
  const marks = marksOf(mesh);
  const out: PolyMesh = { ...mesh, positions: mesh.positions.map((c) => c * k) };
  if (!marks) return out;
  // A row: the kind; its place; its axis; its radius; a cone's slope or a torus's tube; how far off it its polygons lie; how much they lean.
  const torus = SURFACE_KINDS.indexOf("torus");
  const list = marks.list.map((row) => row.map((n, at) => ((at >= 1 && at <= 3) || at === 7 || at === 9 || (at === 8 && row[0] === torus) ? n * k : n)));
  out.surfaces = { list, polygons: marks.polygons, of: meshSum(out) };
  return out;
}

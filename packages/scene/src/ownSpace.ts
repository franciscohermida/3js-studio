// Which materials read the point in the object's own space (Max's axes, in the unit of the scene the object is made in): a
// Code Map's `p`, a map on Object XYZ, MaterialX's object position. Whatever moves an object's vertices out of that space
// (a cook, a scene placed in another, a merge or an instanced draw) has to give these their space back, or the map lands
// somewhere else. Read from the records, so a cook with no renderer in it can tell.
import { type Id, type MapRecord, type SceneDocument, wiredId } from "./document.ts";

/** 3D maps a new one of which starts on Object XYZ; the others start on the UVs. */
const FROM_OBJECT = new Set(["cellular", "smoke"]);
/** MaterialX nodes that give the geometry in a space of their setting's, the object's unless it says world. */
const GEOMETRY = new Set(["mx_position", "mx_normal", "mx_tangent", "mx_bitangent"]);
/** MaterialX nodes that turn from one space to another by the object's matrix. */
const TURNS = new Set(["mx_transformnormal", "mx_transformpoint", "mx_transformvector"]);
/** MaterialX nodes whose `position`, given nothing, is the object's. */
const THROUGH_SPACE = new Set(["mx_noise3d", "mx_fractal3d", "mx_cellnoise3d", "mx_worleynoise3d", "mx_unifiednoise3d", "mx_triplanarprojection", "mx_flake3d"]);

/** Whether one map reads the object's own space by itself; what is wired into it is asked for on its own. */
export function mapReadsOwnSpace({ type, params, maps }: MapRecord): boolean {
  // Taking `p`, or `px`, which is in p's unit, among the first function's parameters: the map's own.
  if (type === "code") return /\bpx?\s*:/.test(/\bfn\s+\w+\s*\(([^)]*)\)/.exec(String(params.code ?? "").replace(/\/\/.*|\/\*[^]*?\*\//g, ""))?.[1] ?? "");
  if (GEOMETRY.has(type)) return String(params.space || "object").toLowerCase() !== "world";
  if (TURNS.has(type)) return true;
  if (THROUGH_SPACE.has(type)) return !maps.position && !params.position;
  return params.coords === undefined ? FROM_OBJECT.has(type) : String(params.coords).includes("Object XYZ");
}

/** Whether a material, or one inside it (a Multi/Sub-Object's), wires a map that reads the object's own space. */
export function readsOwnSpace(doc: SceneDocument, material: Id | undefined): boolean {
  const seen = new Set<Id>();
  const reads = (id: Id): boolean => {
    if (seen.has(id)) return false;
    seen.add(id);
    const map = doc.maps?.[id];
    if (map && mapReadsOwnSpace(map)) return true;
    return Object.values((map ?? doc.materials?.[id])?.maps ?? {}).some((wire) => !!wire && reads(wiredId(wire).id));
  };
  return !!material && reads(material);
}

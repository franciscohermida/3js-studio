// The drawing of an object that came from a file, on its way through a `.3js`: a glTF file for each (files.ts). glTF has no
// groups: three's exporter writes a mesh as one part per group, all on the same vertices, and its loader reads the parts back
// as meshes of their own. The views, an export and a render each take one mesh, whose groups say which triangles
// wear which of its materials: on parts, each took the whole Multi/Sub-Object, drew nothing, and the next save wrote nothing.
// So the groups go beside the mesh (`userData`, glTF's `extras`, which an earlier studio passes over), and the parts are one
// mesh again as the file is read. No Vue and nothing of the page in it, so Node can run it by itself.
import { withoutFolders } from "@3js-studio/scene";
import * as THREE from "three";

/** Where a mesh's groups are kept: [start, count, material index] each. */
const GROUPS = "groups";
type Group = [start: number, count: number, materialIndex: number];

const cornersOf = (g: THREE.BufferGeometry): number => (g.index ?? g.getAttribute("position"))?.count ?? 0;
const meshesIn = (parts: readonly THREE.Object3D[]): THREE.Mesh[] => {
  const out: THREE.Mesh[] = [];
  for (const part of parts) part.traverse((o) => o instanceof THREE.Mesh && out.push(o));
  return out;
};
/** Whether anything here is a surface, however it is drawn. */
export const hasSurface = (parts: readonly THREE.Object3D[]): boolean => meshesIn(parts).some((m) => cornersOf(m.geometry) >= 3);

/**
 * Notes each mesh's groups on it, for `wholeDrawing`: on copies about to be written, not on what the views draw. A mesh its
 * modifiers left empty is noted with none: the file has no mesh for it, as for one whose surface was lost.
 */
export function noteGroups(root: THREE.Object3D): void {
  for (const mesh of meshesIn([root])) {
    const g = mesh.geometry as THREE.BufferGeometry;
    if (cornersOf(g) < 3) {
      mesh.userData[GROUPS] = [];
      continue;
    }
    const groups = g.groups.filter((group) => group.count > 0);
    if (!groups.length) continue;
    mesh.userData[GROUPS] = groups.map((group): Group => [group.start, group.count, group.materialIndex ?? 0]);
    if (groups.length === g.groups.length) continue;
    // The exporter writes a group of no triangles as all of the vertices, drawn in order.
    const without = new THREE.BufferGeometry();
    for (const [name, attribute] of Object.entries(g.attributes)) without.setAttribute(name, attribute);
    without.setIndex(g.index);
    without.userData = g.userData;
    for (const group of groups) without.addGroup(group.start, group.count, group.materialIndex);
    mesh.geometry = without;
  }
}
/** Max's material ids are 16 bits, and a mesh has no more materials than ids. */
const MOST_PLACES = 0x10000;
/** The groups a mesh was noted with; none where the note can't be of a mesh with these corners, as a file may hold anything. */
function notedGroups(note: unknown, corners: number): Group[] {
  const whole = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 0;
  const fits = (g: unknown) => {
    if (!Array.isArray(g) || g.length !== 3 || !g.every(whole)) return false;
    const [start, count, place] = g as Group;
    return start + count <= corners && place < MOST_PLACES;
  };
  return Array.isArray(note) && note.every(fits) ? (note as Group[]) : [];
}

/** Whether a `.glb` holds a triangle. */
export function glbHasSurface(bytes: Uint8Array): boolean {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + view.getUint32(12, true)))) as {
    meshes?: { primitives: { mode?: number; indices?: number; attributes: { POSITION: number } }[] }[];
    accessors?: { count: number }[];
  };
  return (json.meshes ?? []).some((m) => m.primitives.some((p) => (p.mode ?? 4) === 4 && (json.accessors?.[p.indices ?? p.attributes.POSITION]?.count ?? 0) >= 3));
}

/**
 * A `.glb` with every file its notes name (`extras`) named without its folders; the same bytes where none is. A material the studio draws as its
 * `.max` file's reader made it has the full path of each texture noted.
 */
export function glbWithoutFolders(bytes: Uint8Array): Uint8Array {
  const length = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + length))) as object;
  const named = withoutFolders(json);
  if (named === json) return bytes;
  const text = new TextEncoder().encode(JSON.stringify(named));
  // A chunk ends on a multiple of four bytes, this one filled up with spaces.
  const size = Math.ceil(text.length / 4) * 4;
  const out = new Uint8Array(bytes.length - length + size).fill(32, 20, 20 + size);
  out.set(bytes.subarray(0, 20));
  out.set(text, 20);
  out.set(bytes.subarray(20 + length), 20 + size);
  const head = new DataView(out.buffer);
  head.setUint32(8, out.length, true);
  head.setUint32(12, size, true);
  return out;
}

/**
 * The groups as noted, if they are of these parts: an earlier studio leaves the note on a mesh it has changed. Without one, a
 * file from before: a part per group, in the order `places` has them (the material index of each of the file's material ids).
 */
function groupsOf(note: unknown, counts: readonly number[], materials: readonly THREE.Material[], places: readonly number[]): Group[] {
  const total = counts.reduce((a, b) => a + b, 0);
  const noted = notedGroups(note, total);
  // One material over several groups is one part.
  if (counts.length === 1 && noted.length && noted.reduce((n, g) => n + g[1], 0) === total) return noted;
  let start = 0;
  const isTheirs = noted.length === counts.length && noted.every((g, k) => g[1] === counts[k]);
  // Neither: the loader numbers a file's materials as they first come.
  const seen = [...new Set(materials)];
  return counts.map((count, k): Group => {
    const place = isTheirs ? noted[k]![2] : places.length === counts.length ? places[k]! : seen.indexOf(materials[k]!);
    const group: Group = [start, count, place];
    start += count;
    return group;
  });
}

function join(parts: readonly THREE.Mesh[], note: unknown, places: readonly number[]): { geometry: THREE.BufferGeometry; material: THREE.Material | THREE.Material[] } {
  const first = parts[0]!.geometry;
  const indices = parts.map(({ geometry: g }) => g.index?.array ?? Uint32Array.from({ length: cornersOf(g) }, (_, k) => k));
  const materials = parts.map((p) => p.material as THREE.Material);
  const groups = groupsOf(note, indices.map((i) => i.length), materials, places);
  const geometry = new THREE.BufferGeometry();
  for (const [name, attribute] of Object.entries(first.attributes)) geometry.setAttribute(name, attribute);
  const index = new (indices[0]!.constructor as Uint32ArrayConstructor)(indices.reduce((n, i) => n + i.length, 0));
  indices.forEach((i, k) => index.set(i, groups[k]![0]));
  geometry.setIndex(new THREE.BufferAttribute(index, 1));
  for (const g of groups) geometry.addGroup(...g);
  geometry.userData = { ...first.userData };
  // By place, as the loader of the file gave them; a place no part has can still come into use as its stack is edited.
  const byPlace: THREE.Material[] = Array.from({ length: Math.max(...groups.map((g) => g[2])) + 1 }, () => materials[0]!);
  groups.forEach((g, k) => (byPlace[g[2]] = materials[k]!));
  return { geometry, material: byPlace.length === 1 ? byPlace[0]! : byPlace };
}

const IDENTITY = new THREE.Matrix4();
const isShell = (o: THREE.Object3D): boolean => !(o instanceof THREE.Mesh || o instanceof THREE.Line || o instanceof THREE.Points);
/** Meshes the loader made of one: nothing under them, where their parent is, on the same vertices. */
const areOne = (children: readonly THREE.Object3D[]): children is THREE.Mesh[] => {
  const [first] = children;
  if (children.length < 2 || !(first instanceof THREE.Mesh)) return false;
  const attributes = Object.entries(first.geometry.attributes as Record<string, unknown>);
  return children.every((c) => {
    if (!(c instanceof THREE.Mesh) || c.children.length || Array.isArray(c.material) !== Array.isArray(first.material)) return false;
    c.updateMatrix();
    return c.matrix.equals(IDENTITY) && Object.keys(c.geometry.attributes).length === attributes.length && attributes.every(([name, a]) => c.geometry.getAttribute(name) === a);
  });
};

/** A mesh where an empty object of the file's stands, by its name. */
function inPlaceOf(o: THREE.Object3D, geometry: THREE.BufferGeometry, material: THREE.Material | THREE.Material[]): THREE.Mesh {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = o.name;
  mesh.userData = o.userData;
  mesh.position.copy(o.position);
  mesh.quaternion.copy(o.quaternion);
  mesh.scale.copy(o.scale);
  return mesh;
}

/**
 * What a `.3js` holds of a file object's drawing, whole again. `lost` where an earlier studio saved it without its surface:
 * "made again" from its base, or "gone", the file having no base to make it from.
 */
export interface WholeDrawing {
  parts: THREE.Object3D[];
  lost?: "made again" | "gone";
}

/**
 * A file object's drawing as three's loader reads it, its parts one mesh again. `places` as the object's base has them (the
 * material index of each material id), for files from before the groups were noted. `base` gives the surface under its stack
 * (null where that is none), for a file whose own an earlier studio lost: it takes the place that one had.
 */
export function wholeDrawing(read: readonly THREE.Object3D[], places: readonly number[], base: (() => THREE.Mesh | null) | null): WholeDrawing {
  const joined = new Map<THREE.BufferGeometry, ReturnType<typeof join>>();
  let emptied = false;
  const visit = (o: THREE.Object3D): THREE.Object3D => {
    const note = o.userData[GROUPS] as unknown;
    delete o.userData[GROUPS];
    const children = o.children.map(visit);
    if (children.some((c, k) => c !== o.children[k])) {
      o.clear();
      if (children.length) o.add(...children);
    }
    if (o instanceof THREE.Mesh) {
      // One part, or a mesh of one material: whole, in the first place when nothing says otherwise. A list of materials given to
      // it later draws by its groups alone.
      const g = o.geometry as THREE.BufferGeometry;
      if (!g.groups.length && cornersOf(g)) for (const group of groupsOf(note, [cornersOf(g)], [o.material as THREE.Material], places)) g.addGroup(...group);
      return o;
    }
    if (!isShell(o)) return o;
    if (!children.length && Array.isArray(note) && !note.length) {
      emptied = true;
      return inPlaceOf(o, new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(new Float32Array(0), 3)), new THREE.MeshStandardMaterial());
    }
    if (!areOne(children)) return o;
    // An earlier studio put the whole mesh on each part when a stack was edited: each is all of it.
    const whole = children.every((c) => c.geometry === children[0]!.geometry);
    let made = whole ? { geometry: children[0]!.geometry, material: children[0]!.material } : joined.get(children[0]!.geometry);
    if (!made) joined.set(children[0]!.geometry, (made = join(children, note, places)));
    return inPlaceOf(o, made.geometry, made.material);
  };
  const parts = read.map(visit);
  if (emptied || hasSurface(parts)) return { parts };
  // Its mesh's place is still there, with nothing in it.
  let shell: THREE.Object3D | undefined;
  for (const part of parts) part.traverse((o) => (shell ??= isShell(o) && !o.children.length ? o : undefined));
  if (!shell) return { parts };
  if (!base) return { parts, lost: "gone" };
  const made = base();
  if (!made) return { parts };
  // The loader's own scene above them isn't one of the parts.
  const beside = parts.includes(shell) ? null : shell.parent;
  made.position.copy(shell.position);
  made.quaternion.copy(shell.quaternion);
  made.scale.copy(shell.scale);
  if (beside) {
    for (const o of beside.children.filter((c) => isShell(c) && !c.children.length)) beside.remove(o);
    beside.add(made);
  } else parts[parts.indexOf(shell)] = made;
  return { parts, lost: "made again" };
}

/** What stands under a file object's modifiers: its geometry, and the material index of each of its material ids. */
export interface FileBase {
  base: Uint8Array;
  materials: [number, number][];
}
/** That, as a `.3js` holds it. */
export function baseIn(files: Record<string, Uint8Array>, manifest: { bases?: Record<string, { path: string; materials: [number, number][] }> }, key: string): FileBase | null {
  const base = manifest.bases?.[key];
  const held = base && files[base.path];
  return held ? { base: held.slice(), materials: base.materials } : null;
}

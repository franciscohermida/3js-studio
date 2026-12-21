// A volume from an OpenVDB file (a Volume Grid's, a simulator's cache): the file's path for a frame, its header (where the volume is), and the
// box the views draw for it. The path is kept as typed, with a run of # for the frame (`smoke.####.vdb`), as V-Ray's Volume
// Grid keeps its Input: a path in the tab's project (`assets/volumes/steam.####.vdb`) or a full one outside it
// (project/references.ts). Renders read the file from disk (an exported scene names its real path), never through the page.
//
// The header comes through the resolver (project/resolver.ts), whose local server reads it from disk with @open-formats/vdb
// and answers its JSON alone: the reader needs the whole file (84 MB a frame for a steam), which stays out of the page.
// A built page has no such server, and says so.
//
// The box is drawn where the file says: its density grid's active voxels' bounds, in the file's world, which is the object's
// space (Max's axes, Z up), as V-Ray places a grid by its node after the file's own index-to-world transform.
import type { VdbGridInfo, VdbHeader } from "@open-formats/vdb";
import * as THREE from "three";
import { ref } from "vue";

import { framePath } from "../project/references.ts";
import { fileStatus, readKey, resolve, volumeHeaderOf } from "../project/resolver.ts";

export { framePath } from "../project/references.ts";

/**
 * What the views and the exporter know of a file volume: `userData.fileVolume` on the part of an object's visual that holds it
 * (`drawFileVolume`), whose place in the object is the file's (its matrix is the file's units and offset), so an exporter's
 * transform for it carries both. Any object type can render one (`registerVolumeSource`): a Volume Grid,
 * a simulator from its cache.
 */
export interface FileVolume {
  /** The path as typed, # for the frame. */
  path: string;
  /** The grid holding the density. */
  grid: string;
  color: string;
  /** Extinction a scene unit at density 1. */
  extinction: number;
  anisotropy: number;
  /** Light scatters on inside it (the Volume Grid's Scatter GI); off, it scatters once. */
  scatterGI: boolean;
  /** The path for the frame the views show. */
  framePath: string;
  /** Scene units in one of the file's (1: the file's units are the scene's; a file in metres in a centimetre scene, 100). */
  scale?: number;
  /** Where the file's origin sits in the object's own space (Max's axes, Z up), in scene units. */
  offset?: [number, number, number];
}

/** An object type's volume from its settings, or null when it renders none now. `name` is the node's, for a cache named after it. */
export type VolumeSource = (params: Record<string, unknown>, at: { name: string; metresPerUnit: number }) => Omit<FileVolume, "framePath"> | null;
const volumeSources = new Map<string, VolumeSource>();

/** Says how an object type renders a volume from a file (helpers, which draw no surface of their own). */
export function registerVolumeSource(type: string, source: VolumeSource): void {
  volumeSources.set(type, source);
}

/** The volume an object renders from a file, or null (its type renders none, or its settings name no file). */
export function volumeOf(type: string, params: Record<string, unknown>, at: { name: string; metresPerUnit: number }): FileVolume | null {
  const made = volumeSources.get(type)?.(params, at);
  return made?.path ? { ...made, framePath: made.path } : null;
}

/** The frame the views show (animation.ts sets it as the time slider moves). */
let frame = 0;
/** Counts each header read and frame change, for what shows a volume's state (the object's panel). */
export const volumesVersion = ref(0);

type Read = { header: VdbHeader } | { error: string };
const reads = new Map<string, Read | Promise<Read>>();
let onRead: () => void = () => {};

/** Called when a header has come in or the frame has changed and a box moved, to draw the views again. */
export function onVolumeRead(listener: () => void): void {
  onRead = listener;
}

/** A file's header as read, its error, or null while it is being read (asked for on the first call). */
export function headerOf(path: string): Read | null {
  // By what the path reads now: the same project path in another project is another file.
  const key = readKey(path);
  const held = reads.get(key);
  if (held && !(held instanceof Promise)) return held;
  if (!held) {
    const reading = volumeHeaderOf(path).then((read) => {
      // Not kept if the files were forgotten meanwhile (the tab changed project): it was read for the project before.
      if (reads.get(key) !== reading) return read;
      reads.set(key, read);
      volumesVersion.value++;
      update();
      return read;
    });
    reads.set(key, reading);
  }
  return null;
}

/** Forgets what was read, so the files are read again (a file rewritten by a simulation). */
export function forgetVolumeHeaders(): void {
  reads.clear();
  sequenceFrames.clear();
  volumesVersion.value++;
  update();
}

/** The grid that holds the density: the one of that name, a fog volume of floats. */
function gridOf(header: VdbHeader, name: string): VdbGridInfo | string {
  const grid = header.grids.find((g) => g.name === name);
  if (!grid) return `it has no grid named "${name}" (it has ${header.grids.map((g) => `"${g.name}"`).join(", ") || "none"})`;
  if (!["float", "double", "half"].includes(grid.valueType)) return `its grid "${name}" holds ${grid.valueType}, not one number a voxel`;
  return grid;
}

/** The grid's active voxels' outer corners in the file's world: the recorded box, else the index bounds through the matrix. */
function boundsOf(grid: VdbGridInfo): THREE.Box3 | null {
  if (grid.worldBounds) return new THREE.Box3(new THREE.Vector3(...grid.worldBounds[0]), new THREE.Vector3(...grid.worldBounds[1]));
  if (!grid.indexBounds) return null;
  const toWorld = new THREE.Matrix4().fromArray(grid.matrix);
  const [lo, hi] = grid.indexBounds;
  const box = new THREE.Box3();
  // A voxel's centre is at whole numbers: its outer corners half a voxel out.
  for (let k = 0; k < 8; k++) box.expandByPoint(new THREE.Vector3(k & 1 ? hi[0] + 0.5 : lo[0] - 0.5, k & 2 ? hi[1] + 0.5 : lo[1] - 0.5, k & 4 ? hi[2] + 0.5 : lo[2] - 0.5).applyMatrix4(toWorld));
  return box;
}

/** Where a volume's file puts it for a frame, in its object's space; why there's none; or null while its file is read. */
export function volumeBox(path: string, grid: string, at = frame): { box: THREE.Box3 } | { problem: string } | null {
  if (!path.trim()) return { problem: "No file is set: Browse for an OpenVDB file in File (or type its path in the project, assets/volumes/steam.####.vdb, or its full path)." };
  if (!/\.vdb$/i.test(path.trim())) return { problem: `${path} isn't an OpenVDB file (.vdb).` };
  const name = framePath(path.trim(), at);
  const cant = resolve(name)?.problem;
  if (cant) return { problem: `${cant[0]!.toUpperCase()}${cant.slice(1)}.` };
  const read = headerOf(name);
  if (!read) return null;
  if ("error" in read) {
    // A sequence shown at a frame it has no file for: nothing to draw then, as V-Ray renders none; said as that.
    const frames = path.includes("#") && /no such file/.test(read.error) ? framesOf(path.trim()) : null;
    if (frames) return { problem: `No file for frame ${at}: the sequence has frames ${frames.first} to ${frames.last}.` };
    return { problem: `${name} can't be read: ${read.error}.` };
  }
  const found = gridOf(read.header, grid || "density");
  if (typeof found === "string") return { problem: `${name}: ${found}.` };
  const box = boundsOf(found);
  return box && !box.isEmpty() ? { box } : { problem: `${name}: its grid "${found.name}" holds no voxels.` };
}

/** A grid a file holds, as the Volume Grid's Grid list offers it: whether it can be a density (one number a voxel). */
export interface GridChoice {
  name: string;
  valueType: string;
  /** `fog volume`, `level set`, …, as the file says. */
  class: string | null;
  activeVoxels: number | null;
  /** One number a voxel: it can be the density. */
  density: boolean;
}

/** A sequence's frames found on disk (its first and last), by what its path reads now; null when it has none. */
const sequenceFrames = new Map<string, { first: number; last: number } | null | Promise<void>>();
function framesOf(path: string): { first: number; last: number } | null | undefined {
  const key = readKey(path);
  const held = sequenceFrames.get(key);
  if (held instanceof Promise) return undefined;
  if (held !== undefined) return held;
  sequenceFrames.set(
    key,
    fileStatus(path).then((s) => {
      sequenceFrames.set(key, s?.frames ? { first: s.frames.first, last: s.frames.last } : null);
      volumesVersion.value++;
    }),
  );
  return undefined;
}
const firstFrameOf = (path: string) => {
  const frames = framesOf(path);
  return frames === undefined ? undefined : (frames?.first ?? null);
};

/**
 * The grids the file holds (read through the resolver, from its header) at the frame shown, or, where a sequence has no
 * file for it, at its first frame; why not; or null while it is read.
 */
export function volumeGrids(path: string, at = frame): { grids: GridChoice[]; framePath: string } | { problem: string } | null {
  void volumesVersion.value;
  if (!path.trim()) return { problem: "No file is set." };
  let name = framePath(path.trim(), at);
  const cant = resolve(name)?.problem;
  if (cant) return { problem: cant };
  let read = headerOf(name);
  if (!read) return null;
  if ("error" in read && path.includes("#") && /no such file/.test(read.error)) {
    const first = firstFrameOf(path.trim());
    if (first === undefined) return null;
    if (first !== null && first !== at) {
      name = framePath(path.trim(), first);
      read = headerOf(name);
      if (!read) return null;
    }
  }
  if ("error" in read) return { problem: `${name} can't be read: ${read.error}` };
  return {
    framePath: name,
    grids: read.header.grids.map((g) => ({ name: g.name, valueType: g.valueType, class: g.class, activeVoxels: g.activeVoxels, density: ["float", "double", "half"].includes(g.valueType) })),
  };
}

/** Why a volume's file draws no box now, or null when it does (or is being read). */
export function volumeProblem(path: string, grid: string): string | null {
  void volumesVersion.value;
  const at = volumeBox(path, grid);
  return at && "problem" in at ? at.problem : null;
}

/** The lines of a box (12 edges as pairs), or a small cross at the pivot when there is no box to draw, so it can be picked. */
export function boxLines(box: THREE.Box3 | null, cross: number): THREE.Vector3[] {
  if (!box) return [new THREE.Vector3(-cross, 0, 0), new THREE.Vector3(cross, 0, 0), new THREE.Vector3(0, -cross, 0), new THREE.Vector3(0, cross, 0), new THREE.Vector3(0, 0, -cross), new THREE.Vector3(0, 0, cross)];
  const c = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => new THREE.Vector3(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z));
  const out: THREE.Vector3[] = [];
  for (let i = 0; i < 8; i++) for (const bit of [1, 2, 4]) if (!(i & bit)) out.push(c[i]!, c[i | bit]!);
  return out;
}

/** The visuals drawn now, each with its lines and the size of its cross: their box follows the frame and the header. */
const drawn = new Map<THREE.Object3D, { volume: FileVolume; lines: THREE.LineSegments; cross: number; key: string }>();

function place(group: THREE.Object3D): boolean {
  const held = drawn.get(group)!;
  const { volume, lines, cross } = held;
  volume.framePath = framePath(volume.path.trim(), frame);
  const at = volumeBox(volume.path, volume.grid);
  const box = at && "box" in at ? at.box : null;
  const key = box ? `${box.min.toArray()}/${box.max.toArray()}` : "";
  if (key === held.key) return false;
  held.key = key;
  lines.geometry.dispose();
  lines.geometry = new THREE.BufferGeometry().setFromPoints(boxLines(box, cross));
  return true;
}

function update(): void {
  let moved = false;
  for (const group of drawn.keys()) moved = place(group) || moved;
  if (moved) onRead();
}

/**
 * Adds a file volume to an object's visual: a part placed as the file's units and offset say, carrying `userData.fileVolume` for
 * the exporter and the tab's boa-ray, with the file's box drawn in `material` now and as the frame or its header changes, until
 * `forgetVolumeVisual`. Answers the box's lines, for the views' layers and picking.
 */
export function drawFileVolume(group: THREE.Object3D, volume: FileVolume, material: THREE.Material, cross: number): THREE.LineSegments {
  const holder = new THREE.Group();
  holder.name = "volume from a file";
  const scale = volume.scale ?? 1;
  holder.scale.setScalar(scale);
  if (volume.offset) holder.position.set(...volume.offset);
  holder.userData.fileVolume = volume;
  const lines = new THREE.LineSegments(new THREE.BufferGeometry(), material);
  holder.add(lines);
  group.add(holder);
  drawn.set(group, { volume, lines, cross: cross / scale, key: "-" });
  place(group);
  return lines;
}

export function forgetVolumeVisual(group: THREE.Object3D): void {
  drawn.delete(group);
}

const frameListeners = new Set<() => void>();
/**
 * Called when the frame shown names another file for a volume drawn (a sequence's next frame), so the tab's boa-ray is sent
 * that file: the time alone changes no document. Answers how to stop.
 */
export function onVolumeFrame(listener: () => void): () => void {
  frameListeners.add(listener);
  return () => frameListeners.delete(listener);
}

/** The frame the views show: a sequence's box moves to its file. */
export function setVolumeFrame(time: number): void {
  if (Math.floor(time) === frame) return;
  const before = [...drawn.values()].map((d) => d.volume.framePath).join("\n");
  frame = Math.floor(time);
  volumesVersion.value++;
  update();
  if ([...drawn.values()].map((d) => d.volume.framePath).join("\n") !== before) for (const listener of frameListeners) listener();
}

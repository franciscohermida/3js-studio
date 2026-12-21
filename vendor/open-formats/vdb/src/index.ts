// OpenVDB volume files (.vdb) read and written in WebAssembly (crates/vdb, through crates/vdb-wasm; run `pnpm build`
// first). Leaves cross as flat typed arrays: a few hundred thousand of them make no object each.
//
// A leaf is 8 × 8 × 8 voxels at `origin` (a multiple of 8). Its values run with z fastest, as OpenVDB keeps them: value
// `(x << 6) | (y << 3) | z` is the voxel at `origin + (x, y, z)`, and the same bit of its 64-byte mask (byte by byte,
// low bit first) says whether the voxel is active.
import init, { headerFromParts, VdbFile, VdbWriter } from "../pkg/open_formats_vdb_wasm.js";

// In Node, where fetch cannot read a local file, the WebAssembly is read from disk instead; in browsers, init()
// fetches it beside this module.
function nodeWasm(path: string): { module_or_path: Uint8Array } | undefined {
  const process = (globalThis as { process?: { getBuiltinModule?: (id: string) => unknown } }).process;
  const fs = process?.getBuiltinModule?.("node:fs") as { readFileSync(path: URL): Uint8Array } | undefined;
  if (!fs) return undefined;
  try {
    return { module_or_path: fs.readFileSync(new URL(path, import.meta.url)) };
  } catch {
    return undefined;
  }
}

let ready: Promise<unknown> | undefined;

/** Loads the WebAssembly module once; everything else here needs it loaded. */
export function loadVdb(): Promise<unknown> {
  ready ??= init(nodeWasm("../pkg/open_formats_vdb_wasm_bg.wasm"));
  return ready;
}

/** `float`, `double`, `half`, `vec3f`, `vec3d`, `int32`, or another tree type, listed but not read. */
export type VdbValueType = "float" | "double" | "half" | "vec3f" | "vec3d" | "int32" | (string & {});

export interface VdbGridInfo {
  /** Its name, without the suffix OpenVDB adds to tell apart grids of one name. */
  name: string;
  uniqueName: string;
  /** OpenVDB's grid type, such as `Tree_float_5_4_3`. */
  treeType: string;
  valueType: VdbValueType;
  /** `fog volume`, `level set`, `staggered`, `unknown`, or null when the file doesn't say. */
  class: string | null;
  /** Its floats stored as half floats. */
  savedAsHalf: boolean;
  /** The grid whose tree it shares, when it is an instance. */
  instanceOf: string | null;
  /** OpenVDB's compression flags: zip 1, active mask 2, Blosc 4. */
  compression: number;
  /** OpenVDB's map type, such as `ScaleTranslateMap` or `AffineMap`. */
  map: string;
  /** Index to world, as three.js's `Matrix4.elements` (`new Matrix4().fromArray(matrix)`): a voxel's centre at whole numbers. */
  matrix: number[];
  /** For a `NonlinearFrustumMap`, which `matrix` alone does not describe. */
  frustum: { bboxMin: [number, number, number]; bboxMax: [number, number, number]; taper: number; depth: number } | null;
  /** The active voxels' bounds in index space, inclusive, as the writer recorded them; null when it didn't. */
  indexBounds: [[number, number, number], [number, number, number]] | null;
  /** Those voxels' outer corners in the world, as an axis-aligned box. */
  worldBounds: [[number, number, number], [number, number, number]] | null;
  activeVoxels: number | null;
  /** How many leaves, when asked for (`readVdbHeader(bytes, { leafCounts: true })`). */
  leafCount: number | null;
  metadata: Record<string, unknown>;
}

export interface VdbHeader {
  /** The file format's version: 222 to 225 are read. */
  version: number;
  /** The OpenVDB library that wrote it, as it says; 0.0 for files written here. */
  library: [number, number];
  metadata: Record<string, unknown>;
  grids: VdbGridInfo[];
}

/** A grid's tree as flat arrays. */
export interface VdbLeaves {
  /** 1 for a scalar grid, 3 for a vector grid. */
  components: 1 | 3;
  background: number[];
  /** Leaf `k`'s origin at `3k`. */
  origins: Int32Array;
  /** Leaf `k`'s 64-byte active mask at `64k`. */
  masks: Uint8Array;
  /** Leaf `k`'s 512 values (× components) at `512 · components · k`, z fastest; empty when read with `values: false`. */
  values: Float32Array;
  /** Tiles: cubes of one value, `size` voxels on a side (8, 128 or 4096), active or holding a value other than the background. */
  tiles: { origins: Int32Array; sizes: Uint32Array; values: Float32Array; active: Uint8Array };
}

export interface VdbGrid extends VdbGridInfo, VdbLeaves {}

/**
 * The header and every grid's name, type, transform and recorded bounds, without decoding any values: a volume's box
 * and what a file holds. `leafCounts` reads each grid's topology too, to count its leaves (more work, still no values).
 */
export function readVdbHeader(bytes: Uint8Array, options: { leafCounts?: boolean } = {}): VdbHeader {
  const file = VdbFile.open(bytes);
  try {
    return JSON.parse(file.header(options.leafCounts ?? false)) as VdbHeader;
  } finally {
    file.free();
  }
}

/**
 * The header of a file read in parts, for a file too large to read whole just for its box: `read(offset, length)` gives
 * those bytes (`file.slice(offset, offset + length).bytes()` for a `File`), `size` is the file's. Each grid's
 * descriptor, metadata and transform are read and its tree skipped through the grid offsets, so a file of many grids
 * takes a read or two a grid, `chunk` bytes (64 KB) each. No leaf counts. A file written without grid offsets (a
 * stream) is read in full, a chunk at a time.
 */
export async function readVdbHeaderFrom(
  read: (offset: number, length: number) => Promise<Uint8Array>,
  size: number,
  options: { chunk?: number } = {},
): Promise<VdbHeader> {
  const chunk = options.chunk ?? 65536;
  const offsets: number[] = [];
  const parts: Uint8Array[] = [];
  let need: [number, number] = [0, Math.min(chunk, size)];
  for (;;) {
    const [offset, length] = need;
    const take = Math.min(Math.max(length, chunk), size - offset);
    offsets.push(offset);
    parts.push(await read(offset, take));
    const lengths = Uint32Array.from(parts, (p) => p.length);
    const data = new Uint8Array(lengths.reduce((a, b) => a + b, 0));
    let at = 0;
    for (const p of parts) {
      data.set(p, at);
      at += p.length;
    }
    const result = JSON.parse(headerFromParts(Float64Array.from(offsets), lengths, data, size)) as VdbHeader | { need: [number, number] };
    if (!("need" in result)) return result;
    if (result.need[0] === offset && parts.at(-1)!.length < result.need[1]) throw new Error(`readVdbHeaderFrom: read(${offset}, ${take}) gave ${parts.at(-1)!.length} bytes`);
    need = result.need;
  }
}

const READ = new Set(["float", "double", "half", "vec3f", "vec3d"]);

/**
 * Every grid, or those named in `grids`, with their leaves and tiles: scalar grids as one float a voxel (doubles
 * rounded, halves widened), vector grids as three. `values: false` reads where the leaves are and which voxels are
 * active, not their values. Grids of other types (`int32`, masks, points) are passed over, or refused when named.
 */
export function readVdb(bytes: Uint8Array, options: { grids?: string[]; values?: boolean } = {}): VdbGrid[] {
  const file = VdbFile.open(bytes);
  try {
    const header = JSON.parse(file.header(false)) as VdbHeader;
    const out: VdbGrid[] = [];
    header.grids.forEach((info, k) => {
      if (options.grids ? !options.grids.includes(info.name) : !READ.has(info.valueType)) return;
      const grid = file.grid(k, options.values ?? true);
      try {
        out.push({
          ...info,
          components: grid.components as 1 | 3,
          background: Array.from(grid.takeBackground()),
          origins: grid.takeOrigins(),
          masks: grid.takeMasks(),
          values: grid.takeValues(),
          tiles: { origins: grid.takeTileOrigins(), sizes: grid.takeTileSizes(), values: grid.takeTileValues(), active: grid.takeTileActive() },
        });
      } finally {
        grid.free();
      }
    });
    return out;
  } finally {
    file.free();
  }
}

/** A grid to write, its leaves as `readVdb` gives them (tiles are not written yet). */
export interface VdbGridIn {
  name: string;
  /** `float` (the default) or `vec3f`. */
  valueType?: "float" | "vec3f";
  /** `fog volume` for a density; `level set`, `staggered`, or left out. */
  class?: string;
  /** Index to world, as three.js's `Matrix4.elements`. */
  matrix: ArrayLike<number>;
  /** 0 for a fog volume; three numbers for a vector grid. */
  background?: number | [number, number, number];
  /** Store the floats as half floats: half the size, about three decimal digits. */
  half?: boolean;
  origins: Int32Array;
  /** 64 bytes a leaf; left out, a voxel is active where its value differs from the background. */
  masks?: Uint8Array;
  values: Float32Array;
}

/**
 * A `.vdb` (file version 224, which OpenVDB reads from its version 4 on) holding `grids`: uncompressed, zip (the default)
 * or Blosc (LZ4 with bytes shuffled, OpenVDB's own default for this format). OpenVDB itself writes fog volumes
 * uncompressed or with Blosc, and reads zip all the same.
 */
export function writeVdb(grids: VdbGridIn[], options: { compression?: "none" | "zip" | "blosc" } = {}): Uint8Array {
  const writer = new VdbWriter(options.compression ?? "zip");
  try {
    for (const g of grids) {
      const settings = { name: g.name, valueType: g.valueType ?? "float", class: g.class ?? null, matrix: Array.from(g.matrix), background: g.background ?? 0, half: g.half ?? false };
      writer.addGrid(JSON.stringify(settings), g.origins, g.masks ?? new Uint8Array(), g.values);
    }
  } catch (error) {
    writer.free();
    throw error;
  }
  return writer.finish();
}

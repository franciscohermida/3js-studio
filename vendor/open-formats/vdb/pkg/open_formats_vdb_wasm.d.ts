/* tslint:disable */
/* eslint-disable */

/**
 * A `.vdb` held in WebAssembly memory.
 */
export class VdbFile {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Grid `index`'s tree: scalar grids as one float a voxel (doubles rounded, halves widened), vector grids as three.
     * Without `values`, only where the leaves are and which voxels are active.
     */
    grid(index: number, values: boolean): VdbGrid;
    /**
     * The file and its grids as JSON; with `leaf_counts`, each grid's topology is read to count its leaves.
     */
    header(leaf_counts: boolean): string;
    /**
     * Opens a whole `.vdb`, reading its header and every grid's descriptor, metadata and transform.
     */
    static open(bytes: Uint8Array): VdbFile;
}

/**
 * A grid's tree as flat arrays: leaf `k`'s origin at `3k`, its mask at `64k` (bit `(x << 6) | (y << 3) | z`, byte
 * by byte, low bit first), its values at `512 · components · k`, z fastest. Tiles likewise.
 */
export class VdbGrid {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    takeBackground(): Float32Array;
    takeMasks(): Uint8Array;
    takeOrigins(): Int32Array;
    takeTileActive(): Uint8Array;
    takeTileOrigins(): Int32Array;
    takeTileSizes(): Uint32Array;
    takeTileValues(): Float32Array;
    takeValues(): Float32Array;
    readonly components: number;
}

/**
 * A `.vdb` being written, a grid at a time.
 */
export class VdbWriter {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Adds a grid. `settings` (JSON): `name`, `valueType` (`float` or `vec3f`), `class`, `matrix` (16 numbers, as
     * three.js's `Matrix4.elements`), `background` (a number or three), `half`. Leaves as `VdbGrid` gives them; with
     * `masks` empty, a voxel is active where its value differs from the background.
     */
    addGrid(settings: string, origins: Int32Array, masks: Uint8Array, values: Float32Array): void;
    /**
     * The file; the writer is spent.
     */
    finish(): Uint8Array;
    /**
     * `none`, `zip` or `blosc`.
     */
    constructor(compression: string);
}

/**
 * A header from parts of a file of `size` bytes: part `k` is `lengths[k]` bytes of `data`, in turn, from `offsets[k]`. JSON:
 * the header as `VdbFile.header` gives it, or `{ "need": [offset, length] }` for bytes it lacks.
 */
export function headerFromParts(offsets: Float64Array, lengths: Uint32Array, data: Uint8Array, size: number): string;

export function start(): void;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_vdbfile_free: (a: number, b: number) => void;
    readonly __wbg_vdbgrid_free: (a: number, b: number) => void;
    readonly __wbg_vdbwriter_free: (a: number, b: number) => void;
    readonly headerFromParts: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => void;
    readonly start: () => void;
    readonly vdbfile_grid: (a: number, b: number, c: number, d: number) => void;
    readonly vdbfile_header: (a: number, b: number, c: number) => void;
    readonly vdbfile_open: (a: number, b: number, c: number) => void;
    readonly vdbgrid_components: (a: number) => number;
    readonly vdbgrid_takeBackground: (a: number, b: number) => void;
    readonly vdbgrid_takeMasks: (a: number, b: number) => void;
    readonly vdbgrid_takeOrigins: (a: number, b: number) => void;
    readonly vdbgrid_takeTileActive: (a: number, b: number) => void;
    readonly vdbgrid_takeTileOrigins: (a: number, b: number) => void;
    readonly vdbgrid_takeTileSizes: (a: number, b: number) => void;
    readonly vdbgrid_takeTileValues: (a: number, b: number) => void;
    readonly vdbgrid_takeValues: (a: number, b: number) => void;
    readonly vdbwriter_addGrid: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number) => void;
    readonly vdbwriter_finish: (a: number, b: number) => void;
    readonly vdbwriter_new: (a: number, b: number, c: number) => void;
    readonly __wbindgen_add_to_stack_pointer: (a: number) => number;
    readonly __wbindgen_export: (a: number, b: number) => number;
    readonly __wbindgen_export2: (a: number, b: number, c: number) => void;
    readonly __wbindgen_export3: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;

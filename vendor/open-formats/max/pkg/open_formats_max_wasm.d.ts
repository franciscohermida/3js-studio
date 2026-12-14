/* tslint:disable */
/* eslint-disable */

export class MaxDocument {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    /**
     * The external files the scene uses (its asset table), as JSON: each one's kind, its path as
     * stored, and where Max found it when saving (empty when it was missing then).
     */
    assets(): string;
    /**
     * Bytes `start..end` of a decompressed stream, clamped to its length.
     */
    bytes(path: string, start: number, end: number): Uint8Array;
    /**
     * The chunk tree of one stream, as JSON. A `0x22xx` wrapper is kept, so offsets match the
     * stream's bytes.
     */
    chunks(path: string): string;
    /**
     * The scene's environment, as JSON: `{ physicalSunSky }`, the Physical Sun & Sky's settings when that is the
     * environment map, else null.
     */
    environment(): string;
    /**
     * A node's geometry with its modifiers applied, in the object's own space.
     */
    geometry(node: number): NodeGeometry;
    /**
     * The scene as glTF 2.0 (`.glb`): what the reader draws, Y up.
     */
    glb(): Uint8Array;
    /**
     * The graph under material (or map) `index` as JSON: `{ nodes }`, the root first, each node its class,
     * its values (`params`) and filled slots (`maps`, as node positions) by MAXScript name, a map's file and
     * placement node, Composite layers, Multi/Sub-Object slots, and what was not read. `null` when
     * `index` is not an object.
     */
    materialGraph(index: number): string;
    /**
     * The scene's nodes with their parents, transforms and geometry, as JSON. Geometry arrays
     * come from `positions`, `triangles` and `edges`, by node.
     */
    nodes(): string;
    /**
     * Opens a whole `.max` file.
     */
    static open(bytes: Uint8Array): MaxDocument;
    /**
     * How the scene is organised: its layers (the Layer Explorer's order, the default layer
     * first), the current layer, and the named selection sets, as JSON. Each node's own layer and
     * settings are in `nodes`' `display`.
     */
    organisation(): string;
    /**
     * Every named property of object `index` (a material, texture map, light, camera, modifier or
     * primitive) as JSON, by the names MAXScript uses: values, the maps in its map slots as object
     * numbers, a map's file, and its placement object. `null` for a class the table does not know.
     */
    properties(index: number): string;
    /**
     * The shape a node's object is, as JSON (what `ModifierStack.fromShape` takes), or `undefined`.
     */
    shape(node: number): string | undefined;
    /**
     * A node's modifier stack as an editor holds it: the base mesh, as bytes
     * `packages/three-modifiers` reads, and each modifier, top first, with its settings in the
     * JSON shape three-modifiers takes.
     */
    stack(node: number): NodeStack;
    /**
     * Streams, classes, DLLs and per-class object counts, as JSON.
     */
    summary(): string;
    /**
     * The scene's System Unit Setup as JSON, `{ type, scale, metres }` (`type` one of in, ft, mi, mm, cm, m, km;
     * `metres` per unit, the two together), or `null` when the file has none.
     */
    units(): string;
}

/**
 * Vertex positions (x y z each), triangles (polygons cut along Max's own diagonals) grouped by
 * material id, and polygon borders (pairs of vertex indices).
 */
export class NodeGeometry {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    /**
     * The map channels from 2 up the object has, in order.
     */
    readonly channel_numbers: Uint32Array;
    /**
     * Their u v per vertex, one channel after another.
     */
    readonly channel_uvs: Float32Array;
    readonly edges: Uint32Array;
    /**
     * Runs of `triangles` by material id: first index, index count, material id, repeated.
     */
    readonly groups: Uint32Array;
    /**
     * x y z per vertex, from the smoothing groups.
     */
    readonly normals: Float32Array;
    readonly positions: Float32Array;
    readonly triangles: Uint32Array;
    /**
     * u v per vertex; empty when the object has no map channel 1.
     */
    readonly uvs: Float32Array;
}

/**
 * A node's modifier stack: its base mesh as bytes, and its modifiers as JSON.
 */
export class NodeStack {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    readonly base: Uint8Array;
    readonly modifiers: string;
    /**
     * The sub-object selection the base passes up, as JSON three-modifiers' `setBaseSelection`
     * takes; `null` at object level.
     */
    readonly selection: string;
}

/**
 * Where Max's Sun Positioner puts the sun (`open_formats_max::sun::max_sun`): from a place, date and time as JSON (the
 * shape `nodes` gives under `sun.time`) and a north in degrees, `{ azimuth, altitude, direction }`, the direction
 * toward the sun in the Sun Positioner's own space (Z up; the world's when the positioner is not turned).
 */
export function maxSun(time: string, north: number): string;

/**
 * Runs when the module loads: a panic is reported to the console with its message and place,
 * rather than reaching JavaScript as a bare "unreachable". The instance should still be dropped
 * after one: Rust state may be left half-changed.
 */
export function start(): void;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_maxdocument_free: (a: number, b: number) => void;
    readonly __wbg_nodegeometry_free: (a: number, b: number) => void;
    readonly __wbg_nodestack_free: (a: number, b: number) => void;
    readonly maxSun: (a: number, b: number, c: number, d: number) => void;
    readonly maxdocument_assets: (a: number, b: number) => void;
    readonly maxdocument_bytes: (a: number, b: number, c: number, d: number, e: number, f: number) => void;
    readonly maxdocument_chunks: (a: number, b: number, c: number, d: number) => void;
    readonly maxdocument_environment: (a: number, b: number) => void;
    readonly maxdocument_geometry: (a: number, b: number, c: number) => void;
    readonly maxdocument_glb: (a: number, b: number) => void;
    readonly maxdocument_materialGraph: (a: number, b: number, c: number) => void;
    readonly maxdocument_nodes: (a: number, b: number) => void;
    readonly maxdocument_open: (a: number, b: number, c: number) => void;
    readonly maxdocument_organisation: (a: number, b: number) => void;
    readonly maxdocument_properties: (a: number, b: number, c: number) => void;
    readonly maxdocument_shape: (a: number, b: number, c: number) => void;
    readonly maxdocument_stack: (a: number, b: number, c: number) => void;
    readonly maxdocument_summary: (a: number, b: number) => void;
    readonly maxdocument_units: (a: number, b: number) => void;
    readonly nodegeometry_channel_numbers: (a: number, b: number) => void;
    readonly nodegeometry_channel_uvs: (a: number, b: number) => void;
    readonly nodegeometry_edges: (a: number, b: number) => void;
    readonly nodegeometry_groups: (a: number, b: number) => void;
    readonly nodegeometry_normals: (a: number, b: number) => void;
    readonly nodegeometry_positions: (a: number, b: number) => void;
    readonly nodegeometry_triangles: (a: number, b: number) => void;
    readonly nodegeometry_uvs: (a: number, b: number) => void;
    readonly nodestack_base: (a: number, b: number) => void;
    readonly nodestack_modifiers: (a: number, b: number) => void;
    readonly nodestack_selection: (a: number, b: number) => void;
    readonly start: () => void;
    readonly wasm_alloc_raw_segments: (a: number) => number;
    readonly wasm_compute_cycles_and_windings: (a: number, b: number, c: number) => number;
    readonly wasm_execute_prepared: (a: number, b: number, c: number) => number;
    readonly wasm_execute_raw: (a: number, b: number, c: number, d: number, e: number) => number;
    readonly wasm_extract_from_cycle_keep: (a: number) => number;
    readonly wasm_get_cycle_count: () => number;
    readonly wasm_get_cycle_keep_ptr: () => number;
    readonly wasm_get_cycle_sample_x_ptr: () => number;
    readonly wasm_get_cycle_sample_y_ptr: () => number;
    readonly wasm_get_cycle_windings_f64_ptr: () => number;
    readonly wasm_get_e_alive_ptr: () => number;
    readonly wasm_get_e_delta_w_ptr: () => number;
    readonly wasm_get_edge_count: () => number;
    readonly wasm_get_ev0_ptr: () => number;
    readonly wasm_get_ev1_ptr: () => number;
    readonly wasm_get_out_coords_len: () => number;
    readonly wasm_get_out_coords_ptr: () => number;
    readonly wasm_get_out_loop_meta_ptr: () => number;
    readonly wasm_get_out_total_area: () => number;
    readonly wasm_get_prep_body_count: () => number;
    readonly wasm_get_prep_cx: () => number;
    readonly wasm_get_prep_cy: () => number;
    readonly wasm_get_prep_diagonal: () => number;
    readonly wasm_get_prep_r0: () => number;
    readonly wasm_get_prep_rmax: () => number;
    readonly wasm_get_v_alive_ptr: () => number;
    readonly wasm_get_vertex_count: () => number;
    readonly wasm_get_vr_ptr: () => number;
    readonly wasm_get_vx_ptr: () => number;
    readonly wasm_get_vy_ptr: () => number;
    readonly wasm_prepare_segments: (a: number, b: number) => void;
    readonly __wbindgen_add_to_stack_pointer: (a: number) => number;
    readonly __wbindgen_export: (a: number, b: number) => number;
    readonly __wbindgen_export2: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_export3: (a: number, b: number, c: number) => void;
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

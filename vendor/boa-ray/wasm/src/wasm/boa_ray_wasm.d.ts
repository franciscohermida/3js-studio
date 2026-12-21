/* tslint:disable */
/* eslint-disable */

/**
 * A bake's images as they stand: each atlas's irradiance (image 0) and directions (1 to 3).
 */
export class BakeImages {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Takes back what the denoiser made of it.
     */
    denoised(image: number, atlas: number, clean: Float32Array): void;
    /**
     * An atlas's image, RGB (a direction's x, y, z) row by row from v = 0.
     */
    image(image: number, atlas: number): Float32Array;
    /**
     * Each texel: 0 empty, 1 baked, 2 filled from its neighbours.
     */
    mask(atlas: number): Uint8Array;
    /**
     * An image as a denoiser should take it ([`Baked::to_denoise`]).
     */
    to_denoise(image: number, atlas: number): Float32Array;
}

export class Baker {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    adapter(): string;
    /**
     * The texels that cover a surface.
     */
    covered(): number;
    /**
     * `atlases`: width and height of each. `node_names` the objects to bake, `node_parts` three numbers each (its atlas,
     * its UV channel, and whether its back is meant to be seen: 0 not said, 1 no, 2 yes), `node_rects` four each (scale u,
     * scale v, offset u, offset v). `live`: the lights drawn at run time, by name.
     */
    static create(vrscene: string, names: string[], sizes: Uint32Array, blob: Uint8Array, atlases: Uint32Array, node_names: string[], node_parts: Uint32Array, node_rects: Float32Array, live: string[], emission_live: boolean, max_depth: number, seed: number): Promise<Baker>;
    /**
     * The last steps, after any denoising: seams matched, gaps filled, the texels within `padding` of a chart marked.
     */
    finish(images: BakeImages, padding: number): void;
    /**
     * Whether all but a few of the texels are as clean as the last review asked.
     */
    finished(): boolean;
    passes(): number;
    /**
     * The light so far ([`BakeImages`]).
     */
    read(): Promise<any>;
    /**
     * Looks at the light so far and decides where the next passes go ([`boa_ray_gpu::Baker::review`]): the noise, or
     * undefined while it isn't known.
     */
    review(wanted: number): Promise<any>;
    /**
     * Queues `passes` passes: in each, a path from every texel and about as many from the lights.
     */
    run(passes: number): void;
    /**
     * Once the passes queued so far are done.
     */
    settle(): Promise<any>;
    warnings(): string;
}

export class GpuRenderer {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    /**
     * The GPU it runs on.
     */
    adapter(): string;
    /**
     * Sends the scene [`GpuRenderer::stage`] made ready, and starts the frame again once the promise resolves (to whether
     * a tree was built).
     */
    apply(): Promise<any>;
    /**
     * A renderer for `vrscene` and the files it names (as [`crate::Renderer`]'s constructor takes them), on
     * the page's GPU. Fails without WebGPU, or when the scene is unsupported.
     */
    static create(vrscene: string, names: string[], sizes: Uint32Array, blob: Uint8Array, max_depth: number): Promise<GpuRenderer>;
    height(): number;
    /**
     * The renderer for a scene made ready ([`GpuScene::new`]), its pipelines compiled first where the page can.
     */
    static open(scene: GpuScene): Promise<GpuRenderer>;
    /**
     * Passes in the frame since it last started again.
     */
    passes(): number;
    /**
     * The frame so far, once the passes queued are done: linear RGBA, 4 floats a pixel, row by row from the
     * top, exposure applied, straight alpha, the scene's pixel filter applied (a `Float32Array`). Await it
     * before queuing more passes.
     */
    read(): Promise<any>;
    /**
     * The denoiser's guides so far: albedo then normal, 3 floats a pixel each, one after the other (a
     * `Float32Array` of 6 floats a pixel).
     */
    read_guides(): Promise<any>;
    /**
     * Queues `passes` passes, one sample per pixel each; returns at once.
     */
    render(passes: number): void;
    /**
     * Starts the frame again.
     */
    reset(): void;
    /**
     * Moves the camera as [`crate::Renderer::set_camera`] does, and starts the frame again.
     */
    set_camera(transform: Float32Array, fov: number, shift_x: number, shift_y: number): void;
    /**
     * Renders at another size, the frame the same, from the start.
     */
    set_resolution(width: number, height: number): void;
    /**
     * The first half of [`GpuRenderer::update`]: the edit made and the scene made ready, the renderer still on the scene
     * before it. Gives the pipelines the edited scene needs (as [`GpuScene::pipelines`] does), for the page to compile
     * apart first; [`GpuRenderer::apply`] then sends the scene. A feature the scene didn't have before (a map, a fog, a
     * volume) asks for another kernel, and compiling it in wgpu's own way held the browser's GPU process meanwhile.
     */
    stage(text: string, removed: string[] | null | undefined, names: string[], sizes: Uint32Array, blob: Uint8Array): string;
    /**
     * What the scene uses that the GPU kernel doesn't do yet, one item a line; empty when it renders it.
     */
    static unsupported(vrscene: string, names: string[], sizes: Uint32Array, blob: Uint8Array): string;
    /**
     * Edits the scene as [`crate::Renderer::update`] does, and starts the frame again once the promise resolves (to
     * whether a tree was built). What didn't change stays on the GPU: an object moved in a heavy scene sends that object.
     * An edit the GPU kernel can't render is refused, saying why, and the scene stays as it was; await the promise
     * before anything else.
     */
    update(text: string, removed: string[] | null | undefined, names: string[], sizes: Uint32Array, blob: Uint8Array): Promise<any>;
    /**
     * What translating the scene warned about, one a line.
     */
    warnings(): string;
    width(): number;
}

/**
 * A scene read and made ready for the GPU, before any GPU is asked for: what [`GpuRenderer::open`] takes, and the pipelines
 * it will compile ([`GpuScene::pipelines`]), so a page can compile them first without holding the browser's GPU process.
 */
export class GpuScene {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * `vrscene` and the files it names (as [`crate::Renderer`]'s constructor takes them), read and made ready. Fails when
     * the GPU kernel can't render it, saying why.
     */
    constructor(vrscene: string, names: string[], sizes: Uint32Array, blob: Uint8Array, max_depth: number);
    /**
     * The pipelines the renderer will compile from [`kernel_wgsl`], as JSON: `[{ "entry": "main", "constants": { "FEATURES":
     * 123 } }, ...]`.
     */
    pipelines(): string;
}

export class Renderer {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * The scene's pixel filter as weights along one axis, to convolve the finished image with:
     * `render_rows` samples each pixel over its own area (see `boa_ray_cpu::PixelKernel`).
     */
    filter_kernel(): Float32Array;
    height(): number;
    /**
     * Part `part` of `parts` of the scene's light cache, as bytes for [`Renderer::set_light_cache`];
     * undefined when the scene asks for no light cache. Every worker builds the same parts from the
     * same scene: the paths are seeded by their index.
     */
    light_cache_part(part: number, parts: number): Uint8Array | undefined;
    /**
     * A renderer for `vrscene`, with the bitmaps it names (see [`files_of`]).
     */
    constructor(vrscene: string, names: string[], sizes: Uint32Array, blob: Uint8Array);
    /**
     * Rows `y0..y1` at `samples` per pixel with this pass's `seed`: `boa_ray_cpu::ROW_STRIDE` (17) floats
     * per pixel, as `boa_ray_cpu::render_rows` lays them out: linear RGBA (straight alpha), albedo and
     * normal for the denoiser, then the alpha's parts, to sum over passes before dividing.
     */
    render_rows(y0: number, y1: number, samples: number, seed: number, max_depth: number): Float32Array;
    /**
     * Moves the camera without touching the rest of the scene. `transform` is the camera's placement
     * in the scene's own axes as a `.vrscene` writes it: its X, Y and Z axes, then its position (12
     * numbers); it looks down its −Z with +Y up. `fov` is the horizontal field of view in radians;
     * `shift_x`, `shift_y` move the frame by fractions of its width and height, positive right and
     * up, so the subject moves left and down, as three's `setViewOffset(1, 1, x, -y, 1, 1)` does. 3ds Max's Lens Shift and V-Ray's `horizontal_offset` and
     * `vertical_offset` have the opposite sign, and measure the vertical shift in frame widths.
     */
    set_camera(transform: Float32Array, fov: number, shift_x: number, shift_y: number): void;
    /**
     * Reads the light cache from all its parts (`sizes[i]` bytes each, one after another in
     * `blob`); with none, renders without one.
     */
    set_light_cache(sizes: Uint32Array, blob: Uint8Array): void;
    /**
     * Renders at another size, for a coarse image while the view moves; the frame stays the same
     * (the horizontal field of view is kept, so keep the aspect ratio too).
     */
    set_resolution(width: number, height: number): void;
    /**
     * Edits the scene. `text` is the whole edited `.vrscene`; or, with `removed`, only the plugins that changed or are
     * new, each in full, and `removed` the names of those that are gone (the rest stays as it was, the camera
     * [`Renderer::set_camera`] placed included). Bitmaps sent here are added to (or replace) those
     * already sent, so an edit that changes no bitmap sends none, and the others aren't decoded
     * again; files the edited scene no longer names are dropped. The BVH is kept when the geometry is
     * unchanged; returns whether it was rebuilt.
     */
    update(text: string, removed: string[] | null | undefined, names: string[], sizes: Uint32Array, blob: Uint8Array): boolean;
    /**
     * What the translation skipped or approximated, one warning per line.
     */
    warnings(): string;
    width(): number;
}

/**
 * The GPU kernel's source, as [`GpuRenderer`] compiles it.
 */
export function kernel_wgsl(): string;

/**
 * Why the module ended, when it ended with a trap: the last panic's message, or empty for a trap without one, which
 * is memory that ran out (an allocation that fails aborts without a panic).
 */
export function last_panic(): string;

/**
 * The module's memory, in bytes: near 4 GB (or the browser's own cap) when a trap was memory running out.
 */
export function memory_bytes(): number;

/**
 * Each panic's message kept and written to the console, before the trap that ends the module.
 */
export function start(): void;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_bakeimages_free: (a: number, b: number) => void;
    readonly __wbg_baker_free: (a: number, b: number) => void;
    readonly __wbg_gpurenderer_free: (a: number, b: number) => void;
    readonly __wbg_gpuscene_free: (a: number, b: number) => void;
    readonly __wbg_renderer_free: (a: number, b: number) => void;
    readonly bakeimages_denoised: (a: number, b: number, c: number, d: number, e: number) => void;
    readonly bakeimages_image: (a: number, b: number, c: number) => [number, number];
    readonly bakeimages_mask: (a: number, b: number) => [number, number];
    readonly bakeimages_to_denoise: (a: number, b: number, c: number) => [number, number];
    readonly baker_adapter: (a: number) => [number, number];
    readonly baker_covered: (a: number) => number;
    readonly baker_create: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number, p: number, q: number, r: number, s: number, t: number, u: number) => any;
    readonly baker_finish: (a: number, b: number, c: number) => void;
    readonly baker_finished: (a: number) => number;
    readonly baker_passes: (a: number) => number;
    readonly baker_read: (a: number) => any;
    readonly baker_review: (a: number, b: number) => any;
    readonly baker_run: (a: number, b: number) => [number, number];
    readonly baker_settle: (a: number) => any;
    readonly baker_warnings: (a: number) => [number, number];
    readonly gpurenderer_adapter: (a: number) => [number, number];
    readonly gpurenderer_apply: (a: number) => [number, number, number];
    readonly gpurenderer_create: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => any;
    readonly gpurenderer_height: (a: number) => number;
    readonly gpurenderer_open: (a: number) => any;
    readonly gpurenderer_passes: (a: number) => number;
    readonly gpurenderer_read: (a: number) => any;
    readonly gpurenderer_read_guides: (a: number) => any;
    readonly gpurenderer_render: (a: number, b: number) => [number, number];
    readonly gpurenderer_reset: (a: number) => [number, number];
    readonly gpurenderer_set_camera: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly gpurenderer_set_resolution: (a: number, b: number, c: number) => [number, number];
    readonly gpurenderer_stage: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number) => [number, number, number, number];
    readonly gpurenderer_unsupported: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => [number, number, number, number];
    readonly gpurenderer_update: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number) => [number, number, number];
    readonly gpurenderer_warnings: (a: number) => [number, number];
    readonly gpurenderer_width: (a: number) => number;
    readonly gpuscene_new: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => [number, number, number];
    readonly gpuscene_pipelines: (a: number) => [number, number];
    readonly kernel_wgsl: () => [number, number];
    readonly last_panic: () => [number, number];
    readonly memory_bytes: () => number;
    readonly renderer_filter_kernel: (a: number) => [number, number];
    readonly renderer_height: (a: number) => number;
    readonly renderer_light_cache_part: (a: number, b: number, c: number) => [number, number];
    readonly renderer_new: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => [number, number, number];
    readonly renderer_render_rows: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly renderer_set_camera: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly renderer_set_light_cache: (a: number, b: number, c: number, d: number, e: number) => [number, number];
    readonly renderer_set_resolution: (a: number, b: number, c: number) => void;
    readonly renderer_update: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number) => [number, number, number];
    readonly renderer_warnings: (a: number) => [number, number];
    readonly renderer_width: (a: number) => number;
    readonly start: () => void;
    readonly wasm_bindgen_bf7fbd8429bf0e3b___convert__closures_____invoke___js_sys_b965f065c9dd74c8___Function_fn_wasm_bindgen_bf7fbd8429bf0e3b___JsValue_____wasm_bindgen_bf7fbd8429bf0e3b___sys__Undefined___js_sys_b965f065c9dd74c8___Function_fn_wasm_bindgen_bf7fbd8429bf0e3b___JsValue_____wasm_bindgen_bf7fbd8429bf0e3b___sys__Undefined_______true_: (a: number, b: number, c: any, d: any) => void;
    readonly wasm_bindgen_bf7fbd8429bf0e3b___convert__closures_____invoke___wasm_bindgen_bf7fbd8429bf0e3b___JsValue__core_608f92abc48d28da___result__Result_____wasm_bindgen_bf7fbd8429bf0e3b___JsError___true_: (a: number, b: number, c: any) => [number, number];
    readonly wasm_bindgen_bf7fbd8429bf0e3b___convert__closures_____invoke___wasm_bindgen_bf7fbd8429bf0e3b___sys__JsNullable_wgpu_9ce6d2b4f08e115c___backend__webgpu__webgpu_sys__gen_GpuError__GpuError___core_608f92abc48d28da___result__Result_____wasm_bindgen_bf7fbd8429bf0e3b___JsError___true_: (a: number, b: number, c: any) => [number, number];
    readonly wasm_bindgen_bf7fbd8429bf0e3b___convert__closures_____invoke___wasm_bindgen_bf7fbd8429bf0e3b___sys__JsNullable_wgpu_9ce6d2b4f08e115c___backend__webgpu__webgpu_sys__gen_GpuError__GpuError___core_608f92abc48d28da___result__Result_____wasm_bindgen_bf7fbd8429bf0e3b___JsError___true__52: (a: number, b: number, c: any) => [number, number];
    readonly wasm_bindgen_bf7fbd8429bf0e3b___convert__closures_____invoke___wasm_bindgen_bf7fbd8429bf0e3b___sys__JsNullable_wgpu_9ce6d2b4f08e115c___backend__webgpu__webgpu_sys__gen_GpuError__GpuError___core_608f92abc48d28da___result__Result_____wasm_bindgen_bf7fbd8429bf0e3b___JsError___true__54: (a: number, b: number, c: any) => [number, number];
    readonly wasm_bindgen_bf7fbd8429bf0e3b___convert__closures_____invoke___wasm_bindgen_bf7fbd8429bf0e3b___sys__JsNullable_wgpu_9ce6d2b4f08e115c___backend__webgpu__webgpu_sys__gen_GpuError__GpuError___core_608f92abc48d28da___result__Result_____wasm_bindgen_bf7fbd8429bf0e3b___JsError___true__55: (a: number, b: number, c: any) => [number, number];
    readonly wasm_bindgen_bf7fbd8429bf0e3b___convert__closures_____invoke___wgpu_9ce6d2b4f08e115c___backend__webgpu__webgpu_sys__gen_GpuDeviceLostInfo__GpuDeviceLostInfo______true_: (a: number, b: number, c: any) => void;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_exn_store: (a: number) => void;
    readonly __externref_table_alloc: () => number;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_destroy_closure: (a: number, b: number) => void;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __externref_table_dealloc: (a: number) => void;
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

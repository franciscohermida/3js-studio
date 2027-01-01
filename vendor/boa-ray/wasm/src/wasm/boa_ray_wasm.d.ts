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

/**
 * A picture's pixels, for [`GpuOutline::give`].
 */
export class DecodedPicture {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    float: boolean;
    height: number;
    pixels: Uint8Array;
    width: number;
}

/**
 * A picture's file, for another module to decode ([`decode_picture`]), and how its numbers are read.
 */
export class EncodedPicture {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    bytes: Uint8Array;
    gamma: number;
    path: string;
    space: number;
}

/**
 * A scene before its pictures are decoded, which takes most of the time where they are large. A page can have other workers
 * decode them ([`GpuOutline::picture`], [`GpuOutline::give`]), and what the scene will compile is known without them
 * ([`GpuOutline::read`]), so that can be under way too when [`GpuScene::of`] reads the scene whole.
 */
export class GpuOutline {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * A picture decoded apart; one never given is decoded with the rest of the scene.
     */
    give(i: number, width: number, height: number, float: boolean, pixels: Uint8Array): void;
    /**
     * As [`GpuScene::new`] takes them; fails only where the scene doesn't parse.
     */
    constructor(vrscene: string, names: string[], sizes: Uint32Array, blob: Uint8Array, max_depth: number, outright: boolean);
    picture(i: number): EncodedPicture | undefined;
    /**
     * How many pictures are worth decoding apart; 0 where the scene is as quickly read whole, without the steps below.
     */
    pictures(): number;
    /**
     * Reads the scene but for its pictures, and gives what it will compile as [`GpuScene::wanted`] does: the same, for
     * nearly every scene. Empty where the kernel can't render it: reading it whole then says why.
     */
    read(): string[];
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
     * The kernel the scene will need once it has a code map, where that isn't compiled (as [`GpuScene::wanted`] gives it):
     * for a page to compile when an editor for them opens, then [`GpuRenderer::hold_ahead`].
     */
    ahead(): string[];
    /**
     * Sends the scene [`GpuRenderer::stage`] made ready, and starts the frame again once the promise resolves (to whether
     * a tree was built). With nothing staged it does nothing.
     */
    apply(): Promise<any>;
    /**
     * The kernel the scene would render faster on, its code maps built in instead of interpreted (as [`GpuScene::wanted`]
     * gives it; empty where it runs on it already): for the page to compile apart, then [`GpuRenderer::take_better`].
     */
    better(): string[];
    /**
     * Whether that will be compiled in: false where the scene stays interpreted, its maps being too much code to compile.
     */
    compiles(): boolean;
    /**
     * A renderer for `vrscene` and the files it names (as [`crate::Renderer`]'s constructor takes them), on
     * the page's GPU. Fails without WebGPU, or when the scene is unsupported.
     */
    static create(vrscene: string, names: string[], sizes: Uint32Array, blob: Uint8Array, max_depth: number): Promise<GpuRenderer>;
    height(): number;
    /**
     * Takes [`GpuRenderer::ahead`]'s kernel in, for the first code map to find.
     */
    hold_ahead(): Promise<any>;
    /**
     * How many parts a pass goes in, a submission each: more than 1 where the scene's code maps are heavy. Then it is
     * rendered with [`GpuRenderer::part`], as many times, instead of [`GpuRenderer::step`].
     */
    in_parts(): number;
    /**
     * Whether it interprets the scene's code maps, until [`GpuRenderer::take_better`].
     */
    interprets(): boolean;
    /**
     * The frame so far, left on the GPU: its `GPUDevice`, the `GPUBuffer` of its sums, that of its connections' sums
     * (undefined without), and numbers: how many passes those hold, the exposure (3), then the pixel filter's weights. Work
     * queued on the device after this sees every pass submitted before.
     */
    on_card(): Array<any>;
    /**
     * The renderer for a scene made ready ([`GpuScene::new`]), its pipelines compiled first where the page can.
     */
    static open(scene: GpuScene): Promise<GpuRenderer>;
    /**
     * Renders the next part of a pass and waits for it: a promise of whether that was the pass's last. An edit between two
     * drops the pass.
     */
    part(): Promise<any>;
    /**
     * Passes in the frame since it last started again.
     */
    passes(): number;
    /**
     * What is wrong with the scene's code maps, and the MaterialX graphs left out, as [`crate::Renderer::problems`] gives it.
     */
    problems(): string;
    /**
     * The frame so far, once what is submitted is done: a promise of four `Float32Array`s, linear RGB (exposure and the
     * scene's pixel filter applied), straight alpha, and the denoiser's albedo and normal, empty without `guides`. Await
     * it before anything else.
     */
    read_planes(guides: boolean): Promise<any>;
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
     * A promise of what was submitted by now being done. The renderer isn't held meanwhile: more can be submitted.
     */
    settled(): Promise<any>;
    /**
     * The first half of [`GpuRenderer::update`]: the edit made and the scene made ready, the renderer still on the scene
     * before it, which it can go on rendering. Gives what isn't compiled yet of what the edited scene needs (as
     * [`GpuScene::wanted`] does; empty for nothing), for the page to compile apart first; [`GpuRenderer::apply`] then sends
     * the scene. A feature the scene didn't have before (a map, a fog, a volume) asks for another kernel, and compiling it
     * in wgpu's own way held the browser's GPU process meanwhile. Edits staged one after another are sent together.
     */
    stage(text: string, removed: string[] | null | undefined, names: string[], sizes: Uint32Array, blob: Uint8Array): string[];
    /**
     * Submits the next of `passes` passes, about `room` samples of them at most ([`boa_ray_gpu::GpuRenderer::step`]); returns
     * at once. False once the device is lost: the next read says why.
     */
    step(passes: number, room: number): boolean;
    /**
     * Changes over to it, the frame going on from where it is. Refused, the renderer stays on the kernel it has.
     */
    take_better(): Promise<any>;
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
 * A scene read and made ready for the GPU, before any GPU is asked for: what [`GpuRenderer::open`] takes, and what it will
 * compile ([`GpuScene::wanted`]), so a page can compile it first without holding the browser's GPU process.
 */
export class GpuScene {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * `vrscene` and the files it names (as [`crate::Renderer`]'s constructor takes them), read and made ready. Fails when
     * the GPU kernel can't render it, saying why; `outright`, a MaterialX graph it can't draw is magenta instead, now and
     * after each edit, and named among the problems.
     */
    constructor(vrscene: string, names: string[], sizes: Uint32Array, blob: Uint8Array, max_depth: number, outright: boolean);
    /**
     * The scene of an outline, whole.
     */
    static of(outline: GpuOutline): GpuScene;
    /**
     * What the renderer will compile: the kernel's WGSL, then its pipelines as JSON, `[{ "entry": "main", "constants": {} },
     * ...]`.
     */
    wanted(): string[];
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
     * What is wrong with the scene's code maps, as JSON: `[{ "map": "marble", "line": 4, "column": 20, "message": "..." }]`.
     */
    problems(): string;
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
 * Decodes a picture of a scene another module is reading.
 */
export function decode_picture(path: string, space: number, gamma: number, bytes: Uint8Array): DecodedPicture;

/**
 * Why the module ended, when it ended with a trap: the last panic's message, or empty for a trap without one, which
 * is memory that ran out (an allocation that fails aborts without a panic).
 */
export function last_panic(): string;

/**
 * Asks what the page's GPU lets a kernel bind: before a scene is read, whose kernel is written for it.
 */
export function look_at_gpu(): Promise<void>;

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
    readonly __wbg_decodedpicture_free: (a: number, b: number) => void;
    readonly __wbg_encodedpicture_free: (a: number, b: number) => void;
    readonly __wbg_get_decodedpicture_float: (a: number) => number;
    readonly __wbg_get_decodedpicture_height: (a: number) => number;
    readonly __wbg_get_decodedpicture_pixels: (a: number) => [number, number];
    readonly __wbg_get_decodedpicture_width: (a: number) => number;
    readonly __wbg_get_encodedpicture_bytes: (a: number) => [number, number];
    readonly __wbg_get_encodedpicture_gamma: (a: number) => number;
    readonly __wbg_get_encodedpicture_path: (a: number) => [number, number];
    readonly __wbg_get_encodedpicture_space: (a: number) => number;
    readonly __wbg_gpuoutline_free: (a: number, b: number) => void;
    readonly __wbg_gpurenderer_free: (a: number, b: number) => void;
    readonly __wbg_gpuscene_free: (a: number, b: number) => void;
    readonly __wbg_renderer_free: (a: number, b: number) => void;
    readonly __wbg_set_decodedpicture_float: (a: number, b: number) => void;
    readonly __wbg_set_decodedpicture_height: (a: number, b: number) => void;
    readonly __wbg_set_decodedpicture_pixels: (a: number, b: number, c: number) => void;
    readonly __wbg_set_decodedpicture_width: (a: number, b: number) => void;
    readonly __wbg_set_encodedpicture_bytes: (a: number, b: number, c: number) => void;
    readonly __wbg_set_encodedpicture_gamma: (a: number, b: number) => void;
    readonly __wbg_set_encodedpicture_path: (a: number, b: number, c: number) => void;
    readonly __wbg_set_encodedpicture_space: (a: number, b: number) => void;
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
    readonly decode_picture: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number];
    readonly gpuoutline_give: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number];
    readonly gpuoutline_new: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number) => [number, number, number];
    readonly gpuoutline_picture: (a: number, b: number) => number;
    readonly gpuoutline_pictures: (a: number) => number;
    readonly gpuoutline_read: (a: number) => [number, number, number, number];
    readonly gpurenderer_adapter: (a: number) => [number, number];
    readonly gpurenderer_ahead: (a: number) => [number, number, number, number];
    readonly gpurenderer_apply: (a: number) => [number, number, number];
    readonly gpurenderer_better: (a: number) => [number, number, number, number];
    readonly gpurenderer_compiles: (a: number) => number;
    readonly gpurenderer_create: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => any;
    readonly gpurenderer_height: (a: number) => number;
    readonly gpurenderer_hold_ahead: (a: number) => any;
    readonly gpurenderer_in_parts: (a: number) => number;
    readonly gpurenderer_interprets: (a: number) => number;
    readonly gpurenderer_on_card: (a: number) => [number, number, number];
    readonly gpurenderer_open: (a: number) => any;
    readonly gpurenderer_part: (a: number) => any;
    readonly gpurenderer_passes: (a: number) => number;
    readonly gpurenderer_problems: (a: number) => [number, number];
    readonly gpurenderer_read_planes: (a: number, b: number) => any;
    readonly gpurenderer_reset: (a: number) => [number, number];
    readonly gpurenderer_set_camera: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly gpurenderer_set_resolution: (a: number, b: number, c: number) => [number, number];
    readonly gpurenderer_settled: (a: number) => any;
    readonly gpurenderer_stage: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number) => [number, number, number, number];
    readonly gpurenderer_step: (a: number, b: number, c: number) => [number, number, number];
    readonly gpurenderer_take_better: (a: number) => any;
    readonly gpurenderer_unsupported: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => [number, number, number, number];
    readonly gpurenderer_update: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number) => [number, number, number];
    readonly gpurenderer_warnings: (a: number) => [number, number];
    readonly gpurenderer_width: (a: number) => number;
    readonly gpuscene_new: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number) => [number, number, number];
    readonly gpuscene_of: (a: number) => [number, number, number];
    readonly gpuscene_wanted: (a: number) => [number, number, number, number];
    readonly last_panic: () => [number, number];
    readonly look_at_gpu: () => any;
    readonly memory_bytes: () => number;
    readonly renderer_filter_kernel: (a: number) => [number, number];
    readonly renderer_height: (a: number) => number;
    readonly renderer_light_cache_part: (a: number, b: number, c: number) => [number, number];
    readonly renderer_new: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => [number, number, number];
    readonly renderer_problems: (a: number) => [number, number];
    readonly renderer_render_rows: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly renderer_set_camera: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly renderer_set_light_cache: (a: number, b: number, c: number, d: number, e: number) => [number, number];
    readonly renderer_set_resolution: (a: number, b: number, c: number) => void;
    readonly renderer_update: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number) => [number, number, number];
    readonly renderer_warnings: (a: number) => [number, number];
    readonly renderer_width: (a: number) => number;
    readonly start: () => void;
    readonly wasm_bindgen_93199eb50c44eee0___convert__closures_____invoke___js_sys_53531f90e39ceec8___Function_fn_wasm_bindgen_93199eb50c44eee0___JsValue_____wasm_bindgen_93199eb50c44eee0___sys__Undefined___js_sys_53531f90e39ceec8___Function_fn_wasm_bindgen_93199eb50c44eee0___JsValue_____wasm_bindgen_93199eb50c44eee0___sys__Undefined_______true_: (a: number, b: number, c: any, d: any) => void;
    readonly wasm_bindgen_93199eb50c44eee0___convert__closures_____invoke___wasm_bindgen_93199eb50c44eee0___JsValue__core_608f92abc48d28da___result__Result_____wasm_bindgen_93199eb50c44eee0___JsError___true_: (a: number, b: number, c: any) => [number, number];
    readonly wasm_bindgen_93199eb50c44eee0___convert__closures_____invoke___wasm_bindgen_93199eb50c44eee0___sys__JsNullable_wgpu_40970a3fffd9015f___backend__webgpu__webgpu_sys__gen_GpuError__GpuError___core_608f92abc48d28da___result__Result_____wasm_bindgen_93199eb50c44eee0___JsError___true_: (a: number, b: number, c: any) => [number, number];
    readonly wasm_bindgen_93199eb50c44eee0___convert__closures_____invoke___wasm_bindgen_93199eb50c44eee0___sys__JsNullable_wgpu_40970a3fffd9015f___backend__webgpu__webgpu_sys__gen_GpuError__GpuError___core_608f92abc48d28da___result__Result_____wasm_bindgen_93199eb50c44eee0___JsError___true__86: (a: number, b: number, c: any) => [number, number];
    readonly wasm_bindgen_93199eb50c44eee0___convert__closures_____invoke___wasm_bindgen_93199eb50c44eee0___sys__JsNullable_wgpu_40970a3fffd9015f___backend__webgpu__webgpu_sys__gen_GpuError__GpuError___core_608f92abc48d28da___result__Result_____wasm_bindgen_93199eb50c44eee0___JsError___true__88: (a: number, b: number, c: any) => [number, number];
    readonly wasm_bindgen_93199eb50c44eee0___convert__closures_____invoke___wasm_bindgen_93199eb50c44eee0___sys__JsNullable_wgpu_40970a3fffd9015f___backend__webgpu__webgpu_sys__gen_GpuError__GpuError___core_608f92abc48d28da___result__Result_____wasm_bindgen_93199eb50c44eee0___JsError___true__89: (a: number, b: number, c: any) => [number, number];
    readonly wasm_bindgen_93199eb50c44eee0___convert__closures_____invoke___wgpu_40970a3fffd9015f___backend__webgpu__webgpu_sys__gen_GpuDeviceLostInfo__GpuDeviceLostInfo______true_: (a: number, b: number, c: any) => void;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_exn_store: (a: number) => void;
    readonly __externref_table_alloc: () => number;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_destroy_closure: (a: number, b: number) => void;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __externref_table_dealloc: (a: number) => void;
    readonly __externref_drop_slice: (a: number, b: number) => void;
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

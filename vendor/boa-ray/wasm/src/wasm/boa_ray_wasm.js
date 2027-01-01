/* @ts-self-types="./boa_ray_wasm.d.ts" */

/**
 * A bake's images as they stand: each atlas's irradiance (image 0) and directions (1 to 3).
 */
export class BakeImages {
    static __wrap(ptr) {
        const obj = Object.create(BakeImages.prototype);
        obj.__wbg_ptr = ptr;
        BakeImagesFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        BakeImagesFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_bakeimages_free(ptr, 0);
    }
    /**
     * Takes back what the denoiser made of it.
     * @param {number} image
     * @param {number} atlas
     * @param {Float32Array} clean
     */
    denoised(image, atlas, clean) {
        const ptr0 = passArrayF32ToWasm0(clean, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        wasm.bakeimages_denoised(this.__wbg_ptr, image, atlas, ptr0, len0);
    }
    /**
     * An atlas's image, RGB (a direction's x, y, z) row by row from v = 0.
     * @param {number} image
     * @param {number} atlas
     * @returns {Float32Array}
     */
    image(image, atlas) {
        const ret = wasm.bakeimages_image(this.__wbg_ptr, image, atlas);
        var v1 = getArrayF32FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    /**
     * Each texel: 0 empty, 1 baked, 2 filled from its neighbours.
     * @param {number} atlas
     * @returns {Uint8Array}
     */
    mask(atlas) {
        const ret = wasm.bakeimages_mask(this.__wbg_ptr, atlas);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * An image as a denoiser should take it ([`Baked::to_denoise`]).
     * @param {number} image
     * @param {number} atlas
     * @returns {Float32Array}
     */
    to_denoise(image, atlas) {
        const ret = wasm.bakeimages_to_denoise(this.__wbg_ptr, image, atlas);
        var v1 = getArrayF32FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
}
if (Symbol.dispose) BakeImages.prototype[Symbol.dispose] = BakeImages.prototype.free;

export class Baker {
    static __wrap(ptr) {
        const obj = Object.create(Baker.prototype);
        obj.__wbg_ptr = ptr;
        BakerFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        BakerFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_baker_free(ptr, 0);
    }
    /**
     * @returns {string}
     */
    adapter() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.baker_adapter(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * The texels that cover a surface.
     * @returns {number}
     */
    covered() {
        const ret = wasm.baker_covered(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * `atlases`: width and height of each. `node_names` the objects to bake, `node_parts` three numbers each (its atlas,
     * its UV channel, and whether its back is meant to be seen: 0 not said, 1 no, 2 yes), `node_rects` four each (scale u,
     * scale v, offset u, offset v). `live`: the lights drawn at run time, by name.
     * @param {string} vrscene
     * @param {string[]} names
     * @param {Uint32Array} sizes
     * @param {Uint8Array} blob
     * @param {Uint32Array} atlases
     * @param {string[]} node_names
     * @param {Uint32Array} node_parts
     * @param {Float32Array} node_rects
     * @param {string[]} live
     * @param {boolean} emission_live
     * @param {number} max_depth
     * @param {number} seed
     * @returns {Promise<Baker>}
     */
    static create(vrscene, names, sizes, blob, atlases, node_names, node_parts, node_rects, live, emission_live, max_depth, seed) {
        const ptr0 = passStringToWasm0(vrscene, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayJsValueToWasm0(names, wasm.__wbindgen_malloc);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArray32ToWasm0(sizes, wasm.__wbindgen_malloc);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passArray8ToWasm0(blob, wasm.__wbindgen_malloc);
        const len3 = WASM_VECTOR_LEN;
        const ptr4 = passArray32ToWasm0(atlases, wasm.__wbindgen_malloc);
        const len4 = WASM_VECTOR_LEN;
        const ptr5 = passArrayJsValueToWasm0(node_names, wasm.__wbindgen_malloc);
        const len5 = WASM_VECTOR_LEN;
        const ptr6 = passArray32ToWasm0(node_parts, wasm.__wbindgen_malloc);
        const len6 = WASM_VECTOR_LEN;
        const ptr7 = passArrayF32ToWasm0(node_rects, wasm.__wbindgen_malloc);
        const len7 = WASM_VECTOR_LEN;
        const ptr8 = passArrayJsValueToWasm0(live, wasm.__wbindgen_malloc);
        const len8 = WASM_VECTOR_LEN;
        const ret = wasm.baker_create(ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4, ptr5, len5, ptr6, len6, ptr7, len7, ptr8, len8, emission_live, max_depth, seed);
        return ret;
    }
    /**
     * The last steps, after any denoising: seams matched, gaps filled, the texels within `padding` of a chart marked.
     * @param {BakeImages} images
     * @param {number} padding
     */
    finish(images, padding) {
        _assertClass(images, BakeImages);
        wasm.baker_finish(this.__wbg_ptr, images.__wbg_ptr, padding);
    }
    /**
     * Whether all but a few of the texels are as clean as the last review asked.
     * @returns {boolean}
     */
    finished() {
        const ret = wasm.baker_finished(this.__wbg_ptr);
        return ret !== 0;
    }
    /**
     * @returns {number}
     */
    passes() {
        const ret = wasm.baker_passes(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * The light so far ([`BakeImages`]).
     * @returns {Promise<any>}
     */
    read() {
        const ret = wasm.baker_read(this.__wbg_ptr);
        return ret;
    }
    /**
     * Looks at the light so far and decides where the next passes go ([`boa_ray_gpu::Baker::review`]): the noise, or
     * undefined while it isn't known.
     * @param {number} wanted
     * @returns {Promise<any>}
     */
    review(wanted) {
        const ret = wasm.baker_review(this.__wbg_ptr, wanted);
        return ret;
    }
    /**
     * Queues `passes` passes: in each, a path from every texel and about as many from the lights.
     * @param {number} passes
     */
    run(passes) {
        const ret = wasm.baker_run(this.__wbg_ptr, passes);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * Once the passes queued so far are done.
     * @returns {Promise<any>}
     */
    settle() {
        const ret = wasm.baker_settle(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {string}
     */
    warnings() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.baker_warnings(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
}
if (Symbol.dispose) Baker.prototype[Symbol.dispose] = Baker.prototype.free;

/**
 * A picture's pixels, for [`GpuOutline::give`].
 */
export class DecodedPicture {
    static __wrap(ptr) {
        const obj = Object.create(DecodedPicture.prototype);
        obj.__wbg_ptr = ptr;
        DecodedPictureFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        DecodedPictureFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_decodedpicture_free(ptr, 0);
    }
    /**
     * @returns {boolean}
     */
    get float() {
        const ret = wasm.__wbg_get_decodedpicture_float(this.__wbg_ptr);
        return ret !== 0;
    }
    /**
     * @returns {number}
     */
    get height() {
        const ret = wasm.__wbg_get_decodedpicture_height(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {Uint8Array}
     */
    get pixels() {
        const ret = wasm.__wbg_get_decodedpicture_pixels(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * @returns {number}
     */
    get width() {
        const ret = wasm.__wbg_get_decodedpicture_width(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @param {boolean} arg0
     */
    set float(arg0) {
        wasm.__wbg_set_decodedpicture_float(this.__wbg_ptr, arg0);
    }
    /**
     * @param {number} arg0
     */
    set height(arg0) {
        wasm.__wbg_set_decodedpicture_height(this.__wbg_ptr, arg0);
    }
    /**
     * @param {Uint8Array} arg0
     */
    set pixels(arg0) {
        const ptr0 = passArray8ToWasm0(arg0, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        wasm.__wbg_set_decodedpicture_pixels(this.__wbg_ptr, ptr0, len0);
    }
    /**
     * @param {number} arg0
     */
    set width(arg0) {
        wasm.__wbg_set_decodedpicture_width(this.__wbg_ptr, arg0);
    }
}
if (Symbol.dispose) DecodedPicture.prototype[Symbol.dispose] = DecodedPicture.prototype.free;

/**
 * A picture's file, for another module to decode ([`decode_picture`]), and how its numbers are read.
 */
export class EncodedPicture {
    static __wrap(ptr) {
        const obj = Object.create(EncodedPicture.prototype);
        obj.__wbg_ptr = ptr;
        EncodedPictureFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        EncodedPictureFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_encodedpicture_free(ptr, 0);
    }
    /**
     * @returns {Uint8Array}
     */
    get bytes() {
        const ret = wasm.__wbg_get_encodedpicture_bytes(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * @returns {number}
     */
    get gamma() {
        const ret = wasm.__wbg_get_encodedpicture_gamma(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {string}
     */
    get path() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.__wbg_get_encodedpicture_path(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * @returns {number}
     */
    get space() {
        const ret = wasm.__wbg_get_encodedpicture_space(this.__wbg_ptr);
        return ret;
    }
    /**
     * @param {Uint8Array} arg0
     */
    set bytes(arg0) {
        const ptr0 = passArray8ToWasm0(arg0, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        wasm.__wbg_set_encodedpicture_bytes(this.__wbg_ptr, ptr0, len0);
    }
    /**
     * @param {number} arg0
     */
    set gamma(arg0) {
        wasm.__wbg_set_encodedpicture_gamma(this.__wbg_ptr, arg0);
    }
    /**
     * @param {string} arg0
     */
    set path(arg0) {
        const ptr0 = passStringToWasm0(arg0, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        wasm.__wbg_set_encodedpicture_path(this.__wbg_ptr, ptr0, len0);
    }
    /**
     * @param {number} arg0
     */
    set space(arg0) {
        wasm.__wbg_set_encodedpicture_space(this.__wbg_ptr, arg0);
    }
}
if (Symbol.dispose) EncodedPicture.prototype[Symbol.dispose] = EncodedPicture.prototype.free;

/**
 * A scene before its pictures are decoded, which takes most of the time where they are large. A page can have other workers
 * decode them ([`GpuOutline::picture`], [`GpuOutline::give`]), and what the scene will compile is known without them
 * ([`GpuOutline::read`]), so that can be under way too when [`GpuScene::of`] reads the scene whole.
 */
export class GpuOutline {
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        GpuOutlineFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_gpuoutline_free(ptr, 0);
    }
    /**
     * A picture decoded apart; one never given is decoded with the rest of the scene.
     * @param {number} i
     * @param {number} width
     * @param {number} height
     * @param {boolean} float
     * @param {Uint8Array} pixels
     */
    give(i, width, height, float, pixels) {
        const ptr0 = passArray8ToWasm0(pixels, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.gpuoutline_give(this.__wbg_ptr, i, width, height, float, ptr0, len0);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * As [`GpuScene::new`] takes them; fails only where the scene doesn't parse.
     * @param {string} vrscene
     * @param {string[]} names
     * @param {Uint32Array} sizes
     * @param {Uint8Array} blob
     * @param {number} max_depth
     * @param {boolean} outright
     */
    constructor(vrscene, names, sizes, blob, max_depth, outright) {
        const ptr0 = passStringToWasm0(vrscene, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayJsValueToWasm0(names, wasm.__wbindgen_malloc);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArray32ToWasm0(sizes, wasm.__wbindgen_malloc);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passArray8ToWasm0(blob, wasm.__wbindgen_malloc);
        const len3 = WASM_VECTOR_LEN;
        const ret = wasm.gpuoutline_new(ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, max_depth, outright);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        this.__wbg_ptr = ret[0];
        GpuOutlineFinalization.register(this, this.__wbg_ptr, this);
        return this;
    }
    /**
     * @param {number} i
     * @returns {EncodedPicture | undefined}
     */
    picture(i) {
        const ret = wasm.gpuoutline_picture(this.__wbg_ptr, i);
        return ret === 0 ? undefined : EncodedPicture.__wrap(ret);
    }
    /**
     * How many pictures are worth decoding apart; 0 where the scene is as quickly read whole, without the steps below.
     * @returns {number}
     */
    pictures() {
        const ret = wasm.gpuoutline_pictures(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * Reads the scene but for its pictures, and gives what it will compile as [`GpuScene::wanted`] does: the same, for
     * nearly every scene. Empty where the kernel can't render it: reading it whole then says why.
     * @returns {string[]}
     */
    read() {
        const ret = wasm.gpuoutline_read(this.__wbg_ptr);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v1 = getArrayJsValueFromWasm0(ret[0], ret[1]);
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
}
if (Symbol.dispose) GpuOutline.prototype[Symbol.dispose] = GpuOutline.prototype.free;

export class GpuRenderer {
    static __wrap(ptr) {
        const obj = Object.create(GpuRenderer.prototype);
        obj.__wbg_ptr = ptr;
        GpuRendererFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        GpuRendererFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_gpurenderer_free(ptr, 0);
    }
    /**
     * The GPU it runs on.
     * @returns {string}
     */
    adapter() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.gpurenderer_adapter(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * The kernel the scene will need once it has a code map, where that isn't compiled (as [`GpuScene::wanted`] gives it):
     * for a page to compile when an editor for them opens, then [`GpuRenderer::hold_ahead`].
     * @returns {string[]}
     */
    ahead() {
        const ret = wasm.gpurenderer_ahead(this.__wbg_ptr);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v1 = getArrayJsValueFromWasm0(ret[0], ret[1]);
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    /**
     * Sends the scene [`GpuRenderer::stage`] made ready, and starts the frame again once the promise resolves (to whether
     * a tree was built). With nothing staged it does nothing.
     * @returns {Promise<any>}
     */
    apply() {
        const ret = wasm.gpurenderer_apply(this.__wbg_ptr);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return takeFromExternrefTable0(ret[0]);
    }
    /**
     * The kernel the scene would render faster on, its code maps built in instead of interpreted (as [`GpuScene::wanted`]
     * gives it; empty where it runs on it already): for the page to compile apart, then [`GpuRenderer::take_better`].
     * @returns {string[]}
     */
    better() {
        const ret = wasm.gpurenderer_better(this.__wbg_ptr);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v1 = getArrayJsValueFromWasm0(ret[0], ret[1]);
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    /**
     * Whether that will be compiled in: false where the scene stays interpreted, its maps being too much code to compile.
     * @returns {boolean}
     */
    compiles() {
        const ret = wasm.gpurenderer_compiles(this.__wbg_ptr);
        return ret !== 0;
    }
    /**
     * A renderer for `vrscene` and the files it names (as [`crate::Renderer`]'s constructor takes them), on
     * the page's GPU. Fails without WebGPU, or when the scene is unsupported.
     * @param {string} vrscene
     * @param {string[]} names
     * @param {Uint32Array} sizes
     * @param {Uint8Array} blob
     * @param {number} max_depth
     * @returns {Promise<GpuRenderer>}
     */
    static create(vrscene, names, sizes, blob, max_depth) {
        const ptr0 = passStringToWasm0(vrscene, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayJsValueToWasm0(names, wasm.__wbindgen_malloc);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArray32ToWasm0(sizes, wasm.__wbindgen_malloc);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passArray8ToWasm0(blob, wasm.__wbindgen_malloc);
        const len3 = WASM_VECTOR_LEN;
        const ret = wasm.gpurenderer_create(ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, max_depth);
        return ret;
    }
    /**
     * @returns {number}
     */
    height() {
        const ret = wasm.gpurenderer_height(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * Takes [`GpuRenderer::ahead`]'s kernel in, for the first code map to find.
     * @returns {Promise<any>}
     */
    hold_ahead() {
        const ret = wasm.gpurenderer_hold_ahead(this.__wbg_ptr);
        return ret;
    }
    /**
     * How many parts a pass goes in, a submission each: more than 1 where the scene's code maps are heavy. Then it is
     * rendered with [`GpuRenderer::part`], as many times, instead of [`GpuRenderer::step`].
     * @returns {number}
     */
    in_parts() {
        const ret = wasm.gpurenderer_in_parts(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * Whether it interprets the scene's code maps, until [`GpuRenderer::take_better`].
     * @returns {boolean}
     */
    interprets() {
        const ret = wasm.gpurenderer_interprets(this.__wbg_ptr);
        return ret !== 0;
    }
    /**
     * The frame so far, left on the GPU: its `GPUDevice`, the `GPUBuffer` of its sums, that of its connections' sums
     * (undefined without), and numbers: how many passes those hold, the exposure (3), then the pixel filter's weights. Work
     * queued on the device after this sees every pass submitted before.
     * @returns {Array<any>}
     */
    on_card() {
        const ret = wasm.gpurenderer_on_card(this.__wbg_ptr);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return takeFromExternrefTable0(ret[0]);
    }
    /**
     * The renderer for a scene made ready ([`GpuScene::new`]), its pipelines compiled first where the page can.
     * @param {GpuScene} scene
     * @returns {Promise<GpuRenderer>}
     */
    static open(scene) {
        _assertClass(scene, GpuScene);
        var ptr0 = scene.__destroy_into_raw();
        const ret = wasm.gpurenderer_open(ptr0);
        return ret;
    }
    /**
     * Renders the next part of a pass and waits for it: a promise of whether that was the pass's last. An edit between two
     * drops the pass.
     * @returns {Promise<any>}
     */
    part() {
        const ret = wasm.gpurenderer_part(this.__wbg_ptr);
        return ret;
    }
    /**
     * Passes in the frame since it last started again.
     * @returns {number}
     */
    passes() {
        const ret = wasm.gpurenderer_passes(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * What is wrong with the scene's code maps, and the MaterialX graphs left out, as [`crate::Renderer::problems`] gives it.
     * @returns {string}
     */
    problems() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.gpurenderer_problems(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * The frame so far, once what is submitted is done: a promise of four `Float32Array`s, linear RGB (exposure and the
     * scene's pixel filter applied), straight alpha, and the denoiser's albedo and normal, empty without `guides`. Await
     * it before anything else.
     * @param {boolean} guides
     * @returns {Promise<any>}
     */
    read_planes(guides) {
        const ret = wasm.gpurenderer_read_planes(this.__wbg_ptr, guides);
        return ret;
    }
    /**
     * Starts the frame again.
     */
    reset() {
        const ret = wasm.gpurenderer_reset(this.__wbg_ptr);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * Moves the camera as [`crate::Renderer::set_camera`] does, and starts the frame again.
     * @param {Float32Array} transform
     * @param {number} fov
     * @param {number} shift_x
     * @param {number} shift_y
     */
    set_camera(transform, fov, shift_x, shift_y) {
        const ptr0 = passArrayF32ToWasm0(transform, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.gpurenderer_set_camera(this.__wbg_ptr, ptr0, len0, fov, shift_x, shift_y);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * Renders at another size, the frame the same, from the start.
     * @param {number} width
     * @param {number} height
     */
    set_resolution(width, height) {
        const ret = wasm.gpurenderer_set_resolution(this.__wbg_ptr, width, height);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * A promise of what was submitted by now being done. The renderer isn't held meanwhile: more can be submitted.
     * @returns {Promise<any>}
     */
    settled() {
        const ret = wasm.gpurenderer_settled(this.__wbg_ptr);
        return ret;
    }
    /**
     * The first half of [`GpuRenderer::update`]: the edit made and the scene made ready, the renderer still on the scene
     * before it, which it can go on rendering. Gives what isn't compiled yet of what the edited scene needs (as
     * [`GpuScene::wanted`] does; empty for nothing), for the page to compile apart first; [`GpuRenderer::apply`] then sends
     * the scene. A feature the scene didn't have before (a map, a fog, a volume) asks for another kernel, and compiling it
     * in wgpu's own way held the browser's GPU process meanwhile. Edits staged one after another are sent together.
     * @param {string} text
     * @param {string[] | null | undefined} removed
     * @param {string[]} names
     * @param {Uint32Array} sizes
     * @param {Uint8Array} blob
     * @returns {string[]}
     */
    stage(text, removed, names, sizes, blob) {
        const ptr0 = passStringToWasm0(text, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        var ptr1 = isLikeNone(removed) ? 0 : passArrayJsValueToWasm0(removed, wasm.__wbindgen_malloc);
        var len1 = WASM_VECTOR_LEN;
        const ptr2 = passArrayJsValueToWasm0(names, wasm.__wbindgen_malloc);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passArray32ToWasm0(sizes, wasm.__wbindgen_malloc);
        const len3 = WASM_VECTOR_LEN;
        const ptr4 = passArray8ToWasm0(blob, wasm.__wbindgen_malloc);
        const len4 = WASM_VECTOR_LEN;
        const ret = wasm.gpurenderer_stage(this.__wbg_ptr, ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v6 = getArrayJsValueFromWasm0(ret[0], ret[1]);
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v6;
    }
    /**
     * Submits the next of `passes` passes, about `room` samples of them at most ([`boa_ray_gpu::GpuRenderer::step`]); returns
     * at once. False once the device is lost: the next read says why.
     * @param {number} passes
     * @param {number} room
     * @returns {boolean}
     */
    step(passes, room) {
        const ret = wasm.gpurenderer_step(this.__wbg_ptr, passes, room);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return ret[0] !== 0;
    }
    /**
     * Changes over to it, the frame going on from where it is. Refused, the renderer stays on the kernel it has.
     * @returns {Promise<any>}
     */
    take_better() {
        const ret = wasm.gpurenderer_take_better(this.__wbg_ptr);
        return ret;
    }
    /**
     * What the scene uses that the GPU kernel doesn't do yet, one item a line; empty when it renders it.
     * @param {string} vrscene
     * @param {string[]} names
     * @param {Uint32Array} sizes
     * @param {Uint8Array} blob
     * @returns {string}
     */
    static unsupported(vrscene, names, sizes, blob) {
        let deferred6_0;
        let deferred6_1;
        try {
            const ptr0 = passStringToWasm0(vrscene, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayJsValueToWasm0(names, wasm.__wbindgen_malloc);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passArray32ToWasm0(sizes, wasm.__wbindgen_malloc);
            const len2 = WASM_VECTOR_LEN;
            const ptr3 = passArray8ToWasm0(blob, wasm.__wbindgen_malloc);
            const len3 = WASM_VECTOR_LEN;
            const ret = wasm.gpurenderer_unsupported(ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3);
            var ptr5 = ret[0];
            var len5 = ret[1];
            if (ret[3]) {
                ptr5 = 0; len5 = 0;
                throw takeFromExternrefTable0(ret[2]);
            }
            deferred6_0 = ptr5;
            deferred6_1 = len5;
            return getStringFromWasm0(ptr5, len5);
        } finally {
            wasm.__wbindgen_free(deferred6_0, deferred6_1, 1);
        }
    }
    /**
     * Edits the scene as [`crate::Renderer::update`] does, and starts the frame again once the promise resolves (to
     * whether a tree was built). What didn't change stays on the GPU: an object moved in a heavy scene sends that object.
     * An edit the GPU kernel can't render is refused, saying why, and the scene stays as it was; await the promise
     * before anything else.
     * @param {string} text
     * @param {string[] | null | undefined} removed
     * @param {string[]} names
     * @param {Uint32Array} sizes
     * @param {Uint8Array} blob
     * @returns {Promise<any>}
     */
    update(text, removed, names, sizes, blob) {
        const ptr0 = passStringToWasm0(text, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        var ptr1 = isLikeNone(removed) ? 0 : passArrayJsValueToWasm0(removed, wasm.__wbindgen_malloc);
        var len1 = WASM_VECTOR_LEN;
        const ptr2 = passArrayJsValueToWasm0(names, wasm.__wbindgen_malloc);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passArray32ToWasm0(sizes, wasm.__wbindgen_malloc);
        const len3 = WASM_VECTOR_LEN;
        const ptr4 = passArray8ToWasm0(blob, wasm.__wbindgen_malloc);
        const len4 = WASM_VECTOR_LEN;
        const ret = wasm.gpurenderer_update(this.__wbg_ptr, ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return takeFromExternrefTable0(ret[0]);
    }
    /**
     * What translating the scene warned about, one a line.
     * @returns {string}
     */
    warnings() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.gpurenderer_warnings(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * @returns {number}
     */
    width() {
        const ret = wasm.gpurenderer_width(this.__wbg_ptr);
        return ret >>> 0;
    }
}
if (Symbol.dispose) GpuRenderer.prototype[Symbol.dispose] = GpuRenderer.prototype.free;

/**
 * A scene read and made ready for the GPU, before any GPU is asked for: what [`GpuRenderer::open`] takes, and what it will
 * compile ([`GpuScene::wanted`]), so a page can compile it first without holding the browser's GPU process.
 */
export class GpuScene {
    static __wrap(ptr) {
        const obj = Object.create(GpuScene.prototype);
        obj.__wbg_ptr = ptr;
        GpuSceneFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        GpuSceneFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_gpuscene_free(ptr, 0);
    }
    /**
     * `vrscene` and the files it names (as [`crate::Renderer`]'s constructor takes them), read and made ready. Fails when
     * the GPU kernel can't render it, saying why; `outright`, a MaterialX graph it can't draw is magenta instead, now and
     * after each edit, and named among the problems.
     * @param {string} vrscene
     * @param {string[]} names
     * @param {Uint32Array} sizes
     * @param {Uint8Array} blob
     * @param {number} max_depth
     * @param {boolean} outright
     */
    constructor(vrscene, names, sizes, blob, max_depth, outright) {
        const ptr0 = passStringToWasm0(vrscene, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayJsValueToWasm0(names, wasm.__wbindgen_malloc);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArray32ToWasm0(sizes, wasm.__wbindgen_malloc);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passArray8ToWasm0(blob, wasm.__wbindgen_malloc);
        const len3 = WASM_VECTOR_LEN;
        const ret = wasm.gpuscene_new(ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, max_depth, outright);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        this.__wbg_ptr = ret[0];
        GpuSceneFinalization.register(this, this.__wbg_ptr, this);
        return this;
    }
    /**
     * The scene of an outline, whole.
     * @param {GpuOutline} outline
     * @returns {GpuScene}
     */
    static of(outline) {
        _assertClass(outline, GpuOutline);
        var ptr0 = outline.__destroy_into_raw();
        const ret = wasm.gpuscene_of(ptr0);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return GpuScene.__wrap(ret[0]);
    }
    /**
     * What the renderer will compile: the kernel's WGSL, then its pipelines as JSON, `[{ "entry": "main", "constants": {} },
     * ...]`.
     * @returns {string[]}
     */
    wanted() {
        const ret = wasm.gpuscene_wanted(this.__wbg_ptr);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v1 = getArrayJsValueFromWasm0(ret[0], ret[1]);
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
}
if (Symbol.dispose) GpuScene.prototype[Symbol.dispose] = GpuScene.prototype.free;

export class Renderer {
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        RendererFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_renderer_free(ptr, 0);
    }
    /**
     * The scene's pixel filter as weights along one axis, to convolve the finished image with:
     * `render_rows` samples each pixel over its own area (see `boa_ray_cpu::PixelKernel`).
     * @returns {Float32Array}
     */
    filter_kernel() {
        const ret = wasm.renderer_filter_kernel(this.__wbg_ptr);
        var v1 = getArrayF32FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    /**
     * @returns {number}
     */
    height() {
        const ret = wasm.renderer_height(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * Part `part` of `parts` of the scene's light cache, as bytes for [`Renderer::set_light_cache`];
     * undefined when the scene asks for no light cache. Every worker builds the same parts from the
     * same scene: the paths are seeded by their index.
     * @param {number} part
     * @param {number} parts
     * @returns {Uint8Array | undefined}
     */
    light_cache_part(part, parts) {
        const ret = wasm.renderer_light_cache_part(this.__wbg_ptr, part, parts);
        let v1;
        if (ret[0] !== 0) {
            v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        }
        return v1;
    }
    /**
     * A renderer for `vrscene`, with the bitmaps it names (see [`files_of`]).
     * @param {string} vrscene
     * @param {string[]} names
     * @param {Uint32Array} sizes
     * @param {Uint8Array} blob
     */
    constructor(vrscene, names, sizes, blob) {
        const ptr0 = passStringToWasm0(vrscene, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayJsValueToWasm0(names, wasm.__wbindgen_malloc);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArray32ToWasm0(sizes, wasm.__wbindgen_malloc);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passArray8ToWasm0(blob, wasm.__wbindgen_malloc);
        const len3 = WASM_VECTOR_LEN;
        const ret = wasm.renderer_new(ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        this.__wbg_ptr = ret[0];
        RendererFinalization.register(this, this.__wbg_ptr, this);
        return this;
    }
    /**
     * What is wrong with the scene's code maps, as JSON: `[{ "map": "marble", "line": 4, "column": 20, "message": "..." }]`.
     * @returns {string}
     */
    problems() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.renderer_problems(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * Rows `y0..y1` at `samples` per pixel with this pass's `seed`: `boa_ray_cpu::ROW_STRIDE` (17) floats
     * per pixel, as `boa_ray_cpu::render_rows` lays them out: linear RGBA (straight alpha), albedo and
     * normal for the denoiser, then the alpha's parts, to sum over passes before dividing.
     * @param {number} y0
     * @param {number} y1
     * @param {number} samples
     * @param {number} seed
     * @param {number} max_depth
     * @returns {Float32Array}
     */
    render_rows(y0, y1, samples, seed, max_depth) {
        const ret = wasm.renderer_render_rows(this.__wbg_ptr, y0, y1, samples, seed, max_depth);
        var v1 = getArrayF32FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    /**
     * Moves the camera without touching the rest of the scene. `transform` is the camera's placement
     * in the scene's own axes as a `.vrscene` writes it: its X, Y and Z axes, then its position (12
     * numbers); it looks down its −Z with +Y up. `fov` is the horizontal field of view in radians;
     * `shift_x`, `shift_y` move the frame by fractions of its width and height, positive right and
     * up, so the subject moves left and down, as three's `setViewOffset(1, 1, x, -y, 1, 1)` does. 3ds Max's Lens Shift and V-Ray's `horizontal_offset` and
     * `vertical_offset` have the opposite sign, and measure the vertical shift in frame widths.
     * @param {Float32Array} transform
     * @param {number} fov
     * @param {number} shift_x
     * @param {number} shift_y
     */
    set_camera(transform, fov, shift_x, shift_y) {
        const ptr0 = passArrayF32ToWasm0(transform, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.renderer_set_camera(this.__wbg_ptr, ptr0, len0, fov, shift_x, shift_y);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * Reads the light cache from all its parts (`sizes[i]` bytes each, one after another in
     * `blob`); with none, renders without one.
     * @param {Uint32Array} sizes
     * @param {Uint8Array} blob
     */
    set_light_cache(sizes, blob) {
        const ptr0 = passArray32ToWasm0(sizes, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArray8ToWasm0(blob, wasm.__wbindgen_malloc);
        const len1 = WASM_VECTOR_LEN;
        const ret = wasm.renderer_set_light_cache(this.__wbg_ptr, ptr0, len0, ptr1, len1);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * Renders at another size, for a coarse image while the view moves; the frame stays the same
     * (the horizontal field of view is kept, so keep the aspect ratio too).
     * @param {number} width
     * @param {number} height
     */
    set_resolution(width, height) {
        wasm.renderer_set_resolution(this.__wbg_ptr, width, height);
    }
    /**
     * Edits the scene. `text` is the whole edited `.vrscene`; or, with `removed`, only the plugins that changed or are
     * new, each in full, and `removed` the names of those that are gone (the rest stays as it was, the camera
     * [`Renderer::set_camera`] placed included). Bitmaps sent here are added to (or replace) those
     * already sent, so an edit that changes no bitmap sends none, and the others aren't decoded
     * again; files the edited scene no longer names are dropped. The BVH is kept when the geometry is
     * unchanged; returns whether it was rebuilt.
     * @param {string} text
     * @param {string[] | null | undefined} removed
     * @param {string[]} names
     * @param {Uint32Array} sizes
     * @param {Uint8Array} blob
     * @returns {boolean}
     */
    update(text, removed, names, sizes, blob) {
        const ptr0 = passStringToWasm0(text, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        var ptr1 = isLikeNone(removed) ? 0 : passArrayJsValueToWasm0(removed, wasm.__wbindgen_malloc);
        var len1 = WASM_VECTOR_LEN;
        const ptr2 = passArrayJsValueToWasm0(names, wasm.__wbindgen_malloc);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passArray32ToWasm0(sizes, wasm.__wbindgen_malloc);
        const len3 = WASM_VECTOR_LEN;
        const ptr4 = passArray8ToWasm0(blob, wasm.__wbindgen_malloc);
        const len4 = WASM_VECTOR_LEN;
        const ret = wasm.renderer_update(this.__wbg_ptr, ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return ret[0] !== 0;
    }
    /**
     * What the translation skipped or approximated, one warning per line.
     * @returns {string}
     */
    warnings() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.renderer_warnings(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * @returns {number}
     */
    width() {
        const ret = wasm.renderer_width(this.__wbg_ptr);
        return ret >>> 0;
    }
}
if (Symbol.dispose) Renderer.prototype[Symbol.dispose] = Renderer.prototype.free;

/**
 * Decodes a picture of a scene another module is reading.
 * @param {string} path
 * @param {number} space
 * @param {number} gamma
 * @param {Uint8Array} bytes
 * @returns {DecodedPicture}
 */
export function decode_picture(path, space, gamma, bytes) {
    const ptr0 = passStringToWasm0(path, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArray8ToWasm0(bytes, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ret = wasm.decode_picture(ptr0, len0, space, gamma, ptr1, len1);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return DecodedPicture.__wrap(ret[0]);
}

/**
 * Why the module ended, when it ended with a trap: the last panic's message, or empty for a trap without one, which
 * is memory that ran out (an allocation that fails aborts without a panic).
 * @returns {string}
 */
export function last_panic() {
    let deferred1_0;
    let deferred1_1;
    try {
        const ret = wasm.last_panic();
        deferred1_0 = ret[0];
        deferred1_1 = ret[1];
        return getStringFromWasm0(ret[0], ret[1]);
    } finally {
        wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
    }
}

/**
 * Asks what the page's GPU lets a kernel bind: before a scene is read, whose kernel is written for it.
 * @returns {Promise<void>}
 */
export function look_at_gpu() {
    const ret = wasm.look_at_gpu();
    return ret;
}

/**
 * The module's memory, in bytes: near 4 GB (or the browser's own cap) when a trap was memory running out.
 * @returns {number}
 */
export function memory_bytes() {
    const ret = wasm.memory_bytes();
    return ret;
}

/**
 * Each panic's message kept and written to the console, before the trap that ends the module.
 */
export function start() {
    wasm.start();
}
function __wbg_get_imports() {
    const import0 = {
        __proto__: null,
        __wbg_Error_30c8987f7c2ed4e2: function(arg0, arg1) {
            const ret = Error(getStringFromWasm0(arg0, arg1));
            return ret;
        },
        __wbg_Window_512b235d4e0edc25: function(arg0) {
            const ret = arg0.Window;
            return ret;
        },
        __wbg_WorkerGlobalScope_1a18667bf715965a: function(arg0) {
            const ret = arg0.WorkerGlobalScope;
            return ret;
        },
        __wbg___wbindgen_debug_string_4687d8d8c2017d52: function(arg0, arg1) {
            const ret = debugString(arg1);
            const ptr1 = passStringToWasm0(ret, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len1 = WASM_VECTOR_LEN;
            getDataViewMemory0().setInt32(arg0 + 4 * 1, len1, true);
            getDataViewMemory0().setInt32(arg0 + 4 * 0, ptr1, true);
        },
        __wbg___wbindgen_is_function_1f9d30630b8b1d3d: function(arg0) {
            const ret = typeof(arg0) === 'function';
            return ret;
        },
        __wbg___wbindgen_is_null_e343b7d08827ba72: function(arg0) {
            const ret = arg0 === null;
            return ret;
        },
        __wbg___wbindgen_is_undefined_8865fb403f8fe9d8: function(arg0) {
            const ret = arg0 === undefined;
            return ret;
        },
        __wbg___wbindgen_string_get_0380ccaa2f57f0d9: function(arg0, arg1) {
            const obj = arg1;
            const ret = typeof(obj) === 'string' ? obj : undefined;
            var ptr1 = isLikeNone(ret) ? 0 : passStringToWasm0(ret, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            var len1 = WASM_VECTOR_LEN;
            getDataViewMemory0().setInt32(arg0 + 4 * 1, len1, true);
            getDataViewMemory0().setInt32(arg0 + 4 * 0, ptr1, true);
        },
        __wbg___wbindgen_throw_41e9ee4f547fc59a: function(arg0, arg1) {
            throw new Error(getStringFromWasm0(arg0, arg1));
        },
        __wbg__wbg_cb_unref_dcc1a90847f04c41: function(arg0) {
            arg0._wbg_cb_unref();
        },
        __wbg_bakeimages_new: function(arg0) {
            const ret = BakeImages.__wrap(arg0);
            return ret;
        },
        __wbg_baker_new: function(arg0) {
            const ret = Baker.__wrap(arg0);
            return ret;
        },
        __wbg_beginComputePass_217b869c92423fd3: function(arg0, arg1) {
            const ret = arg0.beginComputePass(arg1);
            return ret;
        },
        __wbg_call_187d372bd5fdd4aa: function() { return handleError(function (arg0, arg1, arg2) {
            const ret = arg0.call(arg1, arg2);
            return ret;
        }, arguments); },
        __wbg_clearBuffer_1e3222818279d144: function(arg0, arg1, arg2, arg3) {
            arg0.clearBuffer(arg1, arg2, arg3);
        },
        __wbg_clearBuffer_f85355bcc2ac4155: function(arg0, arg1, arg2) {
            arg0.clearBuffer(arg1, arg2);
        },
        __wbg_configure_0d5bf431c148134d: function() { return handleError(function (arg0, arg1) {
            arg0.configure(arg1);
        }, arguments); },
        __wbg_constructor_076176ce0f386e16: function(arg0) {
            const ret = arg0.constructor;
            return ret;
        },
        __wbg_copyBufferToBuffer_41f9c756a162fa5c: function() { return handleError(function (arg0, arg1, arg2, arg3, arg4, arg5) {
            arg0.copyBufferToBuffer(arg1, arg2, arg3, arg4, arg5);
        }, arguments); },
        __wbg_copyBufferToBuffer_57bbfe96bac288c3: function() { return handleError(function (arg0, arg1, arg2, arg3, arg4) {
            arg0.copyBufferToBuffer(arg1, arg2, arg3, arg4);
        }, arguments); },
        __wbg_createBindGroup_e6598a031aa86476: function(arg0, arg1) {
            const ret = arg0.createBindGroup(arg1);
            return ret;
        },
        __wbg_createBuffer_52a598cd0be1ba7e: function() { return handleError(function (arg0, arg1) {
            const ret = arg0.createBuffer(arg1);
            return ret;
        }, arguments); },
        __wbg_createCommandEncoder_2bf53c21b5947b1d: function(arg0, arg1) {
            const ret = arg0.createCommandEncoder(arg1);
            return ret;
        },
        __wbg_createComputePipeline_52bc43fee5ce6adb: function(arg0, arg1) {
            const ret = arg0.createComputePipeline(arg1);
            return ret;
        },
        __wbg_createShaderModule_e97d2748d02dfa91: function(arg0, arg1) {
            const ret = arg0.createShaderModule(arg1);
            return ret;
        },
        __wbg_description_f595ec54800f713a: function(arg0, arg1) {
            const ret = arg1.description;
            const ptr1 = passStringToWasm0(ret, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len1 = WASM_VECTOR_LEN;
            getDataViewMemory0().setInt32(arg0 + 4 * 1, len1, true);
            getDataViewMemory0().setInt32(arg0 + 4 * 0, ptr1, true);
        },
        __wbg_dispatchWorkgroups_cc6e45e0753d875d: function(arg0, arg1, arg2, arg3) {
            arg0.dispatchWorkgroups(arg1 >>> 0, arg2 >>> 0, arg3 >>> 0);
        },
        __wbg_done_b41a1d26cdb37fb6: function(arg0) {
            const ret = arg0.done;
            return ret;
        },
        __wbg_end_aca75d4ac2b04bad: function(arg0) {
            arg0.end();
        },
        __wbg_error_8d16a9d499834f74: function(arg0, arg1) {
            console.error(getStringFromWasm0(arg0, arg1));
        },
        __wbg_features_a6cc5854b8458274: function(arg0) {
            const ret = arg0.features;
            return ret;
        },
        __wbg_finish_19a97d34cce03dd8: function(arg0, arg1) {
            const ret = arg0.finish(arg1);
            return ret;
        },
        __wbg_finish_8642c0ffd4348612: function(arg0) {
            const ret = arg0.finish();
            return ret;
        },
        __wbg_getBindGroupLayout_4b08ca69637ed0b7: function(arg0, arg1) {
            const ret = arg0.getBindGroupLayout(arg1 >>> 0);
            return ret;
        },
        __wbg_getCompilationInfo_c8b892eed2052873: function(arg0) {
            const ret = arg0.getCompilationInfo();
            return ret;
        },
        __wbg_getContext_e567868594d2e0c6: function() { return handleError(function (arg0, arg1, arg2) {
            const ret = arg0.getContext(getStringFromWasm0(arg1, arg2));
            return isLikeNone(ret) ? 0 : addToExternrefTable0(ret);
        }, arguments); },
        __wbg_getMappedRange_51cdc4cd7cc01b0d: function() { return handleError(function (arg0, arg1, arg2) {
            const ret = arg0.getMappedRange(arg1, arg2);
            return ret;
        }, arguments); },
        __wbg_get_6c896e0571ddae51: function(arg0, arg1) {
            const ret = arg0[arg1 >>> 0];
            return ret;
        },
        __wbg_gpu_185f2ca6dfcc5c38: function(arg0) {
            const ret = arg0.gpu;
            return ret;
        },
        __wbg_gpurenderer_new: function(arg0) {
            const ret = GpuRenderer.__wrap(arg0);
            return ret;
        },
        __wbg_info_6387eff5170e118a: function(arg0) {
            const ret = arg0.info;
            return ret;
        },
        __wbg_instanceof_GpuInternalError_2236317d7ec8e655: function(arg0) {
            let result;
            try {
                result = arg0 instanceof GPUInternalError;
            } catch (_) {
                result = false;
            }
            const ret = result;
            return ret;
        },
        __wbg_instanceof_GpuOutOfMemoryError_d1b0bcdbd28180a3: function(arg0) {
            let result;
            try {
                result = arg0 instanceof GPUOutOfMemoryError;
            } catch (_) {
                result = false;
            }
            const ret = result;
            return ret;
        },
        __wbg_instanceof_GpuValidationError_ed083b8686f5969d: function(arg0) {
            let result;
            try {
                result = arg0 instanceof GPUValidationError;
            } catch (_) {
                result = false;
            }
            const ret = result;
            return ret;
        },
        __wbg_isFallbackAdapter_3c128ef0fc838f1e: function(arg0) {
            const ret = arg0.isFallbackAdapter;
            return ret;
        },
        __wbg_label_c172d436d97727a4: function(arg0, arg1) {
            const ret = arg1.label;
            const ptr1 = passStringToWasm0(ret, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len1 = WASM_VECTOR_LEN;
            getDataViewMemory0().setInt32(arg0 + 4 * 1, len1, true);
            getDataViewMemory0().setInt32(arg0 + 4 * 0, ptr1, true);
        },
        __wbg_length_7f3c00c40364105e: function(arg0) {
            const ret = arg0.length;
            return ret;
        },
        __wbg_length_c4a6590bbae61088: function(arg0) {
            const ret = arg0.length;
            return ret;
        },
        __wbg_length_d4bdea10311bd9cf: function(arg0) {
            const ret = arg0.length;
            return ret;
        },
        __wbg_limits_87ea524684bfc1b5: function(arg0) {
            const ret = arg0.limits;
            return ret;
        },
        __wbg_limits_beae4768c0e6245c: function(arg0) {
            const ret = arg0.limits;
            return ret;
        },
        __wbg_lineNum_1546bf9c75380699: function(arg0) {
            const ret = arg0.lineNum;
            return ret;
        },
        __wbg_linePos_61c49df559e892bc: function(arg0) {
            const ret = arg0.linePos;
            return ret;
        },
        __wbg_lost_6a7793924c03e0a2: function(arg0) {
            const ret = arg0.lost;
            return ret;
        },
        __wbg_mapAsync_ce2b6eca2cec92cb: function(arg0, arg1, arg2, arg3) {
            const ret = arg0.mapAsync(arg1 >>> 0, arg2, arg3);
            return ret;
        },
        __wbg_maxBindGroupsPlusVertexBuffers_664d24ad45ca5937: function(arg0) {
            const ret = arg0.maxBindGroupsPlusVertexBuffers;
            return ret;
        },
        __wbg_maxBindGroups_f9d9c431270aa4c8: function(arg0) {
            const ret = arg0.maxBindGroups;
            return ret;
        },
        __wbg_maxBindingsPerBindGroup_0f71aa1ebdd0c7a3: function(arg0) {
            const ret = arg0.maxBindingsPerBindGroup;
            return ret;
        },
        __wbg_maxBufferSize_4ec41f3d2b3bfe6b: function(arg0) {
            const ret = arg0.maxBufferSize;
            return ret;
        },
        __wbg_maxColorAttachmentBytesPerSample_facb74c74c3f5a80: function(arg0) {
            const ret = arg0.maxColorAttachmentBytesPerSample;
            return ret;
        },
        __wbg_maxColorAttachments_4536adac8d39b570: function(arg0) {
            const ret = arg0.maxColorAttachments;
            return ret;
        },
        __wbg_maxComputeInvocationsPerWorkgroup_c8fec4caeecefaef: function(arg0) {
            const ret = arg0.maxComputeInvocationsPerWorkgroup;
            return ret;
        },
        __wbg_maxComputeWorkgroupSizeX_a1c4a2cf177fa1e4: function(arg0) {
            const ret = arg0.maxComputeWorkgroupSizeX;
            return ret;
        },
        __wbg_maxComputeWorkgroupSizeY_42fc3efe57e4fe4f: function(arg0) {
            const ret = arg0.maxComputeWorkgroupSizeY;
            return ret;
        },
        __wbg_maxComputeWorkgroupSizeZ_fa72abc94c390514: function(arg0) {
            const ret = arg0.maxComputeWorkgroupSizeZ;
            return ret;
        },
        __wbg_maxComputeWorkgroupStorageSize_f69141b685c3529a: function(arg0) {
            const ret = arg0.maxComputeWorkgroupStorageSize;
            return ret;
        },
        __wbg_maxComputeWorkgroupsPerDimension_8c1a33a3aad47c48: function(arg0) {
            const ret = arg0.maxComputeWorkgroupsPerDimension;
            return ret;
        },
        __wbg_maxDynamicStorageBuffersPerPipelineLayout_316a5a76ff25dcb3: function(arg0) {
            const ret = arg0.maxDynamicStorageBuffersPerPipelineLayout;
            return ret;
        },
        __wbg_maxDynamicUniformBuffersPerPipelineLayout_ffc1de27f0ee6f97: function(arg0) {
            const ret = arg0.maxDynamicUniformBuffersPerPipelineLayout;
            return ret;
        },
        __wbg_maxInterStageShaderVariables_08e240b3dc4b925e: function(arg0) {
            const ret = arg0.maxInterStageShaderVariables;
            return ret;
        },
        __wbg_maxSampledTexturesPerShaderStage_145adb1ab944df6b: function(arg0) {
            const ret = arg0.maxSampledTexturesPerShaderStage;
            return ret;
        },
        __wbg_maxSamplersPerShaderStage_bc0344befb83345a: function(arg0) {
            const ret = arg0.maxSamplersPerShaderStage;
            return ret;
        },
        __wbg_maxStorageBufferBindingSize_a107d6797d641c75: function(arg0) {
            const ret = arg0.maxStorageBufferBindingSize;
            return ret;
        },
        __wbg_maxStorageBuffersInFragmentStage_82593975bee5b218: function(arg0) {
            const ret = arg0.maxStorageBuffersInFragmentStage;
            return ret;
        },
        __wbg_maxStorageBuffersInVertexStage_42f6766a66b847e3: function(arg0) {
            const ret = arg0.maxStorageBuffersInVertexStage;
            return ret;
        },
        __wbg_maxStorageBuffersPerShaderStage_08ea3bbf4714eb9e: function(arg0) {
            const ret = arg0.maxStorageBuffersPerShaderStage;
            return ret;
        },
        __wbg_maxStorageTexturesInFragmentStage_4d9f31dda306dde8: function(arg0) {
            const ret = arg0.maxStorageTexturesInFragmentStage;
            return ret;
        },
        __wbg_maxStorageTexturesInVertexStage_ec75c38e5cb7ead5: function(arg0) {
            const ret = arg0.maxStorageTexturesInVertexStage;
            return ret;
        },
        __wbg_maxStorageTexturesPerShaderStage_9ec5c8164d465624: function(arg0) {
            const ret = arg0.maxStorageTexturesPerShaderStage;
            return ret;
        },
        __wbg_maxTextureArrayLayers_0114d682e0760824: function(arg0) {
            const ret = arg0.maxTextureArrayLayers;
            return ret;
        },
        __wbg_maxTextureDimension1D_acbd2b107be8691a: function(arg0) {
            const ret = arg0.maxTextureDimension1D;
            return ret;
        },
        __wbg_maxTextureDimension2D_f3f2b5767dfc153b: function(arg0) {
            const ret = arg0.maxTextureDimension2D;
            return ret;
        },
        __wbg_maxTextureDimension3D_fc59d4a699bf40a3: function(arg0) {
            const ret = arg0.maxTextureDimension3D;
            return ret;
        },
        __wbg_maxUniformBufferBindingSize_e0ef6ddee7516165: function(arg0) {
            const ret = arg0.maxUniformBufferBindingSize;
            return ret;
        },
        __wbg_maxUniformBuffersPerShaderStage_6ace0eeb59fc65f9: function(arg0) {
            const ret = arg0.maxUniformBuffersPerShaderStage;
            return ret;
        },
        __wbg_maxVertexAttributes_9a84fd39661eb9ca: function(arg0) {
            const ret = arg0.maxVertexAttributes;
            return ret;
        },
        __wbg_maxVertexBufferArrayStride_c938509fa7dbd637: function(arg0) {
            const ret = arg0.maxVertexBufferArrayStride;
            return ret;
        },
        __wbg_maxVertexBuffers_127a6d3a83372967: function(arg0) {
            const ret = arg0.maxVertexBuffers;
            return ret;
        },
        __wbg_message_3d1f55a174da50f5: function(arg0, arg1) {
            const ret = arg1.message;
            const ptr1 = passStringToWasm0(ret, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len1 = WASM_VECTOR_LEN;
            getDataViewMemory0().setInt32(arg0 + 4 * 1, len1, true);
            getDataViewMemory0().setInt32(arg0 + 4 * 0, ptr1, true);
        },
        __wbg_message_dd6f30ae7fc9937d: function(arg0, arg1) {
            const ret = arg1.message;
            const ptr1 = passStringToWasm0(ret, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len1 = WASM_VECTOR_LEN;
            getDataViewMemory0().setInt32(arg0 + 4 * 1, len1, true);
            getDataViewMemory0().setInt32(arg0 + 4 * 0, ptr1, true);
        },
        __wbg_message_f5ab68d31ca6596e: function(arg0, arg1) {
            const ret = arg1.message;
            const ptr1 = passStringToWasm0(ret, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len1 = WASM_VECTOR_LEN;
            getDataViewMemory0().setInt32(arg0 + 4 * 1, len1, true);
            getDataViewMemory0().setInt32(arg0 + 4 * 0, ptr1, true);
        },
        __wbg_messages_2986b36ca9720395: function(arg0) {
            const ret = arg0.messages;
            return ret;
        },
        __wbg_minStorageBufferOffsetAlignment_114457ea8bfe5dd5: function(arg0) {
            const ret = arg0.minStorageBufferOffsetAlignment;
            return ret;
        },
        __wbg_minUniformBufferOffsetAlignment_30e8e4ce9126d759: function(arg0) {
            const ret = arg0.minUniformBufferOffsetAlignment;
            return ret;
        },
        __wbg_name_f9b814d78e8e299f: function(arg0) {
            const ret = arg0.name;
            return ret;
        },
        __wbg_navigator_2156486643462a87: function(arg0) {
            const ret = arg0.navigator;
            return ret;
        },
        __wbg_navigator_c9bce48d4b578c9c: function(arg0) {
            const ret = arg0.navigator;
            return ret;
        },
        __wbg_new_617a8cdb8bb1130e: function() {
            const ret = new Object();
            return ret;
        },
        __wbg_new_a217df4351db4b9b: function() { return handleError(function (arg0, arg1) {
            const ret = new OffscreenCanvas(arg0 >>> 0, arg1 >>> 0);
            return ret;
        }, arguments); },
        __wbg_new_ee2291f50781bf1d: function() {
            const ret = new Array();
            return ret;
        },
        __wbg_new_from_slice_ca6ad97db1f4779a: function(arg0, arg1) {
            const ret = new Float32Array(getArrayF32FromWasm0(arg0, arg1));
            return ret;
        },
        __wbg_new_typed_689a3a281a8d4da6: function() {
            const ret = new Object();
            return ret;
        },
        __wbg_new_typed_b01cb72a8af741a3: function(arg0, arg1) {
            try {
                var state0 = {a: arg0, b: arg1};
                var cb0 = (arg0, arg1) => {
                    const a = state0.a;
                    state0.a = 0;
                    try {
                        return wasm_bindgen_93199eb50c44eee0___convert__closures_____invoke___js_sys_53531f90e39ceec8___Function_fn_wasm_bindgen_93199eb50c44eee0___JsValue_____wasm_bindgen_93199eb50c44eee0___sys__Undefined___js_sys_53531f90e39ceec8___Function_fn_wasm_bindgen_93199eb50c44eee0___JsValue_____wasm_bindgen_93199eb50c44eee0___sys__Undefined_______true_(a, state0.b, arg0, arg1);
                    } finally {
                        state0.a = a;
                    }
                };
                const ret = new Promise(cb0);
                return ret;
            } finally {
                state0.a = 0;
            }
        },
        __wbg_new_with_byte_offset_and_length_2f5d7fc2a828b74d: function(arg0, arg1, arg2) {
            const ret = new Uint8Array(arg0, arg1 >>> 0, arg2 >>> 0);
            return ret;
        },
        __wbg_next_f4aac29c42af995c: function() { return handleError(function (arg0) {
            const ret = arg0.next();
            return ret;
        }, arguments); },
        __wbg_now_aa4ccb83129e9e55: function() {
            const ret = Date.now();
            return ret;
        },
        __wbg_offset_5ceb836a567c49d7: function(arg0) {
            const ret = arg0.offset;
            return ret;
        },
        __wbg_onSubmittedWorkDone_c3071df8f9e882bb: function(arg0) {
            const ret = arg0.onSubmittedWorkDone();
            return ret;
        },
        __wbg_popErrorScope_b8a632c51c659db7: function(arg0) {
            const ret = arg0.popErrorScope();
            return ret;
        },
        __wbg_prototypesetcall_bc27214492979395: function(arg0, arg1, arg2) {
            Uint8Array.prototype.set.call(getArrayU8FromWasm0(arg0, arg1), arg2);
        },
        __wbg_pushErrorScope_b23139f273125a76: function(arg0, arg1) {
            arg0.pushErrorScope(__wbindgen_enum_GpuErrorFilter[arg1]);
        },
        __wbg_push_2baf45db356cf468: function(arg0, arg1) {
            const ret = arg0.push(arg1);
            return ret;
        },
        __wbg_queueMicrotask_9833f9a49df95a49: function(arg0) {
            const ret = arg0.queueMicrotask;
            return ret;
        },
        __wbg_queueMicrotask_a72f977e97f23c5f: function(arg0) {
            queueMicrotask(arg0);
        },
        __wbg_queue_8e043ba1947bd02d: function(arg0) {
            const ret = arg0.queue;
            return ret;
        },
        __wbg_reason_1f50955e6a5bfba0: function(arg0) {
            const ret = arg0.reason;
            return (__wbindgen_enum_GpuDeviceLostReason.indexOf(ret) + 1 || 3) - 1;
        },
        __wbg_requestAdapter_585159593620fb46: function(arg0, arg1) {
            const ret = arg0.requestAdapter(arg1);
            return ret;
        },
        __wbg_requestDevice_e45d8656c8ce010d: function(arg0, arg1) {
            const ret = arg0.requestDevice(arg1);
            return ret;
        },
        __wbg_resolve_0076e10020304ede: function(arg0) {
            const ret = Promise.resolve(arg0);
            return ret;
        },
        __wbg_setBindGroup_229cb17c867f3968: function() { return handleError(function (arg0, arg1, arg2, arg3, arg4, arg5, arg6) {
            arg0.setBindGroup(arg1 >>> 0, arg2, getArrayU32FromWasm0(arg3, arg4), arg5, arg6 >>> 0);
        }, arguments); },
        __wbg_setBindGroup_88b7fb085437fb4e: function(arg0, arg1, arg2) {
            arg0.setBindGroup(arg1 >>> 0, arg2);
        },
        __wbg_setPipeline_03892baf5dd74a5d: function(arg0, arg1) {
            arg0.setPipeline(arg1);
        },
        __wbg_set_145a351398b48c65: function() { return handleError(function (arg0, arg1, arg2) {
            const ret = Reflect.set(arg0, arg1, arg2);
            return ret;
        }, arguments); },
        __wbg_set_34d08fd992d43d61: function(arg0, arg1, arg2) {
            arg0.set(arg1, arg2 >>> 0);
        },
        __wbg_set_beginning_of_pass_write_index_2dc8092006f93386: function(arg0, arg1) {
            arg0.beginningOfPassWriteIndex = arg1 >>> 0;
        },
        __wbg_set_binding_2ac190c310a3f1e9: function(arg0, arg1) {
            arg0.binding = arg1 >>> 0;
        },
        __wbg_set_buffer_3902864b4f53e1cd: function(arg0, arg1) {
            arg0.buffer = arg1;
        },
        __wbg_set_code_e13fa134b3ad54d7: function(arg0, arg1, arg2) {
            arg0.code = getStringFromWasm0(arg1, arg2);
        },
        __wbg_set_compute_29069a63aa7cd710: function(arg0, arg1) {
            arg0.compute = arg1;
        },
        __wbg_set_default_queue_5d0f70d3b8b8449c: function(arg0, arg1) {
            arg0.defaultQueue = arg1;
        },
        __wbg_set_device_507f6e3f6fdd3997: function(arg0, arg1) {
            arg0.device = arg1;
        },
        __wbg_set_end_of_pass_write_index_fa3eeb843d8da4ce: function(arg0, arg1) {
            arg0.endOfPassWriteIndex = arg1 >>> 0;
        },
        __wbg_set_entries_284896f06d46a244: function(arg0, arg1, arg2) {
            arg0.entries = getArrayJsValueViewFromWasm0(arg1, arg2);
        },
        __wbg_set_entry_point_3f71c52733b037dd: function(arg0, arg1, arg2) {
            arg0.entryPoint = getStringFromWasm0(arg1, arg2);
        },
        __wbg_set_format_46ac78037d66def1: function(arg0, arg1) {
            arg0.format = __wbindgen_enum_GpuTextureFormat[arg1];
        },
        __wbg_set_label_0e6a6f8fbf1d5919: function(arg0, arg1, arg2) {
            arg0.label = getStringFromWasm0(arg1, arg2);
        },
        __wbg_set_label_10d37717716b9977: function(arg0, arg1, arg2) {
            arg0.label = getStringFromWasm0(arg1, arg2);
        },
        __wbg_set_label_2a5f96e6efc3fdca: function(arg0, arg1, arg2) {
            arg0.label = getStringFromWasm0(arg1, arg2);
        },
        __wbg_set_label_63ac842ab37c5ae7: function(arg0, arg1, arg2) {
            arg0.label = getStringFromWasm0(arg1, arg2);
        },
        __wbg_set_label_68ec2cde9664e61e: function(arg0, arg1, arg2) {
            arg0.label = getStringFromWasm0(arg1, arg2);
        },
        __wbg_set_label_9a777fbd27cc2411: function(arg0, arg1, arg2) {
            arg0.label = getStringFromWasm0(arg1, arg2);
        },
        __wbg_set_label_ac3a4c512a34f405: function(arg0, arg1, arg2) {
            arg0.label = getStringFromWasm0(arg1, arg2);
        },
        __wbg_set_label_d1620cdc14b4cd01: function(arg0, arg1, arg2) {
            arg0.label = getStringFromWasm0(arg1, arg2);
        },
        __wbg_set_label_e06868f3ed6279da: function(arg0, arg1, arg2) {
            arg0.label = getStringFromWasm0(arg1, arg2);
        },
        __wbg_set_layout_0b08c18462a7c07c: function(arg0, arg1) {
            arg0.layout = arg1;
        },
        __wbg_set_layout_b777b6994b16244b: function(arg0, arg1) {
            arg0.layout = arg1;
        },
        __wbg_set_layout_gpu_auto_layout_mode_3938b112959a1cce: function(arg0, arg1) {
            arg0.layout = __wbindgen_enum_GpuAutoLayoutMode[arg1];
        },
        __wbg_set_mapped_at_creation_acbe4819898f7d7b: function(arg0, arg1) {
            arg0.mappedAtCreation = arg1 !== 0;
        },
        __wbg_set_module_b00889bf48ee073e: function(arg0, arg1) {
            arg0.module = arg1;
        },
        __wbg_set_offset_f64_5ec72650e0c947a7: function(arg0, arg1) {
            arg0.offset = arg1;
        },
        __wbg_set_power_preference_d90d292b031a591e: function(arg0, arg1) {
            arg0.powerPreference = __wbindgen_enum_GpuPowerPreference[arg1];
        },
        __wbg_set_query_set_9fc7f49b88141ce5: function(arg0, arg1) {
            arg0.querySet = arg1;
        },
        __wbg_set_required_features_5b20d46ac5240903: function(arg0, arg1, arg2) {
            arg0.requiredFeatures = getArrayJsValueViewFromWasm0(arg1, arg2);
        },
        __wbg_set_required_limits_7546aff37188e680: function(arg0, arg1) {
            arg0.requiredLimits = arg1;
        },
        __wbg_set_resource_f2cc495dc0f59944: function(arg0, arg1) {
            arg0.resource = arg1;
        },
        __wbg_set_resource_gpu_buffer_binding_50bba31b6e15fd7f: function(arg0, arg1) {
            arg0.resource = arg1;
        },
        __wbg_set_resource_gpu_external_texture_c58d726ed605c13e: function(arg0, arg1) {
            arg0.resource = arg1;
        },
        __wbg_set_resource_gpu_texture_view_75c8f6ebfa54c220: function(arg0, arg1) {
            arg0.resource = arg1;
        },
        __wbg_set_size_f64_4e5775aa6ac70fe3: function(arg0, arg1) {
            arg0.size = arg1;
        },
        __wbg_set_size_f64_5c83bc911be96e02: function(arg0, arg1) {
            arg0.size = arg1;
        },
        __wbg_set_timestamp_writes_b89d209672d9ee07: function(arg0, arg1) {
            arg0.timestampWrites = arg1;
        },
        __wbg_set_usage_f274bf0f4da70a5c: function(arg0, arg1) {
            arg0.usage = arg1 >>> 0;
        },
        __wbg_static_accessor_GLOBAL_266715b9d96ba635: function() {
            const ret = typeof global === 'undefined' ? null : global;
            return isLikeNone(ret) ? 0 : addToExternrefTable0(ret);
        },
        __wbg_static_accessor_GLOBAL_THIS_10fb7dc1ae063179: function() {
            const ret = typeof globalThis === 'undefined' ? null : globalThis;
            return isLikeNone(ret) ? 0 : addToExternrefTable0(ret);
        },
        __wbg_static_accessor_SELF_0b583911f537483a: function() {
            const ret = typeof self === 'undefined' ? null : self;
            return isLikeNone(ret) ? 0 : addToExternrefTable0(ret);
        },
        __wbg_static_accessor_WINDOW_d7f903d1508cbdc4: function() {
            const ret = typeof window === 'undefined' ? null : window;
            return isLikeNone(ret) ? 0 : addToExternrefTable0(ret);
        },
        __wbg_subgroupMaxSize_1691395d2c59b4b5: function(arg0) {
            const ret = arg0.subgroupMaxSize;
            return ret;
        },
        __wbg_subgroupMinSize_363d69ed04cdfcb5: function(arg0) {
            const ret = arg0.subgroupMinSize;
            return ret;
        },
        __wbg_submit_8d87f9cb410e6352: function(arg0, arg1, arg2) {
            arg0.submit(getArrayJsValueViewFromWasm0(arg1, arg2));
        },
        __wbg_then_c8a35d4ad59c6b8e: function(arg0, arg1) {
            const ret = arg0.then(arg1);
            return ret;
        },
        __wbg_then_c949d5a25a4e78f8: function(arg0, arg1, arg2) {
            const ret = arg0.then(arg1, arg2);
            return ret;
        },
        __wbg_then_e71170d78fcf8954: function(arg0, arg1) {
            const ret = arg0.then(arg1);
            return ret;
        },
        __wbg_toString_0a6162345e699dea: function(arg0) {
            const ret = arg0.toString();
            return ret;
        },
        __wbg_type_0944a8277a3ad2b2: function(arg0) {
            const ret = arg0.type;
            return (__wbindgen_enum_GpuCompilationMessageType.indexOf(ret) + 1 || 4) - 1;
        },
        __wbg_unconfigure_9b44be57c8467275: function(arg0) {
            arg0.unconfigure();
        },
        __wbg_unmap_48f231ef442cb798: function(arg0) {
            arg0.unmap();
        },
        __wbg_value_f3c585ee8f5ba40c: function(arg0) {
            const ret = arg0.value;
            return ret;
        },
        __wbg_values_b379e8ec60e0ea71: function(arg0) {
            const ret = arg0.values();
            return ret;
        },
        __wbg_writeBuffer_653655500d2cfb87: function() { return handleError(function (arg0, arg1, arg2, arg3, arg4, arg5, arg6) {
            arg0.writeBuffer(arg1, arg2, getArrayU8FromWasm0(arg3, arg4), arg5, arg6);
        }, arguments); },
        __wbindgen_generic_0000000000000001: function(arg0, arg1) {
            // Cast intrinsic for `Closure(Closure { owned: true, function: Function { arguments: [Externref], shim_idx: 304, ret: Result(Unit), inner_ret: Some(Result(Unit)) }, mutable: true }) -> Externref`.
            const ret = makeMutClosure(arg0, arg1, wasm_bindgen_93199eb50c44eee0___convert__closures_____invoke___wasm_bindgen_93199eb50c44eee0___JsValue__core_608f92abc48d28da___result__Result_____wasm_bindgen_93199eb50c44eee0___JsError___true_);
            return ret;
        },
        __wbindgen_generic_0000000000000002: function(arg0, arg1) {
            // Cast intrinsic for `Closure(Closure { owned: true, function: Function { arguments: [NamedExternref("GPUCompilationInfo")], shim_idx: 247, ret: Result(Unit), inner_ret: Some(Result(Unit)) }, mutable: true }) -> Externref`.
            const ret = makeMutClosure(arg0, arg1, wasm_bindgen_93199eb50c44eee0___convert__closures_____invoke___wasm_bindgen_93199eb50c44eee0___sys__JsNullable_wgpu_40970a3fffd9015f___backend__webgpu__webgpu_sys__gen_GpuError__GpuError___core_608f92abc48d28da___result__Result_____wasm_bindgen_93199eb50c44eee0___JsError___true_);
            return ret;
        },
        __wbindgen_generic_0000000000000003: function(arg0, arg1) {
            // Cast intrinsic for `Closure(Closure { owned: true, function: Function { arguments: [NamedExternref("GPUDevice")], shim_idx: 247, ret: Result(Unit), inner_ret: Some(Result(Unit)) }, mutable: true }) -> Externref`.
            const ret = makeMutClosure(arg0, arg1, wasm_bindgen_93199eb50c44eee0___convert__closures_____invoke___wasm_bindgen_93199eb50c44eee0___sys__JsNullable_wgpu_40970a3fffd9015f___backend__webgpu__webgpu_sys__gen_GpuError__GpuError___core_608f92abc48d28da___result__Result_____wasm_bindgen_93199eb50c44eee0___JsError___true__86);
            return ret;
        },
        __wbindgen_generic_0000000000000004: function(arg0, arg1) {
            // Cast intrinsic for `Closure(Closure { owned: true, function: Function { arguments: [NamedExternref("GPUDeviceLostInfo")], shim_idx: 251, ret: Unit, inner_ret: Some(Unit) }, mutable: true }) -> Externref`.
            const ret = makeMutClosure(arg0, arg1, wasm_bindgen_93199eb50c44eee0___convert__closures_____invoke___wgpu_40970a3fffd9015f___backend__webgpu__webgpu_sys__gen_GpuDeviceLostInfo__GpuDeviceLostInfo______true_);
            return ret;
        },
        __wbindgen_generic_0000000000000005: function(arg0, arg1) {
            // Cast intrinsic for `Closure(Closure { owned: true, function: Function { arguments: [NamedExternref("any")], shim_idx: 247, ret: Result(Unit), inner_ret: Some(Result(Unit)) }, mutable: true }) -> Externref`.
            const ret = makeMutClosure(arg0, arg1, wasm_bindgen_93199eb50c44eee0___convert__closures_____invoke___wasm_bindgen_93199eb50c44eee0___sys__JsNullable_wgpu_40970a3fffd9015f___backend__webgpu__webgpu_sys__gen_GpuError__GpuError___core_608f92abc48d28da___result__Result_____wasm_bindgen_93199eb50c44eee0___JsError___true__88);
            return ret;
        },
        __wbindgen_generic_0000000000000006: function(arg0, arg1) {
            // Cast intrinsic for `Closure(Closure { owned: true, function: Function { arguments: [NamedExternref("undefined")], shim_idx: 247, ret: Result(Unit), inner_ret: Some(Result(Unit)) }, mutable: true }) -> Externref`.
            const ret = makeMutClosure(arg0, arg1, wasm_bindgen_93199eb50c44eee0___convert__closures_____invoke___wasm_bindgen_93199eb50c44eee0___sys__JsNullable_wgpu_40970a3fffd9015f___backend__webgpu__webgpu_sys__gen_GpuError__GpuError___core_608f92abc48d28da___result__Result_____wasm_bindgen_93199eb50c44eee0___JsError___true__89);
            return ret;
        },
        __wbindgen_generic_0000000000000007: function(arg0) {
            // Cast intrinsic for `F64 -> Externref`.
            const ret = arg0;
            return ret;
        },
        __wbindgen_generic_0000000000000008: function(arg0, arg1) {
            // Cast intrinsic for `Ref(Slice(U8)) -> NamedExternref("Uint8Array")`.
            const ret = getArrayU8FromWasm0(arg0, arg1);
            return ret;
        },
        __wbindgen_generic_0000000000000009: function(arg0, arg1) {
            // Cast intrinsic for `Ref(String) -> Externref`.
            const ret = getStringFromWasm0(arg0, arg1);
            return ret;
        },
        __wbindgen_init_externref_table: function() {
            const table = wasm.__wbindgen_externrefs;
            const offset = table.grow(4);
            table.set(0, undefined);
            table.set(offset + 0, undefined);
            table.set(offset + 1, null);
            table.set(offset + 2, true);
            table.set(offset + 3, false);
        },
    };
    return {
        __proto__: null,
        "./boa_ray_wasm_bg.js": import0,
    };
}

function wasm_bindgen_93199eb50c44eee0___convert__closures_____invoke___wgpu_40970a3fffd9015f___backend__webgpu__webgpu_sys__gen_GpuDeviceLostInfo__GpuDeviceLostInfo______true_(arg0, arg1, arg2) {
    wasm.wasm_bindgen_93199eb50c44eee0___convert__closures_____invoke___wgpu_40970a3fffd9015f___backend__webgpu__webgpu_sys__gen_GpuDeviceLostInfo__GpuDeviceLostInfo______true_(arg0, arg1, arg2);
}

function wasm_bindgen_93199eb50c44eee0___convert__closures_____invoke___wasm_bindgen_93199eb50c44eee0___JsValue__core_608f92abc48d28da___result__Result_____wasm_bindgen_93199eb50c44eee0___JsError___true_(arg0, arg1, arg2) {
    const ret = wasm.wasm_bindgen_93199eb50c44eee0___convert__closures_____invoke___wasm_bindgen_93199eb50c44eee0___JsValue__core_608f92abc48d28da___result__Result_____wasm_bindgen_93199eb50c44eee0___JsError___true_(arg0, arg1, arg2);
    if (ret[1]) {
        throw takeFromExternrefTable0(ret[0]);
    }
}

function wasm_bindgen_93199eb50c44eee0___convert__closures_____invoke___wasm_bindgen_93199eb50c44eee0___sys__JsNullable_wgpu_40970a3fffd9015f___backend__webgpu__webgpu_sys__gen_GpuError__GpuError___core_608f92abc48d28da___result__Result_____wasm_bindgen_93199eb50c44eee0___JsError___true_(arg0, arg1, arg2) {
    const ret = wasm.wasm_bindgen_93199eb50c44eee0___convert__closures_____invoke___wasm_bindgen_93199eb50c44eee0___sys__JsNullable_wgpu_40970a3fffd9015f___backend__webgpu__webgpu_sys__gen_GpuError__GpuError___core_608f92abc48d28da___result__Result_____wasm_bindgen_93199eb50c44eee0___JsError___true_(arg0, arg1, arg2);
    if (ret[1]) {
        throw takeFromExternrefTable0(ret[0]);
    }
}

function wasm_bindgen_93199eb50c44eee0___convert__closures_____invoke___wasm_bindgen_93199eb50c44eee0___sys__JsNullable_wgpu_40970a3fffd9015f___backend__webgpu__webgpu_sys__gen_GpuError__GpuError___core_608f92abc48d28da___result__Result_____wasm_bindgen_93199eb50c44eee0___JsError___true__86(arg0, arg1, arg2) {
    const ret = wasm.wasm_bindgen_93199eb50c44eee0___convert__closures_____invoke___wasm_bindgen_93199eb50c44eee0___sys__JsNullable_wgpu_40970a3fffd9015f___backend__webgpu__webgpu_sys__gen_GpuError__GpuError___core_608f92abc48d28da___result__Result_____wasm_bindgen_93199eb50c44eee0___JsError___true__86(arg0, arg1, arg2);
    if (ret[1]) {
        throw takeFromExternrefTable0(ret[0]);
    }
}

function wasm_bindgen_93199eb50c44eee0___convert__closures_____invoke___wasm_bindgen_93199eb50c44eee0___sys__JsNullable_wgpu_40970a3fffd9015f___backend__webgpu__webgpu_sys__gen_GpuError__GpuError___core_608f92abc48d28da___result__Result_____wasm_bindgen_93199eb50c44eee0___JsError___true__88(arg0, arg1, arg2) {
    const ret = wasm.wasm_bindgen_93199eb50c44eee0___convert__closures_____invoke___wasm_bindgen_93199eb50c44eee0___sys__JsNullable_wgpu_40970a3fffd9015f___backend__webgpu__webgpu_sys__gen_GpuError__GpuError___core_608f92abc48d28da___result__Result_____wasm_bindgen_93199eb50c44eee0___JsError___true__88(arg0, arg1, arg2);
    if (ret[1]) {
        throw takeFromExternrefTable0(ret[0]);
    }
}

function wasm_bindgen_93199eb50c44eee0___convert__closures_____invoke___wasm_bindgen_93199eb50c44eee0___sys__JsNullable_wgpu_40970a3fffd9015f___backend__webgpu__webgpu_sys__gen_GpuError__GpuError___core_608f92abc48d28da___result__Result_____wasm_bindgen_93199eb50c44eee0___JsError___true__89(arg0, arg1, arg2) {
    const ret = wasm.wasm_bindgen_93199eb50c44eee0___convert__closures_____invoke___wasm_bindgen_93199eb50c44eee0___sys__JsNullable_wgpu_40970a3fffd9015f___backend__webgpu__webgpu_sys__gen_GpuError__GpuError___core_608f92abc48d28da___result__Result_____wasm_bindgen_93199eb50c44eee0___JsError___true__89(arg0, arg1, arg2);
    if (ret[1]) {
        throw takeFromExternrefTable0(ret[0]);
    }
}

function wasm_bindgen_93199eb50c44eee0___convert__closures_____invoke___js_sys_53531f90e39ceec8___Function_fn_wasm_bindgen_93199eb50c44eee0___JsValue_____wasm_bindgen_93199eb50c44eee0___sys__Undefined___js_sys_53531f90e39ceec8___Function_fn_wasm_bindgen_93199eb50c44eee0___JsValue_____wasm_bindgen_93199eb50c44eee0___sys__Undefined_______true_(arg0, arg1, arg2, arg3) {
    wasm.wasm_bindgen_93199eb50c44eee0___convert__closures_____invoke___js_sys_53531f90e39ceec8___Function_fn_wasm_bindgen_93199eb50c44eee0___JsValue_____wasm_bindgen_93199eb50c44eee0___sys__Undefined___js_sys_53531f90e39ceec8___Function_fn_wasm_bindgen_93199eb50c44eee0___JsValue_____wasm_bindgen_93199eb50c44eee0___sys__Undefined_______true_(arg0, arg1, arg2, arg3);
}


const __wbindgen_enum_GpuAutoLayoutMode = ["auto"];


const __wbindgen_enum_GpuCompilationMessageType = ["error", "warning", "info"];


const __wbindgen_enum_GpuDeviceLostReason = ["unknown", "destroyed"];


const __wbindgen_enum_GpuErrorFilter = ["validation", "out-of-memory", "internal"];


const __wbindgen_enum_GpuPowerPreference = ["low-power", "high-performance"];


const __wbindgen_enum_GpuTextureFormat = ["r8unorm", "r8snorm", "r8uint", "r8sint", "r16unorm", "r16snorm", "r16uint", "r16sint", "r16float", "rg8unorm", "rg8snorm", "rg8uint", "rg8sint", "r32uint", "r32sint", "r32float", "rg16unorm", "rg16snorm", "rg16uint", "rg16sint", "rg16float", "rgba8unorm", "rgba8unorm-srgb", "rgba8snorm", "rgba8uint", "rgba8sint", "bgra8unorm", "bgra8unorm-srgb", "rgb9e5ufloat", "rgb10a2uint", "rgb10a2unorm", "rg11b10ufloat", "rg32uint", "rg32sint", "rg32float", "rgba16unorm", "rgba16snorm", "rgba16uint", "rgba16sint", "rgba16float", "rgba32uint", "rgba32sint", "rgba32float", "stencil8", "depth16unorm", "depth24plus", "depth24plus-stencil8", "depth32float", "depth32float-stencil8", "bc1-rgba-unorm", "bc1-rgba-unorm-srgb", "bc2-rgba-unorm", "bc2-rgba-unorm-srgb", "bc3-rgba-unorm", "bc3-rgba-unorm-srgb", "bc4-r-unorm", "bc4-r-snorm", "bc5-rg-unorm", "bc5-rg-snorm", "bc6h-rgb-ufloat", "bc6h-rgb-float", "bc7-rgba-unorm", "bc7-rgba-unorm-srgb", "etc2-rgb8unorm", "etc2-rgb8unorm-srgb", "etc2-rgb8a1unorm", "etc2-rgb8a1unorm-srgb", "etc2-rgba8unorm", "etc2-rgba8unorm-srgb", "eac-r11unorm", "eac-r11snorm", "eac-rg11unorm", "eac-rg11snorm", "astc-4x4-unorm", "astc-4x4-unorm-srgb", "astc-5x4-unorm", "astc-5x4-unorm-srgb", "astc-5x5-unorm", "astc-5x5-unorm-srgb", "astc-6x5-unorm", "astc-6x5-unorm-srgb", "astc-6x6-unorm", "astc-6x6-unorm-srgb", "astc-8x5-unorm", "astc-8x5-unorm-srgb", "astc-8x6-unorm", "astc-8x6-unorm-srgb", "astc-8x8-unorm", "astc-8x8-unorm-srgb", "astc-10x5-unorm", "astc-10x5-unorm-srgb", "astc-10x6-unorm", "astc-10x6-unorm-srgb", "astc-10x8-unorm", "astc-10x8-unorm-srgb", "astc-10x10-unorm", "astc-10x10-unorm-srgb", "astc-12x10-unorm", "astc-12x10-unorm-srgb", "astc-12x12-unorm", "astc-12x12-unorm-srgb"];
const BakeImagesFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_bakeimages_free(ptr, 1));
const BakerFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_baker_free(ptr, 1));
const DecodedPictureFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_decodedpicture_free(ptr, 1));
const EncodedPictureFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_encodedpicture_free(ptr, 1));
const GpuOutlineFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_gpuoutline_free(ptr, 1));
const GpuRendererFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_gpurenderer_free(ptr, 1));
const GpuSceneFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_gpuscene_free(ptr, 1));
const RendererFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_renderer_free(ptr, 1));

function addToExternrefTable0(obj) {
    const idx = wasm.__externref_table_alloc();
    wasm.__wbindgen_externrefs.set(idx, obj);
    return idx;
}

function _assertClass(instance, klass) {
    if (!(instance instanceof klass)) {
        throw new Error(`expected instance of ${klass.name}`);
    }
}

const CLOSURE_DTORS = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(state => wasm.__wbindgen_destroy_closure(state.a, state.b));

function debugString(val) {
    // primitive types
    const type = typeof val;
    if (type == 'number' || type == 'boolean' || val == null) {
        return  `${val}`;
    }
    if (type == 'string') {
        return `"${val}"`;
    }
    if (type == 'symbol') {
        const description = val.description;
        if (description == null) {
            return 'Symbol';
        } else {
            return `Symbol(${description})`;
        }
    }
    if (type == 'function') {
        const name = val.name;
        if (typeof name == 'string' && name.length > 0) {
            return `Function(${name})`;
        } else {
            return 'Function';
        }
    }
    // objects
    if (Array.isArray(val)) {
        const length = val.length;
        let debug = '[';
        if (length > 0) {
            debug += debugString(val[0]);
        }
        for(let i = 1; i < length; i++) {
            debug += ', ' + debugString(val[i]);
        }
        debug += ']';
        return debug;
    }
    // Test for built-in
    const builtInMatches = /\[object ([^\]]+)\]/.exec(toString.call(val));
    let className;
    if (builtInMatches && builtInMatches.length > 1) {
        className = builtInMatches[1];
    } else {
        // Failed to match the standard '[object ClassName]'
        return toString.call(val);
    }
    if (className == 'Object') {
        // we're a user defined class or Object
        // JSON.stringify avoids problems with cycles, and is generally much
        // easier than looping through ownProperties of `val`.
        try {
            return 'Object(' + JSON.stringify(val) + ')';
        } catch (_) {
            return 'Object';
        }
    }
    // errors
    if (val instanceof Error) {
        return `${val.name}: ${val.message}\n${val.stack}`;
    }
    // TODO we could test for more things here, like `Set`s and `Map`s.
    return className;
}

function getArrayF32FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getFloat32ArrayMemory0().subarray(ptr / 4, ptr / 4 + len);
}

function getArrayJsValueFromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    const mem = getDataViewMemory0();
    const result = [];
    for (let i = ptr; i < ptr + 4 * len; i += 4) {
        result.push(wasm.__wbindgen_externrefs.get(mem.getUint32(i, true)));
    }
    wasm.__externref_drop_slice(ptr, len);
    return result;
}

function getArrayJsValueViewFromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    const mem = getDataViewMemory0();
    const result = [];
    for (let i = ptr; i < ptr + 4 * len; i += 4) {
        result.push(wasm.__wbindgen_externrefs.get(mem.getUint32(i, true)));
    }
    return result;
}

function getArrayU32FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getUint32ArrayMemory0().subarray(ptr / 4, ptr / 4 + len);
}

function getArrayU8FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getUint8ArrayMemory0().subarray(ptr / 1, ptr / 1 + len);
}

let cachedDataViewMemory0 = null;
function getDataViewMemory0() {
    if (cachedDataViewMemory0 === null || cachedDataViewMemory0.buffer.detached === true || (cachedDataViewMemory0.buffer.detached === undefined && cachedDataViewMemory0.buffer !== wasm.memory.buffer)) {
        cachedDataViewMemory0 = new DataView(wasm.memory.buffer);
    }
    return cachedDataViewMemory0;
}

let cachedFloat32ArrayMemory0 = null;
function getFloat32ArrayMemory0() {
    if (cachedFloat32ArrayMemory0 === null || cachedFloat32ArrayMemory0.byteLength === 0) {
        cachedFloat32ArrayMemory0 = new Float32Array(wasm.memory.buffer);
    }
    return cachedFloat32ArrayMemory0;
}

function getStringFromWasm0(ptr, len) {
    return decodeText(ptr >>> 0, len);
}

let cachedUint32ArrayMemory0 = null;
function getUint32ArrayMemory0() {
    if (cachedUint32ArrayMemory0 === null || cachedUint32ArrayMemory0.byteLength === 0) {
        cachedUint32ArrayMemory0 = new Uint32Array(wasm.memory.buffer);
    }
    return cachedUint32ArrayMemory0;
}

let cachedUint8ArrayMemory0 = null;
function getUint8ArrayMemory0() {
    if (cachedUint8ArrayMemory0 === null || cachedUint8ArrayMemory0.byteLength === 0) {
        cachedUint8ArrayMemory0 = new Uint8Array(wasm.memory.buffer);
    }
    return cachedUint8ArrayMemory0;
}

function handleError(f, args) {
    try {
        return f.apply(this, args);
    } catch (e) {
        const idx = addToExternrefTable0(e);
        wasm.__wbindgen_exn_store(idx);
    }
}

function isLikeNone(x) {
    return x === undefined || x === null;
}

function makeMutClosure(arg0, arg1, f) {
    const state = { a: arg0, b: arg1, cnt: 1 };
    const real = (...args) => {

        // First up with a closure we increment the internal reference
        // count. This ensures that the Rust closure environment won't
        // be deallocated while we're invoking it.
        state.cnt++;
        const a = state.a;
        state.a = 0;
        try {
            return f(a, state.b, ...args);
        } finally {
            state.a = a;
            real._wbg_cb_unref();
        }
    };
    real._wbg_cb_unref = () => {
        if (--state.cnt === 0) {
            wasm.__wbindgen_destroy_closure(state.a, state.b);
            state.a = 0;
            CLOSURE_DTORS.unregister(state);
        }
    };
    CLOSURE_DTORS.register(real, state, state);
    return real;
}

function passArray32ToWasm0(arg, malloc) {
    const ptr = malloc(arg.length * 4, 4) >>> 0;
    getUint32ArrayMemory0().set(arg, ptr / 4);
    WASM_VECTOR_LEN = arg.length;
    return ptr;
}

function passArray8ToWasm0(arg, malloc) {
    const ptr = malloc(arg.length * 1, 1) >>> 0;
    getUint8ArrayMemory0().set(arg, ptr / 1);
    WASM_VECTOR_LEN = arg.length;
    return ptr;
}

function passArrayF32ToWasm0(arg, malloc) {
    const ptr = malloc(arg.length * 4, 4) >>> 0;
    getFloat32ArrayMemory0().set(arg, ptr / 4);
    WASM_VECTOR_LEN = arg.length;
    return ptr;
}

function passArrayJsValueToWasm0(array, malloc) {
    const ptr = malloc(array.length * 4, 4) >>> 0;
    for (let i = 0; i < array.length; i++) {
        const add = addToExternrefTable0(array[i]);
        getDataViewMemory0().setUint32(ptr + 4 * i, add, true);
    }
    WASM_VECTOR_LEN = array.length;
    return ptr;
}

function passStringToWasm0(arg, malloc, realloc) {
    if (realloc === undefined) {
        const buf = cachedTextEncoder.encode(arg);
        const ptr = malloc(buf.length, 1) >>> 0;
        getUint8ArrayMemory0().subarray(ptr, ptr + buf.length).set(buf);
        WASM_VECTOR_LEN = buf.length;
        return ptr;
    }

    let len = arg.length;
    let ptr = malloc(len, 1) >>> 0;

    const mem = getUint8ArrayMemory0();

    let offset = 0;

    for (; offset < len; offset++) {
        const code = arg.charCodeAt(offset);
        if (code > 0x7F) break;
        mem[ptr + offset] = code;
    }
    if (offset !== len) {
        if (offset !== 0) {
            arg = arg.slice(offset);
        }
        ptr = realloc(ptr, len, len = offset + arg.length * 3, 1) >>> 0;
        const view = getUint8ArrayMemory0().subarray(ptr + offset, ptr + len);
        const ret = cachedTextEncoder.encodeInto(arg, view);

        offset += ret.written;
        ptr = realloc(ptr, len, offset, 1) >>> 0;
    }

    WASM_VECTOR_LEN = offset;
    return ptr;
}

function takeFromExternrefTable0(idx) {
    const value = wasm.__wbindgen_externrefs.get(idx);
    wasm.__externref_table_dealloc(idx);
    return value;
}

let cachedTextDecoder = new TextDecoder('utf-8', { ignoreBOM: true, fatal: true });
cachedTextDecoder.decode();
const MAX_SAFARI_DECODE_BYTES = 2146435072;
let numBytesDecoded = 0;
function decodeText(ptr, len) {
    numBytesDecoded += len;
    if (numBytesDecoded >= MAX_SAFARI_DECODE_BYTES) {
        cachedTextDecoder = new TextDecoder('utf-8', { ignoreBOM: true, fatal: true });
        cachedTextDecoder.decode();
        numBytesDecoded = len;
    }
    return cachedTextDecoder.decode(getUint8ArrayMemory0().subarray(ptr, ptr + len));
}

const cachedTextEncoder = new TextEncoder();

if (!('encodeInto' in cachedTextEncoder)) {
    cachedTextEncoder.encodeInto = function (arg, view) {
        const buf = cachedTextEncoder.encode(arg);
        view.set(buf);
        return {
            read: arg.length,
            written: buf.length
        };
    };
}

let WASM_VECTOR_LEN = 0;

let wasmModule, wasmInstance, wasm;
function __wbg_finalize_init(instance, module) {
    wasmInstance = instance;
    wasm = instance.exports;
    wasmModule = module;
    cachedDataViewMemory0 = null;
    cachedFloat32ArrayMemory0 = null;
    cachedUint32ArrayMemory0 = null;
    cachedUint8ArrayMemory0 = null;
    wasm.__wbindgen_start();
    return wasm;
}

async function __wbg_load(module, imports) {
    if (typeof Response === 'function' && module instanceof Response) {
        if (!module.ok) {
            throw new Error(`failed to fetch Wasm: ${module.status} ${module.statusText} fetching '${module.url}'`);
        }

        if (typeof WebAssembly.instantiateStreaming === 'function') {
            try {
                return await WebAssembly.instantiateStreaming(module, imports);
            } catch (e) {
                const validResponse = expectedResponseType(module.type);

                if (validResponse && module.headers.get('Content-Type') !== 'application/wasm') {
                    console.warn("`WebAssembly.instantiateStreaming` failed because your server does not serve Wasm with `application/wasm` MIME type. Falling back to `WebAssembly.instantiate` which is slower. Original error:\n", e);

                } else { throw e; }
            }
        }

        const bytes = await module.arrayBuffer();
        return await WebAssembly.instantiate(bytes, imports);
    } else {
        const instance = await WebAssembly.instantiate(module, imports);

        if (instance instanceof WebAssembly.Instance) {
            return { instance, module };
        } else {
            return instance;
        }
    }

    function expectedResponseType(type) {
        switch (type) {
            case 'basic': case 'cors': case 'default': return true;
        }
        return false;
    }
}

function initSync(module) {
    if (wasm !== undefined) return wasm;


    if (module !== undefined) {
        if (Object.getPrototypeOf(module) === Object.prototype) {
            ({module} = module)
        } else {
            console.warn('using deprecated parameters for `initSync()`; pass a single object instead')
        }
    }

    const imports = __wbg_get_imports();
    if (!(module instanceof WebAssembly.Module)) {
        module = new WebAssembly.Module(module);
    }
    const instance = new WebAssembly.Instance(module, imports);
    return __wbg_finalize_init(instance, module);
}

async function __wbg_init(module_or_path) {
    if (wasm !== undefined) return wasm;


    if (module_or_path !== undefined) {
        if (Object.getPrototypeOf(module_or_path) === Object.prototype) {
            ({module_or_path} = module_or_path)
        } else {
            console.warn('using deprecated parameters for the initialization function; pass a single object instead')
        }
    }

    if (module_or_path === undefined) {
        module_or_path = new URL('boa_ray_wasm_bg.wasm', import.meta.url);
    }
    const imports = __wbg_get_imports();

    if (typeof module_or_path === 'string' || (typeof Request === 'function' && module_or_path instanceof Request) || (typeof URL === 'function' && module_or_path instanceof URL)) {
        module_or_path = fetch(module_or_path);
    }

    const { instance, module } = await __wbg_load(await module_or_path, imports);

    return __wbg_finalize_init(instance, module);
}

export { initSync, __wbg_init as default };

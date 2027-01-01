/* @ts-self-types="./open_formats_geometry_wasm.d.ts" */

/**
 * Where each point (x, y, z in turn) lands on a target surface (its positions, and its triangles' corners three at a
 * time; none for a triangle soup): along `along` when it has three numbers, else at the nearest point, within `reach`.
 * Ten numbers a point: the triangle, its three corner weights, the landing point, the surface's normal facing where
 * the point came from; the triangle is -1 where it lands nowhere.
 */
export class ConformSurface {
    static __wrap(ptr) {
        const obj = Object.create(ConformSurface.prototype);
        obj.__wbg_ptr = ptr;
        ConformSurfaceFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        ConformSurfaceFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_conformsurface_free(ptr, 0);
    }
    /**
     * As [`conform_landings`], on this surface.
     * @param {Float32Array} points
     * @param {Float32Array} along
     * @param {number} reach
     * @returns {Float32Array}
     */
    landings(points, along, reach) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF32ToWasm0(points, wasm.__wbindgen_export);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF32ToWasm0(along, wasm.__wbindgen_export);
            const len1 = WASM_VECTOR_LEN;
            wasm.conformsurface_landings(retptr, this.__wbg_ptr, ptr0, len0, ptr1, len1, reach);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v3 = getArrayF32FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export2(r0, r1 * 4, 4);
            return v3;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * A target surface ready for `landings`: its positions, and its triangles' corners three at a time (none for a
     * triangle soup). Built once, used for as many pieces as lie on it.
     * @param {Float32Array} target
     * @param {Uint32Array} indices
     */
    constructor(target, indices) {
        const ptr0 = passArrayF32ToWasm0(target, wasm.__wbindgen_export);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArray32ToWasm0(indices, wasm.__wbindgen_export);
        const len1 = WASM_VECTOR_LEN;
        const ret = wasm.conformsurface_new(ptr0, len0, ptr1, len1);
        this.__wbg_ptr = ret;
        ConformSurfaceFinalization.register(this, this.__wbg_ptr, this);
        return this;
    }
    /**
     * As `new`, its tree split by surface area: two to three times as long to build, up to twice as fast to search
     * on an uneven scene; worth it for a target many points land on.
     * @param {Float32Array} target
     * @param {Uint32Array} indices
     * @returns {ConformSurface}
     */
    static withSah(target, indices) {
        const ptr0 = passArrayF32ToWasm0(target, wasm.__wbindgen_export);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArray32ToWasm0(indices, wasm.__wbindgen_export);
        const len1 = WASM_VECTOR_LEN;
        const ret = wasm.conformsurface_withSah(ptr0, len0, ptr1, len1);
        return ConformSurface.__wrap(ret);
    }
}
if (Symbol.dispose) ConformSurface.prototype[Symbol.dispose] = ConformSurface.prototype.free;

/**
 * A Conform modifier's targets, each brought into the conformed object's space, as one surface made ready on its
 * first use and kept: a set of targets many pieces are laid on is searched without building it again.
 */
export class ConformTargets {
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        ConformTargetsFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_conformtargets_free(ptr, 0);
    }
    /**
     * Adds triangles as three.js keeps them (`indices` empty for a soup), `matrix` taking them into the object's space.
     * @param {Float32Array} positions
     * @param {Uint32Array} indices
     * @param {Float32Array} matrix
     */
    addTriangles(positions, indices, matrix) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF32ToWasm0(positions, wasm.__wbindgen_export);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArray32ToWasm0(indices, wasm.__wbindgen_export);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passArrayF32ToWasm0(matrix, wasm.__wbindgen_export);
            const len2 = WASM_VECTOR_LEN;
            wasm.conformtargets_addTriangles(retptr, this.__wbg_ptr, ptr0, len0, ptr1, len1, ptr2, len2);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            if (r1) {
                throw takeObject(r0);
            }
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Adds `mesh`, `matrix` (16 numbers, as three.js keeps `elements`) taking it into the object's space.
     * @param {PolyMesh} mesh
     * @param {Float32Array} matrix
     */
    add(mesh, matrix) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            _assertClass(mesh, PolyMesh);
            const ptr0 = passArrayF32ToWasm0(matrix, wasm.__wbindgen_export);
            const len0 = WASM_VECTOR_LEN;
            wasm.conformtargets_add(retptr, this.__wbg_ptr, mesh.__wbg_ptr, ptr0, len0);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            if (r1) {
                throw takeObject(r0);
            }
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Adds every target of `other`, `matrix` (16 numbers; empty for none) taking them into this set's space.
     * @param {ConformTargets} other
     * @param {Float32Array} matrix
     */
    merge(other, matrix) {
        _assertClass(other, ConformTargets);
        const ptr0 = passArrayF32ToWasm0(matrix, wasm.__wbindgen_export);
        const len0 = WASM_VECTOR_LEN;
        wasm.conformtargets_merge(this.__wbg_ptr, other.__wbg_ptr, ptr0, len0);
    }
    constructor() {
        const ret = wasm.conformtargets_new();
        this.__wbg_ptr = ret;
        ConformTargetsFinalization.register(this, this.__wbg_ptr, this);
        return this;
    }
    /**
     * Splits the tree by surface area from here on: slower to build, faster to search (see `ConformSurface.withSah`).
     */
    useSah() {
        wasm.conformtargets_useSah(this.__wbg_ptr);
    }
}
if (Symbol.dispose) ConformTargets.prototype[Symbol.dispose] = ConformTargets.prototype.free;

export class Evaluated {
    static __wrap(ptr) {
        const obj = Object.create(Evaluated.prototype);
        obj.__wbg_ptr = ptr;
        EvaluatedFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        EvaluatedFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_evaluated_free(ptr, 0);
    }
    /**
     * The map channels from 2 up, in order.
     * @returns {Uint32Array}
     */
    get channel_numbers() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.evaluated_channel_numbers(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayU32FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export2(r0, r1 * 4, 4);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Their u v per vertex, one channel after another.
     * @returns {Float32Array}
     */
    get channel_uvs() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.evaluated_channel_uvs(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF32FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export2(r0, r1 * 4, 4);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {Uint32Array}
     */
    get edges() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.evaluated_edges(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayU32FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export2(r0, r1 * 4, 4);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Runs of `triangles` by material id: first index, index count, material id, repeated.
     * @returns {Uint32Array}
     */
    get groups() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.evaluated_groups(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayU32FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export2(r0, r1 * 4, 4);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {Float32Array}
     */
    get normals() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.evaluated_normals(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF32FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export2(r0, r1 * 4, 4);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * How many polygons the result has, before triangulation.
     * @returns {number}
     */
    get polygons() {
        const ret = wasm.evaluated_polygons(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {Float32Array}
     */
    get positions() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.evaluated_positions(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF32FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export2(r0, r1 * 4, 4);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {Uint32Array}
     */
    get triangles() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.evaluated_triangles(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayU32FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export2(r0, r1 * 4, 4);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {Float32Array}
     */
    get uvs() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.evaluated_uvs(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF32FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export2(r0, r1 * 4, 4);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
}
if (Symbol.dispose) Evaluated.prototype[Symbol.dispose] = Evaluated.prototype.free;

/**
 * Operands of a Boolean taken as one, for one kernel call where there would be one each
 * (33 vents cut one after another took 0.5 to 5 s, in one Boolean 84 to 167 ms). Each is placed as it is
 * added, and only while its box meets none of the others', so the group is pieces apart, which the kernel takes
 * without its self-intersection scan. Each operand keeps its polygons' materials, smoothing and maps.
 */
export class OperandGroup {
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        OperandGroupFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_operandgroup_free(ptr, 0);
    }
    /**
     * Adds `operand` placed by `matrix` (as `withOperand` takes it) when its box meets none of the group's; false, and
     * the group as it was, when it meets one.
     * @param {PolyMesh} operand
     * @param {Float32Array} matrix
     * @returns {boolean}
     */
    add(operand, matrix) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            _assertClass(operand, PolyMesh);
            const ptr0 = passArrayF32ToWasm0(matrix, wasm.__wbindgen_export);
            const len0 = WASM_VECTOR_LEN;
            wasm.operandgroup_add(retptr, this.__wbg_ptr, operand.__wbg_ptr, ptr0, len0);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return r0 !== 0;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * How many operands the group holds.
     * @returns {number}
     */
    get count() {
        const ret = wasm.operandgroup_count(this.__wbg_ptr);
        return ret >>> 0;
    }
    constructor() {
        const ret = wasm.operandgroup_new();
        this.__wbg_ptr = ret;
        OperandGroupFinalization.register(this, this.__wbg_ptr, this);
        return this;
    }
    /**
     * The operands, in turn, whose box misses `base`'s: a cut that removes nothing there, a piece added apart. A miss
     * inside the base's box is not told apart within a group.
     * @param {PolyMesh} base
     * @returns {Uint32Array}
     */
    outside(base) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            _assertClass(base, PolyMesh);
            wasm.operandgroup_outside(retptr, this.__wbg_ptr, base.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayU32FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export2(r0, r1 * 4, 4);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * The group as one mesh, already placed: give it to `withOperand` or `withOperandSeam` with the identity matrix.
     * @returns {PolyMesh}
     */
    toMesh() {
        const ret = wasm.operandgroup_toMesh(this.__wbg_ptr);
        return PolyMesh.__wrap(ret);
    }
}
if (Symbol.dispose) OperandGroup.prototype[Symbol.dispose] = OperandGroup.prototype.free;

/**
 * What [`PolyMesh::edit`] made: the new mesh, the level the operation worked at and what is
 * selected there (usually what Max leaves selected: the polygons an Extrude made, the edges a
 * Cap closed), and whether the operation is checked against 3ds Max's own result.
 */
export class PolyEdit {
    static __wrap(ptr) {
        const obj = Object.create(PolyEdit.prototype);
        obj.__wbg_ptr = ptr;
        PolyEditFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        PolyEditFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_polyedit_free(ptr, 0);
    }
    /**
     * @returns {boolean}
     */
    get checked() {
        const ret = wasm.polyedit_checked(this.__wbg_ptr);
        return ret !== 0;
    }
    /**
     * What Detach took away, as mesh bytes with its edges; empty for every other operation.
     * @returns {Uint8Array}
     */
    get detached() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.polyedit_detached(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayU8FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export2(r0, r1 * 1, 1);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {string}
     */
    get level() {
        let deferred1_0;
        let deferred1_1;
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.polyedit_level(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            deferred1_0 = r0;
            deferred1_1 = r1;
            return getStringFromWasm0(r0, r1);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
            wasm.__wbindgen_export2(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * @returns {Uint32Array}
     */
    get selection() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.polyedit_selection(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayU32FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export2(r0, r1 * 4, 4);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * The new mesh; taken once.
     * @returns {PolyMesh | undefined}
     */
    takeMesh() {
        const ret = wasm.polyedit_takeMesh(this.__wbg_ptr);
        return ret === 0 ? undefined : PolyMesh.__wrap(ret);
    }
}
if (Symbol.dispose) PolyEdit.prototype[Symbol.dispose] = PolyEdit.prototype.free;

/**
 * A polygon mesh held in WebAssembly memory, one level of a modifier stack. Applying a modifier
 * makes a new one and leaves this one as it was, so an editor can keep every level and run the
 * stack again from the one that changed.
 */
export class PolyMesh {
    static __wrap(ptr) {
        const obj = Object.create(PolyMesh.prototype);
        obj.__wbg_ptr = ptr;
        PolyMeshFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        PolyMeshFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_polymesh_free(ptr, 0);
    }
    /**
     * A new mesh: this one with `modifier` (JSON, as `packages/three-modifiers` types it) applied.
     * @param {string} modifier
     * @returns {PolyMesh}
     */
    apply(modifier) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passStringToWasm0(modifier, wasm.__wbindgen_export, wasm.__wbindgen_export3);
            const len0 = WASM_VECTOR_LEN;
            wasm.polymesh_apply(retptr, this.__wbg_ptr, ptr0, len0);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return PolyMesh.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * What a renderer draws. A mesh from a `.max` file is shaded by its smoothing groups, as Max
     * shades it; one from triangles, smoothly across edges whose faces meet at less than
     * `smoothing` degrees.
     * @param {number} smoothing
     * @returns {Evaluated}
     */
    buffers(smoothing) {
        const ret = wasm.polymesh_buffers(this.__wbg_ptr, smoothing);
        return Evaluated.__wrap(ret);
    }
    /**
     * A new mesh: this one laid onto `targets` by a Conform modifier (`settings` its JSON); `before`, the same
     * objects as they stood earlier, for Rigid. Each set is placed by its matrix (16 numbers taking it into this
     * mesh's space; empty for none), so one set made ready serves however its object moves. A selection from
     * below moves each point by its weight, and passes up unless Facing or Step changed the polygons. The note
     * counts the points that met nothing.
     * @param {string} settings
     * @param {ConformTargets} targets
     * @param {Float32Array} targets_matrix
     * @param {ConformTargets} before
     * @param {Float32Array} before_matrix
     * @returns {PolyMesh}
     */
    conformed(settings, targets, targets_matrix, before, before_matrix) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passStringToWasm0(settings, wasm.__wbindgen_export, wasm.__wbindgen_export3);
            const len0 = WASM_VECTOR_LEN;
            _assertClass(targets, ConformTargets);
            const ptr1 = passArrayF32ToWasm0(targets_matrix, wasm.__wbindgen_export);
            const len1 = WASM_VECTOR_LEN;
            _assertClass(before, ConformTargets);
            const ptr2 = passArrayF32ToWasm0(before_matrix, wasm.__wbindgen_export);
            const len2 = WASM_VECTOR_LEN;
            wasm.polymesh_conformed(retptr, this.__wbg_ptr, ptr0, len0, targets.__wbg_ptr, ptr1, len1, before.__wbg_ptr, ptr2, len2);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return PolyMesh.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * The same mesh, as a level of its own, with `note` as its note.
     * @param {string | null} [note]
     * @returns {PolyMesh}
     */
    copy(note) {
        var ptr0 = isLikeNone(note) ? 0 : passStringToWasm0(note, wasm.__wbindgen_export, wasm.__wbindgen_export3);
        var len0 = WASM_VECTOR_LEN;
        const ret = wasm.polymesh_copy(this.__wbg_ptr, ptr0, len0);
        return PolyMesh.__wrap(ret);
    }
    /**
     * The edges in Max's numbering, as pairs of vertices: what Editable Poly's edge selections
     * count. Each edit appends the edges it makes and drops the ones it removes, as Max does.
     * @returns {Uint32Array}
     */
    edges() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.polymesh_edges(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayU32FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export2(r0, r1 * 4, 4);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * A new mesh: this one with one Editable Poly operation applied, given as JSON (`{ "op":
     * "extrude", "level": "polygon", "selection": [4, 5], "type": "group", "height": 5 }`;
     * [`poly_operations`] lists them). This one is left as it was.
     * @param {string} request
     * @returns {PolyEdit}
     */
    edit(request) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passStringToWasm0(request, wasm.__wbindgen_export, wasm.__wbindgen_export3);
            const len0 = WASM_VECTOR_LEN;
            wasm.polymesh_edit(retptr, this.__wbg_ptr, ptr0, len0);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return PolyEdit.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * A mesh handed over whole as bytes (a `.max` stack's base, from `packages/max`, or what
     * [`to_bytes`](Self::to_bytes) wrote), with its edge numbering when the bytes carry one.
     * @param {Uint8Array} bytes
     * @returns {PolyMesh}
     */
    static fromBytes(bytes) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArray8ToWasm0(bytes, wasm.__wbindgen_export);
            const len0 = WASM_VECTOR_LEN;
            wasm.polymesh_fromBytes(retptr, ptr0, len0);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return PolyMesh.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * A level that is a shape, from its splines as JSON (`Shape::from_json`).
     * @param {string} shape
     * @returns {PolyMesh}
     */
    static fromShape(shape) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passStringToWasm0(shape, wasm.__wbindgen_export, wasm.__wbindgen_export3);
            const len0 = WASM_VECTOR_LEN;
            wasm.polymesh_fromShape(retptr, ptr0, len0);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return PolyMesh.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * As [`Self::from_triangles`], with more per-vertex values carried as map channels (as `evaluate` takes them).
     * @param {Float32Array} positions
     * @param {Float32Array} uvs
     * @param {Uint32Array} indices
     * @param {Uint32Array} carried_numbers
     * @param {Float32Array} carried
     * @returns {PolyMesh}
     */
    static fromTrianglesCarrying(positions, uvs, indices, carried_numbers, carried) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF32ToWasm0(positions, wasm.__wbindgen_export);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF32ToWasm0(uvs, wasm.__wbindgen_export);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passArray32ToWasm0(indices, wasm.__wbindgen_export);
            const len2 = WASM_VECTOR_LEN;
            const ptr3 = passArray32ToWasm0(carried_numbers, wasm.__wbindgen_export);
            const len3 = WASM_VECTOR_LEN;
            const ptr4 = passArrayF32ToWasm0(carried, wasm.__wbindgen_export);
            const len4 = WASM_VECTOR_LEN;
            wasm.polymesh_fromTrianglesCarrying(retptr, ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return PolyMesh.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * A triangle mesh as three.js has it; `uvs` and `indices` may be empty. Coplanar triangle
     * pairs are taken as the quads they were made from, and vertices at the same position are
     * joined, so subdivision sees one surface.
     * @param {Float32Array} positions
     * @param {Float32Array} uvs
     * @param {Uint32Array} indices
     * @returns {PolyMesh}
     */
    static fromTriangles(positions, uvs, indices) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF32ToWasm0(positions, wasm.__wbindgen_export);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF32ToWasm0(uvs, wasm.__wbindgen_export);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passArray32ToWasm0(indices, wasm.__wbindgen_export);
            const len2 = WASM_VECTOR_LEN;
            wasm.polymesh_fromTriangles(retptr, ptr0, len0, ptr1, len1, ptr2, len2);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return PolyMesh.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * The mod context 3ds Max gives a modifier added on top of this mesh, as JSON
     * (`{ "frame": [x, y, z, move], "box": [min, max] | null }`): centred on the selection it
     * passes up, or the whole mesh's box when it passes none.
     * @returns {string}
     */
    modContext() {
        let deferred1_0;
        let deferred1_1;
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.polymesh_modContext(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            deferred1_0 = r0;
            deferred1_1 = r1;
            return getStringFromWasm0(r0, r1);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
            wasm.__wbindgen_export2(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * What the modifier that made this mesh is known to do differently from 3ds Max, if anything.
     * @returns {string | undefined}
     */
    get note() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.polymesh_note(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            let v1;
            if (r0 !== 0) {
                v1 = getStringFromWasm0(r0, r1);
                wasm.__wbindgen_export2(r0, r1 * 1, 1);
            }
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * What to say about a Boolean step from this mesh to `result` that did nothing useful, though it didn't fail: a cut
     * that removes nothing, an added piece that touches nothing, an intersection that leaves nothing. `undefined` when
     * the step did what it should. The operand may be in its own space: only its pieces are counted.
     * @param {string} operation
     * @param {PolyMesh} operand
     * @param {PolyMesh} result
     * @returns {string | undefined}
     */
    operandNote(operation, operand, result) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passStringToWasm0(operation, wasm.__wbindgen_export, wasm.__wbindgen_export3);
            const len0 = WASM_VECTOR_LEN;
            _assertClass(operand, PolyMesh);
            _assertClass(result, PolyMesh);
            wasm.polymesh_operandNote(retptr, this.__wbg_ptr, ptr0, len0, operand.__wbg_ptr, result.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
            if (r3) {
                throw takeObject(r2);
            }
            let v2;
            if (r0 !== 0) {
                v2 = getStringFromWasm0(r0, r1);
                wasm.__wbindgen_export2(r0, r1 * 1, 1);
            }
            return v2;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * For each polygon, the place of its surface in that list, from 1; 0 for none.
     * @returns {Uint32Array}
     */
    polygonSurfaces() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.polymesh_polygonSurfaces(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayU32FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export2(r0, r1 * 4, 4);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {number}
     */
    get polygons() {
        const ret = wasm.polymesh_polygons(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * A 3ds Max primitive built as Max builds it, from settings as JSON (`{ "type": "box",
     * "length": 25, … }`; see `Primitive::from_json`). Shaded by its smoothing groups, as Max
     * shades it.
     * @param {string} settings
     * @returns {PolyMesh}
     */
    static primitive(settings) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passStringToWasm0(settings, wasm.__wbindgen_export, wasm.__wbindgen_export3);
            const len0 = WASM_VECTOR_LEN;
            wasm.polymesh_primitive(retptr, ptr0, len0);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return PolyMesh.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * How far it is from `original`, and how many of its sharp edges it kept, as JSON.
     * @param {PolyMesh} original
     * @returns {string}
     */
    qualityAgainst(original) {
        let deferred1_0;
        let deferred1_1;
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            _assertClass(original, PolyMesh);
            wasm.polymesh_qualityAgainst(retptr, this.__wbg_ptr, original.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            deferred1_0 = r0;
            deferred1_1 = r1;
            return getStringFromWasm0(r0, r1);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
            wasm.__wbindgen_export2(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * How good the mesh is as a mesh, as JSON (`open_formats_geometry::quality`).
     * @returns {string}
     */
    quality() {
        let deferred1_0;
        let deferred1_1;
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.polymesh_quality(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            deferred1_0 = r0;
            deferred1_1 = r1;
            return getStringFromWasm0(r0, r1);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
            wasm.__wbindgen_export2(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * What it picks at its level (border: the whole borders' edges; element: the whole elements'
     * polygons).
     * @returns {Uint32Array}
     */
    selectionIndices() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.polymesh_selectionIndices(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayU32FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export2(r0, r1 * 4, 4);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * The level of the selection this mesh passes up, or `undefined` at object level.
     * @returns {string | undefined}
     */
    selectionLevel() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.polymesh_selectionLevel(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            let v1;
            if (r0 !== 0) {
                v1 = getStringFromWasm0(r0, r1);
                wasm.__wbindgen_export2(r0, r1 * 1, 1);
            }
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Its weight per vertex: 1 where picked, soft selection's falloff around, 0 elsewhere.
     * @returns {Float32Array}
     */
    selectionWeights() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.polymesh_selectionWeights(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF32FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export2(r0, r1 * 4, 4);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Sets the sub-object selection this mesh passes up (a stack's base, an Editable Poly's own
     * picks), as JSON: `{ level, vertex?, edge?, polygon?, soft? }`; `null` or no level for none.
     * @param {string} spec
     */
    setSelection(spec) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passStringToWasm0(spec, wasm.__wbindgen_export, wasm.__wbindgen_export3);
            const len0 = WASM_VECTOR_LEN;
            wasm.polymesh_setSelection(retptr, this.__wbg_ptr, ptr0, len0);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            if (r1) {
                throw takeObject(r0);
            }
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Edit Poly's Create Shape from Selection: edges as a shape (JSON), one spline per chain, a loop closed. `pairs`:
     * vertex pairs, flat (`a0 b0 a1 b1 …`); none takes the edges this level passes up (a Boolean's seam with
     * `selectSeam`). `smooth`: Max's Smooth knots, else Linear.
     * @param {Uint32Array} pairs
     * @param {boolean} smooth
     * @returns {string}
     */
    shapeFromEdges(pairs, smooth) {
        let deferred3_0;
        let deferred3_1;
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArray32ToWasm0(pairs, wasm.__wbindgen_export);
            const len0 = WASM_VECTOR_LEN;
            wasm.polymesh_shapeFromEdges(retptr, this.__wbg_ptr, ptr0, len0, smooth);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
            var ptr2 = r0;
            var len2 = r1;
            if (r3) {
                ptr2 = 0; len2 = 0;
                throw takeObject(r2);
            }
            deferred3_0 = ptr2;
            deferred3_1 = len2;
            return getStringFromWasm0(ptr2, len2);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
            wasm.__wbindgen_export2(deferred3_0, deferred3_1, 1);
        }
    }
    /**
     * This level's shape as JSON, while it is still one.
     * @returns {string | undefined}
     */
    shapeJson() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.polymesh_shapeJson(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            let v1;
            if (r0 !== 0) {
                v1 = getStringFromWasm0(r0, r1);
                wasm.__wbindgen_export2(r0, r1 * 1, 1);
            }
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * This level's shape as line segments, pairs of points (x y z), stepped: what a viewport draws.
     * @returns {Float32Array}
     */
    shapeLines() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.polymesh_shapeLines(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF32FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export2(r0, r1 * 4, 4);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * The exact surfaces its polygons are on, as JSON ([`SurfaceMarks::list_json`]); `[]` when none is known.
     *
     * [`SurfaceMarks::list_json`]: open_formats_geometry::surface::SurfaceMarks::list_json
     * @returns {string}
     */
    surfaceList() {
        let deferred1_0;
        let deferred1_1;
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.polymesh_surfaceList(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            deferred1_0 = r0;
            deferred1_1 = r1;
            return getStringFromWasm0(r0, r1);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
            wasm.__wbindgen_export2(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * The mesh as bytes, with its edges in Max's numbering.
     * @returns {Uint8Array}
     */
    toBytes() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.polymesh_toBytes(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayU8FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export2(r0, r1 * 1, 1);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * For each triangle of [`buffers`](Self::buffers), the polygon it is part of.
     * @returns {Uint32Array}
     */
    trianglePolygons() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.polymesh_trianglePolygons(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayU32FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export2(r0, r1 * 4, 4);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {number}
     */
    get vertices() {
        const ret = wasm.polymesh_vertices(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * [`with_operand`](Self::with_operand) as a Boolean modifier runs it for an editor: the result passes up the seam
     * (the edges where the operands' surfaces meet) as an edge selection, for a Chamfer above to take, as Max's
     * Boolean does. `carry`: this mesh is the previous operand's result, and its selection the seam so far (false for
     * the first operand: a selection from below is not part of the seam). `clean` joins each input polygon's pieces
     * again and dissolves points on straight runs, as Blender's exact Boolean does before a Bevel.
     * @param {string} operation
     * @param {PolyMesh} operand
     * @param {Float32Array} matrix
     * @param {boolean} clean
     * @param {boolean} carry
     * @returns {PolyMesh}
     */
    withOperandSeam(operation, operand, matrix, clean, carry) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passStringToWasm0(operation, wasm.__wbindgen_export, wasm.__wbindgen_export3);
            const len0 = WASM_VECTOR_LEN;
            _assertClass(operand, PolyMesh);
            const ptr1 = passArrayF32ToWasm0(matrix, wasm.__wbindgen_export);
            const len1 = WASM_VECTOR_LEN;
            wasm.polymesh_withOperandSeam(retptr, this.__wbg_ptr, ptr0, len0, operand.__wbg_ptr, ptr1, len1, clean, carry);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return PolyMesh.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * A new mesh: this one with one operand of a Boolean modifier applied. `operation` is
     * `union`, `subtract`, `intersect` or `attach`; `matrix` (16 numbers, column by column, as
     * three.js keeps `elements`) takes the operand into this mesh's object space. Both must be
     * closed surfaces, except to attach. The result is numbered anew; a sub-object selection from
     * below does not pass it.
     * @param {string} operation
     * @param {PolyMesh} operand
     * @param {Float32Array} matrix
     * @returns {PolyMesh}
     */
    withOperand(operation, operand, matrix) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passStringToWasm0(operation, wasm.__wbindgen_export, wasm.__wbindgen_export3);
            const len0 = WASM_VECTOR_LEN;
            _assertClass(operand, PolyMesh);
            const ptr1 = passArrayF32ToWasm0(matrix, wasm.__wbindgen_export);
            const len1 = WASM_VECTOR_LEN;
            wasm.polymesh_withOperand(retptr, this.__wbg_ptr, ptr0, len0, operand.__wbg_ptr, ptr1, len1);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
            if (r2) {
                throw takeObject(r1);
            }
            return PolyMesh.__wrap(r0);
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
}
if (Symbol.dispose) PolyMesh.prototype[Symbol.dispose] = PolyMesh.prototype.free;

/**
 * A sparse distance field held in WebAssembly.
 */
export class SdfField {
    static __wrap(ptr) {
        const obj = Object.create(SdfField.prototype);
        obj.__wbg_ptr = ptr;
        SdfFieldFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        SdfFieldFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_sdffield_free(ptr, 0);
    }
    /**
     * @returns {number}
     */
    get background() {
        const ret = wasm.sdffield_background(this.__wbg_ptr);
        return ret;
    }
    /**
     * How many blocks it holds, without copying anything out (a cache counting its memory: `8³` values of four bytes
     * a block, and a key).
     * @returns {number}
     */
    get blockCount() {
        const ret = wasm.sdffield_blockCount(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * Its blocks' coordinates, three a block.
     * @returns {Int32Array}
     */
    keys() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.sdffield_keys(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayI32FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export2(r0, r1 * 4, 4);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * A field from geo's blocks.
     * @param {number} voxel
     * @param {number} background
     * @param {Int32Array} keys
     * @param {Float32Array} values
     */
    constructor(voxel, background, keys, values) {
        const ptr0 = passArray32ToWasm0(keys, wasm.__wbindgen_export);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF32ToWasm0(values, wasm.__wbindgen_export);
        const len1 = WASM_VECTOR_LEN;
        const ret = wasm.sdffield_new(voxel, background, ptr0, len0, ptr1, len1);
        this.__wbg_ptr = ret;
        SdfFieldFinalization.register(this, this.__wbg_ptr, this);
        return this;
    }
    /**
     * @param {number} x
     * @param {number} y
     * @param {number} z
     * @returns {number}
     */
    sample(x, y, z) {
        const ret = wasm.sdffield_sample(this.__wbg_ptr, x, y, z);
        return ret;
    }
    /**
     * Signs this unsigned distance by flooding the air (geo's `signByFlood`): `bounds` the box (min then max), `air` points
     * three numbers each. Returns how many points the air reached, then how many were enclosed.
     * @param {number} iso
     * @param {Float64Array} bounds
     * @param {Float64Array} air
     * @returns {Uint32Array}
     */
    signByFlood(iso, bounds, air) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            const ptr0 = passArrayF64ToWasm0(bounds, wasm.__wbindgen_export);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passArrayF64ToWasm0(air, wasm.__wbindgen_export);
            const len1 = WASM_VECTOR_LEN;
            wasm.sdffield_signByFlood(retptr, this.__wbg_ptr, iso, ptr0, len0, ptr1, len1);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v3 = getArrayU32FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export2(r0, r1 * 4, 4);
            return v3;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Its blocks' values, `8³` a block, in the order of `keys`.
     * @returns {Float32Array}
     */
    values() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.sdffield_values(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF32FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export2(r0, r1 * 4, 4);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {number}
     */
    get voxel() {
        const ret = wasm.sdffield_voxel(this.__wbg_ptr);
        return ret;
    }
}
if (Symbol.dispose) SdfField.prototype[Symbol.dispose] = SdfField.prototype.free;

/**
 * Fields that travel together: `shapesFields`' distance and channels, or the fields a surface samples.
 */
export class SdfFields {
    static __wrap(ptr) {
        const obj = Object.create(SdfFields.prototype);
        obj.__wbg_ptr = ptr;
        SdfFieldsFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        SdfFieldsFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_sdffields_free(ptr, 0);
    }
    /**
     * @returns {number}
     */
    get length() {
        const ret = wasm.sdffields_length(this.__wbg_ptr);
        return ret >>> 0;
    }
    constructor() {
        const ret = wasm.sdffields_new();
        this.__wbg_ptr = ret;
        SdfFieldsFinalization.register(this, this.__wbg_ptr, this);
        return this;
    }
    /**
     * Adds a copy of a field already in WebAssembly (geo's field kept there by a kernel), copied here, not through
     * JavaScript.
     * @param {SdfField} field
     */
    pushField(field) {
        _assertClass(field, SdfField);
        wasm.sdffields_pushField(this.__wbg_ptr, field.__wbg_ptr);
    }
    /**
     * Adds a field from geo's blocks.
     * @param {number} voxel
     * @param {number} background
     * @param {Int32Array} keys
     * @param {Float32Array} values
     */
    push(voxel, background, keys, values) {
        const ptr0 = passArray32ToWasm0(keys, wasm.__wbindgen_export);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF32ToWasm0(values, wasm.__wbindgen_export);
        const len1 = WASM_VECTOR_LEN;
        wasm.sdffields_push(this.__wbg_ptr, voxel, background, ptr0, len0, ptr1, len1);
    }
    /**
     * Takes field `i` out (each can be taken once).
     * @param {number} i
     * @returns {SdfField | undefined}
     */
    take(i) {
        const ret = wasm.sdffields_take(this.__wbg_ptr, i);
        return ret === 0 ? undefined : SdfField.__wrap(ret);
    }
}
if (Symbol.dispose) SdfFields.prototype[Symbol.dispose] = SdfFields.prototype.free;

/**
 * What a closed mesh gave: its signed distance, or how many edges keep it from being closed.
 */
export class SdfSolid {
    static __wrap(ptr) {
        const obj = Object.create(SdfSolid.prototype);
        obj.__wbg_ptr = ptr;
        SdfSolidFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        SdfSolidFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_sdfsolid_free(ptr, 0);
    }
    /**
     * Edges between faces wound against each other.
     * @returns {number}
     */
    get against() {
        const ret = wasm.sdfsolid_against(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * The middle of the first of them.
     * @returns {Float64Array}
     */
    get at() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.sdfsolid_at(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF64FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export2(r0, r1 * 8, 8);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Edges with a face on one side only.
     * @returns {number}
     */
    get open() {
        const ret = wasm.sdfsolid_open(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * The field (once), when the mesh was closed.
     * @returns {SdfField | undefined}
     */
    take() {
        const ret = wasm.sdfsolid_take(this.__wbg_ptr);
        return ret === 0 ? undefined : SdfField.__wrap(ret);
    }
}
if (Symbol.dispose) SdfSolid.prototype[Symbol.dispose] = SdfSolid.prototype.free;

/**
 * A field's surface, as geo's `surfaceNets`.
 */
export class SdfSurface {
    static __wrap(ptr) {
        const obj = Object.create(SdfSurface.prototype);
        obj.__wbg_ptr = ptr;
        SdfSurfaceFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        SdfSurfaceFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_sdfsurface_free(ptr, 0);
    }
    /**
     * @returns {Uint32Array}
     */
    get indices() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.sdfsurface_indices(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayU32FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export2(r0, r1 * 4, 4);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {Float32Array}
     */
    get normals() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.sdfsurface_normals(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF32FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export2(r0, r1 * 4, 4);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * @returns {Float32Array}
     */
    get positions() {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.sdfsurface_positions(retptr, this.__wbg_ptr);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF32FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export2(r0, r1 * 4, 4);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
    /**
     * Sampled field `i`'s value at every vertex.
     * @param {number} i
     * @returns {Float32Array}
     */
    sample(i) {
        try {
            const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
            wasm.sdfsurface_sample(retptr, this.__wbg_ptr, i);
            var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
            var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
            var v1 = getArrayF32FromWasm0(r0, r1).slice();
            wasm.__wbindgen_export2(r0, r1 * 4, 4);
            return v1;
        } finally {
            wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }
}
if (Symbol.dispose) SdfSurface.prototype[Symbol.dispose] = SdfSurface.prototype.free;

/**
 * @param {Float32Array} points
 * @param {Float32Array} target
 * @param {Uint32Array} indices
 * @param {Float32Array} along
 * @param {number} reach
 * @returns {Float32Array}
 */
export function conformLandings(points, target, indices, along, reach) {
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passArrayF32ToWasm0(points, wasm.__wbindgen_export);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF32ToWasm0(target, wasm.__wbindgen_export);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArray32ToWasm0(indices, wasm.__wbindgen_export);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passArrayF32ToWasm0(along, wasm.__wbindgen_export);
        const len3 = WASM_VECTOR_LEN;
        wasm.conformLandings(retptr, ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, reach);
        var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
        var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
        var v5 = getArrayF32FromWasm0(r0, r1).slice();
        wasm.__wbindgen_export2(r0, r1 * 4, 4);
        return v5;
    } finally {
        wasm.__wbindgen_add_to_stack_pointer(16);
    }
}

/**
 * One Editable Spline operation on a shape given as JSON. Returns JSON:
 * `{ shape, boolean?, note?, detached? }`. The shape given is left as it was.
 * @param {string} shape
 * @param {string} request
 * @returns {string}
 */
export function editSpline(shape, request) {
    let deferred4_0;
    let deferred4_1;
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passStringToWasm0(shape, wasm.__wbindgen_export, wasm.__wbindgen_export3);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passStringToWasm0(request, wasm.__wbindgen_export, wasm.__wbindgen_export3);
        const len1 = WASM_VECTOR_LEN;
        wasm.editSpline(retptr, ptr0, len0, ptr1, len1);
        var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
        var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
        var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
        var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
        var ptr3 = r0;
        var len3 = r1;
        if (r3) {
            ptr3 = 0; len3 = 0;
            throw takeObject(r2);
        }
        deferred4_0 = ptr3;
        deferred4_1 = len3;
        return getStringFromWasm0(ptr3, len3);
    } finally {
        wasm.__wbindgen_add_to_stack_pointer(16);
        wasm.__wbindgen_export2(deferred4_0, deferred4_1, 1);
    }
}

/**
 * Runs `stack` (JSON: an array of modifiers, bottom first) on a triangle mesh, as
 * [`PolyMesh::from_triangles`] reads it. `smoothing` is the angle in degrees below which faces
 * are shaded smoothly into each other.
 * `carried` holds more per-vertex values to carry through the stack as map channels: `carried_numbers` names each
 * channel, and `carried` has two numbers a vertex for each in turn. They come out among the evaluated channels.
 * @param {Float32Array} positions
 * @param {Float32Array} uvs
 * @param {Uint32Array} indices
 * @param {Uint8Array} faces
 * @param {Uint32Array} carried_numbers
 * @param {Float32Array} carried
 * @param {string} stack
 * @param {number} smoothing
 * @returns {Evaluated}
 */
export function evaluate(positions, uvs, indices, faces, carried_numbers, carried, stack, smoothing) {
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passArrayF32ToWasm0(positions, wasm.__wbindgen_export);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF32ToWasm0(uvs, wasm.__wbindgen_export);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArray32ToWasm0(indices, wasm.__wbindgen_export);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passArray8ToWasm0(faces, wasm.__wbindgen_export);
        const len3 = WASM_VECTOR_LEN;
        const ptr4 = passArray32ToWasm0(carried_numbers, wasm.__wbindgen_export);
        const len4 = WASM_VECTOR_LEN;
        const ptr5 = passArrayF32ToWasm0(carried, wasm.__wbindgen_export);
        const len5 = WASM_VECTOR_LEN;
        const ptr6 = passStringToWasm0(stack, wasm.__wbindgen_export, wasm.__wbindgen_export3);
        const len6 = WASM_VECTOR_LEN;
        wasm.evaluate(retptr, ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4, ptr5, len5, ptr6, len6, smoothing);
        var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
        var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
        var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
        if (r2) {
            throw takeObject(r1);
        }
        return Evaluated.__wrap(r0);
    } finally {
        wasm.__wbindgen_add_to_stack_pointer(16);
    }
}

/**
 * A tiling noise volume: `size`³ texels, x fastest, spanning `period` lattice cells; `kind` by its catalogue name
 * (`value`, `perlin`, `worley`, `worleyEdge`, `cell`). The same values as the shading package's TypeScript reference.
 * @param {number} size
 * @param {number} period
 * @param {string} kind
 * @param {number} octaves
 * @param {number} gain
 * @param {number} seed
 * @returns {Float32Array}
 */
export function noiseVolume(size, period, kind, octaves, gain, seed) {
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passStringToWasm0(kind, wasm.__wbindgen_export, wasm.__wbindgen_export3);
        const len0 = WASM_VECTOR_LEN;
        wasm.noiseVolume(retptr, size, period, ptr0, len0, octaves, gain, seed);
        var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
        var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
        var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
        var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
        if (r3) {
            throw takeObject(r2);
        }
        var v2 = getArrayF32FromWasm0(r0, r1).slice();
        wasm.__wbindgen_export2(r0, r1 * 4, 4);
        return v2;
    } finally {
        wasm.__wbindgen_add_to_stack_pointer(16);
    }
}

/**
 * The Editable Poly operations [`PolyMesh::edit`] takes, as JSON: `[{ "op": "extrude",
 * "levels": ["polygon"], "checked": true }, …]`.
 * @returns {string}
 */
export function polyOperations() {
    let deferred1_0;
    let deferred1_1;
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        wasm.polyOperations(retptr);
        var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
        var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
        deferred1_0 = r0;
        deferred1_1 = r1;
        return getStringFromWasm0(r0, r1);
    } finally {
        wasm.__wbindgen_add_to_stack_pointer(16);
        wasm.__wbindgen_export2(deferred1_0, deferred1_1, 1);
    }
}

/**
 * `b` put on `a` (0), cut out of it (1) or crossed with it (2), run together over `soft`: geo's `combineFields`.
 * @param {SdfField} a
 * @param {SdfField} b
 * @param {number} op
 * @param {number} soft
 * @returns {SdfField}
 */
export function sdfCombineFields(a, b, op, soft) {
    _assertClass(a, SdfField);
    _assertClass(b, SdfField);
    const ret = wasm.sdfCombineFields(a.__wbg_ptr, b.__wbg_ptr, op, soft);
    return SdfField.__wrap(ret);
}

/**
 * A field held at a shorter reach: geo's `narrowField`.
 * @param {SdfField} field
 * @param {number} reach
 * @returns {SdfField}
 */
export function sdfNarrowField(field, reach) {
    _assertClass(field, SdfField);
    const ret = wasm.sdfNarrowField(field.__wbg_ptr, reach);
    return SdfField.__wrap(ret);
}

/**
 * Signed distance to shapes and a field per channel: geo's `shapesFields`. `records` holds the shapes,
 * `SHAPE_STRIDE` (15) numbers each (kind, then its constructor's numbers); `values` their channel values, `channels`
 * a shape; `clip` six numbers (min then max) or none. The distance first, then each channel.
 * @param {Float64Array} records
 * @param {Float64Array} values
 * @param {number} channels
 * @param {number} voxel
 * @param {number} band
 * @param {number} smooth
 * @param {Float64Array} clip
 * @returns {SdfFields}
 */
export function sdfShapesFields(records, values, channels, voxel, band, smooth, clip) {
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passArrayF64ToWasm0(records, wasm.__wbindgen_export);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF64ToWasm0(values, wasm.__wbindgen_export);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArrayF64ToWasm0(clip, wasm.__wbindgen_export);
        const len2 = WASM_VECTOR_LEN;
        wasm.sdfShapesFields(retptr, ptr0, len0, ptr1, len1, channels, voxel, band, smooth, ptr2, len2);
        var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
        var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
        var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
        if (r2) {
            throw takeObject(r1);
        }
        return SdfFields.__wrap(r0);
    } finally {
        wasm.__wbindgen_add_to_stack_pointer(16);
    }
}

/**
 * Signed distance to a closed mesh (nine numbers a triangle), geo's `solidField`; `clip` six numbers or none.
 * @param {Float64Array} tris
 * @param {number} voxel
 * @param {number} band
 * @param {Float64Array} clip
 * @returns {SdfSolid}
 */
export function sdfSolidField(tris, voxel, band, clip) {
    const ptr0 = passArrayF64ToWasm0(tris, wasm.__wbindgen_export);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(clip, wasm.__wbindgen_export);
    const len1 = WASM_VECTOR_LEN;
    const ret = wasm.sdfSolidField(ptr0, len0, voxel, band, ptr1, len1);
    return SdfSolid.__wrap(ret);
}

/**
 * `field`'s surface at `iso` (naive Surface Nets), with normals when asked, and each of `samples` read at every vertex.
 * @param {SdfField} field
 * @param {number} iso
 * @param {boolean} normals
 * @param {SdfFields} samples
 * @returns {SdfSurface}
 */
export function sdfSurfaceNets(field, iso, normals, samples) {
    _assertClass(field, SdfField);
    _assertClass(samples, SdfFields);
    const ret = wasm.sdfSurfaceNets(field.__wbg_ptr, iso, normals, samples.__wbg_ptr);
    return SdfSurface.__wrap(ret);
}

/**
 * Unsigned distance to triangles (nine numbers each), geo's `trianglesField`; `clip` six numbers or none.
 * @param {Float64Array} tris
 * @param {number} voxel
 * @param {number} band
 * @param {Float64Array} clip
 * @returns {SdfField}
 */
export function sdfTrianglesField(tris, voxel, band, clip) {
    const ptr0 = passArrayF64ToWasm0(tris, wasm.__wbindgen_export);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArrayF64ToWasm0(clip, wasm.__wbindgen_export);
    const len1 = WASM_VECTOR_LEN;
    const ret = wasm.sdfTrianglesField(ptr0, len0, voxel, band, ptr1, len1);
    return SdfField.__wrap(ret);
}

/**
 * A parametric shape's splines as JSON, from its settings as JSON (`{ "type": "star", … }`).
 * @param {string} settings
 * @returns {string}
 */
export function shapeFromSettings(settings) {
    let deferred3_0;
    let deferred3_1;
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passStringToWasm0(settings, wasm.__wbindgen_export, wasm.__wbindgen_export3);
        const len0 = WASM_VECTOR_LEN;
        wasm.shapeFromSettings(retptr, ptr0, len0);
        var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
        var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
        var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
        var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
        var ptr2 = r0;
        var len2 = r1;
        if (r3) {
            ptr2 = 0; len2 = 0;
            throw takeObject(r2);
        }
        deferred3_0 = ptr2;
        deferred3_1 = len2;
        return getStringFromWasm0(ptr2, len2);
    } finally {
        wasm.__wbindgen_add_to_stack_pointer(16);
        wasm.__wbindgen_export2(deferred3_0, deferred3_1, 1);
    }
}

/**
 * A shape's splines stepped into points, as JSON: `[{ closed, points: [x, y, z, …] }]`.
 * @param {string} shape
 * @returns {string}
 */
export function shapePoints(shape) {
    let deferred3_0;
    let deferred3_1;
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passStringToWasm0(shape, wasm.__wbindgen_export, wasm.__wbindgen_export3);
        const len0 = WASM_VECTOR_LEN;
        wasm.shapePoints(retptr, ptr0, len0);
        var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
        var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
        var r2 = getDataViewMemory0().getInt32(retptr + 4 * 2, true);
        var r3 = getDataViewMemory0().getInt32(retptr + 4 * 3, true);
        var ptr2 = r0;
        var len2 = r1;
        if (r3) {
            ptr2 = 0; len2 = 0;
            throw takeObject(r2);
        }
        deferred3_0 = ptr2;
        deferred3_1 = len2;
        return getStringFromWasm0(ptr2, len2);
    } finally {
        wasm.__wbindgen_add_to_stack_pointer(16);
        wasm.__wbindgen_export2(deferred3_0, deferred3_1, 1);
    }
}

/**
 * Simplifies a triangle mesh (`open_formats_geometry::simplify`): `attributes` has `stride` numbers a vertex, already
 * scaled by how much each matters, the vertex normal at `normal_column` when it is not negative; `groups` gives each triangle's group (or is empty). Comes back as one list: the error's bits (relative to the mesh's largest extent),
 * the number of triangles left, their corners (three each, over the input's vertices), then which input triangle
 * each was.
 * @param {Float32Array} positions
 * @param {Float32Array} attributes
 * @param {number} stride
 * @param {Uint32Array} indices
 * @param {number} target_triangles
 * @param {number} target_error
 * @param {Uint32Array} groups
 * @param {boolean} lock_border
 * @param {number} normal_column
 * @returns {Uint32Array}
 */
export function simplifyTriangles(positions, attributes, stride, indices, target_triangles, target_error, groups, lock_border, normal_column) {
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        const ptr0 = passArrayF32ToWasm0(positions, wasm.__wbindgen_export);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF32ToWasm0(attributes, wasm.__wbindgen_export);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArray32ToWasm0(indices, wasm.__wbindgen_export);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passArray32ToWasm0(groups, wasm.__wbindgen_export);
        const len3 = WASM_VECTOR_LEN;
        wasm.simplifyTriangles(retptr, ptr0, len0, ptr1, len1, stride, ptr2, len2, target_triangles, target_error, ptr3, len3, lock_border, normal_column);
        var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
        var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
        var v5 = getArrayU32FromWasm0(r0, r1).slice();
        wasm.__wbindgen_export2(r0, r1 * 4, 4);
        return v5;
    } finally {
        wasm.__wbindgen_add_to_stack_pointer(16);
    }
}

/**
 * Runs when the module loads: a panic is reported to the console with its message and place,
 * rather than reaching JavaScript as a bare "unreachable", and kept for [`take_panic`]. The instance should still be
 * dropped after one: Rust state may be left half-changed.
 */
export function start() {
    wasm.start();
}

/**
 * The last panic's message and place, once (cleared on reading): what a call that trapped with "unreachable" died of,
 * whose own error says no more than that.
 * @returns {string | undefined}
 */
export function takePanic() {
    try {
        const retptr = wasm.__wbindgen_add_to_stack_pointer(-16);
        wasm.takePanic(retptr);
        var r0 = getDataViewMemory0().getInt32(retptr + 4 * 0, true);
        var r1 = getDataViewMemory0().getInt32(retptr + 4 * 1, true);
        let v1;
        if (r0 !== 0) {
            v1 = getStringFromWasm0(r0, r1);
            wasm.__wbindgen_export2(r0, r1 * 1, 1);
        }
        return v1;
    } finally {
        wasm.__wbindgen_add_to_stack_pointer(16);
    }
}
function __wbg_get_imports() {
    const import0 = {
        __proto__: null,
        __wbg_Error_30c8987f7c2ed4e2: function(arg0, arg1) {
            const ret = Error(getStringFromWasm0(arg0, arg1));
            return addHeapObject(ret);
        },
        __wbg___wbindgen_throw_41e9ee4f547fc59a: function(arg0, arg1) {
            throw new Error(getStringFromWasm0(arg0, arg1));
        },
        __wbg_error_68d6c0bee57ffe66: function(arg0, arg1) {
            console.error(getStringFromWasm0(arg0, arg1));
        },
        __wbindgen_object_drop_ref: function(arg0) {
            takeObject(arg0);
        },
    };
    return {
        __proto__: null,
        "./open_formats_geometry_wasm_bg.js": import0,
    };
}

const ConformSurfaceFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_conformsurface_free(ptr, 1));
const ConformTargetsFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_conformtargets_free(ptr, 1));
const EvaluatedFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_evaluated_free(ptr, 1));
const OperandGroupFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_operandgroup_free(ptr, 1));
const PolyEditFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_polyedit_free(ptr, 1));
const PolyMeshFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_polymesh_free(ptr, 1));
const SdfFieldFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_sdffield_free(ptr, 1));
const SdfFieldsFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_sdffields_free(ptr, 1));
const SdfSolidFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_sdfsolid_free(ptr, 1));
const SdfSurfaceFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_sdfsurface_free(ptr, 1));

function addHeapObject(obj) {
    if (heap_next === heap.length) heap.push(heap.length + 1);
    const idx = heap_next;
    heap_next = heap[idx];

    heap[idx] = obj;
    return idx;
}

function _assertClass(instance, klass) {
    if (!(instance instanceof klass)) {
        throw new Error(`expected instance of ${klass.name}`);
    }
}

function dropObject(idx) {
    if (idx < 1028) return;
    heap[idx] = heap_next;
    heap_next = idx;
}

function getArrayF32FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getFloat32ArrayMemory0().subarray(ptr / 4, ptr / 4 + len);
}

function getArrayF64FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getFloat64ArrayMemory0().subarray(ptr / 8, ptr / 8 + len);
}

function getArrayI32FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getInt32ArrayMemory0().subarray(ptr / 4, ptr / 4 + len);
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

let cachedFloat64ArrayMemory0 = null;
function getFloat64ArrayMemory0() {
    if (cachedFloat64ArrayMemory0 === null || cachedFloat64ArrayMemory0.byteLength === 0) {
        cachedFloat64ArrayMemory0 = new Float64Array(wasm.memory.buffer);
    }
    return cachedFloat64ArrayMemory0;
}

let cachedInt32ArrayMemory0 = null;
function getInt32ArrayMemory0() {
    if (cachedInt32ArrayMemory0 === null || cachedInt32ArrayMemory0.byteLength === 0) {
        cachedInt32ArrayMemory0 = new Int32Array(wasm.memory.buffer);
    }
    return cachedInt32ArrayMemory0;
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

function getObject(idx) { return heap[idx]; }

let heap = new Array(1024).fill(undefined);
heap.push(undefined, null, true, false);

let heap_next = heap.length;

function isLikeNone(x) {
    return x === undefined || x === null;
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

function passArrayF64ToWasm0(arg, malloc) {
    const ptr = malloc(arg.length * 8, 8) >>> 0;
    getFloat64ArrayMemory0().set(arg, ptr / 8);
    WASM_VECTOR_LEN = arg.length;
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

function takeObject(idx) {
    const ret = getObject(idx);
    dropObject(idx);
    return ret;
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
    cachedFloat64ArrayMemory0 = null;
    cachedInt32ArrayMemory0 = null;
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
        module_or_path = new URL('open_formats_geometry_wasm_bg.wasm', import.meta.url);
    }
    const imports = __wbg_get_imports();

    if (typeof module_or_path === 'string' || (typeof Request === 'function' && module_or_path instanceof Request) || (typeof URL === 'function' && module_or_path instanceof URL)) {
        module_or_path = fetch(module_or_path);
    }

    const { instance, module } = await __wbg_load(await module_or_path, imports);

    return __wbg_finalize_init(instance, module);
}

export { initSync, __wbg_init as default };

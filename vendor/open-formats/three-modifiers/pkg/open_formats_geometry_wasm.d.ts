/* tslint:disable */
/* eslint-disable */

/**
 * Where each point (x, y, z in turn) lands on a target surface (its positions, and its triangles' corners three at a
 * time; none for a triangle soup): along `along` when it has three numbers, else at the nearest point, within `reach`.
 * Ten numbers a point: the triangle, its three corner weights, the landing point, the surface's normal facing where
 * the point came from; the triangle is -1 where it lands nowhere.
 */
export class ConformSurface {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * As [`conform_landings`], on this surface.
     */
    landings(points: Float32Array, along: Float32Array, reach: number): Float32Array;
    /**
     * A target surface ready for `landings`: its positions, and its triangles' corners three at a time (none for a
     * triangle soup). Built once, used for as many pieces as lie on it.
     */
    constructor(target: Float32Array, indices: Uint32Array);
    /**
     * As `new`, its tree split by surface area: two to three times as long to build, up to twice as fast to search
     * on an uneven scene; worth it for a target many points land on.
     */
    static withSah(target: Float32Array, indices: Uint32Array): ConformSurface;
}

/**
 * A Conform modifier's targets, each brought into the conformed object's space, as one surface made ready on its
 * first use and kept: a set of targets many pieces are laid on is searched without building it again.
 */
export class ConformTargets {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Adds triangles as three.js keeps them (`indices` empty for a soup), `matrix` taking them into the object's space.
     */
    addTriangles(positions: Float32Array, indices: Uint32Array, matrix: Float32Array): void;
    /**
     * Adds `mesh`, `matrix` (16 numbers, as three.js keeps `elements`) taking it into the object's space.
     */
    add(mesh: PolyMesh, matrix: Float32Array): void;
    /**
     * Adds every target of `other`, `matrix` (16 numbers; empty for none) taking them into this set's space.
     */
    merge(other: ConformTargets, matrix: Float32Array): void;
    constructor();
    /**
     * Splits the tree by surface area from here on: slower to build, faster to search (see `ConformSurface.withSah`).
     */
    useSah(): void;
}

export class Evaluated {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    /**
     * The map channels from 2 up, in order.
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
    readonly normals: Float32Array;
    /**
     * How many polygons the result has, before triangulation.
     */
    readonly polygons: number;
    readonly positions: Float32Array;
    readonly triangles: Uint32Array;
    readonly uvs: Float32Array;
}

/**
 * Operands of a Boolean taken as one, for one kernel call where there would be one each
 * (33 vents cut one after another took 0.5 to 5 s, in one Boolean 84 to 167 ms). Each is placed as it is
 * added, and only while its box meets none of the others', so the group is pieces apart, which the kernel takes
 * without its self-intersection scan. Each operand keeps its polygons' materials, smoothing and maps.
 */
export class OperandGroup {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Adds `operand` placed by `matrix` (as `withOperand` takes it) when its box meets none of the group's; false, and
     * the group as it was, when it meets one.
     */
    add(operand: PolyMesh, matrix: Float32Array): boolean;
    constructor();
    /**
     * The operands, in turn, whose box misses `base`'s: a cut that removes nothing there, a piece added apart. A miss
     * inside the base's box is not told apart within a group.
     */
    outside(base: PolyMesh): Uint32Array;
    /**
     * The group as one mesh, already placed: give it to `withOperand` or `withOperandSeam` with the identity matrix.
     */
    toMesh(): PolyMesh;
    /**
     * How many operands the group holds.
     */
    readonly count: number;
}

/**
 * What [`PolyMesh::edit`] made: the new mesh, the level the operation worked at and what is
 * selected there (usually what Max leaves selected: the polygons an Extrude made, the edges a
 * Cap closed), and whether the operation is checked against 3ds Max's own result.
 */
export class PolyEdit {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    /**
     * The new mesh; taken once.
     */
    takeMesh(): PolyMesh | undefined;
    readonly checked: boolean;
    /**
     * What Detach took away, as mesh bytes with its edges; empty for every other operation.
     */
    readonly detached: Uint8Array;
    readonly level: string;
    readonly selection: Uint32Array;
}

/**
 * A polygon mesh held in WebAssembly memory, one level of a modifier stack. Applying a modifier
 * makes a new one and leaves this one as it was, so an editor can keep every level and run the
 * stack again from the one that changed.
 */
export class PolyMesh {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    /**
     * A new mesh: this one with `modifier` (JSON, as `packages/three-modifiers` types it) applied.
     */
    apply(modifier: string): PolyMesh;
    /**
     * What a renderer draws. A mesh from a `.max` file is shaded by its smoothing groups, as Max
     * shades it; one from triangles, smoothly across edges whose faces meet at less than
     * `smoothing` degrees.
     */
    buffers(smoothing: number): Evaluated;
    /**
     * A new mesh: this one laid onto `targets` by a Conform modifier (`settings` its JSON); `before`, the same
     * objects as they stood earlier, for Rigid. Each set is placed by its matrix (16 numbers taking it into this
     * mesh's space; empty for none), so one set made ready serves however its object moves. A selection from
     * below moves each point by its weight, and passes up unless Facing or Step changed the polygons. The note
     * counts the points that met nothing.
     */
    conformed(settings: string, targets: ConformTargets, targets_matrix: Float32Array, before: ConformTargets, before_matrix: Float32Array): PolyMesh;
    /**
     * The same mesh, as a level of its own, with `note` as its note.
     */
    copy(note?: string | null): PolyMesh;
    /**
     * The edges in Max's numbering, as pairs of vertices: what Editable Poly's edge selections
     * count. Each edit appends the edges it makes and drops the ones it removes, as Max does.
     */
    edges(): Uint32Array;
    /**
     * A new mesh: this one with one Editable Poly operation applied, given as JSON (`{ "op":
     * "extrude", "level": "polygon", "selection": [4, 5], "type": "group", "height": 5 }`;
     * [`poly_operations`] lists them). This one is left as it was.
     */
    edit(request: string): PolyEdit;
    /**
     * A mesh handed over whole as bytes (a `.max` stack's base, from `packages/max`, or what
     * [`to_bytes`](Self::to_bytes) wrote), with its edge numbering when the bytes carry one.
     */
    static fromBytes(bytes: Uint8Array): PolyMesh;
    /**
     * A level that is a shape, from its splines as JSON (`Shape::from_json`).
     */
    static fromShape(shape: string): PolyMesh;
    /**
     * As [`Self::from_triangles`], with more per-vertex values carried as map channels (as `evaluate` takes them).
     */
    static fromTrianglesCarrying(positions: Float32Array, uvs: Float32Array, indices: Uint32Array, carried_numbers: Uint32Array, carried: Float32Array): PolyMesh;
    /**
     * A triangle mesh as three.js has it; `uvs` and `indices` may be empty. Coplanar triangle
     * pairs are taken as the quads they were made from, and vertices at the same position are
     * joined, so subdivision sees one surface.
     */
    static fromTriangles(positions: Float32Array, uvs: Float32Array, indices: Uint32Array): PolyMesh;
    /**
     * The mod context 3ds Max gives a modifier added on top of this mesh, as JSON
     * (`{ "frame": [x, y, z, move], "box": [min, max] | null }`): centred on the selection it
     * passes up, or the whole mesh's box when it passes none.
     */
    modContext(): string;
    /**
     * What to say about a Boolean step from this mesh to `result` that did nothing useful, though it didn't fail: a cut
     * that removes nothing, an added piece that touches nothing, an intersection that leaves nothing. `undefined` when
     * the step did what it should. The operand may be in its own space: only its pieces are counted.
     */
    operandNote(operation: string, operand: PolyMesh, result: PolyMesh): string | undefined;
    /**
     * For each polygon, the place of its surface in that list, from 1; 0 for none.
     */
    polygonSurfaces(): Uint32Array;
    /**
     * A 3ds Max primitive built as Max builds it, from settings as JSON (`{ "type": "box",
     * "length": 25, … }`; see `Primitive::from_json`). Shaded by its smoothing groups, as Max
     * shades it.
     */
    static primitive(settings: string): PolyMesh;
    /**
     * How far it is from `original`, and how many of its sharp edges it kept, as JSON.
     */
    qualityAgainst(original: PolyMesh): string;
    /**
     * How good the mesh is as a mesh, as JSON (`open_formats_geometry::quality`).
     */
    quality(): string;
    /**
     * What it picks at its level (border: the whole borders' edges; element: the whole elements'
     * polygons).
     */
    selectionIndices(): Uint32Array;
    /**
     * The level of the selection this mesh passes up, or `undefined` at object level.
     */
    selectionLevel(): string | undefined;
    /**
     * Its weight per vertex: 1 where picked, soft selection's falloff around, 0 elsewhere.
     */
    selectionWeights(): Float32Array;
    /**
     * Sets the sub-object selection this mesh passes up (a stack's base, an Editable Poly's own
     * picks), as JSON: `{ level, vertex?, edge?, polygon?, soft? }`; `null` or no level for none.
     */
    setSelection(spec: string): void;
    /**
     * Edit Poly's Create Shape from Selection: edges as a shape (JSON), one spline per chain, a loop closed. `pairs`:
     * vertex pairs, flat (`a0 b0 a1 b1 …`); none takes the edges this level passes up (a Boolean's seam with
     * `selectSeam`). `smooth`: Max's Smooth knots, else Linear.
     */
    shapeFromEdges(pairs: Uint32Array, smooth: boolean): string;
    /**
     * This level's shape as JSON, while it is still one.
     */
    shapeJson(): string | undefined;
    /**
     * This level's shape as line segments, pairs of points (x y z), stepped: what a viewport draws.
     */
    shapeLines(): Float32Array;
    /**
     * The exact surfaces its polygons are on, as JSON ([`SurfaceMarks::list_json`]); `[]` when none is known.
     *
     * [`SurfaceMarks::list_json`]: open_formats_geometry::surface::SurfaceMarks::list_json
     */
    surfaceList(): string;
    /**
     * The mesh as bytes, with its edges in Max's numbering.
     */
    toBytes(): Uint8Array;
    /**
     * For each triangle of [`buffers`](Self::buffers), the polygon it is part of.
     */
    trianglePolygons(): Uint32Array;
    /**
     * [`with_operand`](Self::with_operand) as a Boolean modifier runs it for an editor: the result passes up the seam
     * (the edges where the operands' surfaces meet) as an edge selection, for a Chamfer above to take, as Max's
     * Boolean does. `carry`: this mesh is the previous operand's result, and its selection the seam so far (false for
     * the first operand: a selection from below is not part of the seam). `clean` joins each input polygon's pieces
     * again and dissolves points on straight runs, as Blender's exact Boolean does before a Bevel.
     */
    withOperandSeam(operation: string, operand: PolyMesh, matrix: Float32Array, clean: boolean, carry: boolean): PolyMesh;
    /**
     * A new mesh: this one with one operand of a Boolean modifier applied. `operation` is
     * `union`, `subtract`, `intersect` or `attach`; `matrix` (16 numbers, column by column, as
     * three.js keeps `elements`) takes the operand into this mesh's object space. Both must be
     * closed surfaces, except to attach. The result is numbered anew; a sub-object selection from
     * below does not pass it.
     */
    withOperand(operation: string, operand: PolyMesh, matrix: Float32Array): PolyMesh;
    /**
     * What the modifier that made this mesh is known to do differently from 3ds Max, if anything.
     */
    readonly note: string | undefined;
    readonly polygons: number;
    readonly vertices: number;
}

/**
 * A sparse distance field held in WebAssembly.
 */
export class SdfField {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Its blocks' coordinates, three a block.
     */
    keys(): Int32Array;
    /**
     * A field from geo's blocks.
     */
    constructor(voxel: number, background: number, keys: Int32Array, values: Float32Array);
    sample(x: number, y: number, z: number): number;
    /**
     * Signs this unsigned distance by flooding the air (geo's `signByFlood`): `bounds` the box (min then max), `air` points
     * three numbers each. Returns how many points the air reached, then how many were enclosed.
     */
    signByFlood(iso: number, bounds: Float64Array, air: Float64Array): Uint32Array;
    /**
     * Its blocks' values, `8³` a block, in the order of `keys`.
     */
    values(): Float32Array;
    readonly background: number;
    /**
     * How many blocks it holds, without copying anything out (a cache counting its memory: `8³` values of four bytes
     * a block, and a key).
     */
    readonly blockCount: number;
    readonly voxel: number;
}

/**
 * Fields that travel together: `shapesFields`' distance and channels, or the fields a surface samples.
 */
export class SdfFields {
    free(): void;
    [Symbol.dispose](): void;
    constructor();
    /**
     * Adds a copy of a field already in WebAssembly (geo's field kept there by a kernel), copied here, not through
     * JavaScript.
     */
    pushField(field: SdfField): void;
    /**
     * Adds a field from geo's blocks.
     */
    push(voxel: number, background: number, keys: Int32Array, values: Float32Array): void;
    /**
     * Takes field `i` out (each can be taken once).
     */
    take(i: number): SdfField | undefined;
    readonly length: number;
}

/**
 * What a closed mesh gave: its signed distance, or how many edges keep it from being closed.
 */
export class SdfSolid {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    /**
     * The field (once), when the mesh was closed.
     */
    take(): SdfField | undefined;
    /**
     * Edges between faces wound against each other.
     */
    readonly against: number;
    /**
     * The middle of the first of them.
     */
    readonly at: Float64Array;
    /**
     * Edges with a face on one side only.
     */
    readonly open: number;
}

/**
 * A field's surface, as geo's `surfaceNets`.
 */
export class SdfSurface {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Sampled field `i`'s value at every vertex.
     */
    sample(i: number): Float32Array;
    readonly indices: Uint32Array;
    readonly normals: Float32Array;
    readonly positions: Float32Array;
}

export function conformLandings(points: Float32Array, target: Float32Array, indices: Uint32Array, along: Float32Array, reach: number): Float32Array;

/**
 * One Editable Spline operation on a shape given as JSON. Returns JSON:
 * `{ shape, boolean?, note?, detached? }`. The shape given is left as it was.
 */
export function editSpline(shape: string, request: string): string;

/**
 * Runs `stack` (JSON: an array of modifiers, bottom first) on a triangle mesh, as
 * [`PolyMesh::from_triangles`] reads it. `smoothing` is the angle in degrees below which faces
 * are shaded smoothly into each other.
 * `carried` holds more per-vertex values to carry through the stack as map channels: `carried_numbers` names each
 * channel, and `carried` has two numbers a vertex for each in turn. They come out among the evaluated channels.
 */
export function evaluate(positions: Float32Array, uvs: Float32Array, indices: Uint32Array, faces: Uint8Array, carried_numbers: Uint32Array, carried: Float32Array, stack: string, smoothing: number): Evaluated;

/**
 * A tiling noise volume: `size`³ texels, x fastest, spanning `period` lattice cells; `kind` by its catalogue name
 * (`value`, `perlin`, `worley`, `worleyEdge`, `cell`). The same values as the shading package's TypeScript reference.
 */
export function noiseVolume(size: number, period: number, kind: string, octaves: number, gain: number, seed: number): Float32Array;

/**
 * The Editable Poly operations [`PolyMesh::edit`] takes, as JSON: `[{ "op": "extrude",
 * "levels": ["polygon"], "checked": true }, …]`.
 */
export function polyOperations(): string;

/**
 * `b` put on `a` (0), cut out of it (1) or crossed with it (2), run together over `soft`: geo's `combineFields`.
 */
export function sdfCombineFields(a: SdfField, b: SdfField, op: number, soft: number): SdfField;

/**
 * A field held at a shorter reach: geo's `narrowField`.
 */
export function sdfNarrowField(field: SdfField, reach: number): SdfField;

/**
 * Signed distance to shapes and a field per channel: geo's `shapesFields`. `records` holds the shapes,
 * `SHAPE_STRIDE` (15) numbers each (kind, then its constructor's numbers); `values` their channel values, `channels`
 * a shape; `clip` six numbers (min then max) or none. The distance first, then each channel.
 */
export function sdfShapesFields(records: Float64Array, values: Float64Array, channels: number, voxel: number, band: number, smooth: number, clip: Float64Array): SdfFields;

/**
 * Signed distance to a closed mesh (nine numbers a triangle), geo's `solidField`; `clip` six numbers or none.
 */
export function sdfSolidField(tris: Float64Array, voxel: number, band: number, clip: Float64Array): SdfSolid;

/**
 * `field`'s surface at `iso` (naive Surface Nets), with normals when asked, and each of `samples` read at every vertex.
 */
export function sdfSurfaceNets(field: SdfField, iso: number, normals: boolean, samples: SdfFields): SdfSurface;

/**
 * Unsigned distance to triangles (nine numbers each), geo's `trianglesField`; `clip` six numbers or none.
 */
export function sdfTrianglesField(tris: Float64Array, voxel: number, band: number, clip: Float64Array): SdfField;

/**
 * A parametric shape's splines as JSON, from its settings as JSON (`{ "type": "star", … }`).
 */
export function shapeFromSettings(settings: string): string;

/**
 * A shape's splines stepped into points, as JSON: `[{ closed, points: [x, y, z, …] }]`.
 */
export function shapePoints(shape: string): string;

/**
 * Simplifies a triangle mesh (`open_formats_geometry::simplify`): `attributes` has `stride` numbers a vertex, already
 * scaled by how much each matters, the vertex normal at `normal_column` when it is not negative; `groups` gives each triangle's group (or is empty). Comes back as one list: the error's bits (relative to the mesh's largest extent),
 * the number of triangles left, their corners (three each, over the input's vertices), then which input triangle
 * each was.
 */
export function simplifyTriangles(positions: Float32Array, attributes: Float32Array, stride: number, indices: Uint32Array, target_triangles: number, target_error: number, groups: Uint32Array, lock_border: boolean, normal_column: number): Uint32Array;

/**
 * Runs when the module loads: a panic is reported to the console with its message and place,
 * rather than reaching JavaScript as a bare "unreachable", and kept for [`take_panic`]. The instance should still be
 * dropped after one: Rust state may be left half-changed.
 */
export function start(): void;

/**
 * The last panic's message and place, once (cleared on reading): what a call that trapped with "unreachable" died of,
 * whose own error says no more than that.
 */
export function takePanic(): string | undefined;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_conformsurface_free: (a: number, b: number) => void;
    readonly __wbg_conformtargets_free: (a: number, b: number) => void;
    readonly __wbg_evaluated_free: (a: number, b: number) => void;
    readonly __wbg_operandgroup_free: (a: number, b: number) => void;
    readonly __wbg_polyedit_free: (a: number, b: number) => void;
    readonly __wbg_polymesh_free: (a: number, b: number) => void;
    readonly __wbg_sdffield_free: (a: number, b: number) => void;
    readonly __wbg_sdffields_free: (a: number, b: number) => void;
    readonly __wbg_sdfsolid_free: (a: number, b: number) => void;
    readonly __wbg_sdfsurface_free: (a: number, b: number) => void;
    readonly conformLandings: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number) => void;
    readonly conformsurface_landings: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => void;
    readonly conformsurface_new: (a: number, b: number, c: number, d: number) => number;
    readonly conformsurface_withSah: (a: number, b: number, c: number, d: number) => number;
    readonly conformtargets_add: (a: number, b: number, c: number, d: number, e: number) => void;
    readonly conformtargets_addTriangles: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => void;
    readonly conformtargets_merge: (a: number, b: number, c: number, d: number) => void;
    readonly conformtargets_new: () => number;
    readonly conformtargets_useSah: (a: number) => void;
    readonly editSpline: (a: number, b: number, c: number, d: number, e: number) => void;
    readonly evaluate: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number, p: number) => void;
    readonly evaluated_channel_numbers: (a: number, b: number) => void;
    readonly evaluated_channel_uvs: (a: number, b: number) => void;
    readonly evaluated_edges: (a: number, b: number) => void;
    readonly evaluated_groups: (a: number, b: number) => void;
    readonly evaluated_normals: (a: number, b: number) => void;
    readonly evaluated_polygons: (a: number) => number;
    readonly evaluated_positions: (a: number, b: number) => void;
    readonly evaluated_triangles: (a: number, b: number) => void;
    readonly evaluated_uvs: (a: number, b: number) => void;
    readonly noiseVolume: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => void;
    readonly operandgroup_add: (a: number, b: number, c: number, d: number, e: number) => void;
    readonly operandgroup_count: (a: number) => number;
    readonly operandgroup_new: () => number;
    readonly operandgroup_outside: (a: number, b: number, c: number) => void;
    readonly operandgroup_toMesh: (a: number) => number;
    readonly polyOperations: (a: number) => void;
    readonly polyedit_checked: (a: number) => number;
    readonly polyedit_detached: (a: number, b: number) => void;
    readonly polyedit_level: (a: number, b: number) => void;
    readonly polyedit_selection: (a: number, b: number) => void;
    readonly polyedit_takeMesh: (a: number) => number;
    readonly polymesh_apply: (a: number, b: number, c: number, d: number) => void;
    readonly polymesh_buffers: (a: number, b: number) => number;
    readonly polymesh_conformed: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number) => void;
    readonly polymesh_copy: (a: number, b: number, c: number) => number;
    readonly polymesh_edges: (a: number, b: number) => void;
    readonly polymesh_edit: (a: number, b: number, c: number, d: number) => void;
    readonly polymesh_fromBytes: (a: number, b: number, c: number) => void;
    readonly polymesh_fromShape: (a: number, b: number, c: number) => void;
    readonly polymesh_fromTriangles: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => void;
    readonly polymesh_fromTrianglesCarrying: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number) => void;
    readonly polymesh_modContext: (a: number, b: number) => void;
    readonly polymesh_note: (a: number, b: number) => void;
    readonly polymesh_operandNote: (a: number, b: number, c: number, d: number, e: number, f: number) => void;
    readonly polymesh_polygonSurfaces: (a: number, b: number) => void;
    readonly polymesh_polygons: (a: number) => number;
    readonly polymesh_primitive: (a: number, b: number, c: number) => void;
    readonly polymesh_quality: (a: number, b: number) => void;
    readonly polymesh_qualityAgainst: (a: number, b: number, c: number) => void;
    readonly polymesh_selectionIndices: (a: number, b: number) => void;
    readonly polymesh_selectionLevel: (a: number, b: number) => void;
    readonly polymesh_selectionWeights: (a: number, b: number) => void;
    readonly polymesh_setSelection: (a: number, b: number, c: number, d: number) => void;
    readonly polymesh_shapeFromEdges: (a: number, b: number, c: number, d: number, e: number) => void;
    readonly polymesh_shapeJson: (a: number, b: number) => void;
    readonly polymesh_shapeLines: (a: number, b: number) => void;
    readonly polymesh_surfaceList: (a: number, b: number) => void;
    readonly polymesh_toBytes: (a: number, b: number) => void;
    readonly polymesh_trianglePolygons: (a: number, b: number) => void;
    readonly polymesh_vertices: (a: number) => number;
    readonly polymesh_withOperand: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => void;
    readonly polymesh_withOperandSeam: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => void;
    readonly sdfCombineFields: (a: number, b: number, c: number, d: number) => number;
    readonly sdfNarrowField: (a: number, b: number) => number;
    readonly sdfShapesFields: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number) => void;
    readonly sdfSolidField: (a: number, b: number, c: number, d: number, e: number, f: number) => number;
    readonly sdfSurfaceNets: (a: number, b: number, c: number, d: number) => number;
    readonly sdfTrianglesField: (a: number, b: number, c: number, d: number, e: number, f: number) => number;
    readonly sdffield_background: (a: number) => number;
    readonly sdffield_blockCount: (a: number) => number;
    readonly sdffield_keys: (a: number, b: number) => void;
    readonly sdffield_new: (a: number, b: number, c: number, d: number, e: number, f: number) => number;
    readonly sdffield_sample: (a: number, b: number, c: number, d: number) => number;
    readonly sdffield_signByFlood: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => void;
    readonly sdffield_values: (a: number, b: number) => void;
    readonly sdffield_voxel: (a: number) => number;
    readonly sdffields_length: (a: number) => number;
    readonly sdffields_new: () => number;
    readonly sdffields_push: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => void;
    readonly sdffields_pushField: (a: number, b: number) => void;
    readonly sdffields_take: (a: number, b: number) => number;
    readonly sdfsolid_against: (a: number) => number;
    readonly sdfsolid_at: (a: number, b: number) => void;
    readonly sdfsolid_open: (a: number) => number;
    readonly sdfsolid_take: (a: number) => number;
    readonly sdfsurface_indices: (a: number, b: number) => void;
    readonly sdfsurface_normals: (a: number, b: number) => void;
    readonly sdfsurface_positions: (a: number, b: number) => void;
    readonly sdfsurface_sample: (a: number, b: number, c: number) => void;
    readonly shapeFromSettings: (a: number, b: number, c: number) => void;
    readonly shapePoints: (a: number, b: number, c: number) => void;
    readonly simplifyTriangles: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number) => void;
    readonly start: () => void;
    readonly takePanic: (a: number) => void;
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

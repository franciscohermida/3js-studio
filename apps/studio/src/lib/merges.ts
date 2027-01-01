// Drawing a scene of thousands of small things in few draws. three goes through every object in every view, and four views
// of 3,000 meshes held each frame for 100 to 200 ms, all of it script. So for the views' draws alone, meshes that share a
// material are drawn as one mesh holding a copy of their vertices where they stand (`Merges`), as copies of one geometry
// already are as an instanced draw (batches.ts). The objects themselves stay as they are, for picking, snaps, renders and
// exports, and are hidden only while the views draw (`Standins.begin` and `end`).
//
// Nothing else has to say when an object changed: just before each draw, everything drawn by a stand-in is compared with
// what the stand-in was made from (its geometry, material, place, and whether it is shown), and what differs is taken out
// of the stand-in and draws by itself in that same frame. It joins one again a moment later, off the frame.
//
// A merged mesh wears the very material its members do, with the same attributes, so it is the same shader and the same
// picture. What can't be merged without changing the picture draws by itself: a transparent or transmissive surface (three
// sorts those by object), a material that reads the object's own space (an Object XYZ map: merged vertices are in the
// world), one that moves its vertices, several materials on one mesh.
import * as THREE from "three";
import { modelNormalMatrix, modelScale, modelViewMatrix, modelWorldMatrix, modelWorldMatrixInverse, normalGeometry, normalLocal, positionGeometry, positionLocal, tangentGeometry, tangentLocal } from "three/tsl";

export type Drawable = THREE.Mesh | THREE.LineSegments;

/** What draws in an object's place while the views draw, and what the object was when that was made. */
export interface Stand {
  source: Drawable;
  geometry: THREE.BufferGeometry;
  position: THREE.BufferAttribute;
  version: number;
  index: THREE.BufferAttribute | null;
  indexVersion: number;
  material: THREE.Material | THREE.Material[];
  /** Whether it cast a shadow, and took them. */
  casts: boolean;
  takes: boolean;
  matrix: THREE.Matrix4;
  /** What it hung under when it joined (`Standins.add`). */
  parent: THREE.Object3D | null;
  /** Drawn by the stand-in now; false when the object was taken out of it and draws by itself. */
  live: boolean;
  /** Takes the object out of what stands in for it. */
  blank(): void;
}

export function standOf(source: Drawable, blank: () => void): Stand {
  const { geometry } = source;
  const position = geometry.getAttribute("position") as THREE.BufferAttribute;
  const index = geometry.getIndex();
  return { source, geometry, position, version: position.version, index, indexVersion: index?.version ?? 0, material: source.material, casts: source.castShadow, takes: source.receiveShadow, matrix: source.matrixWorld.clone(), parent: null, live: true, blank };
}

/** Whether an object is still what its stand-in was made from. */
function same(s: Stand): boolean {
  const { source, geometry, index } = s;
  return (
    source.geometry === geometry &&
    source.material === s.material &&
    source.castShadow === s.casts &&
    source.receiveShadow === s.takes &&
    geometry.attributes.position === s.position &&
    s.position.version === s.version &&
    geometry.index === index &&
    (index?.version ?? 0) === s.indexVersion &&
    source.matrixWorld.equals(s.matrix)
  );
}

/** Every object a stand-in draws for, swapped with it round each draw of the views. */
export class Standins {
  #stands = new Map<Drawable, Stand>();
  /** The same, by what each hangs under when it joined: looked at together, and hidden as one where all of it stands aside. */
  #under = new Map<THREE.Object3D, Set<Stand>>();
  #hidden: THREE.Object3D[] = [];

  constructor(
    readonly root: THREE.Object3D,
    /** Something was taken out of its stand-in: it should join one again. */
    readonly onStale: () => void,
  ) {}

  of(source: Drawable): Stand | undefined {
    return this.#stands.get(source);
  }
  add(stand: Stand): void {
    const before = this.#stands.get(stand.source);
    if (before) this.forget(before);
    this.#stands.set(stand.source, stand);
    const parent = (stand.parent = stand.source.parent!);
    const set = this.#under.get(parent);
    if (set) set.add(stand);
    else this.#under.set(parent, new Set([stand]));
  }
  /** Whether an object is still in the scene, hidden or not. */
  holds(source: Drawable): boolean {
    let o: THREE.Object3D | null = source;
    while (o && o !== this.root) o = o.parent;
    return !!o;
  }
  forget(stand: Stand): void {
    if (this.#stands.get(stand.source) === stand) this.#stands.delete(stand.source);
    const set = this.#under.get(stand.parent!);
    if (set?.delete(stand) && !set.size) this.#under.delete(stand.parent!);
  }
  /** An object draws by itself from now on. */
  release(stand: Stand): void {
    if (!stand.live) return;
    stand.live = false;
    stand.blank();
  }

  /** The views are about to draw (world matrices up to date): what changed draws by itself, the rest steps aside. */
  begin(): void {
    let stale = false;
    /** Whether each object above them is in the scene with nothing hidden on the way. */
    const seen = new Map<THREE.Object3D, boolean>([[this.root, this.root.visible]]);
    const shown = (o: THREE.Object3D | null): boolean => {
      if (!o) return false;
      let is = seen.get(o);
      if (is === undefined) seen.set(o, (is = o.visible && shown(o.parent)));
      return is;
    };
    for (const [parent, stands] of this.#under) {
      const above = shown(parent);
      let aside = 0;
      for (const stand of stands) {
        if (!stand.live) continue;
        const { source } = stand;
        if (above && source.visible && source.parent === parent && same(stand)) aside++;
        else {
          this.release(stand);
          stale = true;
        }
      }
      if (!aside) continue;
      if (aside === parent.children.length) this.#hidden.push(parent);
      else for (const stand of stands) if (stand.live) this.#hidden.push(stand.source);
    }
    // Hidden only once all are looked at: an object may hang under another.
    for (const o of this.#hidden) o.visible = false;
    if (stale) this.onStale();
  }

  end(): void {
    for (const o of this.#hidden) o.visible = true;
    this.#hidden.length = 0;
  }
}

/** The object's own space, as shaders read it: merged vertices are in the world, so a material reading any of these draws apart. */
const OWN_SPACE = new Set<unknown>([positionLocal, positionGeometry, normalLocal, normalGeometry, tangentLocal, tangentGeometry, modelWorldMatrix, modelWorldMatrixInverse, modelNormalMatrix, modelViewMatrix, modelScale]);

const read = new WeakMap<THREE.Material, { version: number; whole: boolean }>();
/** Whether a material draws merged vertices as it draws each object's own. Read again when the material is made again. */
export function mergesAlike(material: THREE.Material): boolean {
  // These change in place, without a new version.
  if (material.transparent || !material.visible || ((material as THREE.MeshPhysicalMaterial).transmission ?? 0) > 0 || (material as THREE.MeshPhysicalMaterial).displacementMap) return false;
  const held = read.get(material);
  if (held?.version === material.version) return held.whole;
  let whole = true;
  if ((material as { isNodeMaterial?: boolean }).isNodeMaterial)
    for (const [key, node] of Object.entries(material)) {
      const n = node as { isNode?: boolean; traverse?: (each: (n: unknown) => void) => void } | null;
      if (!whole || !n?.isNode) continue;
      if (key === "positionNode" || key === "vertexNode" || key === "geometryNode" || key === "transmissionNode" || key === "backdropNode") whole = false;
      else n.traverse?.((under) => void (OWN_SPACE.has(under) && (whole = false)));
    }
  read.set(material, { version: material.version, whole });
  return whole;
}

/** The most vertices in one merged mesh: how much is copied at a time, and copied again when what is in it changes. */
const CHUNK = 65_536;
/** The most vertices held merged, over the scene: about 100 MB of them. */
const BUDGET = 3_000_000;
/** An object this large costs its draw anyway: the largest merged, less when the scene's small ones already fill the budget. */
const LARGEST = [16_384, 4_096, 1_024, 256];
/** Objects drawn by themselves before merging starts: a scene of fewer draws fast enough. */
const FEWEST = 128;

interface Chunk {
  key: string;
  object: Drawable;
  stands: Stand[];
  /** Vertices of what it still draws for. */
  used: number;
}
interface Piece extends Stand {
  chunk: Chunk;
  /** Its first index and first vertex in the chunk. */
  start: number;
  first: number;
}

const indexCount = (g: THREE.BufferGeometry) => g.index?.count ?? g.getAttribute("position").count;

/** What must be alike for objects to merge, or null for one that can't. */
function keyOf(source: Drawable): string | null {
  const { geometry, material } = source;
  // Drawn by more than its geometry and where it stands: a file's instances, a skin's bones.
  const { isInstancedMesh, isBatchedMesh, isSkinnedMesh } = source as Partial<THREE.InstancedMesh & THREE.BatchedMesh & THREE.SkinnedMesh>;
  if (isInstancedMesh || isBatchedMesh || isSkinnedMesh) return null;
  if (Array.isArray(material) || source.renderOrder !== 0 || !mergesAlike(material)) return null;
  if (geometry.drawRange.start !== 0 || geometry.drawRange.count !== Infinity || Object.keys(geometry.morphAttributes).length) return null;
  let key = `${source.type}:${material.uuid}:${source.castShadow}:${source.receiveShadow}`;
  const names = Object.keys(geometry.attributes).sort();
  for (const name of names) {
    const a = geometry.attributes[name] as THREE.BufferAttribute;
    if (!a.isBufferAttribute || (a as unknown as THREE.InstancedBufferAttribute).isInstancedBufferAttribute) return null;
    // What turns with the object is turned as it is copied: plain floats only.
    if ((name === "position" || name === "normal" || name === "tangent") && (!(a.array instanceof Float32Array) || a.normalized)) return null;
    key += `|${name},${a.itemSize},${a.array.constructor.name},${a.normalized},${a.gpuType}`;
  }
  return key;
}

const corner = new THREE.Vector3();
const toChunk = new THREE.Matrix4();
const turn = new THREE.Matrix3();

/** An object's indices in its chunk; a mirrored object's triangles turned over, as three draws it. */
function writeIndex(index: Uint32Array, piece: Piece): void {
  const own = piece.geometry.index?.array;
  const count = indexCount(piece.geometry);
  const { start, first } = piece;
  if (own) for (let k = 0; k < count; k++) index[start + k] = first + own[k]!;
  else for (let k = 0; k < count; k++) index[start + k] = first + k;
  if ((piece.source as THREE.Mesh).isMesh && piece.matrix.determinant() < 0)
    for (let k = start; k + 2 < start + count; k += 3) [index[k + 1], index[k + 2]] = [index[k + 2]!, index[k + 1]!];
}

function buildChunk(key: string, sources: Drawable[]): Chunk {
  const like = sources[0]!;
  let vertices = 0;
  let indices = 0;
  for (const s of sources) {
    vertices += s.geometry.getAttribute("position").count;
    indices += indexCount(s.geometry);
  }
  // Its vertices about a point among them, so a scene far from the origin keeps its precision.
  const origin = new THREE.Vector3().setFromMatrixPosition(like.matrixWorld);
  const geometry = new THREE.BufferGeometry();
  const index = new Uint32Array(indices);
  const arrays = Object.entries(like.geometry.attributes).map(([name, a]) => {
    const { array, itemSize, normalized, gpuType } = a as THREE.BufferAttribute;
    const made = new THREE.BufferAttribute(new (array.constructor as Float32ArrayConstructor)(vertices * itemSize), itemSize, normalized);
    made.gpuType = gpuType;
    geometry.setAttribute(name, made);
    return { name, into: made.array, itemSize };
  });
  const object = (like as THREE.Mesh).isMesh ? new THREE.Mesh(geometry, like.material) : new THREE.LineSegments(geometry, like.material);
  const chunk: Chunk = { key, object, stands: [], used: vertices };
  let first = 0;
  let start = 0;
  for (const source of sources) {
    const count = source.geometry.getAttribute("position").count;
    toChunk.copy(source.matrixWorld);
    toChunk.elements[12]! -= origin.x;
    toChunk.elements[13]! -= origin.y;
    toChunk.elements[14]! -= origin.z;
    turn.getNormalMatrix(source.matrixWorld);
    for (const { name, into, itemSize } of arrays) {
      const from = (source.geometry.getAttribute(name) as THREE.BufferAttribute).array;
      const at = first * itemSize;
      if (name !== "position" && name !== "normal" && name !== "tangent") {
        into.set(from.length === count * itemSize ? from : from.subarray(0, count * itemSize), at);
        continue;
      }
      for (let k = 0; k < count; k++) {
        const o = k * itemSize;
        corner.set(from[o]!, from[o + 1]!, from[o + 2]!);
        if (name === "position") corner.applyMatrix4(toChunk);
        else if (name === "normal") corner.applyMatrix3(turn).normalize();
        else corner.transformDirection(source.matrixWorld);
        into[at + o] = corner.x;
        into[at + o + 1] = corner.y;
        into[at + o + 2] = corner.z;
        if (itemSize > 3) into[at + o + 3] = from[o + 3]!;
      }
    }
    const piece = standOf(source, () => {
      // Its triangles (or lines) closed to a point: nothing of it is drawn, and nothing else is copied again.
      const attribute = geometry.index!;
      const size = indexCount(piece.geometry);
      index.fill(piece.first, piece.start, piece.start + size);
      attribute.addUpdateRange(piece.start, size);
      attribute.needsUpdate = true;
      chunk.used -= piece.position.count;
    }) as Piece;
    piece.chunk = chunk;
    piece.start = start;
    piece.first = first;
    writeIndex(index, piece);
    chunk.stands.push(piece);
    first += count;
    start += indexCount(source.geometry);
  }
  geometry.setIndex(new THREE.BufferAttribute(index, 1));
  geometry.computeBoundingSphere();
  object.layers.mask = like.layers.mask;
  object.castShadow = like.castShadow;
  object.receiveShadow = like.receiveShadow;
  object.userData.helper = true;
  object.raycast = () => {};
  object.matrixAutoUpdate = false;
  object.matrix.makeTranslation(origin);
  object.matrixWorldNeedsUpdate = true;
  return chunk;
}

/** Objects that share a material, drawn merged. */
export class Merges {
  #standins: Standins;
  #group: THREE.Object3D;
  #chunks = new Map<string, Set<Chunk>>();
  /** What waits to be merged, by key, and the merged meshes each will take the place of. */
  #jobs: { key: string; sources: Drawable[]; replaces: Chunk[] }[] = [];

  constructor(standins: Standins, group: THREE.Object3D) {
    this.#standins = standins;
    this.#group = group;
  }

  /**
   * What the views would draw object by object now: what is merged and still wanted stays or comes back, what isn't wanted
   * draws by itself, and what is new waits for `work`.
   */
  plan(sources: readonly Drawable[]): void {
    this.#jobs = [];
    const wanted = new Map<Drawable, string>();
    if (sources.length >= FEWEST) {
      const totals = LARGEST.map(() => 0);
      for (const s of sources) {
        const count = s.geometry.getAttribute("position").count;
        LARGEST.forEach((most, k) => count <= most && (totals[k]! += count));
      }
      const largest = LARGEST[Math.max(0, totals.findIndex((t) => t <= BUDGET))]!;
      let held = 0;
      for (const s of sources) {
        const count = s.geometry.getAttribute("position").count;
        if (!count || count > largest || held + count > BUDGET) continue;
        const key = keyOf(s);
        if (!key) continue;
        held += count;
        wanted.set(s, key);
      }
    }
    for (const chunks of this.#chunks.values())
      for (const chunk of chunks) {
        for (const stand of chunk.stands) {
          const piece = stand as Piece;
          if (this.#standins.of(piece.source) !== piece) {
            // Drawn by another now.
            this.#standins.release(piece);
            continue;
          }
          const key = wanted.get(piece.source);
          if (key !== undefined && (key !== chunk.key || !same(piece))) {
            this.#standins.release(piece);
            this.#standins.forget(piece);
          } else if (key === undefined) {
            // Selected or hidden for now, its place in the chunk kept; or gone.
            this.#standins.release(piece);
            if (!same(piece) || !this.#standins.holds(piece.source)) this.#standins.forget(piece);
          } else if (!piece.live) this.#restore(piece);
        }
        if (!chunk.stands.some((s) => this.#standins.of(s.source) === s)) this.#drop(chunk);
      }
    const fresh = new Map<string, Drawable[]>();
    for (const [source, key] of wanted) {
      if (this.#standins.of(source)) continue;
      const list = fresh.get(key);
      if (list) list.push(source);
      else fresh.set(key, [source]);
    }
    for (const [key, list] of fresh) {
      // Small merges of the same kind are taken into the new one, so edits one after another don't leave a draw each.
      const replaces = [...(this.#chunks.get(key) ?? [])].filter((c) => c.used < CHUNK / 2);
      for (const chunk of replaces) for (const s of chunk.stands) if (s.live && this.#standins.of(s.source) === s) list.push(s.source);
      if (list.length > 1) this.#jobs.push({ key, sources: list, replaces });
    }
  }

  /** Before the views draw: a material changed in place into one that doesn't merge (made transparent) draws its objects one by one. */
  check(): void {
    for (const chunks of this.#chunks.values())
      for (const chunk of chunks) {
        if (mergesAlike(chunk.object.material as THREE.Material)) continue;
        for (const s of chunk.stands) if (s.live) this.#standins.release(s);
      }
  }

  /** Merges what waits for about `ms` milliseconds; whether some still waits. */
  work(ms: number): boolean {
    const until = performance.now() + ms;
    while (this.#jobs.length && performance.now() < until) {
      const job = this.#jobs[0]!;
      const take: Drawable[] = [];
      let vertices = 0;
      while (job.sources.length) {
        const next = job.sources.at(-1)!;
        const count = next.geometry.getAttribute("position").count;
        if (take.length && vertices + count > CHUNK) break;
        job.sources.pop();
        // Changed while it waited: the next plan has it.
        if (!this.#standins.holds(next) || keyOf(next) !== job.key) continue;
        next.updateWorldMatrix(true, false);
        take.push(next);
        vertices += count;
      }
      if (take.length) {
        const chunk = buildChunk(job.key, take);
        for (const stand of chunk.stands) this.#standins.add(stand);
        this.#group.add(chunk.object);
        let of = this.#chunks.get(job.key);
        if (!of) this.#chunks.set(job.key, (of = new Set()));
        of.add(chunk);
      }
      // Until the last of the new ones is made, each object is drawn by whichever holds it.
      for (const old of job.replaces) for (const s of old.stands) if (s.live && this.#standins.of(s.source) !== s) this.#standins.release(s);
      if (job.sources.length) continue;
      for (const old of job.replaces) {
        for (const s of old.stands) if (this.#standins.of(s.source) === s) this.#standins.forget(s);
        this.#drop(old);
      }
      this.#jobs.shift();
    }
    return this.#jobs.length > 0;
  }

  dispose(): void {
    this.#jobs = [];
    for (const chunks of [...this.#chunks.values()])
      for (const chunk of [...chunks]) {
        for (const s of chunk.stands) this.#standins.forget(s);
        this.#drop(chunk);
      }
  }

  #restore(piece: Piece): void {
    const attribute = piece.chunk.object.geometry.index!;
    writeIndex(attribute.array as Uint32Array, piece);
    attribute.addUpdateRange(piece.start, indexCount(piece.geometry));
    attribute.needsUpdate = true;
    piece.chunk.used += piece.position.count;
    piece.live = true;
  }

  #drop(chunk: Chunk): void {
    const of = this.#chunks.get(chunk.key);
    of?.delete(chunk);
    if (!of?.size) this.#chunks.delete(chunk.key);
    chunk.object.removeFromParent();
    // The material is its members'.
    chunk.object.geometry.dispose();
  }
}

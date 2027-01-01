// The host bridge's core (docs/hosts.md): what turns a host app's generators into scene objects and cooks them,
// needing nothing of the running studio. It imports no studio.ts, so another app can import it by path to host the same
// generators the same way (scripts/check-embeddable.ts keeps it so): the contract's types, guides to and from scene
// records, the world a generator reads, the order they cook in, and a recipe's modifiers on what they cook.
import type { Id, ModifierRecord, SceneNode, SceneObject, Value } from "@3js-studio/scene";
import { newId } from "@3js-studio/scene";
import { LAYER } from "@3js-studio/viewport";
import { applyModifiers, type Modifier } from "@open-formats/three-modifiers";
import * as THREE from "three";
import type { WebGPURenderer } from "three/webgpu";
import { MeshBVH } from "three-mesh-bvh";

import { type CookHost, MAX_TO_THREE, type Pivot, pivotOf, recipeFrame, tidy, toMax, toModifier } from "@3js-studio/cook";

import type { HostGuide, HostGuideSpec, HostPackage, V3 } from "../generatorTypes.ts";

// The runtime side of the contract is the cooker's (packages/cook), shared with the host app: re-exported for the studio.
export { MAX_TO_THREE, type Pivot, pivotOf, recipeFrame, toMax };

/** One generator placed in a set piece, as the host keeps it. */
export interface GenInstance {
  /** Its name: the studio keeps it as the generator node's name, so renaming the node renames it. */
  id: string;
  package: string;
  seed: number;
  params: Record<string, Value>;
  guides: Record<string, HostGuide>;
  /**
   * The modifiers on what it cooks, bottom first, as three-modifiers takes them (`{ type, ...settings }`), with
   * `enabled: false` where one is off: with the package and its guides, a recipe the host app can cook the same way.
   */
  modifiers?: (Record<string, unknown> & { type: string; enabled?: boolean })[];
  /** Where its modifiers work, with them only: the generator node's place in the world (see `recipeFrame`). */
  pivot?: Pivot;
}

export interface Hit {
  at: V3;
  normal: V3;
  dist: number;
}
export interface WorldQuery {
  ray(from: V3, dir: V3, far: number): Hit | null;
  nearest(p: V3, r: number): Hit | null;
  /**
   * The triangles of what stands in a box, nine numbers each in the world's coordinates (some may reach out of it): for
   * a generator that rebuilds the surface it grows on (a vine growing over walls). Optional in the contract; the studio answers.
   */
  triangles?(box: { min: V3; max: V3 }): Float32Array;
}
export interface Cooked {
  parts: unknown[];
  swaying?: unknown[];
  reach?: { min: V3; max: V3 };
  debug?: V3[][];
  /** What the package says of its cook: one line a stage, with its time. */
  stats?: string;
}

/** What a host's module gives (docs/hosts.md). */
/** A piece of a host's reference: a mesh, or a line through points. */
export type ReferencePart = { name: string; geometry: THREE.BufferGeometry } | { name: string; points: [number, number, number][]; colour?: string; closed?: boolean };

/** What a host's `prepare` is handed. */
export interface HostDrawContext {
  /** The views' renderer: WebGPU only. */
  renderer: WebGPURenderer;
  scene: THREE.Scene;
  camera(name: string, aspect: number): THREE.PerspectiveCamera | null;
  layer: number;
}

export interface HostModule {
  packages: (HostPackage & { cook: unknown })[];
  load(setpiece: Record<string, unknown>): { generators: GenInstance[] };
  /**
   * What is drawn beside a set piece or an asset and never saved into it: a set piece's surroundings built in code (its
   * name the set piece's file without `.json`), or an asset's guides (its name the asset's file without
   * `.scene.json`: `rock-01/v1`), such as a host's annotations read from its own file. Meshes are painted as
   * `meshOf`'s; lines (`points` in the world, three's axes, metres) are drawn in their colour. It may be async, and is
   * asked again when the host reports a change to one of its files.
   */
  reference?(name: string): ReferencePart[] | Promise<ReferencePart[]>;
  /**
   * The host's own material for a node of its open asset (`asset` its file without `.scene.json`), or undefined for
   * the studio's: what the views draw it with (a host's projection, by the node's `extensions`). Asked again when the
   * node's name, extensions or material change; may be async. The views only: renders keep the document's material.
   */
  materialFor?(node: SceneNode, asset: string): THREE.Material | undefined | Promise<THREE.Material | undefined>;
  /**
   * Called just before the views draw (at most once a frame, only when something changed), for passes a host's
   * materials read: a projector's depth from its camera. `camera(name, aspect)` is a camera node's place and lens now,
   * its frame `aspect` wide; `layer` is one the studio's views leave free, for the host's own receivers. Leave the
   * renderer's target as it was.
   */
  prepare?(context: HostDrawContext): void;
  save(setpiece: Record<string, unknown>, generators: GenInstance[]): Record<string, unknown>;
  cookInstance(instance: GenInstance, world?: WorldQuery): Cooked | null;
  meshOf(cooked: Cooked): { still: THREE.BufferGeometry | null; swaying: THREE.BufferGeometry | null };
  materials(): { game: { still: THREE.Material; swaying: THREE.Material }; plain: THREE.Material };
  /**
   * A builder cooked into named parts (an asset's generator: a skip's shell, its decals), each in the asset's space with
   * its output key and material key; the studio and the cooker hang each on the generator's output node of that key.
   */
  cookParts?: CookHost["cookParts"];
  /** A generator type's guides, builders' included (`[]` for one with none); undefined for a type the host lacks. */
  guidesOf?: CookHost["guidesOf"];
  /** The material the host draws a part's material key with; the still one when it has none. */
  materialOf?(key: string): THREE.Material | undefined;
}


// ── Guides: the host's shapes as the studio's objects, and back ──

/**
 * The studio objects a guide becomes: a Point for a point; a Line for the rest (a rect or box its two corners). Linked
 * under `parent`, standing at `under` in the world (the generator node at its pivot): the guide's world points are
 * taken into its space.
 */
export function guideRecords(guide: HostGuide, spec: HostGuideSpec, name: string, parent: Id, layer: Id, under?: THREE.Matrix4): { node: SceneNode; object: Record<string, unknown> } {
  const into = under ? under.clone().invert() : null;
  const local = (p: V3): V3 => (into ? (new THREE.Vector3(...p).applyMatrix4(into).toArray() as V3) : p);
  const id = newId();
  const objectId = newId();
  const node: SceneNode = {
    id,
    name,
    parent,
    object: objectId,
    layer,
    wireColor: "#7fc9c4",
    transform: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
  };
  if (guide.kind === "point") {
    node.transform.position = [...local(guide.at)];
    return { node, object: { id: objectId, base: { kind: "helper", type: "point", params: { size: 0.25 } }, modifiers: [] } };
  }
  const points: { point: V3; smooth: boolean }[] =
    guide.kind === "line"
      ? guide.points.map((p) => ({ point: p, smooth: false }))
      : guide.kind === "spline"
        ? guide.knots.map((k) => ({ point: k.point, smooth: k.kind === "smooth" }))
        : guide.kind === "rect"
          ? [guide.a, guide.b].map((p) => ({ point: p, smooth: false }))
          : [guide.min, guide.max].map((p) => ({ point: p, smooth: false }));
  const closed = guide.kind === "spline" && !!guide.closed;
  void spec;
  return {
    node,
    object: { id: objectId, base: { kind: "spline", label: "Line", shape: { splines: [{ closed, knots: points.map((p) => ({ kind: p.smooth ? "smooth" : "corner", point: toMax(local(p.point)) })) }], steps: 6, optimize: true } }, modifiers: [] },
  };
}

/**
 * A guide as the scene holds it now, in three's world, from its object and the group drawing its node (a spline's knots
 * are in the node's Max object space, its first child); null when either is missing or the object changed kind.
 */
export function readGuide(spec: HostGuideSpec, object: SceneObject | undefined, group: THREE.Object3D | undefined): HostGuide | null {
  if (!object || !group) return null;
  group.updateWorldMatrix(true, false);
  if (spec.kind === "point") {
    const at = new THREE.Vector3().setFromMatrixPosition(group.matrixWorld);
    return { kind: "point", at: tidy(at) };
  }
  if (object.base.kind !== "spline") return null;
  const space = group.children[0];
  if (!space) return null;
  space.updateWorldMatrix(true, false);
  const knots = object.base.shape.splines[0]?.knots ?? [];
  const world = knots.map((k) => {
    const v = new THREE.Vector3(...(k.point as [number, number, number])).applyMatrix4(space.matrixWorld);
    return { point: tidy(v), smooth: k.kind !== "corner" };
  });
  if (!world.length) return null;
  if (spec.kind === "line") return { kind: "line", points: world.map((k) => k.point) };
  if (spec.kind === "spline") return { kind: "spline", knots: world.map((k) => ({ kind: k.smooth ? "smooth" : "corner", point: k.point })), closed: !!object.base.shape.splines[0]?.closed };
  const a = world[0]!.point;
  const b = world.at(-1)!.point;
  return spec.kind === "rect" ? { kind: "rect", a, b } : { kind: "box", min: a, max: b };
}


/** A generator's modifier records as a recipe keeps them: three-modifiers' own shape, `enabled: false` where one is off. */
export function recipeOf(records: (ModifierRecord | undefined)[]): NonNullable<GenInstance["modifiers"]> {
  return records.flatMap((record) => (record ? [{ ...(toModifier(record) as unknown as Record<string, unknown> & { type: string }), ...(record.enabled ? {} : { enabled: false }) }] : []));
}

/** World-changing generators cook first: what they build is part of the world the others read. */
export const COOK_ORDER = { "world-changing": 0, "world-aware": 1, renderer: 2 } as const;

// ── The world a generator reads ──

const tmpBox = new THREE.Box3();
/**
 * The scene's surfaces a generator may meet, as a host app gives them: every drawn mesh but what generators made, apart
 * from the still meshes of the world-changing ones cooked before it (`before`; so never its own, nor what one cooked
 * after it made last time). Meshes are taken by `isMesh`, not `instanceof`, so an app whose three.js is another copy
 * still finds its own; each gets a bounds tree for the nearest points.
 */
export function worldMeshes(root: THREE.Object3D, before: ReadonlySet<Id>): THREE.Mesh[] {
  const meshes: THREE.Mesh[] = [];
  root.updateMatrixWorld(true);
  root.traverseVisible((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || o.userData.helper || !o.layers.isEnabled(LAYER.content)) return;
    const owner = o.userData.generatedBy as Id | undefined;
    if (owner && (!before.has(owner) || o.userData.swaying)) return;
    if (!mesh.geometry.getAttribute("position")?.count) return;
    meshes.push(mesh);
  });
  return meshes;
}

const v = (p: THREE.Vector3): V3 => [p.x, p.y, p.z];

/**
 * A mesh's bounds tree, built the first time a query reaches it. Built for every mesh drawn, eagerly, one of a big
 * scene's (a demo valley's million pebbles) failed with "Array buffer allocation failed" and took every generator and
 * World with it (both generators blank). One that can't be built is left out of the world, and said
 * once.
 */
const treeless = new WeakMap<THREE.BufferGeometry, number>();
/** How long a mesh whose tree failed is left out before it is tried again (memory may have come back). */
const RETRY_MS = 30_000;
function treeOf(mesh: THREE.Mesh): MeshBVH | null {
  const g = mesh.geometry;
  if (g.boundsTree) return g.boundsTree as MeshBVH;
  const failed = treeless.get(g);
  if (failed !== undefined && performance.now() - failed < RETRY_MS) return null;
  try {
    g.boundsTree = new MeshBVH(g);
    treeless.delete(g);
    return g.boundsTree as MeshBVH;
  } catch (error) {
    treeless.set(g, performance.now());
    console.warn(`${mesh.name || mesh.userData.studioId || "a mesh"} is left out of what generators reach: its bounds tree couldn't be built (${error instanceof Error ? error.message : String(error)})`);
    return null;
  }
}
/** Where a mesh stands in the world, all its instances for a batch. */
function worldBounds(mesh: THREE.Mesh, into: THREE.Box3): THREE.Box3 {
  const batch = mesh as unknown as THREE.InstancedMesh;
  if (batch.isInstancedMesh) {
    // Every time: three keeps a batch's box, and moving an instance doesn't clear it.
    batch.computeBoundingBox();
    return into.copy(batch.boundingBox!).applyMatrix4(mesh.matrixWorld);
  }
  mesh.geometry.boundingBox ?? mesh.geometry.computeBoundingBox();
  return into.copy(mesh.geometry.boundingBox!).applyMatrix4(mesh.matrixWorld);
}

/** Rays and nearest points against meshes, in the world's coordinates; normals face the asker. */
export function worldQuery(meshes: THREE.Mesh[]): WorldQuery {
  const raycaster = new THREE.Raycaster();
  raycaster.firstHitOnly = true;
  const inverse = new THREE.Matrix4();
  const local = new THREE.Vector3();
  const normalMatrix = new THREE.Matrix3();
  return {
    ray(from, dir, far) {
      raycaster.set(new THREE.Vector3(...from), new THREE.Vector3(...dir).normalize());
      raycaster.far = far;
      raycaster.layers.enable(LAYER.content);
      // Only what the ray can meet, each with its tree (one without a tree would be tested triangle by triangle).
      const met = meshes.filter((m) => raycaster.ray.intersectsBox(worldBounds(m, tmpBox)) && treeOf(m));
      const hit = raycaster.intersectObjects(met, false)[0];
      if (!hit) return null;
      const n = hit.face ? hit.face.normal.clone().applyNormalMatrix(normalMatrix.getNormalMatrix(hit.object.matrixWorld)).normalize() : new THREE.Vector3(0, 1, 0);
      if (n.dot(raycaster.ray.direction) > 0) n.negate();
      return { at: v(hit.point), normal: v(n), dist: hit.distance };
    },
    triangles(box) {
      const reach = new THREE.Box3(new THREE.Vector3(...box.min), new THREE.Vector3(...box.max));
      const out: number[] = [];
      const a = new THREE.Vector3();
      const b = new THREE.Vector3();
      const c = new THREE.Vector3();
      const localBox = new THREE.Box3();
      const instance = new THREE.Matrix4();
      const world = new THREE.Matrix4();
      for (const mesh of meshes) {
        if (!worldBounds(mesh, tmpBox).intersectsBox(reach)) continue;
        const tree = treeOf(mesh);
        if (!tree) continue;
        // An instanced mesh stands once per instance; a mesh once.
        const many = (mesh as THREE.InstancedMesh).isInstancedMesh ? (mesh as THREE.InstancedMesh) : null;
        const count = many ? many.count : 1;
        for (let k = 0; k < count; k++) {
          world.copy(mesh.matrixWorld);
          if (many) world.multiply((many.getMatrixAt(k, instance), instance));
          // The box in the mesh's own space (the box round the reach's corners taken there): the tree's nodes are
          // tested against that, each triangle against the reach in the world.
          localBox.copy(reach).applyMatrix4(inverse.copy(world).invert());
          tree.shapecast({
            intersectsBounds: (bounds) => bounds.intersectsBox(localBox),
            intersectsTriangle: (tri) => {
              a.copy(tri.a).applyMatrix4(world);
              b.copy(tri.b).applyMatrix4(world);
              c.copy(tri.c).applyMatrix4(world);
              // Its box against the reach, with nothing allocated: a cable's reach in a room is a hundred thousand of these.
              if (
                Math.max(a.x, b.x, c.x) >= reach.min.x && Math.min(a.x, b.x, c.x) <= reach.max.x &&
                Math.max(a.y, b.y, c.y) >= reach.min.y && Math.min(a.y, b.y, c.y) <= reach.max.y &&
                Math.max(a.z, b.z, c.z) >= reach.min.z && Math.min(a.z, b.z, c.z) <= reach.max.z
              )
                out.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
              return false;
            },
          });
        }
      }
      return new Float32Array(out);
    },
    nearest(p, r) {
      const point = new THREE.Vector3(...p);
      let best: Hit | null = null;
      for (const mesh of meshes) {
        if (worldBounds(mesh, tmpBox).distanceToPoint(point) > r) continue;
        const tree = treeOf(mesh);
        if (!tree) continue;
        inverse.copy(mesh.matrixWorld).invert();
        local.copy(point).applyMatrix4(inverse);
        const target = tree.closestPointToPoint(local, undefined, 0, Infinity);
        if (!target) continue;
        const at = target.point.clone().applyMatrix4(mesh.matrixWorld);
        const dist = at.distanceTo(point);
        if (dist > r || (best && dist >= best.dist)) continue;
        // The face's normal, turned to face the point asked about.
        const position = mesh.geometry.getAttribute("position");
        const index = mesh.geometry.getIndex();
        const corner = (k: number) => new THREE.Vector3().fromBufferAttribute(position, index ? index.getX(target.faceIndex * 3 + k) : target.faceIndex * 3 + k);
        const n = new THREE.Triangle(corner(0), corner(1), corner(2)).getNormal(new THREE.Vector3()).applyNormalMatrix(normalMatrix.getNormalMatrix(mesh.matrixWorld)).normalize();
        if (n.dot(point.clone().sub(at)) < 0) n.negate();
        best = { at: v(at), normal: v(n), dist };
      }
      return best;
    },
  };
}


// ── Recipes ──

/**
 * What a generator cooked, through its modifiers: three-modifiers carries the host's own per-vertex attributes through
 * every one (its colour, glow, finish and sway), so the host's materials still read them after. The same call a host app
 * makes (`applyModifiers`), so the two cook a recipe alike. The stack works in `frame` (`recipeFrame`): the geometry
 * goes into it and comes back after. Call `loadModifiers()` first.
 */
export function applyRecipe(geometry: THREE.BufferGeometry, modifiers: NonNullable<GenInstance["modifiers"]>, frame: THREE.Matrix4): THREE.BufferGeometry {
  const live = modifiers.filter((m) => m.enabled !== false);
  if (!live.length) return geometry;
  // three-modifiers 0.5.0 on takes the geometry into the frame and the result back out.
  const out = applyModifiers(
    geometry,
    live.map(({ enabled: _enabled, ...m }) => m as unknown as Modifier),
    { frame },
  );
  geometry.dispose();
  return out;
}

/**
 * A generator as a save writes it: what the studio edited over what the set piece held, so every key the studio doesn't
 * model stays (its `why`, a param no package declares, a point guide's `facing`). Modifiers and pivot are the studio's
 * whole: none edited means none.
 */
export function mergeInstance(held: GenInstance | undefined, edited: GenInstance): GenInstance {
  if (!held) return edited;
  const guides: Record<string, HostGuide> = { ...held.guides };
  for (const [key, guide] of Object.entries(edited.guides)) guides[key] = held.guides[key]?.kind === guide.kind ? ({ ...held.guides[key], ...guide } as HostGuide) : guide;
  const out: GenInstance = { ...held, ...edited, params: { ...held.params, ...edited.params }, guides };
  if (!edited.modifiers) delete out.modifiers;
  if (!edited.pivot) delete out.pivot;
  return out;
}


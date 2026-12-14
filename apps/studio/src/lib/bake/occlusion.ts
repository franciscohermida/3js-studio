// Ambient occlusion baked (the "occlusion" output of a recipe): how much of the open sky above each
// point short rays reach without meeting anything, 1 open to 0 closed in, with no light in it. In a texture on the
// bake UVs (the objects drawn into their atlas twice, once writing where each texel stands in the world and once its
// normal, then rays from each texel), or one value a vertex for a game with no textures. Rays meet everything the views
// draw, not only the baked objects: a shelf against a wall darkens where it meets the wall. Same directions for every
// point (a cosine-weighted golden spiral, as the cooker's per-vertex bake uses), so a bake repeats exactly.
import { metresPerUnit, type Id } from "@3js-studio/scene";
import * as THREE from "three";
import { normalWorld, positionWorld } from "three/tsl";
import { MeshBVH } from "three-mesh-bvh";
import { addAsset } from "../materials/assets.ts";
import { model, sceneView } from "../studio.ts";
import { baking, bakeMeshes } from "./light.ts";
import { encodeAtlas, renderAtlas } from "./material.ts";

export interface OcclusionOptions {
  /** Rays a point (24 for a texture, 32 a vertex). */
  rays?: number;
  /** How far a ray looks, in metres: what counts as a crevice (0.5). */
  distance?: number;
}

/** Directions over the hemisphere about +Z, cosine-weighted, the same for every point. */
function hemisphere(count: number): THREE.Vector3[] {
  const out: THREE.Vector3[] = [];
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let k = 0; k < count; k++) {
    const r = Math.sqrt((k + 0.5) / count);
    const a = k * golden;
    out.push(new THREE.Vector3(r * Math.cos(a), r * Math.sin(a), Math.sqrt(Math.max(0, 1 - r * r))));
  }
  return out;
}

/** Everything the views draw as one triangle soup in world space, for one BVH: what a ray can meet. */
function occluders(): MeshBVH {
  sceneView.root.updateMatrixWorld(true);
  const parts: Float32Array[] = [];
  const p = new THREE.Vector3();
  sceneView.root.traverse((o) => {
    if (!(o instanceof THREE.Mesh) || o.userData.helper || !o.visible) return;
    for (let up: THREE.Object3D | null = o; up; up = up.parent) if (!up.visible) return;
    const g = o.geometry as THREE.BufferGeometry;
    const position = g.getAttribute("position");
    if (!position?.count) return;
    const index = g.index;
    const n = index ? index.count : position.count;
    const out = new Float32Array(n * 3);
    for (let k = 0; k < n; k++) {
      p.fromBufferAttribute(position, index ? index.getX(k) : k).applyMatrix4(o.matrixWorld);
      out.set([p.x, p.y, p.z], 3 * k);
    }
    parts.push(out);
  });
  const all = new Float32Array(parts.reduce((s, a) => s + a.length, 0));
  let at = 0;
  for (const a of parts) {
    all.set(a, at);
    at += a.length;
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(all, 3));
  return new MeshBVH(geometry);
}

/** Rays from points, a share of them open, a few thousand points at a time so the page keeps drawing. */
async function shoot(points: Float32Array, normals: Float32Array, count: number, rays: number, reach: number, report: (done: number) => void): Promise<Float32Array> {
  const bvh = occluders();
  const directions = hemisphere(rays);
  const out = new Float32Array(count);
  const ray = new THREE.Ray();
  const n = new THREE.Vector3();
  const basis = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 0, 1);
  // Off the surface by a little of the reach, so a ray doesn't meet the face it leaves from.
  const lift = reach * 1e-3;
  let last = performance.now();
  try {
    for (let k = 0; k < count; k++) {
      n.set(normals[3 * k]!, normals[3 * k + 1]!, normals[3 * k + 2]!);
      if (n.lengthSq() < 1e-12) {
        out[k] = 1;
        continue;
      }
      n.normalize();
      basis.setFromUnitVectors(up, n);
      let open = 0;
      for (const d of directions) {
        ray.origin.set(points[3 * k]!, points[3 * k + 1]!, points[3 * k + 2]!).addScaledVector(n, lift);
        ray.direction.copy(d).applyQuaternion(basis);
        if (!bvh.raycastFirst(ray, THREE.DoubleSide, 0, reach)) open++;
      }
      out[k] = open / rays;
      if ((k & 1023) === 0 && performance.now() - last > 30) {
        report(k);
        await new Promise((r) => setTimeout(r));
        last = performance.now();
      }
    }
  } finally {
    bvh.geometry.dispose();
  }
  return out;
}

const reachOf = (metres: number) => metres / metresPerUnit(model.doc);

/**
 * Occlusion into one texture on these objects' bake UVs (map channel `channel`; unwrapped together for baking first).
 * Resolves to the image's asset key: a PNG, linear, the value in every channel, as a material's aoMap reads it (red).
 */
export async function bakeOcclusionTexture(ids: Id[], options: OcclusionOptions & { size?: number; channel?: number } = {}): Promise<string> {
  if (baking.value) throw new Error("A bake is already running.");
  const channel = Math.round(options.channel ?? 2);
  const size = Math.round(options.size ?? 512);
  const rays = Math.max(1, Math.round(options.rays ?? 24));
  const meshes = bakeMeshes(ids, channel);
  baking.value = { samples: 0, total: 1 };
  try {
    const where = await renderAtlas(meshes, size, channel, () => positionWorld);
    const facing = await renderAtlas(meshes, size, channel, () => normalWorld);
    // The covered texels' points and normals, packed; alpha marks the texels a chart covers.
    const covered: number[] = [];
    for (let k = 0; k < size * size; k++) if (where[4 * k + 3]! > 0.5) covered.push(k);
    const points = new Float32Array(covered.length * 3);
    const normals = new Float32Array(covered.length * 3);
    covered.forEach((k, j) => {
      for (let c = 0; c < 3; c++) {
        points[3 * j + c] = where[4 * k + c]!;
        normals[3 * j + c] = facing[4 * k + c]!;
      }
    });
    baking.value = { samples: 0, total: covered.length };
    const open = await shoot(points, normals, covered.length, rays, reachOf(options.distance ?? 0.5), (done) => (baking.value = { samples: done, total: covered.length }));
    const pixels = new Float32Array(size * size * 4);
    covered.forEach((k, j) => {
      pixels[4 * k] = pixels[4 * k + 1] = pixels[4 * k + 2] = open[j]!;
      pixels[4 * k + 3] = 1;
    });
    return await addAsset("occlusion.png", "image/png", await encodeAtlas(pixels, size, { srgb: false, dilate: 8 }));
  } finally {
    baking.value = null;
  }
}

/**
 * Occlusion one value a vertex of each object as the views draw it (its parts in order), kept as an asset of float32s
 * with the vertex count it was made for: a later change of shape (another count) leaves it unshown rather than wrong.
 */
export async function bakeOcclusionVertices(ids: Id[], options: OcclusionOptions = {}): Promise<Map<Id, { asset: string; count: number }>> {
  if (baking.value) throw new Error("A bake is already running.");
  const rays = Math.max(1, Math.round(options.rays ?? 32));
  const per = ids.map((id) => ({ id, meshes: bakeMeshes([id], null) }));
  const total = per.reduce((s, x) => s + x.meshes.reduce((t, m) => t + m.geometry.getAttribute("position").count, 0), 0);
  baking.value = { samples: 0, total };
  const out = new Map<Id, { asset: string; count: number }>();
  try {
    let before = 0;
    for (const { id, meshes } of per) {
      const count = meshes.reduce((t, m) => t + m.geometry.getAttribute("position").count, 0);
      const points = new Float32Array(count * 3);
      const normals = new Float32Array(count * 3);
      const p = new THREE.Vector3();
      const n = new THREE.Vector3();
      let at = 0;
      for (const mesh of meshes) {
        mesh.updateWorldMatrix(true, false);
        const g = mesh.geometry as THREE.BufferGeometry;
        if (!g.getAttribute("normal")) g.computeVertexNormals();
        const position = g.getAttribute("position");
        const normal = g.getAttribute("normal");
        const normalMatrix = new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld);
        for (let v = 0; v < position.count; v++, at++) {
          p.fromBufferAttribute(position, v).applyMatrix4(mesh.matrixWorld);
          n.fromBufferAttribute(normal, v).applyMatrix3(normalMatrix).normalize();
          points.set([p.x, p.y, p.z], 3 * at);
          normals.set([n.x, n.y, n.z], 3 * at);
        }
      }
      const values = await shoot(points, normals, count, rays, reachOf(options.distance ?? 0.5), (done) => (baking.value = { samples: before + done, total }));
      before += count;
      out.set(id, { asset: await addAsset(`${model.doc.nodes[id]?.name ?? id} occlusion.f32`, "application/octet-stream", new Uint8Array(values.buffer)), count });
    }
  } finally {
    baking.value = null;
  }
  return out;
}

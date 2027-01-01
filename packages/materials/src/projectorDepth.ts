// What a Camera Map's camera sees first along each ray, so its picture stops there (nodes.ts "cameraMap", ZBuffer Mask).
//
// A plain depth picture speckles the surfaces it was drawn from: the point drawn and the texel's middle are different points of
// a slanted surface, and the tolerance that hides that also lets the picture leak past what touches it. Here each texel keeps the
// plane of the surface it saw, not its depth alone, so both are compared along the same ray, exactly on a flat surface at any
// slant: a point is hidden where the surface seen is nearer than the point's own plane along the texel's ray, and nearer than the
// point along the point's ray (at an inner corner the floor's plane passes behind the wall there, and hides none of it).
import * as THREE from "three";
import { cameraFar, cameraNear, cross, dFdx, dFdy, dot, float, floor, Fn, ivec2, modelWorldMatrix, positionLocal, positionView, positionWorld, select, textureLoad, uniform, varying, vec2, vec3, vec4, viewZToLogarithmicDepth } from "three/tsl";
import { MeshBasicNodeMaterial, type WebGPURenderer } from "three/webgpu";

// oxlint-disable-next-line typescript/no-explicit-any -- TSL's node types do not compose through helpers
type N = any;

/** The longest side of what a camera saw, in texels: an edge of the picture is about one of them wide (2048 × 1152 under a 16:9 picture, 45 MB). */
export const PROJECTOR_DEPTH_SIDE = 2048;

export interface ProjectorDepth {
  /** Whether it is to be drawn: its camera is there and its map asks for it. */
  aimed: boolean;
  /** The plane seen by each texel, as `m` with m · ray = 1 / depth for a ray one unit deep; zero where the camera saw nothing. */
  target: THREE.RenderTarget;
  /** The world to the camera's space (it looks down −Z), and half its frame's width and height one unit away. */
  view: N;
  half: N;
  size: N;
  /** What it was last drawn from, for whoever draws it to tell when that changed; null when there is nothing in it. */
  drawnFrom: unknown[] | null;
}

export function projectorDepth(): ProjectorDepth {
  const target = new THREE.RenderTarget(1, 1, { type: THREE.FloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
  return { aimed: false, target, view: uniform(new THREE.Matrix4()), half: uniform(new THREE.Vector2(1, 1)), size: uniform(new THREE.Vector2(1, 1)), drawnFrom: null };
}

/** Takes the camera as it stands, its frame `aspect` wide; null lets the picture of what it saw go. */
export function aimProjectorDepth(depth: ProjectorDepth, camera: THREE.PerspectiveCamera | null): void {
  depth.aimed = !!camera;
  const aspect = camera?.aspect ?? 1;
  const side = camera ? PROJECTOR_DEPTH_SIDE : 1;
  const [width, height] = [Math.max(1, Math.round(side * Math.min(1, aspect))), Math.max(1, Math.round(side / Math.max(1, aspect)))];
  if (width !== depth.target.width || height !== depth.target.height) {
    // Another size is another texture, with nothing in it.
    depth.target.setSize(width, height);
    depth.drawnFrom = null;
  }
  depth.size.value.set(width, height);
  if (!camera) return;
  depth.view.value.copy(camera.matrixWorldInverse);
  const up = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2);
  depth.half.value.set(up * aspect, up);
}

/**
 * The point drawn, taken where the surface covers the pixel: with several samples a pixel, the pixel's middle can lie past the
 * surface's edge, and the wall showing beside a box was taken for the wall behind it. In a function, as three's own `positionWorld`:
 * it is a place in the world, so a material reading it still draws merged with others (the studio's merges.ts looks for the
 * object's own space among a material's nodes).
 */
export const covered: N = (Fn(() => varying(modelWorldMatrix.mul(positionLocal).xyz as N).setInterpolation(THREE.InterpolationSamplingType.PERSPECTIVE, THREE.InterpolationSamplingMode.CENTROID), "vec3") as N).once()();

/**
 * How much of the point drawn the camera sees, 0 to 1: the nine texels round it, each compared on its own and weighed by how much of
 * it is within a texel of the point. A quarter of that is seen in full, so the picture reaches half a texel behind an edge, as far as
 * the texels can misplace it, and ends softly within the next half: ending on the edge, a hairline of the Outside colour ran round
 * every object, seen from the projecting camera itself. `fudge` multiplies the depths seen (Max's ZFudge): above 1 the picture reaches further behind an edge.
 */
export function seenByProjector(depth: ProjectorDepth, fudge: number): N {
  const { view, half, size } = depth;
  const point: N = view.mul(vec4(covered, 1)).xyz;
  // The surface's own plane, not its shading normal's: a smooth ball of few faces is flat between them.
  const slope = (along: N): N => view.mul(vec4(along, 0)).xyz;
  const normal: N = cross(slope(dFdx(positionWorld)), slope(dFdy(positionWorld)));
  const away: N = point.z.negate().max(1e-6);
  const ray: N = point.div(away);
  const at: N = vec2(ray.x.div(half.x).mul(0.5).add(0.5), float(0.5).sub(ray.y.div(half.y).mul(0.5))).mul(size);
  const middle: N = floor(at);
  // Nearer by less than a texel is wide there is the surface itself.
  const least: N = half.x.mul(2).div(size.x).add(1);
  const seen = (dx: number, dy: number): N => {
    const texel: N = middle.add(vec2(dx, dy)).clamp(vec2(0, 0), size.sub(1));
    const across: N = texel.add(0.5).div(size).mul(2).sub(1);
    const toTexel: N = vec3(across.x.mul(half.x), across.y.negate().mul(half.y), -1);
    const plane: N = textureLoad(depth.target.texture, ivec2(texel)).xyz.div(fudge);
    const own: N = dot(normal, toTexel).div(dot(normal, point));
    const hidden = (dot(plane, toTexel).greaterThan(own.mul(least)) as N).and(dot(plane, ray).mul(away).greaterThan(least));
    return select(hidden as N, float(0), float(1));
  };
  const part: N = at.sub(middle);
  const weight = (along: N, by: number): N => (by < 0 ? along.oneMinus() : by > 0 ? along : float(1)).mul(0.5);
  let sum: N = float(0);
  for (const dy of [-1, 0, 1]) for (const dx of [-1, 0, 1]) sum = sum.add(seen(dx, dy).mul(weight(part.x, dx)).mul(weight(part.y, dy)));
  return sum.mul(4).clamp(0, 1);
}

let planes: MeshBasicNodeMaterial | null = null;
/** Draws the plane of the surface nearest the camera, whichever way it faces. */
function planeMaterial(): MeshBasicNodeMaterial {
  if (planes) return planes;
  planes = new MeshBasicNodeMaterial({ side: THREE.DoubleSide, blending: THREE.NoBlending });
  const normal: N = cross(dFdx(positionView), dFdy(positionView));
  planes.fragmentNode = vec4(normal.div(dot(normal, positionView)), 1);
  // As fine for its distance near the camera as far off, so near can be next to nothing: ground that runs for kilometres would
  // otherwise push it past what stands before the camera.
  planes.depthNode = viewZToLogarithmicDepth(positionView.z as N, cameraNear as N, cameraFar as N) as N;
  return planes;
}

const stage = new THREE.Scene();
stage.matrixWorldAutoUpdate = false;
const eye = new THREE.PerspectiveCamera();
eye.layers.enableAll();
const [middle, matrix] = [new THREE.Vector3(), new THREE.Matrix4()];

/** Draws what a projector's camera sees of these meshes, each where its world matrix puts it. Everything counts as solid. */
export function drawProjectorDepth(renderer: WebGPURenderer, depth: ProjectorDepth, meshes: THREE.Mesh[]): void {
  matrix.copy(depth.view.value).invert().decompose(eye.position, eye.quaternion, eye.scale);
  // As far as the furthest of them, so near and far fit a scene in any unit.
  let far = 0;
  for (const mesh of meshes) {
    const of = (mesh as THREE.InstancedMesh).isInstancedMesh ? (mesh as THREE.InstancedMesh) : mesh.geometry;
    if (!of.boundingSphere) of.computeBoundingSphere();
    const reach = middle.copy(of.boundingSphere!.center).applyMatrix4(mesh.matrixWorld).distanceTo(eye.position) + of.boundingSphere!.radius * mesh.matrixWorld.getMaxScaleOnAxis();
    // A broken mesh (a vertex that is no number) has no reach, and says nothing of the others'.
    if (Number.isFinite(reach)) far = Math.max(far, reach);
  }
  eye.far = far > 0 ? far * 1.01 : 1;
  eye.near = eye.far * 1e-7;
  eye.fov = THREE.MathUtils.radToDeg(2 * Math.atan(depth.half.value.y));
  eye.aspect = depth.half.value.x / depth.half.value.y;
  eye.updateProjectionMatrix();
  eye.updateMatrixWorld(true);
  const was = { target: renderer.getRenderTarget(), color: renderer.getClearColor(new THREE.Color() as never), alpha: renderer.getClearAlpha() };
  // Under one root for the draw, each still where it is in its own scene.
  stage.children = meshes;
  stage.overrideMaterial = planeMaterial();
  try {
    renderer.setRenderTarget(depth.target);
    renderer.setClearColor(0x000000, 0);
    renderer.clear();
    renderer.render(stage, eye);
  } finally {
    stage.children = [];
    renderer.setRenderTarget(was.target);
    renderer.setClearColor(was.color, was.alpha);
  }
}

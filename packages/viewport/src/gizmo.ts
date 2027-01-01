// The move, rotate and scale gizmo across every view: three.js's TransformControls, fed pointer
// events by the viewports (it would otherwise listen to the whole canvas and assume one camera)
// and given each view's camera before that view draws, so it keeps its size on screen in all four.
import { type BufferGeometry, type Camera, Mesh, type Object3D, Quaternion, type Scene, Vector3 } from "three";
import { TransformControls } from "three/addons/controls/TransformControls.js";

import { LAYER } from "./layers.ts";
import { MaxTransformControls } from "./maxGizmo.ts";

/** Which gizmo the views show: 3ds Max's (maxGizmo.ts), or three's TransformControls, kept to compare. */
export type GizmoStyle = "max" | "three";

/** What an editor drives of a gizmo, whichever it is. */
export interface GizmoControls {
  object: Object3D | undefined;
  mode: TransformMode;
  axis: string | null;
  dragging: boolean;
  size: number;
  camera: Camera;
  showX: boolean;
  showY: boolean;
  showZ: boolean;
  showXY: boolean;
  showYZ: boolean;
  showXZ: boolean;
  showXYZE: boolean;
  /** How far a rotation about one ring has gone in the drag, in radians, whole turns counted. */
  readonly rotationAngle: number;
  rotationSnap: number | null;
  scaleSnap: number | null;
  attach(object: Object3D): unknown;
  detach(): unknown;
  setMode(mode: TransformMode): void;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  addEventListener(type: string, listener: (event: any) => void): void;
}

// The pointer methods are typed as taking a PointerEvent, but read only x, y (normalised) and button.
const at = (x: number, y: number, button: number) => ({ x, y, button }) as unknown as PointerEvent;

export type TransformMode = "translate" | "rotate" | "scale";

/**
 * three's handles are picked through invisible shapes much fatter than the handles drawn (cones 0.2
 * wide along the axes, ring tubes 0.1 thick, and cones behind the centre too), which takes clicks far
 * from a handle. Max's are tight: here the shapes are thinned around their axis or ring to about
 * half (a few pixels either side of a line, as Max allows), the centre handle shrunk, and the
 * shapes behind the centre no longer picked (Max's axes go one way).
 */
const THIN = 0.55;
const AXIS: Record<string, Vector3> = { X: new Vector3(1, 0, 0), Y: new Vector3(0, 1, 0), Z: new Vector3(0, 0, 1), E: new Vector3(0, 0, 1) };
const NOT_PICKED = 31;
const PLANE_NORMAL: Record<string, Vector3> = { XY: new Vector3(0, 0, 1), YZ: new Vector3(1, 0, 0), XZ: new Vector3(0, 1, 0) };

function tightenPickers(controls: TransformControls) {
  const picker = (controls as unknown as { _gizmo?: { picker?: Record<string, Object3D> } })._gizmo?.picker;
  if (!picker) return;
  const p = new Vector3();
  const along = new Vector3();
  for (const [mode, group] of Object.entries(picker))
    group.traverse((o) => {
      if (!(o instanceof Mesh)) return;
      const geometry = o.geometry as BufferGeometry & { parameters?: { radius?: number } };
      if (o.name === "XYZ") return void geometry.scale(0.6, 0.6, 0.6);
      const axis = AXIS[o.name];
      if (!axis) return;
      const ring = geometry.type === "TorusGeometry" ? (geometry.parameters?.radius ?? 0) : 0;
      const position = geometry.getAttribute("position");
      geometry.computeBoundingBox();
      const middle = geometry.boundingBox!.getCenter(new Vector3());
      // A translate or scale axis's shape behind the centre is left out of picking.
      if (mode !== "rotate" && middle.dot(axis) < -1e-6) return void o.layers.set(NOT_PICKED);
      for (let i = 0; i < position.count; i++) {
        p.fromBufferAttribute(position, i);
        along.copy(axis).multiplyScalar(p.dot(axis));
        if (ring) {
          // A ring: each point drawn toward the ring's centre line, thinning its tube.
          const centre = p.clone().sub(along).setLength(ring);
          p.sub(centre).multiplyScalar(THIN).add(centre);
        } else p.sub(along).multiplyScalar(THIN).add(along);
        position.setXYZ(i, p.x, p.y, p.z);
      }
      position.needsUpdate = true;
      geometry.computeBoundingSphere();
    });
}

/**
 * three draws guide lines while a handle is hovered or dragged: each axis run out across the scene, and a line from where
 * the drag began. Max draws none (the handles say the axis), and across four views they are noise: never drawn.
 */
function hideGuideLines(controls: TransformControls) {
  const helper = (controls as unknown as { _gizmo?: { helper?: Record<string, Object3D> } })._gizmo?.helper;
  for (const group of Object.values(helper ?? {})) group.traverse((o) => o !== group && o.layers.set(NOT_PICKED));
}

export class Gizmo {
  readonly controls: GizmoControls;
  readonly style: GizmoStyle;
  readonly #helper: Object3D;
  readonly #max: MaxTransformControls | null;
  readonly #three: TransformControls | null;

  constructor(scene: Scene, camera: Camera, style: GizmoStyle = "max") {
    // Anything but three's is Max's: a stale or mistyped setting shows the default.
    this.style = style === "three" ? "three" : "max";
    if (this.style === "max") {
      this.#three = null;
      this.#max = new MaxTransformControls(camera);
      this.controls = this.#max as unknown as GizmoControls;
      this.#helper = this.#max.getHelper();
      this.#helper.traverse((o) => o.layers.set(LAYER.overlay));
    } else {
      this.#max = null;
      const three = (this.#three = new TransformControls(camera));
      this.controls = three as unknown as GizmoControls;
      // Local to what it is attached to: the app attaches it to an object turned to the coordinate
      // system in use (Max's World is Z up, three's Y up), so its axes and labels read as Max's.
      three.setSpace("local");
      this.#helper = three.getHelper();
      // Drawn in every view whatever its shading, and picked on the same layer; then the guide lines and the pickers
      // behind the centre move off it (after, or this would put them back).
      this.#helper.traverse((o) => o.layers.set(LAYER.overlay));
      three.getRaycaster().layers.set(LAYER.overlay);
      tightenPickers(three);
      hideGuideLines(three);
    }
    scene.add(this.#helper);
  }

  get attached(): boolean {
    return this.controls.object !== undefined;
  }

  get dragging(): boolean {
    return this.controls.dragging;
  }

  /** Points the gizmo at a view's camera (and its size in pixels): before that view draws, and before a pointer event in it. */
  useCamera(camera: Camera, width?: number, height?: number): void {
    if (this.#max) return this.#max.setView(camera, width, height);
    this.controls.camera = camera;
    this.#helper.updateMatrixWorld(true);
  }

  /** Whether the pointer (in the view's normalised coordinates) is over a handle; lights the handle up. */
  hover(x: number, y: number): boolean {
    this.#pointer.pointerHover(at(x, y, -1));
    return this.controls.axis !== null;
  }

  /**
   * Starts a drag from a press anywhere, not on a handle, as Max's Move from a press on what it moves: by `axis` (a
   * handle's name in the mode in use: the axis constraint). A move goes in the view's plane where its own is seen edge on
   * (XY in the Front view with World axes).
   */
  grab(x: number, y: number, axis: string): void {
    const object = this.controls.object;
    if (!object) return;
    const normal = this.controls.mode === "translate" ? PLANE_NORMAL[axis] : undefined;
    const facing = normal ? normal.clone().applyQuaternion(object.getWorldQuaternion(new Quaternion())).dot(this.controls.camera.getWorldDirection(new Vector3())) : 1;
    this.controls.axis = Math.abs(facing) < 0.25 ? "XYZ" : axis;
    this.#helper.updateMatrixWorld(true);
    this.#pointer.pointerDown(at(x, y, 0), true);
  }

  down(x: number, y: number): void {
    this.#pointer.pointerDown(at(x, y, 0));
  }

  move(x: number, y: number): void {
    this.#pointer.pointerMove(at(x, y, -1));
  }

  up(x: number, y: number): void {
    this.#pointer.pointerUp(at(x, y, 0));
  }

  get #pointer(): { pointerHover(e: PointerEvent): void; pointerDown(e: PointerEvent, anywhere?: boolean): void; pointerMove(e: PointerEvent): void; pointerUp(e: PointerEvent): void } {
    return (this.#max ?? this.#three)!;
  }

  dispose(): void {
    this.controls.detach();
    if (this.#max) return this.#max.dispose();
    this.#helper.removeFromParent();
    // Made without a DOM element (the views hand it the pointer), so it has no listeners to take off, and its own
    // dispose() throws trying. What it holds is its helper's geometry and materials.
    (this.#helper as Object3D & { dispose(): void }).dispose();
  }
}

// One viewport's camera and how it moves: Max's axis views, its perspective view and the free
// orthographic view an orbited axis view becomes. The world is three.js's (Y up); the views are
// Max's, turned the same way MAXLoader turns Max's Z-up scenes.
import { Matrix4, type Object3D, OrthographicCamera, PerspectiveCamera, Quaternion, Sphere, Vector3 } from "three";

export const VIEW_KINDS = ["top", "bottom", "front", "back", "left", "right", "perspective", "orthographic"] as const;
export type ViewKind = (typeof VIEW_KINDS)[number];
export type Shading = "shaded" | "wireframe";

const LABELS: Record<ViewKind, string> = {
  top: "Top",
  bottom: "Bottom",
  front: "Front",
  back: "Back",
  left: "Left",
  right: "Right",
  perspective: "Perspective",
  orthographic: "Orthographic",
};

// For each axis view: where the camera sits seen from what it looks at, and its up. Max's Top looks
// down its Z with its Y up the screen; in three.js's axes that is down -Y with -Z up the screen.
const AXES: Partial<Record<ViewKind, { back: Vector3; up: Vector3 }>> = {
  top: { back: new Vector3(0, 1, 0), up: new Vector3(0, 0, -1) },
  bottom: { back: new Vector3(0, -1, 0), up: new Vector3(0, 0, 1) },
  front: { back: new Vector3(0, 0, 1), up: new Vector3(0, 1, 0) },
  back: { back: new Vector3(0, 0, -1), up: new Vector3(0, 1, 0) },
  left: { back: new Vector3(-1, 0, 0), up: new Vector3(0, 1, 0) },
  right: { back: new Vector3(1, 0, 0), up: new Vector3(0, 1, 0) },
};
// Max's new-scene perspective view: from front right and above, X running toward the viewer.
const PERSPECTIVE_BACK = new Vector3(1, 0.8, 1).normalize();
const WORLD_UP = new Vector3(0, 1, 0);
/** Max's perspective field of view is measured across the view's width: 45° by default. */
/** Degrees of orbit per pixel dragged. */
const ORBIT_RATE = (0.5 * Math.PI) / 180;

/** An axis view's direction toward the viewer (`back`) and its screen up; none for perspective. */
export function viewAxes(kind: ViewKind): { back: Vector3; up: Vector3 } | undefined {
  return AXES[kind];
}

function orientationFor(back: Vector3, up: Vector3): Quaternion {
  return new Quaternion().setFromRotationMatrix(new Matrix4().lookAt(back, new Vector3(), up));
}

/** A view as plain data (`View.snapshot`). */
export interface ViewSnapshot {
  kind: ViewKind;
  target: [number, number, number];
  orientation: [number, number, number, number];
  distance: number;
  height: number;
  aspect: number;
  /** The horizontal field of view in degrees (perspective); 45 when left out. */
  fov?: number;
}

export class View {
  kind: ViewKind;
  shading: Shading;
  /**
   * A look the host draws this view's surfaces with instead of their own (3js Studio: a bake's, "baked" or
   * "bakedLight"), null for their own. The host swaps materials before the view draws (Viewports.onViewDraw).
   */
  surfaceLook: string | null = null;
  edgedFaces = false;
  /** Whether its surfaces take the shadows the scene's lights cast (Max's Lighting and Shadows > Shadows): the host draws them (Viewports.onViewDraw). */
  shadows = true;
  /** The point the view looks at and orbits around. */
  readonly target = new Vector3();
  /** How far the home grid reaches from the origin: the perspective camera sees that far. */
  groundReach = 0;
  readonly orientation = new Quaternion();
  /** Perspective: from the target to the eye. */
  distance = 200;
  /** Orthographic: world units across the view's height. */
  height = 200;
  aspect = 1;
  /** Perspective: the horizontal field of view in degrees, Max's FOV (45 by default). */
  fov = 45;
  /** A camera this view looks through (the app binds it): its name is the view's label. */
  cameraLabel: string | null = null;
  /** What this view looks through (the camera's own object): not drawn in it, and a click or a region in it never takes it. */
  through: Object3D | null = null;
  /**
   * The camera's lens shift as Max's Physical Camera and V-Ray take it: x and y in frame widths,
   * positive moves the image right and up (the frame left and down).
   */
  lensShift: [number, number] | null = null;
  /**
   * A camera view's frame shape (width over height: the render's, or its background image's). The camera's FOV spans
   * the frame, fitted into the view as the Safe Frame draws it, so what the frame shows is what renders. Null: the FOV
   * spans the view's own width.
   */
  frameAspect: number | null = null;
  /** Something is drawn beneath the view (a camera's background): it clears transparent instead of to its colour. */
  backdrop = false;
  readonly perspective = new PerspectiveCamera(45, 1, 0.1, 1000);
  readonly orthographic = new OrthographicCamera();
  /** The scene's bounds, so the cameras clip nothing in it. */
  readonly bounds = new Sphere(new Vector3(), 100);

  constructor(kind: ViewKind, shading: Shading) {
    this.kind = kind;
    this.shading = shading;
    if (kind === "perspective") this.orientation.copy(orientationFor(PERSPECTIVE_BACK, WORLD_UP));
    this.setKind(kind);
  }

  /** The view as plain data: to send to others in a shared scene, or to take on with `adopt`. */
  snapshot(): ViewSnapshot {
    return {
      kind: this.kind,
      target: this.target.toArray(),
      orientation: this.orientation.toArray() as [number, number, number, number],
      distance: this.distance,
      height: this.height,
      aspect: this.aspect,
      fov: this.fov,
    };
  }

  /** Takes on another view: where it looks from, at what, and how close (Follow, in a shared scene). */
  adopt(s: ViewSnapshot): void {
    this.kind = s.kind;
    this.target.fromArray(s.target);
    this.orientation.fromArray(s.orientation);
    this.distance = s.distance;
    this.height = s.height;
    if (s.fov) this.fov = s.fov;
  }

  get label(): string {
    return (this.kind === "perspective" && this.cameraLabel) || LABELS[this.kind];
  }

  get camera(): PerspectiveCamera | OrthographicCamera {
    return this.kind === "perspective" ? this.perspective : this.orthographic;
  }

  get isOrthographic(): boolean {
    return this.kind !== "perspective";
  }

  /** Half the view's height in world units at the target's depth. */
  get halfHeight(): number {
    return this.isOrthographic ? this.height / 2 : this.distance * Math.tan(this.#verticalFov() / 2);
  }

  /**
   * Turns the view into another kind, keeping what it looks at and, between perspective and
   * orthographic, roughly how much of it shows.
   */
  setKind(kind: ViewKind): void {
    const half = this.halfHeight;
    const wasOrthographic = this.isOrthographic;
    this.kind = kind;
    const axis = AXES[kind];
    if (axis) this.orientation.copy(orientationFor(axis.back, axis.up));
    else if (kind === "perspective" && wasOrthographic && this.#isAxisAligned()) {
      this.orientation.copy(orientationFor(PERSPECTIVE_BACK, WORLD_UP));
    }
    if (this.isOrthographic) this.height = half * 2;
    else this.distance = half / Math.tan(this.#verticalFov() / 2);
  }

  /** Moves the view so the cursor keeps its place on what it drags: `dx`, `dy` in pixels. */
  pan(dx: number, dy: number, viewHeightPx: number): void {
    const perPixel = (this.halfHeight * 2) / viewHeightPx;
    const right = new Vector3(1, 0, 0).applyQuaternion(this.orientation);
    const up = new Vector3(0, 1, 0).applyQuaternion(this.orientation);
    this.target.addScaledVector(right, -dx * perPixel).addScaledVector(up, dy * perPixel);
  }

  /**
   * Orbits: across turns about the world's up, down tilts. About the target (the view's centre), or
   * about `center`, which then keeps its place on screen while the view turns round it. An axis
   * view becomes Orthographic.
   */
  orbit(dx: number, dy: number, center?: Vector3): void {
    this.turn(-dx * ORBIT_RATE, -dy * ORBIT_RATE, center);
  }

  /** Orbit by angles: `yaw` radians about the world's up, `pitch` about the view's own right (a 3D mouse's orbit). */
  turn(yawAngle: number, pitchAngle: number, center?: Vector3): void {
    const before = this.orientation.clone();
    const yaw = new Quaternion().setFromAxisAngle(WORLD_UP, yawAngle);
    const pitch = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), pitchAngle);
    this.orientation.premultiply(yaw).multiply(pitch).normalize();
    if (center) {
      // The same turn carries the target round the centre, so the eye goes round it too.
      const turn = this.orientation.clone().multiply(before.invert());
      this.target.sub(center).applyQuaternion(turn).add(center);
    }
    if (AXES[this.kind]) this.kind = "orthographic";
  }

  /**
   * Zooms by `factor` (below 1 is closer) keeping the point under the cursor in place; `x`, `y`
   * are the cursor in normalised device coordinates (-1 to 1), the centre when left out.
   */
  zoom(factor: number, x = 0, y = 0): void {
    const halfHeight = this.halfHeight;
    const right = new Vector3(1, 0, 0).applyQuaternion(this.orientation);
    const up = new Vector3(0, 1, 0).applyQuaternion(this.orientation);
    const point = this.target
      .clone()
      .addScaledVector(right, x * halfHeight * this.aspect)
      .addScaledVector(up, y * halfHeight);
    this.target.sub(point).multiplyScalar(factor).add(point);
    if (this.isOrthographic) this.height *= factor;
    else this.distance *= factor;
  }

  /** Where a perspective view looks from. */
  get eye(): Vector3 {
    return this.target.clone().addScaledVector(new Vector3(0, 0, 1).applyQuaternion(this.orientation), this.distance);
  }

  /**
   * Fly: turns the view in place, `dx` about the world's up and `dy` about its own right, in
   * pixels; the eye stays where it is and the target swings round it.
   */
  look(dx: number, dy: number): void {
    this.lookBy(-dx * 0.004, -dy * 0.004);
  }

  /** Fly's turn by angles: `yaw` radians about the world's up, `pitch` about the view's own right, the eye staying put. */
  lookBy(yawAngle: number, pitchAngle: number): void {
    const eye = this.eye;
    const yaw = new Quaternion().setFromAxisAngle(WORLD_UP, yawAngle);
    const right = new Vector3(1, 0, 0).applyQuaternion(this.orientation);
    const pitch = new Quaternion().setFromAxisAngle(right, pitchAngle);
    const next = yaw.multiply(pitch).multiply(this.orientation.clone());
    // No rolling over the top: the view's up stays above the horizon.
    if (new Vector3(0, 1, 0).applyQuaternion(next).dot(WORLD_UP) > 0.02) this.orientation.copy(next);
    else this.orientation.premultiply(new Quaternion().setFromAxisAngle(WORLD_UP, yawAngle));
    this.target.copy(eye).addScaledVector(new Vector3(0, 0, -1).applyQuaternion(this.orientation), this.distance);
  }

  /** Fly: moves the eye (and the target with it) by `forward`, `right` and `up` world units in the view's own axes, up along the world's. */
  move(forward: number, right: number, up: number): void {
    const f = new Vector3(0, 0, -1).applyQuaternion(this.orientation);
    const r = new Vector3(1, 0, 0).applyQuaternion(this.orientation);
    this.target.addScaledVector(f, forward).addScaledVector(r, right).addScaledVector(WORLD_UP, up);
  }

  /** Moves the eye and the target along the view's own axes, up being the view's own (a camera dollied, trucked and pedestalled). */
  moveLocal(forward: number, right: number, up: number): void {
    const f = new Vector3(0, 0, -1).applyQuaternion(this.orientation);
    const r = new Vector3(1, 0, 0).applyQuaternion(this.orientation);
    const u = new Vector3(0, 1, 0).applyQuaternion(this.orientation);
    this.target.addScaledVector(f, forward).addScaledVector(r, right).addScaledVector(u, up);
  }

  /** Frames a sphere: it fills the view, with a margin. */
  frame(sphere: Sphere): void {
    const radius = Math.max(sphere.radius, 1e-3) * 1.08;
    this.target.copy(sphere.center);
    if (this.isOrthographic) this.height = 2 * Math.max(radius, radius / this.aspect);
    else {
      const halfFov = Math.min(this.#verticalFov(), (this.fov * Math.PI) / 180) / 2;
      this.distance = radius / Math.sin(halfFov);
    }
  }

  /** Brings both cameras up to date with the view's state and its aspect. */
  update(aspect: number): void {
    this.aspect = aspect;
    const back = new Vector3(0, 0, 1).applyQuaternion(this.orientation);
    // Far enough out to see everything in the scene from wherever the target has moved to.
    const reach = this.bounds.radius + this.target.distanceTo(this.bounds.center) + 1e-3;
    // And far enough to see the grid to where it fades out.
    const ground = this.groundReach + this.target.length();

    const p = this.perspective;
    p.fov = (this.#verticalFov() * 180) / Math.PI;
    p.aspect = aspect;
    p.quaternion.copy(this.orientation);
    p.position.copy(this.target).addScaledVector(back, this.distance);
    // three's view offset moves the frame, in units of a full frame `aspect` wide and 1 high, y
    // downwards; setViewOffset also sets the camera's aspect to that frame's, so it must be the view's.
    const shift = this.kind === "perspective" ? this.lensShift : null;
    // The shift is in the frame's widths: a camera's frame narrower than the view spans the view's height (#verticalFov),
    // so it is frameAspect heights wide; otherwise the view's width.
    const frameWidth = this.frameAspect ? Math.min(aspect, this.frameAspect) : aspect;
    if (shift && (shift[0] || shift[1])) p.setViewOffset(aspect, 1, -shift[0] * frameWidth, shift[1] * frameWidth, aspect, 1);
    else if (p.view) p.clearViewOffset();
    p.near = Math.max(this.distance / 1000, reach / 1e5);
    p.far = this.distance + Math.max(reach * 2, ground);
    p.updateProjectionMatrix();
    p.updateMatrixWorld();

    const o = this.orthographic;
    const half = this.height / 2;
    o.left = -half * aspect;
    o.right = half * aspect;
    o.top = half;
    o.bottom = -half;
    o.quaternion.copy(this.orientation);
    // Deep enough for the scene and for the grid on the ground: an orbited orthographic view looks along the grid, which
    // reaches far past a small scene (it was cut off where it ran past the scene's depth).
    const depth = Math.max(reach, ground);
    o.position.copy(this.target).addScaledVector(back, depth * 2);
    o.near = 0;
    o.far = depth * 4;
    o.updateProjectionMatrix();
    o.updateMatrixWorld();
  }

  #verticalFov(): number {
    // Through a camera, the FOV is across its frame: the frame fills the view's height where the view is wider, its width
    // where it is narrower.
    const across = this.frameAspect ? Math.min(this.aspect, this.frameAspect) : this.aspect;
    return 2 * Math.atan(Math.tan((this.fov * Math.PI) / 360) / Math.max(across, 1e-3));
  }

  #isAxisAligned(): boolean {
    return Object.values(AXES).some((axis) => orientationFor(axis.back, axis.up).angleTo(this.orientation) < 1e-4);
  }
}

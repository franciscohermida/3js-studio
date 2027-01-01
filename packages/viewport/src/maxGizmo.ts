// 3ds Max's transform gizmo, drawn with three.js and driven by the pointer the app hands it: Move's axes, plane corners
// and the centre square that moves in the view's plane; Rotate's axis circles (their far halves dimmed), the outer
// screen circle, the inner trackball and the pie slice with the angle as it turns; Scale's axes, its two-axis
// trapezoids and its uniform triangle. Handles are picked in screen pixels, a few either side of a line as Max allows,
// not through fattened hit shapes. Axes are the attached object's own (the app turns that object to the coordinate
// system in use). It never writes to a document: it moves the object it is attached to and says so ("objectChange",
// "mouseDown", "mouseUp"), so an editor turns that into its edits and another app into whatever it does.
//
// Its surface is the part of three's TransformControls an editor drives (attach, setMode, axis, dragging, size, the
// show flags, rotation and scale snaps, pointerHover/Down/Move/Up with a pointer in the view's normalised coordinates),
// so one stands in for the other. One helper serves several views: `setView` before each view draws or takes a pointer.
import {
  BufferAttribute,
  BufferGeometry,
  type Camera,
  CanvasTexture,
  Color,
  DoubleSide,
  EventDispatcher,
  Group,
  Line,
  LineBasicMaterial,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  type Object3D,
  OrthographicCamera,
  PerspectiveCamera,
  Plane,
  Quaternion,
  Ray,
  Raycaster,
  Sprite,
  SpriteMaterial,
  Vector2,
  Vector3,
} from "three";

export type GizmoMode = "translate" | "rotate" | "scale";
type Pointer = { x: number; y: number; button?: number };

interface GizmoEvents {
  change: object;
  objectChange: object;
  mouseDown: { mode: GizmoMode };
  mouseUp: { mode: GizmoMode };
  "dragging-changed": { value: boolean };
}

const COLORS = { X: new Color("#e8414a"), Y: new Color("#44d04a"), Z: new Color("#4a7dff"), active: new Color("#ffe24a"), grey: new Color("#a8a8a8") };
/** How close a pointer must come to a line to take it, in pixels: Max's few either side. */
const NEAR = 6;
/** The gizmo's axis length on screen, in pixels, at size 1. */
const LENGTH = 100;
const PLANE = 0.3;
const SEGMENTS = 96;
const UNIT = { X: new Vector3(1, 0, 0), Y: new Vector3(0, 1, 0), Z: new Vector3(0, 0, 1) } as const;
type AxisName = keyof typeof UNIT;
const AXES: AxisName[] = ["X", "Y", "Z"];
const PLANES = { XY: ["X", "Y"], YZ: ["Y", "Z"], XZ: ["X", "Z"] } as const;
type PlaneName = keyof typeof PLANES;

const lineMaterial = (color: Color) => new LineBasicMaterial({ color, depthTest: false, depthWrite: false, transparent: true, toneMapped: false });
const fillMaterial = (opacity: number) => new MeshBasicMaterial({ color: COLORS.active, depthTest: false, depthWrite: false, transparent: true, opacity, side: DoubleSide, toneMapped: false });
const polyline = (points: Vector3[], loop = false, colors = false) => {
  // A closed outline repeats its first point: WebGPU draws no LineLoop.
  const all = loop ? [...points, points[0]!] : points;
  const g = new BufferGeometry().setFromPoints(all);
  if (colors) g.setAttribute("color", new BufferAttribute(new Float32Array(all.length * 3), 3));
  return new Line(g);
};
const circle = (axis: AxisName | null, radius: number) => {
  const points: Vector3[] = [];
  for (let k = 0; k < SEGMENTS; k++) {
    const a = (k / SEGMENTS) * Math.PI * 2;
    const [c, s] = [Math.cos(a) * radius, Math.sin(a) * radius];
    points.push(axis === "X" ? new Vector3(0, c, s) : axis === "Y" ? new Vector3(s, 0, c) : new Vector3(c, s, 0));
  }
  return points;
};

/** A text label drawn as a sprite (an axis's letter, the angle as Rotate turns). */
class Label {
  readonly sprite: Sprite;
  readonly #canvas: HTMLCanvasElement | OffscreenCanvas;
  readonly #texture: CanvasTexture;
  #text = "";
  constructor(color: string) {
    this.#canvas = typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(128, 32) : Object.assign(document.createElement("canvas"), { width: 128, height: 32 });
    this.#texture = new CanvasTexture(this.#canvas as HTMLCanvasElement);
    this.sprite = new Sprite(new SpriteMaterial({ map: this.#texture, depthTest: false, depthWrite: false, transparent: true, toneMapped: false }));
    this.sprite.renderOrder = 1001;
    this.#color = color;
  }
  #color: string;
  set(text: string, color = this.#color): void {
    if (text === this.#text && color === this.#color) return;
    this.#text = text;
    this.#color = color;
    const ctx = this.#canvas.getContext("2d") as CanvasRenderingContext2D;
    ctx.clearRect(0, 0, 128, 32);
    ctx.font = "600 20px system-ui, sans-serif";
    ctx.textBaseline = "middle";
    ctx.textAlign = "center";
    ctx.lineWidth = 4;
    ctx.strokeStyle = "rgba(0,0,0,0.75)";
    ctx.strokeText(text, 64, 16);
    ctx.fillStyle = color;
    ctx.fillText(text, 64, 16);
    this.#texture.needsUpdate = true;
  }
}

export class MaxTransformControls extends EventDispatcher<GizmoEvents> {
  object: Object3D | undefined = undefined;
  mode: GizmoMode = "translate";
  /** The handle hovered or held: X, Y, Z; XY, YZ, XZ; XYZ (Move's centre, Scale's uniform); E (Rotate's screen circle), XYZE (its trackball). */
  axis: string | null = null;
  dragging = false;
  enabled = true;
  /** The handle Move or Scale took last: where a pointer is on several, it wins (Max's bias toward the last one). */
  lastAxis: string | null = null;
  /** Times the default size (Max's - and = keys). */
  size = 1;
  camera: Camera;
  showX = true;
  showY = true;
  showZ = true;
  showXY = true;
  showYZ = true;
  showXZ = true;
  showXYZE = true;
  /** Steps, as TransformControls takes them: radians, and a fraction for scale. */
  rotationSnap: number | null = null;
  scaleSnap: number | null = null;
  translationSnap: number | null = null;

  readonly #helper = new Group();
  readonly #parts = { translate: new Group(), rotate: new Group(), scale: new Group() };
  readonly #lines = new Map<string, { line: Line; color: Color }[]>();
  readonly #fills = new Map<string, { mode: GizmoMode; mesh: Mesh }>();
  readonly #rings = new Map<AxisName, Line>();
  readonly #screen = new Group();
  /** Move's plane squares, each in a group mirrored to the side of its axes that faces the view. */
  readonly #planeGroups = new Map<PlaneName, Group>();
  /** Per axis, +1 or -1: the side of it the view is on, in the gizmo's frame. */
  #side = new Vector3(1, 1, 1);
  readonly #labels = new Map<AxisName, Label>();
  readonly #readout = new Label("#ffe24a");
  readonly #sector: Mesh;
  #view = { width: 800, height: 600 };
  /** World units a screen pixel spans at the gizmo, in the view last set. */
  #perPixel = 1;
  #drag: {
    pointer: Vector2;
    last: Vector2;
    position: Vector3;
    quaternion: Quaternion;
    scale: Vector3;
    plane: Plane | null;
    from: Vector3 | null;
    /** Rotate: the screen direction a positive turn goes, the circle's radius on screen, the angle where it was taken. */
    tangent: Vector2 | null;
    radius: number;
    start: number;
    angle: number;
  } | null = null;

  /** How far the rotation being dragged has gone, in radians, whole turns counted; 0 between drags. */
  get rotationAngle(): number {
    return this.#drag?.angle ?? 0;
  }

  constructor(camera: Camera) {
    super();
    this.camera = camera;
    this.#helper.name = "max transform gizmo";
    this.#helper.add(this.#parts.translate, this.#parts.rotate, this.#parts.scale);
    this.#buildTranslate();
    this.#buildRotate();
    this.#buildScale();
    // A placeholder triangle until a turn draws the slice: a geometry with no positions fails to draw.
    this.#sector = new Mesh(new BufferGeometry().setFromPoints([new Vector3(), new Vector3(), new Vector3()]), fillMaterial(0.28));
    this.#sector.visible = false;
    this.#sector.renderOrder = 999;
    this.#helper.add(this.#sector, this.#readout.sprite);
    for (const axis of AXES) {
      const label = new Label(`#${COLORS[axis].getHexString()}`);
      label.set(axis);
      this.#labels.set(axis, label);
      this.#helper.add(label.sprite);
    }
    this.#helper.visible = false;
  }

  getHelper(): Object3D {
    return this.#helper;
  }

  attach(object: Object3D): this {
    this.object = object;
    this.#helper.visible = true;
    return this;
  }

  detach(): this {
    this.object = undefined;
    this.axis = null;
    this.#helper.visible = false;
    return this;
  }

  setMode(mode: GizmoMode): void {
    this.mode = mode;
  }

  /** The gizmo is always in its object's own axes: the app turns the object to the coordinate system in use. */
  setSpace(_space: string): void {}

  /** The view a pointer falls in or that is about to draw: its camera and its size in pixels. */
  setView(camera: Camera, width?: number, height?: number): void {
    this.camera = camera;
    if (width && height) this.#view = { width, height };
    this.#update();
  }

  // ── Drawing ──────────────────────────────────────────────────────────────────────────────────────────────────

  #addLine(group: Group, key: string, points: Vector3[], color: Color, loop = false) {
    const line = polyline(points, loop);
    line.material = lineMaterial(color);
    line.renderOrder = 1000;
    group.add(line);
    const list = this.#lines.get(key) ?? [];
    list.push({ line, color });
    this.#lines.set(key, list);
    return line;
  }

  #addFill(mode: GizmoMode, group: Group, key: string, points: Vector3[]) {
    // A convex outline filled as a fan.
    const g = new BufferGeometry().setFromPoints(points);
    g.setIndex(points.slice(2).flatMap((_, k) => [0, k + 1, k + 2]));
    const mesh = new Mesh(g, fillMaterial(0.3));
    mesh.renderOrder = 998;
    mesh.visible = false;
    group.add(mesh);
    this.#fills.set(`${mode} ${key}`, { mode, mesh });
  }

  #buildTranslate() {
    const g = this.#parts.translate;
    // Max draws Move's axes as plain lines with their letters past the tips, no arrowheads.
    for (const axis of AXES) this.#addLine(g, axis, [UNIT[axis].clone().multiplyScalar(0.12), UNIT[axis].clone()], COLORS[axis]);
    // Max's plane corners: an L in each plane, each half in its axis's colour, filled yellow when taken.
    // Each square turns to the side of its two axes that faces the view (#update), so the three sit as the faces of a
    // cube's corner seen from outside: on screen they never overlap, and each is taken where it is drawn.
    for (const [name, [a, b]] of Object.entries(PLANES) as [PlaneName, readonly [AxisName, AxisName]][]) {
      const group = new Group();
      const [u, v] = [UNIT[a].clone().multiplyScalar(PLANE), UNIT[b].clone().multiplyScalar(PLANE)];
      this.#addLine(group, name, [u, u.clone().add(v)], COLORS[b]);
      this.#addLine(group, name, [v, u.clone().add(v)], COLORS[a]);
      this.#addFill("translate", group, name, [new Vector3(), u, u.clone().add(v), v]);
      g.add(group);
      this.#planeGroups.set(name, group);
    }
    // The centre square: drawn facing the view (the screen group turns to the camera).
    const s = 0.07;
    this.#addLine(this.#screen, "XYZ", [new Vector3(-s, -s, 0), new Vector3(s, -s, 0), new Vector3(s, s, 0), new Vector3(-s, s, 0)], COLORS.grey, true);
    g.add(this.#screen);
  }

  #screenRot = new Group();
  #buildRotate() {
    const g = this.#parts.rotate;
    for (const axis of AXES) {
      const ring = polyline(circle(axis, 1), true, true);
      ring.material = new LineBasicMaterial({ vertexColors: true, depthTest: false, depthWrite: false, transparent: true, toneMapped: false });
      ring.renderOrder = 1000;
      g.add(ring);
      this.#rings.set(axis, ring);
    }
    // The screen circle (E) and the trackball's outline (XYZE), both facing the view.
    this.#addLine(this.#screenRot, "E", circle(null, 1.22), COLORS.grey, true);
    this.#addLine(this.#screenRot, "XYZE", circle(null, 1), new Color("#6f6f6f"), true);
    g.add(this.#screenRot);
  }

  #buildScale() {
    const g = this.#parts.scale;
    for (const axis of AXES) this.#addLine(g, axis, [new Vector3(), UNIT[axis].clone()], COLORS[axis]);
    // The uniform triangle within 0.35 of the centre, and each pair's trapezoid out to 0.62.
    const [inner, outer] = [0.35, 0.62];
    const at = (axis: AxisName, r: number) => UNIT[axis].clone().multiplyScalar(r);
    const edge = (key: string, a: AxisName, b: AxisName, r: number) => {
      const middle = at(a, r).add(at(b, r)).multiplyScalar(0.5);
      this.#addLine(g, key, [at(a, r), middle], COLORS[a]);
      this.#addLine(g, key, [middle, at(b, r)], COLORS[b]);
    };
    this.#addFill("scale", g, "XYZ", [at("X", inner), at("Y", inner), at("Z", inner)]);
    for (const [name, [a, b]] of Object.entries(PLANES) as [PlaneName, readonly [AxisName, AxisName]][]) {
      edge("XYZ", a, b, inner);
      edge(name, a, b, outer);
      this.#addFill("scale", g, name, [at(a, inner), at(a, outer), at(b, outer), at(b, inner)]);
    }
  }

  /** Places, sizes and colours the gizmo for the view last set. */
  #update() {
    const object = this.object;
    if (!object) return;
    object.updateWorldMatrix(true, false);
    const position = new Vector3().setFromMatrixPosition(object.matrixWorld);
    const quaternion = new Quaternion();
    object.matrixWorld.decompose(new Vector3(), quaternion, new Vector3());
    this.#helper.position.copy(position);
    this.#helper.quaternion.copy(quaternion);
    // A constant size on screen: the world a pixel spans at the gizmo, times its length in pixels.
    const camera = this.camera as PerspectiveCamera & OrthographicCamera;
    camera.updateMatrixWorld();
    if (camera.isOrthographicCamera) this.#perPixel = (camera.top - camera.bottom) / camera.zoom / this.#view.height;
    else {
      const depth = position.clone().applyMatrix4(camera.matrixWorldInverse).z;
      this.#perPixel = (2 * Math.abs(depth) * Math.tan((camera.fov * Math.PI) / 360)) / this.#view.height;
    }
    const scale = LENGTH * this.size * this.#perPixel;
    this.#helper.scale.setScalar(scale);
    this.#helper.updateMatrixWorld(true);
    // The screen-facing parts face the camera, in the helper's own frame.
    const facing = quaternion.clone().invert().multiply(camera.getWorldQuaternion(new Quaternion()));
    this.#screen.quaternion.copy(facing);
    this.#screenRot.quaternion.copy(facing);
    for (const [mode, group] of Object.entries(this.#parts)) group.visible = mode === this.mode;
    const shown = (key: string) => {
      if (key === "X") return this.showX;
      if (key === "Y") return this.showY;
      if (key === "Z") return this.showZ;
      if (key === "XY") return this.showXY;
      if (key === "YZ") return this.showYZ;
      if (key === "XZ") return this.showXZ;
      return this.showXYZE;
    };
    const lit = (key: string) => this.axis === key || (this.axis !== null && this.axis.length === 2 && this.mode !== "rotate" && this.axis.includes(key) && key.length === 1);
    for (const [key, list] of this.#lines)
      for (const { line, color } of list) {
        line.visible = shown(key);
        (line.material as LineBasicMaterial).color.copy(lit(key) ? COLORS.active : color);
      }
    for (const [name, { mode, mesh }] of this.#fills) {
      const key = name.slice(mode.length + 1);
      mesh.visible = mode === this.mode && shown(key) && this.axis === key;
    }
    // Rotate's circles: the half facing away dimmed, as Max draws them.
    const toCamera = this.#toCamera(position);
    const local = toCamera.clone().applyQuaternion(quaternion.clone().invert());
    this.#side.set(local.x < 0 ? -1 : 1, local.y < 0 ? -1 : 1, local.z < 0 ? -1 : 1);
    // Scale is the same either way along an axis: its whole gizmo turns to the corner facing the view, so its
    // trapezoids and triangle never overlap on screen.
    this.#parts.scale.scale.copy(this.#side);
    for (const [name, group] of this.#planeGroups) {
      const [a, b] = PLANES[name];
      group.scale.set(1, 1, 1);
      for (const axis of [a, b]) group.scale[axis.toLowerCase() as "x" | "y" | "z"] = this.#side[axis.toLowerCase() as "x" | "y" | "z"];
    }
    const p = new Vector3();
    for (const [axis, ring] of this.#rings) {
      ring.visible = shown(axis);
      const base = this.axis === axis ? COLORS.active : COLORS[axis];
      const colors = ring.geometry.getAttribute("color") as BufferAttribute;
      const points = ring.geometry.getAttribute("position") as BufferAttribute;
      for (let k = 0; k < points.count; k++) {
        p.fromBufferAttribute(points, k).applyQuaternion(quaternion);
        const front = p.dot(toCamera) >= -0.02;
        colors.setXYZ(k, base.r * (front ? 1 : 0.28), base.g * (front ? 1 : 0.28), base.b * (front ? 1 : 0.28));
      }
      colors.needsUpdate = true;
    }
    // The axes' letters past their tips (Move and Scale), facing the view.
    for (const [axis, label] of this.#labels) {
      label.sprite.visible = this.mode !== "rotate" && shown(axis);
      // About 13 px tall whatever the gizmo's size, and lit with its axis.
      label.set(axis, `#${(lit(axis) ? COLORS.active : COLORS[axis]).getHexString()}`);
      label.sprite.position.copy(UNIT[axis]).multiplyScalar(1.16);
      if (this.mode === "scale") label.sprite.position.multiply(this.#side);
      label.sprite.scale.set(4, 1, 1).multiplyScalar(21 / (LENGTH * this.size));
    }
    this.#readout.sprite.visible = this.dragging && this.mode === "rotate";
    this.#readout.sprite.scale.set(4, 1, 1).multiplyScalar(26 / (LENGTH * this.size));
    this.#sector.visible = this.dragging && this.mode === "rotate" && this.axis !== "XYZE";
  }

  /** Scale's axis as drawn: turned to the side facing the view. */
  #unit(axis: AxisName): Vector3 {
    return UNIT[axis].clone().multiplyScalar(this.#side[axis.toLowerCase() as "x" | "y" | "z"]);
  }

  /** Toward the camera from a point: from the point to the eye, or against an orthographic view's direction. */
  #toCamera(from: Vector3): Vector3 {
    const camera = this.camera as PerspectiveCamera & OrthographicCamera;
    if (camera.isOrthographicCamera) return camera.getWorldDirection(new Vector3()).negate();
    return camera.getWorldPosition(new Vector3()).sub(from).normalize();
  }

  // ── Screen helpers ───────────────────────────────────────────────────────────────────────────────────────────

  /** A point in the helper's frame on screen, in pixels from the view's top left. */
  #toScreen(local: Vector3): Vector2 {
    const p = local.clone().applyMatrix4(this.#helper.matrixWorld).project(this.camera);
    return new Vector2(((p.x + 1) / 2) * this.#view.width, ((1 - p.y) / 2) * this.#view.height);
  }

  #pixels(pointer: Pointer): Vector2 {
    return new Vector2(((pointer.x + 1) / 2) * this.#view.width, ((1 - pointer.y) / 2) * this.#view.height);
  }

  #ray(pointer: Pointer): Ray {
    const r = new Raycaster();
    r.setFromCamera(new Vector2(pointer.x, pointer.y), this.camera);
    return r.ray;
  }

  static #toSegment(p: Vector2, a: Vector2, b: Vector2): number {
    const ab = b.clone().sub(a);
    const t = Math.max(0, Math.min(1, p.clone().sub(a).dot(ab) / Math.max(ab.lengthSq(), 1e-9)));
    return p.distanceTo(a.clone().addScaledVector(ab, t));
  }

  static #inside(p: Vector2, polygon: Vector2[]): boolean {
    let inside = false;
    for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
      const [a, b] = [polygon[i]!, polygon[j]!];
      if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
    }
    return inside;
  }

  /** The handle under a pointer, or null. */
  #pick(pointer: Pointer): string | null {
    if (!this.object) return null;
    this.#update();
    const p = this.#pixels(pointer);
    const o = this.#toScreen(new Vector3());
    const near = (points: Vector3[], loop = false, front?: (v: Vector3) => boolean) => {
      let best = Infinity;
      for (let k = 0; k < points.length - (loop ? 0 : 1); k++) {
        const [a, b] = [points[k]!, points[(k + 1) % points.length]!];
        if (front && !front(a) && !front(b)) continue;
        best = Math.min(best, MaxTransformControls.#toSegment(p, this.#toScreen(a), this.#toScreen(b)));
      }
      return best;
    };
    const visibleAxes = AXES.filter((a) => this[`show${a}`]);
    if (this.mode === "translate") {
      // Every handle the pointer is on, in the order they win: the centre square, a plane square (each turned to the
      // side of its axes facing the view, so they don't overlap; one seen nearly edge on is passed over), an axis. An
      // axis crossing another plane's square on screen (Y over XZ, seen from the front) doesn't cover it. Where the
      // pointer is on several, the handle used last wins, as Max's does.
      const on: string[] = [];
      if (this.showXYZE && Math.max(Math.abs(p.x - o.x), Math.abs(p.y - o.y)) <= 8) on.push("XYZ");
      const toCamera = this.#toCamera(this.#helper.position);
      for (const [name, [a, b]] of Object.entries(PLANES) as [PlaneName, readonly [AxisName, AxisName]][]) {
        if (!this[`show${name}`]) continue;
        if (Math.abs(UNIT[a].clone().cross(UNIT[b]).applyQuaternion(this.#helper.quaternion).dot(toCamera)) < 0.2) continue;
        const side = (axis: AxisName) => this.#side[axis.toLowerCase() as "x" | "y" | "z"];
        const [u, v] = [UNIT[a].clone().multiplyScalar(PLANE * side(a)), UNIT[b].clone().multiplyScalar(PLANE * side(b))];
        if (MaxTransformControls.#inside(p, [new Vector3(), u, u.clone().add(v), v].map((q) => this.#toScreen(q)))) on.push(name);
      }
      const axes = visibleAxes.map((a) => [a, near([UNIT[a].clone().multiplyScalar(0.12), UNIT[a].clone().multiplyScalar(1.08)])] as const).filter(([, d]) => d < NEAR);
      on.push(...axes.sort((x, y) => x[1] - y[1]).map(([a]) => a));
      return this.lastAxis && on.includes(this.lastAxis) ? this.lastAxis : (on[0] ?? null);
    }
    if (this.mode === "rotate") {
      const toCamera = this.#toCamera(this.#helper.position);
      const q = this.#helper.quaternion;
      const front = (v: Vector3) => v.clone().applyQuaternion(q).dot(toCamera) >= -0.02;
      let axis: string | null = null;
      let best = NEAR;
      for (const a of visibleAxes) {
        const d = near(circle(a, 1), true, front);
        if (d < best) [best, axis] = [d, a];
      }
      if (axis) return axis;
      const r = this.#toScreen(new Vector3()).distanceTo(this.#toScreen(new Vector3(1, 0, 0).applyQuaternion(this.#screenRot.quaternion)));
      const d = p.distanceTo(o);
      if (this.showXYZE && Math.abs(d - r * 1.22) <= NEAR) return "E";
      if (this.showXYZE && d < r) return "XYZE";
      return null;
    }
    // Scale: the uniform triangle, a pair's trapezoid, an axis.
    const at = (axis: AxisName, r: number) => this.#toScreen(this.#unit(axis).multiplyScalar(r));
    if (this.showXYZE && MaxTransformControls.#inside(p, [at("X", 0.35), at("Y", 0.35), at("Z", 0.35)])) return "XYZ";
    // Trapezoids stay between the axes they scale, so from some sides two overlap on screen: the one whose middle is
    // nearest the pointer, so each is taken around where it is drawn.
    let pair: string | null = null;
    let nearest = Infinity;
    for (const [name, [a, b]] of Object.entries(PLANES) as [PlaneName, readonly [AxisName, AxisName]][]) {
      const corners = [at(a, 0.35), at(a, 0.62), at(b, 0.62), at(b, 0.35)];
      if (!this[`show${name}`] || !MaxTransformControls.#inside(p, corners)) continue;
      const middle = corners.reduce((sum, c) => sum.add(c), new Vector2()).multiplyScalar(0.25);
      if (p.distanceTo(middle) < nearest) [nearest, pair] = [p.distanceTo(middle), name];
    }
    if (pair) return pair;
    let axis: string | null = null;
    let best = NEAR;
    for (const a of visibleAxes) {
      const d = near([new Vector3(), this.#unit(a).multiplyScalar(1.05)]);
      if (d < best) [best, axis] = [d, a];
    }
    return axis;
  }

  // ── The pointer ──────────────────────────────────────────────────────────────────────────────────────────────

  pointerHover(pointer: Pointer): void {
    if (this.dragging) return;
    // A disabled gizmo holds no handle, so nothing reads a press as taking one.
    if (!this.enabled) {
      if (this.axis !== null) {
        this.axis = null;
        this.#update();
        this.dispatchEvent({ type: "change" });
      }
      return;
    }
    const axis = this.#pick(pointer);
    if (axis !== this.axis) {
      this.axis = axis;
      this.#update();
      this.dispatchEvent({ type: "change" });
    }
  }

  /** Takes the handle `axis` names; `anywhere` when the press isn't on it (a drag on the object, or on nothing). */
  pointerDown(pointer: Pointer, anywhere = false): void {
    if (!this.enabled || !this.object || !this.axis || (pointer.button ?? 0) !== 0) return;
    const object = this.object;
    object.updateWorldMatrix(true, false);
    const position = new Vector3();
    const quaternion = new Quaternion();
    const scale = new Vector3();
    object.matrixWorld.decompose(position, quaternion, scale);
    const px = this.#pixels(pointer);
    this.#drag = { pointer: px, last: px.clone(), position, quaternion, scale: object.scale.clone(), plane: null, from: null, tangent: null, radius: 1, start: 0, angle: 0 };
    if (this.mode === "translate") {
      // The plane the drag is read in: the handle's plane, else the one holding the axis that faces the view most.
      const view = this.camera.getWorldDirection(new Vector3());
      const axis = this.axis;
      let normal: Vector3;
      if (axis === "XYZ") normal = view.clone();
      else if (axis.length === 2) {
        const [a, b] = axis.split("") as [AxisName, AxisName];
        normal = UNIT[a].clone().cross(UNIT[b]).applyQuaternion(quaternion);
      } else {
        const along = UNIT[axis as AxisName].clone().applyQuaternion(quaternion);
        normal = along.clone().cross(view).cross(along);
        if (normal.lengthSq() < 1e-9) normal = view.clone();
      }
      this.#drag.plane = new Plane().setFromNormalAndCoplanarPoint(normal.normalize(), position);
      this.#drag.from = this.#ray(pointer).intersectPlane(this.#drag.plane, new Vector3());
    } else if (this.mode === "rotate" && AXES.includes(this.axis as AxisName)) {
      // The point on the circle nearest the press, and which way a positive turn goes there on screen.
      const axis = this.axis as AxisName;
      // Pressed anywhere else, the circle's point nearest the eye (the lowest one, seen face on), so a drag one way turns
      // it one way from wherever it starts, as Max's.
      const ring = circle(axis, 1);
      const toEye = new Vector3(0, -0.1, 1).applyQuaternion(this.camera.getWorldQuaternion(new Quaternion())).applyQuaternion(quaternion.clone().invert());
      let k = 0;
      let best = Infinity;
      ring.forEach((v, i) => {
        const d = anywhere ? -v.dot(toEye) : this.#toScreen(v).distanceTo(px);
        if (d < best) [best, k] = [d, i];
      });
      const theta = (k / SEGMENTS) * Math.PI * 2;
      this.#drag.start = theta;
      const ahead = this.#toScreen(ring[(k + 1) % SEGMENTS]!), here = this.#toScreen(ring[k]!);
      this.#drag.tangent = ahead.sub(here).normalize();
      // A turn per pixel the same wherever the circle is taken, as Max's: the circle's full radius on screen, not the
      // distance to the point taken (near a foreshortened circle's narrow end that turned many times faster).
      this.#drag.radius = LENGTH * this.size;
    } else if (this.mode === "rotate" && this.axis === "E") {
      const o = this.#toScreen(new Vector3());
      this.#drag.start = Math.atan2(-(px.y - o.y), px.x - o.x);
    }
    // The trackball turns a radian for its radius on screen dragged.
    if (this.mode === "rotate" && this.axis === "XYZE") this.#drag.radius = LENGTH * this.size;
    if (this.mode !== "rotate") this.lastAxis = this.axis;
    this.dragging = true;
    this.dispatchEvent({ type: "mouseDown", mode: this.mode });
    this.dispatchEvent({ type: "dragging-changed", value: true });
    this.#update();
  }

  pointerMove(pointer: Pointer): void {
    const drag = this.#drag;
    const object = this.object;
    if (!this.enabled || !drag || !object || !this.axis) return;
    const px = this.#pixels(pointer);
    const delta = px.clone().sub(drag.pointer);
    const world = new Matrix4();
    if (this.mode === "translate") {
      const at = drag.plane ? this.#ray(pointer).intersectPlane(drag.plane, new Vector3()) : null;
      if (!at || !drag.from) return;
      let move = at.clone().sub(drag.from);
      if (this.axis.length === 1) {
        const along = UNIT[this.axis as AxisName].clone().applyQuaternion(drag.quaternion);
        move = along.multiplyScalar(move.dot(along));
      }
      if (this.translationSnap) {
        // In the gizmo's own axes, so a snapped drag stays on its axis or plane on a turned object.
        const back = drag.quaternion.clone().invert();
        move.applyQuaternion(back).divideScalar(this.translationSnap).round().multiplyScalar(this.translationSnap).applyQuaternion(drag.quaternion);
      }
      world.compose(drag.position.clone().add(move), drag.quaternion, new Vector3(1, 1, 1));
      this.#setWorld(world, drag.scale);
    } else if (this.mode === "rotate") {
      let axis: Vector3;
      let angle: number;
      if (this.axis === "XYZE") {
        // The trackball turns from the last pointer to this one, about the axis across the drag on screen.
        const step = px.clone().sub(drag.last);
        drag.last.copy(px);
        if (step.lengthSq() < 1e-6) return;
        const camera = this.camera;
        const right = new Vector3(1, 0, 0).applyQuaternion(camera.getWorldQuaternion(new Quaternion()));
        const up = new Vector3(0, 1, 0).applyQuaternion(camera.getWorldQuaternion(new Quaternion()));
        axis = up.multiplyScalar(step.x).add(right.multiplyScalar(step.y)).normalize();
        angle = step.length() / drag.radius;
        object.updateWorldMatrix(true, false);
        const q = new Quaternion();
        const p = new Vector3();
        object.matrixWorld.decompose(p, q, new Vector3());
        world.compose(p, new Quaternion().setFromAxisAngle(axis, angle).multiply(q), new Vector3(1, 1, 1));
        drag.angle += angle;
        this.#setWorld(world, drag.scale);
      } else {
        if (this.axis === "E") {
          const o = this.#toScreen(new Vector3());
          angle = Math.atan2(-(px.y - o.y), px.x - o.x) - drag.start;
          axis = this.camera.getWorldDirection(new Vector3()).negate();
        } else {
          angle = drag.tangent ? delta.dot(drag.tangent) / drag.radius : 0;
          axis = UNIT[this.axis as AxisName].clone().applyQuaternion(drag.quaternion);
        }
        if (this.rotationSnap) angle = Math.round(angle / this.rotationSnap) * this.rotationSnap;
        drag.angle = angle;
        world.compose(drag.position, new Quaternion().setFromAxisAngle(axis, angle).multiply(drag.quaternion), new Vector3(1, 1, 1));
        this.#setWorld(world, drag.scale);
      }
      const degrees = (drag.angle * 180) / Math.PI;
      this.#readout.set(`${this.axis === "XYZE" ? "" : `${this.axis === "E" ? "View" : this.axis}: `}${degrees.toFixed(1)}°`);
    } else {
      // Scale: along the axis's line on screen for one axis, outward for a pair, upward for uniform (as Max's).
      let amount: number;
      if (this.axis === "XYZ") amount = -delta.y;
      else if (this.axis.length === 2) {
        const [a, b] = this.axis.split("") as [AxisName, AxisName];
        const dir = this.#toScreen(this.#unit(a).add(this.#unit(b))).sub(this.#toScreen(new Vector3())).normalize();
        amount = delta.dot(dir);
      } else {
        const dir = this.#toScreen(this.#unit(this.axis as AxisName)).sub(this.#toScreen(new Vector3())).normalize();
        amount = delta.dot(dir);
      }
      let factor = Math.max(0.001, 1 + amount / (LENGTH * this.size));
      if (this.scaleSnap) factor = Math.max(this.scaleSnap, Math.round(factor / this.scaleSnap) * this.scaleSnap);
      const s = drag.scale.clone();
      for (const a of AXES) if (this.axis === "XYZ" || this.axis.includes(a)) s[a.toLowerCase() as "x" | "y" | "z"] *= factor;
      object.scale.copy(s);
      object.updateMatrixWorld(true);
    }
    this.#update();
    // The slice after the update: it is drawn in the helper's new turn.
    if (this.mode === "rotate" && this.axis !== "XYZE") this.#drawSector();
    this.dispatchEvent({ type: "change" });
    this.dispatchEvent({ type: "objectChange" });
  }

  pointerUp(_pointer: Pointer): void {
    if (!this.#drag) return;
    this.#drag = null;
    this.dragging = false;
    this.#update();
    this.dispatchEvent({ type: "mouseUp", mode: this.mode });
    this.dispatchEvent({ type: "dragging-changed", value: false });
  }

  /** The object to a world place and turn, its own scale kept, in its parent's space. */
  #setWorld(world: Matrix4, scale: Vector3) {
    const object = this.object!;
    const local = object.parent ? object.parent.matrixWorld.clone().invert().multiply(world) : world;
    local.decompose(object.position, object.quaternion, new Vector3());
    object.scale.copy(scale);
    object.updateMatrixWorld(true);
  }

  /** Rotate's pie slice: from where the circle was taken to the angle turned, in that circle's plane (or the view's). */
  #drawSector() {
    const drag = this.#drag;
    if (!drag) return;
    const steps = Math.max(2, Math.ceil((Math.abs(drag.angle) / (Math.PI * 2)) * SEGMENTS));
    const points = [new Vector3()];
    const axis = this.axis as AxisName | "E";
    for (let k = 0; k <= steps; k++) {
      const a = drag.start + (drag.angle * k) / steps;
      const [c, s] = [Math.cos(a), Math.sin(a)];
      // In the helper's frame for an axis circle (the drag's turn is undone: the slice stays where it began); in the
      // screen group's frame for the view circle.
      points.push(axis === "X" ? new Vector3(0, c, s) : axis === "Y" ? new Vector3(s, 0, c) : axis === "Z" ? new Vector3(c, s, 0) : new Vector3(c * 1.22, s * 1.22, 0));
    }
    const g = new BufferGeometry().setFromPoints(points);
    g.setIndex(points.slice(2).flatMap((_, k) => [0, k + 1, k + 2]));
    this.#sector.geometry.dispose();
    this.#sector.geometry = g;
    // An axis circle's slice is drawn in the axes the drag began with; the view's in the screen's.
    if (axis === "E") this.#sector.quaternion.copy(this.#screenRot.quaternion);
    else this.#sector.quaternion.copy(this.#helper.quaternion.clone().invert().multiply(drag.quaternion));
    this.#readout.sprite.position.set(0, 1.55, 0).applyQuaternion(this.#screenRot.quaternion);
  }

  dispose(): void {
    this.#helper.traverse((o) => {
      const m = o as Mesh;
      m.geometry?.dispose();
      const material = m.material as { dispose?: () => void; map?: { dispose(): void } } | undefined;
      material?.map?.dispose();
      material?.dispose?.();
    });
    this.#helper.removeFromParent();
  }
}

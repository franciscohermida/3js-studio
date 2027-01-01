// Max's four viewports over one three.js scene: one renderer draws every view into its own part
// of one canvas, so the views share the scene, its geometry and its textures. Navigation follows a
// keymap's gestures (Max's by default: middle-drag pans, Alt+middle orbits, Ctrl+Alt+middle zooms,
// the wheel zooms at the cursor). Drawing happens only when something changed.
//
// The viewports make their own renderer and loop, or draw with a renderer a host owns (a TresJS
// canvas): the host then calls `render()` when `onRequestRender` asks, and points its pointer
// events at `cameraAt()`, a stand-in that turns whole-canvas coordinates into the view's rays.
import type { Gesture, Keymap, KeyModifier, MouseButton } from "@3js-studio/behaviour";
import {
  Box3,
  BufferGeometry,
  Color,
  Float32BufferAttribute,
  Group,
  type InstancedMesh,
  Line,
  LineBasicMaterial,
  NeutralToneMapping,
  LineSegments,
  Matrix4,
  Mesh,
  type Material,
  type Object3D,
  OrthographicCamera,
  PerspectiveCamera,
  Plane,
  Ray,
  Raycaster,
  type Scene,
  Sphere,
  Vector2,
  Vector3,
} from "three";

import { boxOf, boxOfShown, makeBrackets } from "./brackets.ts";
import { disposePeerViews, makePeerViews, type PeerView } from "./peers.ts";
import { ensureBoundsTrees, installBvh } from "./bvh.ts";
import { Gizmo, type GizmoStyle, type TransformMode } from "./gizmo.ts";
import { disposeGroup, type GridColors, gridReach, makeGrid, spacingFor } from "./grid.ts";
import { WebGPURenderer } from "three/webgpu";
import { readyForCanvas, webgpuRenderer } from "./webgpu.ts";
import { LAYER } from "./layers.ts";
import { type Point2, type RegionDraw, regionBounds, type RegionSelect, type RegionShape, regionTest, segmentInRegion } from "./region.ts";
import { type Shading, View, type ViewKind, type ViewSnapshot, viewAxes } from "./view.ts";

/** One box around both; null with neither. */
const joined = (a: Box3 | null, b: Box3 | null | undefined): Box3 | null => (a && b ? a.clone().union(b) : (a ?? b ?? null));

/** Whether an object is drawn: it and every parent visible (a raycast looks only at layers). */
function shown(o: Object3D): boolean {
  for (let p: Object3D | null = o; p; p = p.parent) if (!p.visible) return false;
  return true;
}

/**
 * Max's active grid: a Grid helper activated as the plane every view builds on, in place of the home grid (Max's
 * Activate Grid). `frame` is its place in the world: its plane is the frame's local XZ (three's Y up, Max's XY) and
 * its normal the frame's +Y; `length` and `width` its extent along local Z and X; `spacing` its lines.
 */
export interface ActiveGrid {
  frame: Matrix4;
  length: number;
  width: number;
  spacing: number;
}

/** The plane a view's grid lies in, its normal toward the viewer: the ground for perspective views. */
export function constructionPlane(kind: ViewKind): Plane {
  const normal = viewAxes(kind)?.back.clone() ?? new Vector3(0, 1, 0);
  return new Plane(normal, 0);
}

export interface ViewRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ViewportsOptions {
  navigation: Keymap["navigation"];
  /**
   * A renderer the host owns, drawing into a canvas inside `host`. The host then runs the loop
   * (calling `render()`), sets the pixel ratio and disposes of it.
   */
  renderer?: WebGPURenderer;
  /** Which transform gizmo the views show: 3ds Max's (the default) or three's TransformControls. */
  gizmo?: GizmoStyle;
  colors?: {
    /** The background behind orthographic and perspective views. */
    orthographic?: number;
    perspective?: number;
    grid?: GridColors;
    /** Brackets and the edges of what is selected. */
    selection?: number;
  };
}

export type Operation = "pan" | "orbit" | "zoom";

/**
 * Max's Orbit flyout, which also decides what Alt+middle-drag orbits about: the view's centre
 * (Orbit), the selection's centre (Orbit Selected; the view's centre with nothing selected), or the
 * surface under the cursor where the drag starts (Orbit Point of Interest; the grid when there is
 * none). Orbit Sub-Object and Orbit Selected turn about the picked sub-objects when a level has
 * some (`subObjectBox`), as Max does at a sub-object level.
 */
export type OrbitCenter = "view" | "selected" | "subobject" | "pointOfInterest";

/** Where the pointer is, for a tool that makes things in the views (Max's Create tools). */
export interface ToolHit {
  view: number;
  kind: ViewKind;
  event: PointerEvent;
  ray: Ray;
  /** The view's construction plane: the plane its grid lies in, facing the viewer. */
  plane: Plane;
  /** Where the ray meets the plane; null when it runs along it. */
  point: Vector3 | null;
  /** The pointer in the view, CSS pixels from its top left. */
  x: number;
  y: number;
  /** Scene units one pixel covers at the plane, for steps made by moving up and down the screen. */
  worldPerPixel: number;
}

/**
 * A tool that takes the left button from selection: `down`, `move` (pressed or not) and `up`
 * get where the pointer is; a right click calls `cancel`. Navigation (middle button, the wheel)
 * keeps working between its steps. While `view` is set, hits are given in that view.
 */
/**
 * A mode that takes the views' left button (a Create tool, Select and Link, a click mode, painting):
 * navigation (the middle button, Alt) still works under it, and a right click calls `cancel`. Tools
 * stack: `pushTool` puts one on top of whatever is on (the base, `pointerTool`), and the top one gets
 * the pointer until it is removed.
 */
export interface PointerTool {
  view?: number | null;
  /** Read again after each `move`, so it can say what is under the pointer. */
  cursor?: string;
  down?(hit: ToolHit): void;
  move?(hit: ToolHit, pressed: boolean): void;
  up?(hit: ToolHit): void;
  cancel?(): void;
}

interface Drag {
  view: number;
  button: MouseButton;
  x: number;
  y: number;
  startX: number;
  startY: number;
  moved: boolean;
  /** The press landed on a gizmo handle. */
  gizmo: boolean;
  /** The press went to the pointer tool. */
  tool: boolean;
  /** What this drag orbits about, worked out when it first orbits; null for the view's centre. */
  orbitCenter?: Vector3 | null;
  /** The pointer's path for a region select, in host pixels, kept inside the view it started in. */
  path: Point2[];
}

/** Pixels the pointer may move between press and release and still count as a click. */
const CLICK_SLOP = 4;
const GAP = 2;

/**
 * WebGPURenderer tone maps the whole frame, the cleared background with it, where WebGLRenderer
 * cleared to the colour as given. Khronos Neutral lowers each channel by an offset read from the
 * darkest (x - 6.25x² below 0.08), which turns dark greys blue, so a view's background is raised by
 * that offset first. Nothing it clears to is bright enough for the curve's upper end.
 */
function clearColor(color: Color, renderer: WebGPURenderer): Color {
  if (renderer.toneMapping !== NeutralToneMapping) return color;
  const darkest = Math.min(color.r, color.g, color.b);
  // Below 0.04, the darkest channel x comes out as 6.25x²; from there it is x - 0.04.
  const offset = darkest < 0.04 ? Math.sqrt(darkest / 6.25) - darkest : 0.04;
  return color.setRGB(color.r + offset, color.g + offset, color.b + offset);
}

export class Viewports {
  readonly renderer: WebGPURenderer;
  readonly views: View[];
  /** Index of the view that keys and zoom extents act on. */
  active = 3;
  maximized = false;
  grid = true;
  brackets = true;
  /**
   * A navigation mode (Max's Pan View, Orbit and Zoom buttons): while set, a left drag pans,
   * orbits or zooms, for a trackpad or a mouse without a middle button. A right click ends it.
   */
  mode: Operation | null = null;
  /** What orbiting turns about; see `OrbitCenter`. */
  orbitCenter: OrbitCenter = "selected";
  /** The box, in the world, of the selection's `index`th where the parts given for it have none (a placed scene, or a light, a camera or a helper, at its pivot): orbiting goes about that. */
  selectedBox?: (index: number) => Box3 | null;
  /** The picked sub-objects' box in the world, when a sub-object level has picks: what Orbit Selected and Zoom Extents Selected use then. */
  subObjectBox: (() => Box3 | null) | null = null;
  /** Called after anything the app may show changed: the active view, a view's kind or mode, the layout. */
  onChange?: () => void;
  /** Called after a view was navigated (orbit, pan, zoom, fly): a camera bound to it follows. */
  onNavigate?: (index: number) => void;
  /** Called on a click in a view, with the surface under the cursor or null. */
  onPick?: (object: Object3D | null, event: PointerEvent) => void;
  /**
   * Called on a left press off the gizmo's handles, with what is under it (read only if asked). True when the app has
   * put the gizmo on what the press should drag (picking it first if it wasn't), as Max's Select and Move does, or wants
   * it dragged from anywhere, as Max's Selection Lock does: the press then drags it at once, by `grabAxis`, and no click
   * or region follows. With no gizmo showing, it is an ordinary press. A string is the gizmo handle to drag as in
   * `grabAxis`'s place, for something taken like a knob ("XYZ": in the view's own plane), unless an axis is held.
   */
  onPress?: (event: PointerEvent, under: () => Object3D | null) => boolean | string;
  /** Asked on a left press nothing else takes: a tool for that press alone, which has the pointer until it is let go. */
  pressTool?: (hit: ToolHit) => PointerTool | null;
  /** The gizmo handle such a press drags as: the last one taken, each transform keeping its own, as Max's constraint does. */
  readonly grabAxis: Record<TransformMode, string> = { translate: "XY", rotate: "Z", scale: "XYZ" };
  /** The axis or plane the app holds every transform to (its axis constraint), over grabAxis; null for none. */
  heldAxis: string | null = null;
  /**
   * Called on releasing a region drag (Max's region select), with every surface it takes (by
   * `regionWindow`) and the region itself, for the app to test sub-objects against.
   */
  onRegion?: (objects: Object3D[], event: PointerEvent, region: RegionSelect) => void;
  /** The region being dragged, in host pixels, for the app to draw; null when none. */
  onRegionDrag?: (draw: RegionDraw | null) => void;
  /** The shape a region drag draws (Max's Selection Region flyout). */
  regionShape: RegionShape = "rectangle";
  /** Window (only what lies wholly inside) or Crossing (whatever the region touches), Max's default. */
  regionWindow = false;
  /**
   * Called before the gizmo is drawn in a view or handles a pointer in it, with the view's index:
   * a gizmo whose axes depend on the view (Max's View coordinate system) turns to them here.
   */
  onGizmoView?: (index: number) => void;
  /** Just before each view draws, with its index and view, and once with nulls after the last: a host's per-view look (View.surfaceLook). */
  onViewDraw?: (index: number | null, view: View | null) => void;
  /** A right click in a view with nothing else to do (Max's quad menu), with the view's index. */
  onContextMenu?: (event: PointerEvent, view: number) => void;
  /**
   * Called before the content is picked in (a click, a region) and after: a host that draws something elsewhere than it
   * stands puts it where it shows meanwhile, so a click lands on what is seen.
   */
  onPicking?: (picking: boolean) => void;
  /** A pointer tool came or went (the transform gizmo hides while one is on). */
  onToolChange?: () => void;
  /**
   * The gizmo and the selection's brackets left out, of the draw and of the pointer's reach: what is selected shows somewhere
   * else than it stands for now, and they would stay behind.
   */
  selectionAside = false;
  /** Called while the gizmo moves its object, and once when the drag ends. */
  onTransform?: (phase: "change" | "end") => void;
  /** With a host's renderer: called when the views need drawing again; the host then calls `render()`. */
  onRequestRender?: () => void;
  /** Takes the left button while set (creating objects). */
  /** The base tool (a Create tool, Select and Link) and the modes stacked on it, top last. */
  #baseTool: PointerTool | null = null;
  #toolStack: PointerTool[] = [];
  get #pointerTool(): PointerTool | null {
    return this.#toolStack.at(-1) ?? this.#baseTool;
  }
  /** Whether a hidden object is only waiting to be drawn (its materials being prepared): framing counts it as shown. */
  isPreparing: ((o: Object3D) => boolean) | null = null;
  /** The box, in the world, around what shows of the content but isn't in it yet (a scene opening); null with nothing to come. Framing the whole content and the grid count it. */
  arrivingBox: (() => Box3 | null) | null = null;
  /** Around each draw of the views: what is drawn another way while they draw (the app's batches) stands aside. */
  onDrawing: ((drawing: boolean) => void) | null = null;
  /** The transform gizmo, shown when a tool is set and something is attached. */
  gizmo: Gizmo;

  readonly #host: HTMLElement;
  readonly #scene: Scene;
  /** The renderer is the host's: no loop, canvas or pixel ratio of our own. */
  readonly #hosted: boolean;
  /** Stand-ins for the view under the pointer, offset to cover the whole canvas. */
  #pointerCameras = { perspective: new PerspectiveCamera(), orthographic: new OrthographicCamera() };
  readonly #options: ViewportsOptions;
  readonly #colors: Required<NonNullable<ViewportsOptions["colors"]>>;
  #content: Object3D | null = null;
  #bounds = new Sphere(new Vector3(), 100);
  #spacing = 10;
  #grids: Group[] = [];
  #overlay = new Group();
  #selected: Object3D[][] = [];
  #traced: number | null = null;
  #tracedHelpers = true;
  #highlighted = new Map<LineSegments, Material>();
  #selectionMaterial: LineBasicMaterial;
  #bracketMaterial: LineBasicMaterial;
  /** Open groups: Max draws their box in pink while they are open. */
  #openGroups: { head: Object3D; parts: Object3D[] }[] = [];
  #openGroupMaterial = new LineBasicMaterial({ color: 0xf06bd0 });
  /** Other people's selections in a shared scene, each in their colour. */
  #peers: { color: string; items: Object3D[][] }[] = [];
  #peerMaterials = new Map<string, LineBasicMaterial>();
  #peerViews: Group | null = null;
  #drag: Drag | null = null;
  /** The tool that has one press alone (`pressTool`). */
  #pressed: PointerTool | null = null;
  // Fly (right mouse held in a perspective view): the movement keys held, and how fast it goes.
  #fly: { view: number; keys: Set<string>; fast: boolean; last: number; frame: number; flew: boolean } | null = null;
  /**
   * Fly's pace, in world units a second: one value, set by Zoom Extents to suit what it framed and changed by the wheel
   * while flying (Z sets that value, rather than scaling on top of it). Until the
   * first Zoom Extents, from the scene's size.
   */
  #flyPace: number | null = null;
  #transformMode: TransformMode | null = null;
  #raycaster = new Raycaster();
  #frame = 0;
  #dirty = true;
  #size = { width: 1, height: 1 };
  #resize: ResizeObserver;
  #disposers: (() => void)[] = [];

  constructor(host: HTMLElement, scene: Scene, options: ViewportsOptions) {
    installBvh();
    this.#host = host;
    this.#scene = scene;
    this.#options = options;
    this.#colors = {
      orthographic: options.colors?.orthographic ?? 0x2d333b,
      perspective: options.colors?.perspective ?? 0x343b44,
      grid: options.colors?.grid ?? { minor: 0x3a424c, major: 0x4b5561, axis: 0x5d6976 },
      selection: options.colors?.selection ?? 0xffffff,
    };
    this.#selectionMaterial = new LineBasicMaterial({ color: this.#colors.selection });
    // Depth-tested, so a solid object hides the brackets behind it; in a wireframe view all show.
    this.#bracketMaterial = new LineBasicMaterial({ color: this.#colors.selection });
    this.#overlay.name = "viewport overlay";
    this.#overlay.layers.set(LAYER.overlay);
    scene.add(this.#overlay);

    // Max's default layout: Top, Front, Left in wireframe, Perspective shaded and active.
    this.views = [new View("top", "wireframe"), new View("front", "wireframe"), new View("left", "wireframe"), new View("perspective", "shaded")];
    this.#grids = this.views.map(() => new Group());
    this.gizmo = this.#makeGizmo(scene, options.gizmo ?? "max");

    this.#hosted = !!options.renderer;
    this.renderer = options.renderer ?? webgpuRenderer({ antialias: true });
    this.renderer.autoClear = false;
    const canvas = this.renderer.domElement;
    if (!this.#hosted) {
      this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
      canvas.style.display = "block";
      canvas.style.width = "100%";
      canvas.style.height = "100%";
      canvas.style.touchAction = "none";
      host.append(canvas);
    }

    this.#listen(canvas, "pointerdown", (e) => this.#onPointerDown(e as PointerEvent));
    this.#listen(canvas, "pointermove", (e) => this.#onPointerMove(e as PointerEvent));
    this.#listen(canvas, "pointerup", (e) => this.#onPointerUp(e as PointerEvent));
    this.#listen(canvas, "pointercancel", () => {
      this.#drag = null;
      this.#endPressed();
      this.#stopFly();
    });
    // A release the page never sees (the window lost focus) ends flying too, or its keys stay taken.
    this.#listen(window, "blur", () => this.#stopFly());
    // A middle press would start the browser's autoscroll; a right click opens its menu.
    this.#listen(canvas, "mousedown", (e) => (e as MouseEvent).button === 1 && e.preventDefault());
    this.#listen(canvas, "contextmenu", (e) => e.preventDefault());
    // The browser asks for a menu where the button comes up, which after a drag can be a panel or a toolbar: a right press that began here opens none there.
    let ours = false;
    this.#listen(window, "mousedown", (e) => (ours = (e as MouseEvent).button === 2 && e.target === canvas), { capture: true });
    this.#listen(window, "contextmenu", (e) => {
      if (!ours || (e as MouseEvent).button !== 2) return;
      ours = false;
      e.preventDefault();
      e.stopPropagation();
    }, { capture: true });
    this.#listen(canvas, "wheel", (e) => this.#onWheel(e as WheelEvent), { passive: false });
    // Fly's keys are read before the app's shortcuts (W would choose Move) while the right button is held.
    this.#listen(window, "keydown", (e) => this.#flyKey(e as KeyboardEvent, true), { capture: true });
    this.#listen(window, "keyup", (e) => this.#flyKey(e as KeyboardEvent, false), { capture: true });

    this.#resize = new ResizeObserver(() => this.#measure());
    this.#resize.observe(host);
    this.#measure();
    this.#rebuildGrids();
    if (!this.#hosted) this.#loop();
  }

  get scene(): Scene {
    return this.#scene;
  }

  get activeView(): View {
    return this.views[this.active]!;
  }

  /** Where each shown view sits in the host, in CSS pixels from its top left. */
  layout(): { index: number; view: View; rect: ViewRect }[] {
    const { width, height } = this.#size;
    if (this.maximized) return [{ index: this.active, view: this.activeView, rect: { x: 0, y: 0, width, height } }];
    const w = (width - GAP) / 2;
    const h = (height - GAP) / 2;
    return this.views.map((view, index) => ({
      index,
      view,
      rect: { x: index % 2 ? w + GAP : 0, y: index < 2 ? 0 : h + GAP, width: w, height: h },
    }));
  }

  /**
   * The scene's content: what clicks pick from, what zoom extents frames and what the grid is sized
   * to. Every view is framed on what shows of it.
   */
  setContent(content: Object3D | null): void {
    this.#content = content;
    // Max scenes come with their own matrices (matrixAutoUpdate off): world space exists only once worked out.
    content?.updateMatrixWorld(true);
    const box = content ? joined(boxOf([content]), this.arrivingBox?.()) : null;
    this.#bounds = box ? box.getBoundingSphere(new Sphere()) : new Sphere(new Vector3(), 100);
    this.#spacing = spacingFor(this.#bounds.radius * 2);
    const framed = this.#wholeToFrame()?.getBoundingSphere(new Sphere()) ?? this.#bounds;
    for (const view of this.views) {
      view.bounds.copy(this.#bounds);
      view.update(view.aspect);
      view.frame(framed);
    }
    this.#rebuildGrids();
    this.setSelection([]);
    this.#changed();
  }

  /**
   * Sizes the grid, and how far the views reach, to what the content holds now (a scene just opened, an asset whose
   * parts were cooked after it): a 2 m prop gets a 0.1 grid, not the 10 an empty scene starts with. The views stay where
   * they are; spinners and snaps that step by the grid follow it. `emptyRadius` sizes an empty scene (100 units by
   * default: Max's 10-unit grid).
   */
  fitGrid(emptyRadius = 100): void {
    const content = this.#content;
    if (!content) return;
    content.updateMatrixWorld(true);
    const box = joined(boxOf([content]), this.arrivingBox?.());
    this.#bounds = box ? box.getBoundingSphere(new Sphere()) : new Sphere(new Vector3(), emptyRadius);
    for (const view of this.views) {
      view.bounds.copy(this.#bounds);
      view.update(view.aspect);
    }
    const spacing = spacingFor(this.#bounds.radius * 2);
    if (spacing !== this.#spacing) {
      this.#spacing = spacing;
      this.#rebuildGrids();
    }
    this.#changed();
  }

  /** The grid's spacing in scene units. */
  get gridSpacing(): number {
    return this.#spacing;
  }

  /** What is selected: each item is the parts (meshes, edges, lines) of one selected object. */
  /**
   * The open groups, each its head and the parts it holds: their boxes are drawn in pink, as Max
   * does, and a click on a box's edge picks the head (`onPick` gets `head`).
   */
  setOpenGroups(items: { head: Object3D; parts: Object3D[] }[]): void {
    this.#openGroups = items;
    this.#rebuildBrackets();
    this.requestRender();
  }

  /** Takes on someone else's view in the active viewport (Go to their view, in a shared scene). */
  adoptView(snapshot: ViewSnapshot): void {
    this.activeView.adopt(snapshot);
    this.#rebuildGrid(this.active);
    this.#changed();
  }

  /** Every view as a scene saved them (Max keeps its viewports in the file), and which was active. */
  adoptViews(snapshots: readonly ViewSnapshot[], active?: number): void {
    snapshots.forEach((s, k) => {
      if (!this.views[k]) return;
      this.views[k]!.adopt(s);
      this.#rebuildGrid(k);
    });
    if (active !== undefined && this.views[active]) this.activate(active);
    this.#changed();
  }

  /** Other people's views (a shared scene): a camera cone or the area shown, with their name. */
  setPeerViews(peers: PeerView[]): void {
    if (this.#peerViews) {
      this.#scene.remove(this.#peerViews);
      disposePeerViews(this.#peerViews);
    }
    this.#peerViews = peers.length ? makePeerViews(peers, LAYER.overlay, this.#bounds.radius * 0.15) : null;
    if (this.#peerViews) this.#scene.add(this.#peerViews);
    this.requestRender();
  }

  /** Other people's selections (a shared scene): brackets in each person's colour. */
  setPeerSelections(peers: { color: string; items: Object3D[][] }[]): void {
    this.#peers = peers;
    this.#rebuildBrackets();
    this.requestRender();
  }

  /** `icons`: the icons of selected lights and cameras, which turn white as Max's do, without brackets of their own. */
  setSelection(items: Object3D[][], icons: Object3D[] = []): void {
    this.#selected = items;
    // Put back only what is still whitened: a line given a new colour meanwhile keeps it.
    for (const [lines, material] of this.#highlighted) if (lines.material === this.#selectionMaterial) lines.material = material;
    this.#highlighted.clear();
    for (const parts of items)
      for (const part of parts)
        part.traverse((o) => {
          // A shape's lines are on the content layer too, and turn white with the rest.
          if (o instanceof LineSegments && o.layers.isEnabled(LAYER.edges) && (!o.layers.isEnabled(LAYER.content) || o.userData.spline)) {
            this.#highlighted.set(o, o.material as Material);
            o.material = this.#selectionMaterial;
          }
        });
    for (const icon of icons)
      icon.traverse((o) => {
        if (o instanceof LineSegments && !this.#highlighted.has(o)) {
          this.#highlighted.set(o, o.material as Material);
          o.material = this.#selectionMaterial;
        }
      });
    this.#rebuildBrackets();
    this.requestRender();
  }

  /** The box around what shows of `parts`, and of what `arriving` says, as Max's Zoom Extents takes it; around all of them when none shows. */
  #boxToFrame(parts: Object3D[], arriving?: Box3 | null): Box3 | null {
    return joined(boxOfShown(parts, (o) => o.visible || !!this.isPreparing?.(o)), arriving) ?? boxOf(parts);
  }
  #wholeToFrame(): Box3 | null {
    return this.#content && this.#boxToFrame([this.#content], this.arrivingBox?.());
  }

  /** Frames what shows of `parts` or a box (or of the whole content, when null or without geometry) in the active view, or in every view. */
  zoomExtents(parts: Object3D[] | Box3 | null, everyView = false): void {
    this.#content?.updateMatrixWorld(true);
    const box = parts instanceof Box3 ? parts : ((parts && this.#boxToFrame(parts)) ?? this.#wholeToFrame());
    const sphere = box ? box.getBoundingSphere(new Sphere()) : this.#bounds;
    for (const view of everyView ? this.views : [this.activeView]) view.frame(sphere);
    // Fly's pace set to suit what was framed: across it in about two seconds. Only from a real framing: a scene opening
    // frames before its objects are drawn, an empty box (radius -1), which once set the pace to nothing and fly seemed
    // dead; then the scene's size stands until the next Zoom Extents.
    if (Number.isFinite(sphere.radius) && sphere.radius > 0) this.#flyPace = sphere.radius;
    // An empty framing (a scene opening before it is drawn) leaves the pace to the scene's size.
    else if (!box || box.isEmpty()) this.#flyPace = null;
    this.#changed();
  }

  /** Forgets the pace Zoom Extents or the wheel set: a scene opened or made new flies at its own size until framed. */
  resetFlyPace(): void {
    this.#flyPace = null;
  }

  /** Fly's pace now: as Zoom Extents or the wheel last set it, else across the scene in about four seconds. */
  #pace(): number {
    return this.#flyPace ?? Math.max(this.#bounds.radius / 2, 1e-5);
  }

  setKind(kind: ViewKind, index = this.active): void {
    this.views[index]!.setKind(kind);
    this.#rebuildGrid(index);
    this.#changed();
  }

  /**
   * A view another renderer draws (ActiveShade): it is cleared to nothing, so what sits under the
   * canvas shows, and only its overlays and gizmo are drawn on top.
   */
  setTraced(index: number | null): void {
    this.#traced = index;
    this.#changed();
  }

  /** Whether a traced view shows light and camera icons over its render. */
  get tracedHelpers(): boolean {
    return this.#tracedHelpers;
  }
  set tracedHelpers(on: boolean) {
    this.#tracedHelpers = on;
    this.#changed();
  }

  setShading(shading: Shading, index = this.active): void {
    this.views[index]!.shading = shading;
    this.#changed();
  }

  /** A view's look (View.surfaceLook), null for the surfaces' own. */
  setLook(look: string | null, index = this.active): void {
    this.views[index]!.surfaceLook = look;
    this.#changed();
  }

  toggleWireframe(index = this.active): void {
    const view = this.views[index]!;
    this.setShading(view.shading === "wireframe" ? "shaded" : "wireframe", index);
  }

  toggleEdgedFaces(index = this.active): void {
    const view = this.views[index]!;
    view.edgedFaces = !view.edgedFaces;
    this.#changed();
  }

  toggleShadows(index = this.active): void {
    const view = this.views[index]!;
    view.shadows = !view.shadows;
    this.#changed();
  }

  toggleMaximize(): void {
    this.maximized = !this.maximized;
    this.#changed();
  }

  toggleGrid(): void {
    this.grid = !this.grid;
    this.#changed();
  }

  toggleBrackets(): void {
    this.brackets = !this.brackets;
    this.#overlay.visible = this.brackets;
    this.#changed();
  }

  setMode(mode: Operation | null): void {
    this.mode = mode;
    this.#showCursor();
    this.#changed();
  }

  #makeGizmo(scene: Scene, style: GizmoStyle): Gizmo {
    const gizmo = new Gizmo(scene, this.views[3]!.camera, style);
    gizmo.controls.addEventListener("objectChange", () => {
      this.#rebuildBrackets();
      this.requestRender();
      this.onTransform?.("change");
    });
    gizmo.controls.addEventListener("mouseUp", () => {
      this.onTransform?.("end");
    });
    return gizmo;
  }

  /** Swaps the gizmo for the other kind (Max's, three's), keeping what it shows, its size and its snaps. */
  setGizmoStyle(style: GizmoStyle): void {
    if (this.gizmo.style === style) return;
    const was = this.gizmo.controls;
    const keep = { object: was.object, mode: was.mode, size: was.size, rotationSnap: was.rotationSnap, scaleSnap: was.scaleSnap, show: [was.showX, was.showY, was.showZ, was.showXY, was.showYZ, was.showXZ, was.showXYZE] as const };
    this.gizmo.dispose();
    this.gizmo = this.#makeGizmo(this.#scene, style);
    const c = this.gizmo.controls;
    Object.assign(c, { size: keep.size, rotationSnap: keep.rotationSnap, scaleSnap: keep.scaleSnap });
    [c.showX, c.showY, c.showZ, c.showXY, c.showYZ, c.showXZ, c.showXYZE] = keep.show;
    if (keep.object && this.#transformMode) this.setTransform(this.#transformMode, keep.object);
    this.requestRender();
  }

  /** Max's Select (null), Move, Rotate and Scale tools: the gizmo they show on `object`. */
  setTransform(mode: TransformMode | null, object: Object3D | null): void {
    this.#transformMode = mode;
    const controls = this.gizmo.controls;
    if (mode && object) {
      if (controls.object !== object) controls.attach(object);
      controls.setMode(mode);
    } else controls.detach();
    this.requestRender();
  }

  /** The tool that had one press alone goes with it. */
  #endPressed(): void {
    if (this.#pressed) this.removeTool(this.#pressed);
    this.#pressed = null;
  }

  /** Ends the gizmo's drag under way without telling the app it ended: the app puts back what it moved. False with none under way. */
  dropTransform(): boolean {
    if (!this.gizmo.dragging) return false;
    const told = this.onTransform;
    this.onTransform = undefined;
    this.gizmo.up(0, 0);
    this.onTransform = told;
    // The button is still down: the rest of the press is nobody's.
    if (this.#drag) Object.assign(this.#drag, { gizmo: false, tool: true });
    return true;
  }

  get #gizmoShown(): boolean {
    return this.gizmo.attached && !this.selectionAside;
  }

  get transformMode(): TransformMode | null {
    return this.#transformMode;
  }

  /** The tool getting the pointer: the top of the stack, else the base. */
  get pointerTool(): PointerTool | null {
    return this.#pointerTool;
  }

  /** Sets the base tool (a Create tool, Select and Link); modes pushed on top stay on top. */
  set pointerTool(tool: PointerTool | null) {
    this.#baseTool = tool;
    this.#toolChanged();
  }

  /** Puts a mode on top of whatever tool is on; it gets the pointer until `removeTool`. */
  pushTool(tool: PointerTool): void {
    this.#toolStack = [...this.#toolStack.filter((t) => t !== tool), tool];
    this.#toolChanged();
  }

  /** Takes a mode off the stack (wherever it is in it). */
  removeTool(tool: PointerTool): void {
    if (!this.#toolStack.includes(tool)) return;
    this.#toolStack = this.#toolStack.filter((t) => t !== tool);
    this.#toolChanged();
  }

  #toolChanged() {
    this.#showCursor();
    this.onToolChange?.();
  }

  #showCursor() {
    // A navigation button that is on takes the pointer before the tool does.
    const { mode } = this;
    this.renderer.domElement.style.cursor = mode === "pan" ? "move" : mode === "orbit" ? "grab" : mode === "zoom" ? "ns-resize" : (this.#pointerTool?.cursor ?? "");
  }

  /** The object a pointer tool's press is on, as a click would pick it (Align's target, Attach, a Boolean's operand). */
  objectAt(hit: ToolHit): Object3D | null {
    const at = this.layout().find((l) => l.index === hit.view);
    return at ? this.#pick(hit.event, at.view, at.rect) : null;
  }

  /** Where an event falls in a view (the one under it, or `index`), for a pointer tool. */
  hitAt(event: PointerEvent, index?: number | null): ToolHit | null {
    const at = index == null ? this.#viewAt(event) : this.layout().find((l) => l.index === index);
    if (!at) return null;
    const { view, rect } = at;
    view.update(rect.width / Math.max(rect.height, 1));
    const camera = view.camera;
    camera.updateMatrixWorld(true);
    const ndc = this.#ndc(event, rect);
    this.#raycaster.setFromCamera(ndc, camera);
    const ray = this.#raycaster.ray.clone();
    const plane = this.planeOf(index ?? at.index);
    const point = ray.intersectPlane(plane, new Vector3());
    const bounds = this.#host.getBoundingClientRect();
    let worldPerPixel: number;
    if (camera instanceof PerspectiveCamera) {
      const distance = (point ?? view.target).distanceTo(camera.position);
      worldPerPixel = (2 * distance * Math.tan((camera.fov * Math.PI) / 360)) / rect.height;
    } else {
      const ortho = camera as OrthographicCamera;
      worldPerPixel = (ortho.top - ortho.bottom) / ortho.zoom / rect.height;
    }
    return { view: at.index, kind: view.kind, event, ray, plane, point, x: event.clientX - bounds.left - rect.x, y: event.clientY - bounds.top - rect.y, worldPerPixel };
  }

  /**
   * The visible surface under an event in a view (the one under it, or `index`): where the ray
   * meets it and the face's normal there, in world space; null over empty space. For AutoGrid. `through` says what
   * the ray passes through.
   */
  surfaceAt(event: { clientX: number; clientY: number }, index?: number | null, through?: (object: Object3D) => boolean): { point: Vector3; normal: Vector3; object: Object3D } | null {
    if (!this.#content) return null;
    const at = index == null ? this.#viewAt(event) : this.layout().find((l) => l.index === index);
    if (!at) return null;
    at.view.update(at.rect.width / Math.max(at.rect.height, 1));
    this.#raycaster.setFromCamera(this.#ndc(event, at.rect), at.view.camera);
    this.#raycaster.layers.set(LAYER.content);
    this.#raycaster.firstHitOnly = true;
    ensureBoundsTrees(this.#content);
    const content = this.#content;
    const hit = this.#apart(at.view, () => this.#raycaster.intersectObject(content, true).find((h) => h.object instanceof Mesh && shown(h.object) && h.face && !through?.(h.object)));
    if (!hit?.face) return null;
    const normal = hit.face.normal.clone();
    // On one of many instances, turned as that one stands.
    if (hit.instanceId !== undefined) {
      const place = new Matrix4();
      (hit.object as InstancedMesh).getMatrixAt(hit.instanceId, place);
      normal.transformDirection(place);
    }
    normal.transformDirection(hit.object.matrixWorld);
    // Seen from behind (an open surface's back), the plane faces the viewer.
    if (normal.dot(this.#raycaster.ray.direction) > 0) normal.negate();
    return { point: hit.point.clone(), normal, object: hit.object };
  }

  activate(index: number): void {
    if (index === this.active) return;
    this.active = index;
    this.#changed();
  }

  requestRender(): void {
    this.#dirty = true;
    this.onRequestRender?.();
  }

  /**
   * A camera whose rays, for coordinates across the whole canvas, are those of the view under the
   * pointer: that view's camera with a view offset placing the view inside the canvas. For a host
   * whose pointer events read one camera for the whole canvas (TresJS). Null between views.
   */
  cameraAt(event: { clientX: number; clientY: number }): PerspectiveCamera | OrthographicCamera | null {
    const at = this.#viewAt(event);
    if (!at) return null;
    const { view, rect } = at;
    view.update(rect.width / Math.max(rect.height, 1));
    const camera = view.isOrthographic ? this.#pointerCameras.orthographic : this.#pointerCameras.perspective;
    (camera as PerspectiveCamera).copy(view.camera as PerspectiveCamera, false);
    camera.setViewOffset(rect.width, rect.height, -rect.x, -rect.y, this.#size.width, this.#size.height);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld(true);
    return camera;
  }

  /** The stand-ins `cameraAt` returns, for a host that must know its cameras up front. */
  get pointerCameras(): readonly (PerspectiveCamera | OrthographicCamera)[] {
    return [this.#pointerCameras.perspective, this.#pointerCameras.orthographic];
  }

  dispose(): void {
    cancelAnimationFrame(this.#frame);
    this.#resize.disconnect();
    for (const dispose of this.#disposers) dispose();
    for (const grid of this.#grids) {
      this.#scene.remove(grid);
      disposeGroup(grid);
    }
    this.#scene.remove(this.#overlay);
    this.gizmo.dispose();
    if (this.#hosted) return;
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }

  #changed() {
    this.requestRender();
    this.onChange?.();
  }

  #listen(target: EventTarget, type: string, handler: (event: Event) => void, options?: AddEventListenerOptions) {
    target.addEventListener(type, handler, options);
    this.#disposers.push(() => target.removeEventListener(type, handler, options));
  }

  #measure() {
    const width = Math.max(this.#host.clientWidth, 1);
    const height = Math.max(this.#host.clientHeight, 1);
    this.#size = { width, height };
    this.renderer.setSize(width, height, false);
    this.#changed();
  }

  #activeGrid: ActiveGrid | null = null;
  #activeGridLines: Group | null = null;

  /** The active grid, or null for the home grid. */
  get activeGrid(): ActiveGrid | null {
    return this.#activeGrid;
  }

  /** Makes a grid the one every view builds on (Max's Activate Grid), or goes back to the home grid (null). */
  setActiveGrid(grid: ActiveGrid | null): void {
    this.#activeGrid = grid ? { ...grid, frame: grid.frame.clone() } : null;
    if (this.#activeGridLines) {
      this.#scene.remove(this.#activeGridLines);
      disposeGroup(this.#activeGridLines);
      this.#activeGridLines = null;
    }
    if (grid) {
      this.#activeGridLines = gridLines(grid, this.#colors.grid);
      this.#scene.add(this.#activeGridLines);
    }
    this.#changed();
  }

  /**
   * The plane a view's clicks land on: the active grid's, else the view's home grid. A view looking along the active
   * grid (its plane edge-on) takes whichever of the grid's own planes faces it most, as Max's Grid (Front) and Grid
   * (Left) views do.
   */
  planeOf(index: number): Plane {
    const view = this.views[index];
    const grid = this.#activeGrid;
    if (!view || !grid) return constructionPlane(view?.kind ?? "perspective");
    const origin = new Vector3().setFromMatrixPosition(grid.frame);
    const axes = [new Vector3(), new Vector3(), new Vector3()];
    grid.frame.extractBasis(axes[0]!, axes[1]!, axes[2]!);
    for (const a of axes) a.normalize();
    const look = view.camera.getWorldDirection(new Vector3());
    const normal = Math.abs(look.dot(axes[1]!)) > 0.12 ? axes[1]! : Math.abs(look.dot(axes[0]!)) > Math.abs(look.dot(axes[2]!)) ? axes[0]! : axes[2]!;
    // Facing the viewer, as the home grids' planes do.
    const n = normal.clone().multiplyScalar(look.dot(normal) > 0 ? -1 : 1);
    return new Plane().setFromNormalAndCoplanarPoint(n, origin);
  }

  #rebuildGrids() {
    this.views.forEach((_, index) => this.#rebuildGrid(index));
  }

  #rebuildGrid(index: number) {
    const old = this.#grids[index]!;
    this.#scene.remove(old);
    disposeGroup(old);
    const grid = makeGrid(this.views[index]!.kind, this.#spacing, this.#colors.grid, LAYER.gridBase + index);
    this.views[index]!.groundReach = gridReach(this.#spacing);
    this.#grids[index] = grid;
    this.#scene.add(grid);
  }

  #rebuildBrackets() {
    for (const child of [...this.#overlay.children]) {
      this.#overlay.remove(child);
      if (child instanceof LineSegments) child.geometry.dispose();
    }
    this.#content?.updateMatrixWorld(true);
    const boxes = this.#selected.map((parts) => boxOf(parts)).filter((b): b is Box3 => !!b);
    if (boxes.length) this.#overlay.add(makeBrackets(boxes, this.#bracketMaterial, LAYER.overlay));
    for (const peer of this.#peers) {
      const peerBoxes = peer.items.map((parts) => boxOf(parts)).filter((b): b is Box3 => !!b);
      if (!peerBoxes.length) continue;
      let material = this.#peerMaterials.get(peer.color);
      if (!material) this.#peerMaterials.set(peer.color, (material = new LineBasicMaterial({ color: peer.color })));
      this.#overlay.add(makeBrackets(peerBoxes, material, LAYER.overlay));
    }
    const open = this.#openGroups.map((g) => boxOf(g.parts)).filter((b): b is Box3 => !!b);
    if (open.length) this.#overlay.add(makeBrackets(open, this.#openGroupMaterial, LAYER.overlay, 0.5));
  }

  #viewAt(event: { clientX: number; clientY: number }): { index: number; view: View; rect: ViewRect } | undefined {
    const bounds = this.#host.getBoundingClientRect();
    const x = event.clientX - bounds.left;
    const y = event.clientY - bounds.top;
    return this.layout().find(({ rect }) => x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height);
  }

  /** The cursor in a view's normalised device coordinates. */
  #ndc(event: { clientX: number; clientY: number }, rect: ViewRect): Vector2 {
    const bounds = this.#host.getBoundingClientRect();
    const x = event.clientX - bounds.left - rect.x;
    const y = event.clientY - bounds.top - rect.y;
    return new Vector2((x / rect.width) * 2 - 1, -(y / rect.height) * 2 + 1);
  }

  #operation(button: MouseButton, event: MouseEvent): Operation | undefined {
    if (button === "left" && this.mode) return this.mode;
    const held = new Set<KeyModifier>();
    if (event.ctrlKey || event.metaKey) held.add("ctrl");
    if (event.altKey) held.add("alt");
    if (event.shiftKey) held.add("shift");
    const matches = (g: Gesture) => g.button === button && g.modifiers.length === held.size && g.modifiers.every((m) => held.has(m));
    const { pan, orbit, zoom } = this.#options.navigation;
    if (matches(zoom)) return "zoom";
    if (matches(orbit)) return "orbit";
    if (matches(pan)) return "pan";
    return undefined;
  }

  #onPointerDown(event: PointerEvent) {
    const at = this.#viewAt(event);
    if (!at) return;
    this.activate(at.index);
    const button = (["left", "middle", "right"] as const)[event.button];
    if (!button) return;
    if (button === "right" && this.mode) {
      this.setMode(null);
      return;
    }
    if (button === "right" && this.#pointerTool) {
      this.#pointerTool.cancel?.();
      return;
    }
    const tool = this.#pointerTool;
    if (button === "left" && tool && !this.mode && !this.#operation(button, event)) {
      const hit = this.hitAt(event, tool.view);
      if (hit) tool.down?.(hit);
      this.#drag = { view: at.index, button, x: event.clientX, y: event.clientY, startX: event.clientX, startY: event.clientY, moved: false, gizmo: false, tool: true, path: [] };
      this.renderer.domElement.setPointerCapture(event.pointerId);
      return;
    }
    if (button === "right" && at.view.kind === "perspective" && !this.#operation(button, event)) this.#fly = { view: at.index, keys: new Set(), fast: false, last: 0, frame: 0, flew: false };
    // A press on a gizmo handle moves the object, not the selection.
    let gizmo = false;
    if (button === "left" && !this.mode) {
      const ndc = this.#ndc(event, at.rect);
      this.onGizmoView?.(at.index);
      this.gizmo.useCamera(at.view.camera, at.rect.width, at.rect.height);
      if (this.#gizmoShown && this.gizmo.hover(ndc.x, ndc.y)) {
        this.#keepHandle();
        this.gizmo.down(ndc.x, ndc.y);
        gizmo = true;
      } else if (!this.#operation(button, event)) {
        const hit = this.pressTool && this.hitAt(event);
        const taken = hit && this.pressTool!(hit);
        if (taken) {
          this.#pressed = taken;
          this.pushTool(taken);
          taken.down?.(hit);
          this.#drag = { view: at.index, button, x: event.clientX, y: event.clientY, startX: event.clientX, startY: event.clientY, moved: false, gizmo: false, tool: true, path: [] };
          this.renderer.domElement.setPointerCapture(event.pointerId);
          return;
        }
        const by = this.onPress?.(event, () => this.#pick(event, at.view, at.rect));
        if (by && this.#gizmoShown) {
          // A press on what Move takes (picked if it wasn't), or anywhere with the selection locked: dragged at once.
          this.gizmo.useCamera(at.view.camera, at.rect.width, at.rect.height);
          this.gizmo.grab(ndc.x, ndc.y, typeof by === "string" && !this.heldAxis ? by : this.#axisToGrab());
          gizmo = this.gizmo.dragging;
        }
      }
    }
    this.#drag = { view: at.index, button, x: event.clientX, y: event.clientY, startX: event.clientX, startY: event.clientY, moved: false, gizmo, tool: false, path: [] };
    this.renderer.domElement.setPointerCapture(event.pointerId);
  }

  /**
   * Max keeps the handle used last as its transform's constraint: a press on the object then moves along it. Rotate's
   * screen circle and trackball are no axis, so they leave it.
   */
  #keepHandle() {
    const { mode, axis } = this.gizmo.controls;
    if (!this.heldAxis && axis && (mode !== "rotate" || axis.length === 1) && axis !== "E") this.grabAxis[mode] = axis;
  }

  /** The handle a press off the handles drags as. A turn is about one axis: of a plane held, the one used last or its first. */
  #axisToGrab(): string {
    const { mode } = this.gizmo.controls;
    const last = this.grabAxis[mode];
    const held = this.heldAxis;
    if (!held) return last;
    return mode !== "rotate" ? held : held.includes(last) ? last : held[0]!;
  }

  /** Lights up the gizmo handle under the cursor while nothing is being dragged. */
  #hover(event: PointerEvent) {
    if (!this.#gizmoShown) return;
    const at = this.#viewAt(event);
    if (!at) return;
    const ndc = this.#ndc(event, at.rect);
    this.onGizmoView?.(at.index);
    this.gizmo.useCamera(at.view.camera, at.rect.width, at.rect.height);
    const axis = this.gizmo.controls.axis;
    this.gizmo.hover(ndc.x, ndc.y);
    if (this.gizmo.controls.axis !== axis) this.requestRender();
  }

  #onPointerMove(event: PointerEvent) {
    const drag = this.#drag;
    const tool = this.#pointerTool;
    if (tool && (!drag || drag.tool)) {
      const hit = this.hitAt(event, tool.view);
      if (hit) tool.move?.(hit, !!drag);
      this.#showCursor();
      return;
    }
    if (!drag) return this.#hover(event);
    // The tool pressed has gone (its mode ended with the button down): the rest of the drag is nobody's, not a selection region.
    if (drag.tool) return;
    if (drag.gizmo) {
      const at = this.layout().find((l) => l.index === drag.view);
      if (!at) return;
      const ndc = this.#ndc(event, at.rect);
      this.gizmo.useCamera(at.view.camera, at.rect.width, at.rect.height);
      this.gizmo.move(ndc.x, ndc.y);
      return;
    }
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    drag.x = event.clientX;
    drag.y = event.clientY;
    if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) > CLICK_SLOP) drag.moved = true;
    // Read on every move, so pressing Alt mid-drag turns a pan into an orbit, as in Max.
    const operation = this.#operation(drag.button, event);
    if (!operation && drag.button === "left" && drag.moved) return this.onRegionDrag?.(this.#regionDraw(drag));
    if (!operation && this.#fly && drag.button === "right") {
      if (!drag.moved) return;
      this.views[drag.view]!.look(dx, dy);
      this.onNavigate?.(drag.view);
      return this.requestRender();
    }
    if (!operation || (dx === 0 && dy === 0)) return;
    const view = this.views[drag.view]!;
    const rect = this.layout().find((l) => l.index === drag.view)?.rect;
    if (!rect) return;
    if (operation === "pan") view.pan(dx, dy, rect.height);
    else if (operation === "orbit") {
      const was = view.kind;
      if (drag.orbitCenter === undefined) drag.orbitCenter = this.#orbitCenterFor(drag);
      view.orbit(dx, dy, drag.orbitCenter ?? undefined);
      if (view.kind !== was) {
        this.#rebuildGrid(drag.view);
        this.onChange?.();
      }
    } else {
      // About where the drag began, as Max's Zoom About Mouse Point (on by default) does.
      const ndc = this.#ndc({ clientX: drag.startX, clientY: drag.startY }, rect);
      view.zoom(Math.exp(dy * 0.01), ndc.x, ndc.y);
    }
    this.onNavigate?.(drag.view);
    this.requestRender();
  }

  #onPointerUp(event: PointerEvent) {
    const drag = this.#drag;
    this.#drag = null;
    if (this.#fly) {
      // Flying with the keys counts as a drag: no quad menu when the button comes up.
      if (drag && this.#fly.flew) drag.moved = true;
      cancelAnimationFrame(this.#fly.frame);
      this.#fly = null;
    }
    if (this.renderer.domElement.hasPointerCapture(event.pointerId)) this.renderer.domElement.releasePointerCapture(event.pointerId);
    // A right click that didn't drag (and ended no mode or tool): Max's quad menu.
    if (drag?.button === "right" && !drag.moved && !this.mode && !this.#pointerTool) {
      return this.onContextMenu?.(event, drag.view);
    }
    if (!drag || drag.button !== "left" || this.mode) return;
    if (drag.tool) {
      const hit = this.#pointerTool && this.hitAt(event, this.#pointerTool.view ?? drag.view);
      if (hit) this.#pointerTool!.up?.(hit);
      this.#endPressed();
      return;
    }
    const at = this.layout().find((l) => l.index === drag.view);
    if (!at) return;
    if (drag.gizmo) {
      const ndc = this.#ndc(event, at.rect);
      this.gizmo.useCamera(at.view.camera, at.rect.width, at.rect.height);
      this.gizmo.up(ndc.x, ndc.y);
      return;
    }
    if (drag.moved) {
      this.onRegionDrag?.(null);
      const path = this.#regionPath(drag).map((p) => ({ x: p.x - at.rect.x, y: p.y - at.rect.y }));
      const contains = regionTest(this.regionShape, path);
      this.onRegion?.(this.#region(path, at.view, at.rect), event, { view: drag.view, window: this.regionWindow, contains });
    } else this.onPick?.(this.#pick(event, at.view, at.rect), event);
  }

  /** The point a drag orbits about, by `orbitCenter`; null for the view's centre. */
  #orbitCenterFor(drag: Drag): Vector3 | null {
    if (this.orbitCenter === "selected" || this.orbitCenter === "subobject") return this.#selectionCenter();
    if (this.orbitCenter === "pointOfInterest") {
      const at = this.layout().find((l) => l.index === drag.view);
      if (!at) return null;
      const press = { clientX: drag.startX, clientY: drag.startY };
      at.view.update(at.rect.width / at.rect.height);
      this.#raycaster.setFromCamera(this.#ndc(press, at.rect), at.view.camera);
      this.#raycaster.layers.set(LAYER.content);
      this.#raycaster.firstHitOnly = true;
      if (this.#content) ensureBoundsTrees(this.#content);
      const content = this.#content;
      const hit = content && this.#apart(at.view, () => this.#raycaster.intersectObject(content, true).find((h) => h.object instanceof Mesh && shown(h.object)));
      if (hit) return hit.point.clone();
      return this.#raycaster.ray.intersectPlane(this.planeOf(at.index), new Vector3());
    }
    return null;
  }

  /** The region's path in host pixels, kept inside the view it started in: the press and the pointer, or every point passed. */
  #regionPath(drag: Drag): Point2[] {
    const bounds = this.#host.getBoundingClientRect();
    const rect = this.layout().find((l) => l.index === drag.view)?.rect ?? { x: 0, y: 0, width: 0, height: 0 };
    const clamp = (x: number, y: number) => ({
      x: Math.min(Math.max(x - bounds.left, rect.x), rect.x + rect.width),
      y: Math.min(Math.max(y - bounds.top, rect.y), rect.y + rect.height),
    });
    const at = clamp(drag.x, drag.y);
    if (this.regionShape === "lasso" || this.regionShape === "paint") {
      if (!drag.path.length) drag.path.push(clamp(drag.startX, drag.startY));
      const last = drag.path.at(-1)!;
      if (Math.hypot(at.x - last.x, at.y - last.y) >= 3) drag.path.push(at);
      return drag.path;
    }
    return [clamp(drag.startX, drag.startY), at];
  }

  #regionDraw(drag: Drag): RegionDraw {
    const points = [...this.#regionPath(drag)];
    const [a, b] = [points[0]!, points.at(-1)!];
    const radius = this.regionShape === "circle" ? Math.hypot(b.x - a.x, b.y - a.y) : 20;
    return { shape: this.regionShape, points, radius, window: this.regionWindow };
  }

  /** Whether a region takes a line: crossing, a point every few pixels along it inside; Window, all of it. */
  #lineInRegion(o: Line, camera: View["camera"], rect: ViewRect, contains: (x: number, y: number) => boolean): boolean {
    const position = o.geometry.getAttribute("position");
    if (!position?.count) return false;
    const index = o.geometry.getIndex();
    const count = index ? index.count : position.count;
    const step = o instanceof LineSegments ? 2 : 1;
    const at = (k: number) => (index ? index.getX(k) : k);
    const a = new Vector3();
    const b = new Vector3();
    const toScreen = (v: Vector3) => {
      v.applyMatrix4(o.matrixWorld).project(camera);
      return v.z >= -1 && v.z <= 1 ? { x: ((v.x + 1) / 2) * rect.width, y: ((1 - v.y) / 2) * rect.height } : null;
    };
    let any = false;
    let all = true;
    for (let k = 0; k + 1 < count; k += step) {
      const p = toScreen(a.fromBufferAttribute(position, at(k)));
      const q = toScreen(b.fromBufferAttribute(position, at(k + 1)));
      // Partly behind the camera or past its far plane: not wholly inside.
      if (!p || !q) {
        all = false;
        if (this.regionWindow) return false;
        continue;
      }
      const hits = segmentInRegion(p, q, rect.width, rect.height, contains, this.regionWindow);
      any ||= hits.any;
      all &&= hits.all;
      if (this.regionWindow ? !all : any) return !this.regionWindow;
    }
    return this.regionWindow ? all && any : any;
  }

  /**
   * Every visible surface the region takes. Crossing, Max's default: a surface with a vertex inside
   * (or, for a rectangle, whose box projects wholly inside). Window: a surface whose every vertex in
   * front of the camera is inside. `path` is in the view's pixels.
   */
  #region(path: Point2[], view: View, rect: ViewRect): Object3D[] {
    return this.#picking(() => this.#apart(view, () => this.#regionIn(path, view, rect)));
  }

  #regionIn(path: Point2[], view: View, rect: ViewRect): Object3D[] {
    if (!this.#content || !path.length) return [];
    view.update(rect.width / rect.height);
    const camera = view.camera;
    const contains = regionTest(this.regionShape, path);
    const b = regionBounds(this.regionShape, path);
    const toPixels = (p: Vector3) => ({ x: ((p.x + 1) / 2) * rect.width, y: ((1 - p.y) / 2) * rect.height });
    const front = (p: Vector3) => p.z >= -1 && p.z <= 1;
    const found: Object3D[] = [];
    const p = new Vector3();
    this.#content.traverseVisible((o) => {
      // A shape is its lines: taken where the region crosses them, or holds them whole in Window.
      // A helper picked by its wire (a Dummy's cage, `wirePick`) too: it has no pick shape to be taken by.
      if (o instanceof Line && !(o instanceof Mesh) && o.layers.isEnabled(LAYER.content) && (!o.userData.helper || !!o.userData.wirePick)) {
        if (this.#lineInRegion(o, camera, rect, contains)) found.push(o);
        return;
      }
      if (!(o instanceof Mesh) || !o.layers.isEnabled(LAYER.content)) return;
      const box = new Box3().setFromObject(o);
      if (box.isEmpty()) return;
      const corners = [0, 1, 2, 3, 4, 5, 6, 7].map((i) =>
        toPixels(new Vector3(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z).project(camera)),
      );
      const overlaps =
        Math.max(...corners.map((q) => q.x)) >= b.left &&
        Math.min(...corners.map((q) => q.x)) <= b.right &&
        Math.max(...corners.map((q) => q.y)) >= b.top &&
        Math.min(...corners.map((q) => q.y)) <= b.bottom;
      if (!overlaps) return;
      if (this.regionShape === "rectangle" && corners.every((q) => contains(q.x, q.y))) return void found.push(o);
      const position = o.geometry.getAttribute("position");
      let any = false;
      let all = true;
      for (let i = 0; i < position.count; i++) {
        p.fromBufferAttribute(position, i).applyMatrix4(o.matrixWorld).project(camera);
        if (!front(p)) continue;
        const q = toPixels(p);
        if (contains(q.x, q.y)) any = true;
        else all = false;
        if (this.regionWindow ? !all : any) break;
      }
      if (this.regionWindow ? all && any : any) found.push(o);
    });
    return found;
  }

  #onWheel(event: WheelEvent) {
    event.preventDefault();
    // While flying, the wheel sets the speed (as in Unreal and Unity) instead of zooming.
    if (this.#fly) {
      this.#flyPace = Math.min(Math.max(this.#pace() * Math.exp(-event.deltaY * 0.0015), 1e-5), 1e7);
      return;
    }
    const at = this.#viewAt(event);
    if (!at) return;
    // Through a camera the wheel changes nothing, as in 3ds Max, so a camera's
    // settings aren't disturbed: it zoomed the view, which moved the camera, toward the cursor and so sideways too, and a targeted one then
    // turned back to its target. The camera moves by its own tools: the gizmo, Max's camera navigation, its settings.
    if (at.view.cameraLabel) return;
    const lines = event.deltaMode === 1 ? 33 : event.deltaMode === 2 ? 400 : 1;
    const ndc = this.#ndc(event, at.rect);
    at.view.zoom(Math.exp(event.deltaY * lines * 0.0012), ndc.x, ndc.y);
    this.onNavigate?.(at.index);
    this.requestRender();
  }

#stopFly() {
    if (this.#fly) cancelAnimationFrame(this.#fly.frame);
    this.#fly = null;
  }

  /** Fly's keys, by position on the keyboard (W, A, S, D, Q, E): any layout. */
  static readonly FLY_KEYS: Record<string, [number, number, number]> = { KeyW: [1, 0, 0], KeyS: [-1, 0, 0], KeyD: [0, 1, 0], KeyA: [0, -1, 0], KeyE: [0, 0, 1], KeyQ: [0, 0, -1] };

  #flyKey(event: KeyboardEvent, down: boolean) {
    const fly = this.#fly;
    if (!fly) return;
    if (event.key === "Shift") fly.fast = down;
    if (!Viewports.FLY_KEYS[event.code]) return;
    event.preventDefault();
    event.stopPropagation();
    if (down) fly.keys.add(event.code);
    else fly.keys.delete(event.code);
    if (fly.keys.size && !fly.frame) {
      fly.last = performance.now();
      fly.frame = requestAnimationFrame((t) => this.#flyStep(t));
    }
  }

  /** One frame of flying: the eye moves along the keys held, at a pace set by the scene's size. */
  #flyStep(now: number) {
    const fly = this.#fly;
    if (!fly) return;
    const dt = Math.min((now - fly.last) / 1000, 0.1);
    fly.last = now;
    const view = this.views[fly.view]!;
    // At the pace Zoom Extents last set (#flyPace), as the wheel while flying changed it; Shift four times faster.
    const speed = this.#pace() * (fly.fast ? 4 : 1) * dt;
    const d = [0, 0, 0];
    for (const code of fly.keys) Viewports.FLY_KEYS[code]!.forEach((v, k) => (d[k]! += v));
    view.move(d[0]! * speed, d[1]! * speed, d[2]! * speed);
    this.onNavigate?.(fly.view);
    this.requestRender();
    fly.flew = true;
    fly.frame = fly.keys.size ? requestAnimationFrame((t) => this.#flyStep(t)) : 0;
  }

  /** What a 3D mouse orbits about in Object mode, kept while it is pushed; null for the view's centre. */
  #driveCenter: Vector3 | null = null;
  #drivenAt = 0;

  /**
   * One frame of a 3D mouse (a SpaceNavigator; the app reads the device) on the active view. `input` is how far it is
   * pushed, each axis a share of a full push (eased, scaled by the app's speed dials): moves in paces a second, the pace
   * being the view's distance to its target (Max's focal distance), and turns in radians a second; `dt` in seconds.
   * Camera mode flies the eye as a MAXScript driver for 3ds Max does: moves in the view's own
   * frame, turns about the world's up, tilts about the view's right, no roll. Object mode moves the scene with the hand:
   * pans, pushes it away or pulls it closer, and turns it about the selection (or the view's centre). An axis view (Top,
   * Front…) pans and zooms only, so it stays that view; a camera bound to the view follows (onNavigate).
   */
  drive3D(
    input: { forward: number; right: number; up: number; yaw: number; pitch: number },
    mode: "camera" | "object",
    dt: number,
  ): void {
    const view = this.activeView;
    const now = performance.now();
    if (now - this.#drivenAt > 250) this.#driveCenter = mode === "object" ? this.#selectionCenter() : null;
    this.#drivenAt = now;
    const axisView = !!viewAxes(view.kind);
    const pace = (view.isOrthographic ? view.height : view.distance) * dt;
    const { forward, right, up } = input;
    const yaw = axisView ? 0 : input.yaw * dt;
    const pitch = axisView ? 0 : input.pitch * dt;
    if (view.isOrthographic) {
      // Flat views: across and up pan, forward zooms in; Camera mode moves the view, Object mode the scene.
      const s = mode === "camera" ? 1 : -1;
      view.moveLocal(0, s * right * pace, s * up * pace);
      view.height *= Math.exp(-s * forward * dt);
      // Tilted forward looks down in both modes; twisted clockwise turns the view right (Camera) or the scene (Object).
      if (yaw || pitch) view.turn(-s * yaw, -pitch, this.#driveCenter ?? undefined);
    } else if (mode === "camera") {
      view.moveLocal(forward * pace, right * pace, up * pace);
      if (yaw || pitch) view.lookBy(-yaw, -pitch);
    } else {
      view.moveLocal(0, -right * pace, -up * pace);
      // Pushed away, the scene goes further off; the pace follows, so it never reaches the target.
      view.distance *= Math.exp(forward * dt);
      // Twisted clockwise, the scene turns clockwise seen from above; tilted forward, its top tips toward you (the eye
      // rises over it). Not checked against 3DxWare's own Object mode on a puck: the window's Invert turns either way.
      if (yaw || pitch) view.turn(yaw, -pitch, this.#driveCenter ?? undefined);
    }
    this.onNavigate?.(this.active);
    this.requestRender();
  }

  #selectionCenter(): Vector3 | null {
    this.#content?.updateMatrixWorld(true);
    const sub = this.subObjectBox?.();
    if (sub) return sub.getCenter(new Vector3());
    const box = new Box3();
    this.#selected.forEach((parts, k) => {
      const own = boxOf(parts) ?? this.selectedBox?.(k);
      if (own) box.union(own);
    });
    return box.isEmpty() ? null : box.getCenter(new Vector3());
  }

  /** Runs `run` with what the view looks through hidden (View.through): a camera's icon at the eye took every click. */
  #apart<T>(view: View, run: () => T): T {
    const through = view.through;
    if (!through?.visible) return run();
    through.visible = false;
    try {
      return run();
    } finally {
      through.visible = true;
    }
  }

  #pick(event: PointerEvent, view: View, rect: ViewRect): Object3D | null {
    return this.#picking(() => this.#apart(view, () => this.#pickIn(event, view, rect)));
  }

  #picking<T>(run: () => T): T {
    this.onPicking?.(true);
    try {
      return run();
    } finally {
      this.onPicking?.(false);
    }
  }

  /**
   * What a click may pick (the host's selection filter): an object it refuses is passed through, so what is behind or
   * under it is picked instead (a note's mark drawn on a model, picked only through the Notes filter).
   */
  pickable: (o: Object3D) => boolean = () => true;

  #pickIn(event: PointerEvent, view: View, rect: ViewRect): Object3D | null {
    if (!this.#content) return null;
    view.update(rect.width / rect.height);
    const head = this.#openGroupAt(event, view, rect);
    if (head) return head;
    // A wireframe view picks by the wire, as Max does: through whatever is in front.
    if (view.shading === "wireframe") return this.#wireAt(event, view, rect);
    this.#raycaster.setFromCamera(this.#ndc(event, rect), view.camera);
    this.#raycaster.layers.set(LAYER.content);
    this.#raycaster.firstHitOnly = true;
    ensureBoundsTrees(this.#content);
    const hit = this.#raycaster.intersectObject(this.#content, true).find((h) => h.object instanceof Mesh && shown(h.object) && this.pickable(h.object));
    // Distances from where the ray starts: the camera in perspective, the point under the pointer in an orthographic view
    // (the camera's own place there is off to the side, which made a spline on a floor lose to the floor).
    const origin = this.#raycaster.ray.origin.clone();
    // A shaded view draws splines as lines, which a ray through the pixel almost never meets: one within a few pixels
    // of the pointer is picked, unless a surface stands in front of it.
    // A helper's icon is picked through its invisible shape, except one picked by its wire (a Dummy's cage, `wirePick`).
    const line = this.#lineAt(event, view, rect, (o) => o.layers.isEnabled(LAYER.content) && (!o.userData.helper || !!o.userData.wirePick) && this.pickable(o));
    if (line && (!hit || origin.distanceTo(line.point) <= hit.distance + 1e-6 * Math.max(1, hit.distance))) return line.object;
    return hit?.object ?? null;
  }

  /**
   * The line drawn nearest the pointer, within a few pixels: polygon edges, splines, light icons
   * (everything on the edges layer). Objects whose bounds stay away from the pointer are skipped
   * whole; of two lines equally near, the one in front wins.
   */
  #wireAt(event: PointerEvent, view: View, rect: ViewRect): Object3D | null {
    return this.#lineAt(event, view, rect, (o) => o.layers.isEnabled(LAYER.edges) && this.pickable(o))?.object ?? null;
  }

  /** The line `accept` takes that is drawn nearest the pointer, within a few pixels, and the point of it nearest. */
  #lineAt(event: PointerEvent, view: View, rect: ViewRect, accept: (o: Line) => boolean): { object: Object3D; point: Vector3 } | null {
    const bounds = this.#host.getBoundingClientRect();
    const px = event.clientX - bounds.left - rect.x;
    const py = event.clientY - bounds.top - rect.y;
    const camera = view.camera;
    camera.updateMatrixWorld(true);
    const REACH = 5;
    const a = new Vector3();
    const b = new Vector3();
    const sphere = new Sphere();
    const toScreen = (v: Vector3) => {
      v.project(camera);
      return v.z >= -1 && v.z <= 1;
    };
    const sx = (v: Vector3) => ((v.x + 1) / 2) * rect.width;
    const sy = (v: Vector3) => ((1 - v.y) / 2) * rect.height;
    let best = null as { object: Object3D; distance: number; depth: number; point: Vector3 } | null;
    const wa = new Vector3();
    const wb = new Vector3();
    this.#content!.traverse((o) => {
      if (!(o instanceof Line) || !accept(o) || !shown(o)) return;
      const geometry = o.geometry;
      const position = geometry.getAttribute("position");
      if (!position?.count) return;
      if (!geometry.boundingSphere) geometry.computeBoundingSphere();
      sphere.copy(geometry.boundingSphere!).applyMatrix4(o.matrixWorld);
      // Pruned by its bounds on screen (when wholly in front of the camera): the centre's distance
      // from the pointer against the radius in pixels.
      const centre = sphere.center.clone();
      const ahead = camera instanceof PerspectiveCamera ? -centre.clone().applyMatrix4(camera.matrixWorldInverse).z : Infinity;
      if (ahead > sphere.radius) {
        const perPixel = camera instanceof PerspectiveCamera ? (2 * ahead * Math.tan((camera.fov * Math.PI) / 360)) / rect.height : (view.halfHeight * 2) / rect.height;
        toScreen(centre);
        if (Math.hypot(sx(centre) - px, sy(centre) - py) > sphere.radius / perPixel + REACH) return;
      }
      const index = geometry.getIndex();
      const count = index ? index.count : position.count;
      const step = o instanceof LineSegments ? 2 : 1;
      const at = (k: number) => (index ? index.getX(k) : k);
      for (let k = 0; k + 1 < count; k += step) {
        wa.copy(a.fromBufferAttribute(position, at(k)).applyMatrix4(o.matrixWorld));
        wb.copy(b.fromBufferAttribute(position, at(k + 1)).applyMatrix4(o.matrixWorld));
        if (!toScreen(a) || !toScreen(b)) continue;
        const [ax, ay, bx, by] = [sx(a), sy(a), sx(b), sy(b)];
        const dx = bx - ax;
        const dy = by - ay;
        const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1)));
        const distance = Math.hypot(ax + t * dx - px, ay + t * dy - py);
        if (distance > REACH) continue;
        const depth = a.z + t * (b.z - a.z);
        if (!best || distance < best.distance - 0.5 || (Math.abs(distance - best.distance) <= 0.5 && depth < best.depth)) best = { object: o, distance, depth, point: wa.clone().lerp(wb, t) };
      }
    });
    return best ? { object: best.object, point: best.point } : null;
  }

  /** An open group whose pink box has an edge within a few pixels of the pointer: its head. */
  #openGroupAt(event: PointerEvent, view: View, rect: ViewRect): Object3D | null {
    if (!this.#openGroups.length) return null;
    const bounds = this.#host.getBoundingClientRect();
    const px = event.clientX - bounds.left - rect.x;
    const py = event.clientY - bounds.top - rect.y;
    const camera = view.camera;
    camera.updateMatrixWorld(true);
    const screen = (v: Vector3) => {
      const p = v.clone().project(camera);
      return { x: ((p.x + 1) / 2) * rect.width, y: ((1 - p.y) / 2) * rect.height, front: p.z >= -1 && p.z <= 1 };
    };
    const near = (a: { x: number; y: number }, b: { x: number; y: number }) => {
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const t = Math.max(0, Math.min(1, ((px - a.x) * dx + (py - a.y) * dy) / (dx * dx + dy * dy || 1)));
      return Math.hypot(a.x + t * dx - px, a.y + t * dy - py);
    };
    let best: { head: Object3D; distance: number } | null = null;
    for (const group of this.#openGroups) {
      const tight = boxOf(group.parts);
      if (!tight) continue;
      // As drawn: brackets grow the box a little (brackets.ts).
      const box = tight.clone().expandByScalar(Math.max(tight.getSize(new Vector3()).length() * 0.015, 1e-4));
      const c = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => screen(new Vector3(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z)));
      // The twelve edges: corners differing in one bit.
      for (let i = 0; i < 8; i++)
        for (const bit of [1, 2, 4]) {
          const j = i | bit;
          if (j === i || !c[i]!.front || !c[j]!.front) continue;
          const d = near(c[i]!, c[j]!);
          if (d < 5 && (!best || d < best.distance)) best = { head: group.head, distance: d };
        }
    }
    return best?.head ?? null;
  }

  #loop = () => {
    this.#frame = requestAnimationFrame(this.#loop);
    // A renderer of our own starts up asynchronously (a host's has already).
    if (!this.#dirty || !this.renderer.initialized) return;
    this.#dirty = false;
    this.#render();
  };

  /** Draws every view now. With a host's renderer, the host calls this from its loop. */
  render(): void {
    this.#dirty = false;
    this.#render();
  }

  /**
   * The active view alone, as it stands: its surfaces or edges without the grid, the gizmo, anyone's selection or the icons of lights and cameras. It is drawn in the
   * canvas in its own shape (at least as wide as high, about `width` pixels wide where there is room), handed to `take` with its place
   * in the canvas's pixels, and the views are drawn over it again before anything shows: `take` copies it in that call. Null before
   * the first draw.
   */
  picture<T>(width: number, take: (canvas: HTMLCanvasElement, at: ViewRect) => T): T | null {
    const shown = this.layout().find((v) => v.index === this.active);
    if (!shown || !this.renderer.initialized) return null;
    const { view, rect } = shown;
    const aspect = Math.max(1, rect.width / Math.max(rect.height, 1));
    const ratio = this.renderer.getPixelRatio();
    const w = Math.floor(Math.min(this.#size.width, this.#size.height * aspect, width / ratio));
    const h = Math.floor(w / aspect);
    if (w < 1 || h < 1) return null;
    const renderer = this.renderer;
    this.onDrawing?.(true);
    const giveBack = readyForCanvas(renderer);
    const icons: Object3D[] = [];
    const white = [...this.#highlighted].filter(([lines]) => lines.material === this.#selectionMaterial);
    this.#scene.traverse((o) => void (o.visible && o.layers.isEnabled(LAYER.helpers) && icons.push(o)));
    try {
      for (const o of icons) o.visible = false;
      for (const [lines, material] of white) lines.material = material;
      view.update(w / h);
      const { camera } = view;
      camera.layers.disableAll();
      if (view.shading === "shaded") camera.layers.enable(LAYER.content);
      if (view.shading === "wireframe" || view.edgedFaces) camera.layers.enable(LAYER.edges);
      renderer.setScissorTest(true);
      renderer.setViewport(0, 0, w, h);
      renderer.setScissor(0, 0, w, h);
      renderer.setClearColor(clearColor(new Color(view.isOrthographic ? this.#colors.orthographic : this.#colors.perspective), renderer), 1);
      renderer.clear();
      this.onViewDraw?.(this.active, view);
      this.#apart(view, () => renderer.render(this.#scene, camera));
      this.onViewDraw?.(null, null);
      return take(renderer.domElement as HTMLCanvasElement, { x: 0, y: 0, width: Math.floor(w * ratio), height: Math.floor(h * ratio) });
    } finally {
      for (const o of icons) o.visible = true;
      for (const [lines] of white) lines.material = this.#selectionMaterial;
      giveBack();
      this.onDrawing?.(false);
      this.render();
    }
  }

  #render() {
    const renderer = this.renderer;
    // No room to draw in (the page squeezed by a docked panel): the GPU refuses a picture with no height, and says so as an
    // error. The resize that gives the room back draws.
    if (!renderer.domElement.width || !renderer.domElement.height) return;
    this.onDrawing?.(true);
    // What hides for the draw comes back even if a draw throws.
    try {
      this.#drawViews(renderer);
    } finally {
      this.onDrawing?.(false);
    }
  }

  #drawViews(renderer: this["renderer"]) {
    // To the canvas, whatever another draw or a compile left set (webgpu.ts readyForCanvas).
    const giveBack = readyForCanvas(renderer);
    try {
      this.#drawEach(renderer);
    } finally {
      giveBack();
    }
  }

  #drawEach(renderer: this["renderer"]) {
    renderer.setScissorTest(false);
    renderer.setClearColor(clearColor(new Color(this.#colors.orthographic).offsetHSL(0, 0, -0.06), renderer));
    renderer.clear();
    renderer.setScissorTest(true);
    for (const { index, view, rect } of this.layout()) {
      // One of four in a squeezed area can have less than nothing left beside the gap.
      if (rect.width < 1 || rect.height < 1) continue;
      view.update(rect.width / rect.height);
      const camera = view.camera;
      camera.layers.disableAll();
      const traced = index === this.#traced;
      if (view.shading === "shaded" && !traced) camera.layers.enable(LAYER.content);
      if ((view.shading === "wireframe" || view.edgedFaces) && !traced) camera.layers.enable(LAYER.edges);
      if (!this.selectionAside) camera.layers.enable(LAYER.overlay);
      if (traced && this.tracedHelpers) camera.layers.enable(LAYER.helpers);
      if (this.grid && !traced) camera.layers.enable(this.#activeGrid ? LAYER.activeGrid : LAYER.gridBase + index);
      // From the canvas's top left, on both of WebGPURenderer's backends.
      renderer.setViewport(rect.x, rect.y, rect.width, rect.height);
      renderer.setScissor(rect.x, rect.y, rect.width, rect.height);
      renderer.setClearColor(clearColor(new Color(view.isOrthographic ? this.#colors.orthographic : this.#colors.perspective), renderer), traced || view.backdrop ? 0 : 1);
      renderer.clear();
      if (this.gizmo.attached) {
        this.onGizmoView?.(index);
        this.gizmo.useCamera(camera, rect.width, rect.height);
      }
      this.onViewDraw?.(index, view);
      this.#apart(view, () => renderer.render(this.#scene, camera));
    }
    this.onViewDraw?.(null, null);
  }
}

/** The active grid's lines: its extent at its spacing, every tenth line stronger, its middle lines the axis colour, in its frame. */
function gridLines(grid: ActiveGrid, colors: GridColors): Group {
  const group = new Group();
  const halfX = Math.max(grid.width, 1e-6) / 2;
  const halfZ = Math.max(grid.length, 1e-6) / 2;
  // At most about 200 lines a side: a tiny Grid Spacing on a large grid would draw without end.
  const spacing = Math.max(grid.spacing > 0 ? grid.spacing : Math.max(halfX, halfZ) / 10, Math.max(halfX, halfZ) / 100);
  const minor: number[] = [];
  const major: number[] = [];
  const axis: number[] = [];
  const nx = Math.floor(halfX / spacing + 1e-6);
  const nz = Math.floor(halfZ / spacing + 1e-6);
  for (let i = -nx; i <= nx; i++) (i === 0 ? axis : i % 10 === 0 ? major : minor).push(i * spacing, 0, -halfZ, i * spacing, 0, halfZ);
  for (let i = -nz; i <= nz; i++) (i === 0 ? axis : i % 10 === 0 ? major : minor).push(-halfX, 0, i * spacing, halfX, 0, i * spacing);
  // Its edge, so its extent shows where the spacing doesn't reach it.
  major.push(-halfX, 0, -halfZ, halfX, 0, -halfZ, halfX, 0, -halfZ, halfX, 0, halfZ, halfX, 0, halfZ, -halfX, 0, halfZ, -halfX, 0, halfZ, -halfX, 0, -halfZ);
  for (const [points, color] of [[minor, colors.minor], [major, colors.major], [axis, colors.axis]] as const) {
    if (!points.length) continue;
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new Float32BufferAttribute(points, 3));
    const lines = new LineSegments(geometry, new LineBasicMaterial({ color }));
    lines.layers.set(LAYER.activeGrid);
    lines.renderOrder = -1;
    group.add(lines);
  }
  group.matrixAutoUpdate = false;
  group.matrix.copy(grid.frame);
  group.matrixWorldNeedsUpdate = true;
  return group;
}

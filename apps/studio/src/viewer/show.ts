// A scene shown, and nothing to edit it with: the runtime's copy of it (@3js-studio/runtime), lit as the studio's views are, looked at from its own
// cameras or from anywhere, its published controls to try. It draws only when something changed, so a page left open costs a phone nothing.
//
// It takes a place on a page and a scene, and reads nothing of the address or of the studio's scene (scripts/check-embeddable.ts sees that it stays
// so): the page round it says where the scene comes from (open.ts).
import { type Asset, type AssetCopy, type Grab, loadAsset } from "@3js-studio/runtime";
import { loadModifiers } from "@3js-studio/cook";
import { materialFor, onTextureReady, useMaterialImages } from "@3js-studio/materials";
import { baseObjectOf, cameraFov, type Id, isHelperType, metresPerUnit, RENDER_SETUP_DEFAULTS, renderedAs, type SceneDocument, type SceneNode } from "@3js-studio/scene";
import { View, webgpuRenderer } from "@3js-studio/viewport";
import * as THREE from "three";

import { controlsFor } from "./controls.ts";
import type { RoomFiles } from "./files.ts";
import { Lighting, UNSEEN } from "./lighting.ts";
import { navigate } from "./navigate.ts";

export interface ShownCamera {
  id: Id;
  name: string;
}
export interface Shown {
  /** Shows a scene in place of the one there, looked at from the same place, what was tried of its controls kept. Answers what couldn't be shown. */
  show(doc: SceneDocument): Promise<string[]>;
  readonly cameras: readonly ShownCamera[];
  /** The camera looked through; null for a view of one's own. */
  readonly through: Id | null;
  look(camera: Id | null): void;
  /** Moved on, or turned to another camera, or another scene shown: what says so on the page is out of date. */
  onChange: () => void;
  dispose(): void;
}

const num = (v: unknown, otherwise: number) => (typeof v === "number" ? v : otherwise);
/** The most a phone draws for each of its pixels: above two nobody sees the difference, and it is drawn all the same. */
const MOST_DPR = 2;

export async function showIn(host: HTMLElement, controls: HTMLElement, files: RoomFiles): Promise<Shown> {
  const canvas = document.createElement("canvas");
  canvas.tabIndex = 0;
  canvas.setAttribute("aria-label", "The scene. Drag to look around it, scroll or pinch to come closer; the arrow keys turn it.");
  host.append(canvas);
  // The modifiers' engine is most of what this page loads: asked for before the scene that needs it is here.
  void loadModifiers().catch(() => {});
  const renderer = webgpuRenderer({ canvas, antialias: true });
  await renderer.init();
  renderer.setPixelRatio(Math.min(devicePixelRatio, MOST_DPR));
  renderer.toneMapping = THREE.NeutralToneMapping;
  // The background is the page's own, so the exposure and the tone leave it as it is.
  renderer.setClearColor(0x000000, 0);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  const world = new THREE.Scene();
  const lighting = new Lighting(renderer, world);
  const view = new View("perspective", "shaded");

  let current: { doc: SceneDocument; asset: Asset; copy: AssetCopy; panel: ReturnType<typeof controlsFor> } | null = null;
  let through: Id | null = null;
  let hold: Grab | null = null;
  let disposed = false;
  let asked = true;
  /** Nothing is drawn before the first scene stands whole, lit and looked at from its place. */
  let begun = false;

  useMaterialImages(files.images);
  onTextureReady(() => (asked = true));

  // ── Where it is looked at from ──

  const camerasOf = (doc: SceneDocument, copy: AssetCopy): ShownCamera[] => Object.values(doc.nodes).flatMap((n) => (copy.objectOf(n.id) && cameraOf(doc, n) ? [{ id: n.id, name: n.name }] : []));
  function lookThrough(id: Id): void {
    const { doc, copy } = current!;
    const node = doc.nodes[id]!;
    const params = cameraOf(doc, node)!;
    copy.object.updateMatrixWorld(true);
    const space = new THREE.Matrix4().multiplyMatrices(copy.objectOf(id)!.matrixWorld, copy.asset.objectIn(id));
    const at = new THREE.Vector3();
    space.decompose(at, view.orientation, new THREE.Vector3());
    view.distance = params.targeted === false ? view.distance : Math.max(num(params.targetDistance, 100) * metresPerUnit(doc), 0.01);
    view.target.copy(at).addScaledVector(new THREE.Vector3(0, 0, -1).applyQuaternion(view.orientation), view.distance);
    view.fov = cameraFov(params);
    view.lensShift = [num(params.shiftX, 0) / 100, num(params.shiftY, 0) / 100];
    const render = { ...RENDER_SETUP_DEFAULTS, ...doc.renderSettings };
    view.frameAspect = render.width / Math.max(render.height, 1);
  }
  /** From here the view is the person's own: it stays where it is, and follows no camera. */
  function leaveCamera(): void {
    if (!through) return;
    through = null;
    view.lensShift = null;
    shown.onChange();
  }
  function frame(): void {
    view.lensShift = view.frameAspect = null;
    view.fov = 45;
    view.frame(view.bounds);
  }

  // ── A scene in the world ──

  /** The objects read from files: their drawing as it was kept, or, where a stack was run on what is under it, that. */
  function hangFiles(doc: SceneDocument, copy: AssetCopy): void {
    const unit = new THREE.Matrix4().makeScale(...(Array(3).fill(metresPerUnit(doc)) as [number, number, number]));
    for (const { id, object, material } of copy.asset.nodes) {
      const base = object ? baseObjectOf(doc, object)?.base : undefined;
      const read = base?.kind === "import" && copy.asset.shown.has(id) ? files.objects.get(`${base.source}#${base.index}`) : undefined;
      if (!read) continue;
      const chosen = material ? materialFor(doc, material, { keepFile: true }) : null;
      const own: THREE.Material[] = [];
      for (const part of read.parts) part.traverse((o) => o instanceof THREE.Mesh && !own.length && own.push(...[o.material].flat()));
      const cooked = copy.meshesOf(id);
      if (cooked.length) {
        // By material ID, where the file's drawing goes by the order its loader gave them.
        const places = new Map(read.base?.materials);
        const last = Math.max(0, ...places.keys());
        if (!chosen && own.length) for (const { mesh } of cooked) mesh.material = mesh.geometry.groups.length ? Array.from({ length: last + 1 }, (_, k) => own[places.get(k) ?? 0] ?? own[0]!) : own[0]!;
        continue;
      }
      const hung = new THREE.Group();
      hung.applyMatrix4(copy.asset.objectIn(id).multiply(unit));
      for (const part of read.parts) {
        const mine = part.clone();
        mine.traverse((o) => {
          // The edges are for the wireframe views.
          if (o instanceof THREE.Line) o.visible = false;
          if (!(o instanceof THREE.Mesh) || !chosen) return;
          const list = Array.isArray(chosen) ? [...chosen] : null;
          if (list) for (const [k, place] of read.base?.materials ?? []) list[place] = (chosen as THREE.Material[])[k] ?? list[0]!;
          o.material = list ? (o.geometry.groups.length ? list : list[0]!) : chosen;
        });
        hung.add(mine);
      }
      copy.objectOf(id)?.add(hung);
      hungOn.set(hung, id);
    }
  }
  const hungOn = new Map<THREE.Object3D, Id>();
  const plain = new Map<string, THREE.Material>();
  /** What has no material wears its own colour, as in the studio's views; and what its material needs of the geometry is there. */
  function dress(doc: SceneDocument, copy: AssetCopy): void {
    for (const { id, material, wireColor } of copy.asset.nodes)
      for (const { mesh } of copy.meshesOf(id)) {
        if (!material && baseObjectOf(doc, doc.nodes[id]?.object ?? "")?.base.kind !== "import") {
          let made = plain.get(wireColor);
          if (!made) plain.set(wireColor, (made = new THREE.MeshStandardMaterial({ color: wireColor, roughness: 0.65, side: THREE.DoubleSide })));
          mesh.material = made;
        }
        const g = mesh.geometry;
        if (![mesh.material].flat().some((m) => m.userData.needsTangents) || g.attributes.tangent || !g.attributes.uv || !g.attributes.normal) continue;
        if (!g.index) g.setIndex([...Array(g.attributes.position!.count).keys()]);
        g.computeTangents();
      }
  }
  /** An object as its render flags have it: a flag kept out of the picture that shades part of it is no slab in the way here. */
  function flagged(doc: SceneDocument, copy: AssetCopy): void {
    const as = (id: Id, o: THREE.Object3D) => {
      const { renderable, visibleToCamera, castShadows, receiveShadows } = renderedAs(doc, id);
      o.traverse((m) => {
        if (!(m instanceof THREE.Mesh)) return;
        m.layers.set(renderable && visibleToCamera ? 0 : UNSEEN);
        m.castShadow = lighting.casts && renderable && castShadows;
        m.receiveShadow = lighting.casts && receiveShadows;
      });
    };
    for (const { id } of copy.asset.nodes) for (const { mesh } of copy.meshesOf(id)) as(id, mesh);
    for (const [o, id] of hungOn) as(id, o);
  }
  const recook = () => {
    if (!current?.copy.needsCook) return;
    current.copy.cook();
    dress(current.doc, current.copy);
    flagged(current.doc, current.copy);
    asked = true;
  };

  /**
   * A scene's first frame, without waiting for its materials: a graph of many maps takes the graphics card seconds to make ready. Each object is
   * plain in its own colour until all are, whose one shader comes at once.
   */
  async function firstDrawn(copy: AssetCopy): Promise<void> {
    const compile = () => renderer.compileAsync(world, (view.update(view.aspect), view.camera));
    const wears = new Map<THREE.Mesh, { own: THREE.Mesh["material"]; plain: THREE.Material }>();
    copy.object.traverse((o) => {
      if (!(o instanceof THREE.Mesh) || !o.layers.isEnabled(0)) return;
      const first = [o.material].flat()[0] as THREE.MeshStandardMaterial | undefined;
      const colour = first?.color ?? new THREE.Color(0x999999);
      // What is seen through is left to its own: plain, it would hide what is behind it.
      const plain = new THREE.MeshStandardMaterial({ color: colour, roughness: 0.65, side: THREE.DoubleSide, visible: !first?.transparent });
      wears.set(o, { own: o.material, plain });
    });
    const wear = (which: "own" | "plain") => {
      // One made again meanwhile (a control tried) has its own already.
      for (const [mesh, w] of wears) if (mesh.material === w.own || mesh.material === w.plain) mesh.material = w[which];
    };
    wear("plain");
    await compile();
    // three collects what it compiles as it is called.
    wear("own");
    const ready = compile();
    wear("plain");
    void ready
      .catch(() => {})
      .then(() => {
        wear("own");
        for (const { plain } of wears.values()) plain.dispose();
        asked = true;
      });
  }

  async function show(doc: SceneDocument): Promise<string[]> {
    const missing = await files.bring(doc.packs ?? []);
    const asset = await loadAsset(doc, {
      // A material by its own id: the runtime marks each reading of a scene apart, and here it is one scene that changes, whose shaders are kept.
      material: (_, id) => (id.replace(/@asset[\d.]+$/, "") ? materialFor(doc, id.replace(/@asset[\d.]+$/, "")) : null),
      host: { importedBase: (source, index) => (stacked(doc, source, index) ? (files.objects.get(`${source}#${index}`)?.base?.base ?? null) : null) },
    });
    if (disposed) return (asset.dispose(), []);
    const copy = asset.make();
    const before = current;
    // What was tried stays as it was left, where the scene still has it.
    if (before) for (const { key, type } of asset.interface.inputs) if (type !== "trigger") {
      const had = before.asset.interface.inputs.find((i) => i.key === key && i.type === type);
      const value = before.copy.inputs[key];
      if (had && value !== undefined && JSON.stringify(value) !== JSON.stringify(had.default)) copy.inputs[key] = value;
    }
    if (copy.needsCook) copy.cook();
    dress(doc, copy);
    hungOn.clear();
    hangFiles(doc, copy);
    flagged(doc, copy);
    current = { doc, asset, copy, panel: null };
    hold = null;
    before?.copy.dispose();
    before?.asset.dispose();
    before?.panel?.root.remove();
    world.add(copy.object);
    copy.object.updateMatrixWorld(true);
    const [all, box] = [new THREE.Box3(), new THREE.Box3()];
    copy.object.traverseVisible((o) => {
      if (!(o instanceof THREE.Mesh) || !o.geometry.getAttribute("position")?.count) return;
      const own = new THREE.Box3().setFromObject(o);
      all.union(own);
      if (o.layers.isEnabled(0)) box.union(own);
    });
    const round = (b: THREE.Box3) => (b.isEmpty() ? new THREE.Sphere(new THREE.Vector3(), 1) : b.getBoundingSphere(new THREE.Sphere()));
    view.bounds.copy(round(box));
    await lighting.light(doc, copy, round(all), files, () => (asked = true));
    if (disposed) return [];
    flagged(doc, copy);

    const panel = controlsFor(copy, () => (asked = true), recook);
    current.panel = panel;
    if (panel) {
      const open = before?.panel?.root as HTMLDetailsElement | undefined;
      if (open) (panel.root as HTMLDetailsElement).open = open.open;
      controls.append(panel.root);
    }
    const cameras = (shown.cameras = camerasOf(doc, copy));
    if (!before) {
      view.aspect = canvas.clientWidth / Math.max(canvas.clientHeight, 1);
      frame();
      through = cameras[0]?.id ?? null;
    } else if (through && !cameras.some((c) => c.id === through)) leaveCamera();
    if (through) lookThrough(through);
    if (!before) await firstDrawn(copy);
    begun = true;
    asked = true;
    shown.onChange();
    const placed = Object.values(doc.objects).filter((o) => o.base.kind === "scene").length;
    // What a plugin of the studio draws is drawn by the plugin, which is no part of this page.
    const plugins = asset.nodes.some((n) => {
      const base = n.object && asset.shown.has(n.id) ? baseObjectOf(doc, n.object)?.base : undefined;
      return base?.kind === "helper" && !isHelperType(base.type);
    });
    return [...(plugins ? ["some objects are drawn by a plugin of the studio's"] : []), ...(missing ? ["some of its files aren't there"] : []), ...(placed ? [`${placed === 1 ? "a scene it places is" : `${placed} scenes it places are`} kept elsewhere`] : [])];
  }

  // ── By hand ──

  const ray = new THREE.Raycaster();
  const under = (e: PointerEvent) => {
    const r = canvas.getBoundingClientRect();
    ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, 1 - ((e.clientY - r.top) / r.height) * 2), view.camera as THREE.PerspectiveCamera);
    return ray;
  };
  const hitBy = (e: PointerEvent) => (current ? under(e).intersectObject(current.copy.object, true).find((h) => h.object instanceof THREE.Mesh && seen(h.object)) : undefined);
  const clicks = () => !!current?.asset.interface.inputs.some((i) => i.click?.length);
  const joints = () => !!current && Object.values(current.doc.nodes).some((n) => n.joint);
  const plane = new THREE.Plane();
  const wanted = new THREE.Vector3();
  const stop = navigate(canvas, view, {
    moved() {
      leaveCamera();
      asked = true;
    },
    clicked(e) {
      const hit = clicks() && hitBy(e);
      if (hit && current!.copy.click(hit.object)) asked = true;
    },
    over(e) {
      const hit = clicks() ? hitBy(e) : undefined;
      canvas.style.cursor = hit && current!.copy.clickable(hit.object) ? "pointer" : "";
    },
    // A part that the scene's published joints carry is drawn by hand: the point pressed follows the pointer, in the plane that faces the view.
    taken(e) {
      const hit = joints() ? hitBy(e) : undefined;
      hold = (hit && current!.copy.nodeOf(hit.object) && current!.copy.grab(hit.object, hit.point, { published: true })) || null;
      if (!hit || !hold) return null;
      plane.setFromNormalAndCoplanarPoint(view.camera.getWorldDirection(new THREE.Vector3()), wanted.copy(hit.point));
      return {
        to: (now) => void under(now).ray.intersectPlane(plane, wanted),
        end: () => (hold = null),
      };
    },
  });

  const sized = new ResizeObserver(() => {
    renderer.setSize(canvas.parentElement!.clientWidth, canvas.parentElement!.clientHeight, false);
    asked = true;
  });
  sized.observe(host);

  const clock = new THREE.Timer();
  let played = false;
  renderer.setAnimationLoop((time) => {
    clock.update(time);
    // A page back from the background goes on from where it was.
    const dt = Math.min(clock.getDelta(), 0.1);
    if (!current || !begun) return;
    const { copy, panel } = current;
    const plays = !!hold || copy.moving() || copy.playing() || copy.carrying;
    if (!asked && !plays && !played) return;
    // Each frame turns what is held no more than 12°, so it swings where it can't slide.
    hold?.to(wanted, { most: 12 });
    copy.update(plays || asked ? dt : 0);
    if (plays || played || asked) panel?.refresh();
    for (const [o, id] of hungOn) o.visible = copy.shows(id);
    // One frame more after the last: what it came to rest at.
    played = plays;
    asked = false;
    if (through) lookThrough(through);
    lighting.keep(copy);
    view.update(canvas.clientWidth / Math.max(canvas.clientHeight, 1));
    renderer.render(world, view.camera);
  });

  const shown: Shown & { cameras: ShownCamera[] } = {
    show,
    cameras: [],
    get through() {
      return through;
    },
    look(camera) {
      if (camera) through = camera;
      else {
        through = null;
        frame();
      }
      asked = true;
      shown.onChange();
    },
    onChange: () => {},
    dispose() {
      disposed = true;
      stop();
      sized.disconnect();
      renderer.setAnimationLoop(null);
      current?.panel?.root.remove();
      current?.copy.dispose();
      current?.asset.dispose();
      current = null;
      renderer.dispose();
      canvas.remove();
    },
  };
  return shown;
}

function cameraOf(doc: SceneDocument, node: SceneNode): Record<string, unknown> | null {
  const base = node.object ? baseObjectOf(doc, node.object)?.base : undefined;
  return base?.kind === "camera" ? base.params : null;
}
function seen(object: THREE.Object3D): boolean {
  for (let o: THREE.Object3D | null = object; o; o = o.parent) if (!o.visible) return false;
  return true;
}
/** Whether an object read from a file has modifiers of its own over it: its drawing is as they left it when it went up, and they may have changed. */
function stacked(doc: SceneDocument, source: string, index: number): boolean {
  return Object.values(doc.objects).some((o) => {
    const base = baseObjectOf(doc, o.id)?.base;
    return base?.kind === "import" && base.source === source && base.index === index && o.modifiers.length > 0;
  });
}

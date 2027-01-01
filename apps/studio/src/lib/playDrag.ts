// A part drawn by hand while Play Controls is open: the joints its scene publishes bring it along, each within its limits, so
// the point it was taken by stays under the pointer (scene's ik.ts finds the pose). It moves what is played, as the panel's
// sliders do, to be kept or put back there. The scene itself is posed with an IK handle (ikHandles.ts).
//
// A press let go where it was is a click: what the scene says a click there does is done, as it will be in a game.
import { type Id, type IkAnswer, ikChain, jointInput, pickTarget, solveIk, underRay, type Vec3 } from "@3js-studio/scene";
import type { PointerTool, ToolHit } from "@3js-studio/viewport";
import * as THREE from "three";
import { computed, ref } from "vue";

import { handleUnder } from "./ikHandles.ts";
import { grabPlayed, playClick, playClickOf, playedDoc, playInputs, playView } from "./playControls.ts";
import { model, modeExits, nodeIdOf, objectOf, playPress, posing, selection, viewports } from "./studio.ts";

/** What the drag under way, or the last one, came to: the inputs at an end. */
export const dragSays = ref("");
/** Whether what is played has a part to draw: an input that turns something, or slides it by its joint. */
export const drawable = computed(() => {
  const doc = playView.value && playedDoc();
  if (!doc) return false;
  if (playView.value!.inputs.some(({ input }) => input.type === "number" && input.drives?.some((d) => "path" in d && d.path.endsWith("/transform/rotation")))) return true;
  return Object.values(doc.nodes).some((n) => n.joint?.kind === "slide" && jointInput(doc, n.id));
});

/** How far the pointer goes, in pixels, before a press on what takes a click is a drag. */
const STILL = 4;
/** The most a part turns in one frame, in degrees: where the nearest pose is suddenly another, the arm swings to it. */
const MOST = 12;

interface Hold {
  /** `ray`: the pointer's, through the target: what only slides keeps under it. */
  solve(target: THREE.Vector3, ray: THREE.Ray): Pick<IkAnswer, "values" | "atLimit" | "settled">;
  from: Record<string, number>;
}
interface Pull extends Hold {
  plane: THREE.Plane;
  target: { at: THREE.Vector3; ray: THREE.Ray } | null;
  let: boolean;
  frame: number;
}
let pull: Pull | null = null;
/** The press on what only takes a click, until it is let go or Escape has ended it. */
let press: object | null = null;

/** Runs with the views' objects as they are drawn, what is played over the scene among them. */
function asDrawn<T>(run: () => T): T {
  posing.begin?.();
  try {
    return run();
  } finally {
    posing.end?.();
  }
}

/** Holds a part of the open scene, whose played pose is drawn over it. */
function holdPart(node: Id, point: THREE.Vector3): Hold | null {
  // What is played stands in the views, not in the document: the links are read from what is drawn.
  const chainNow = () => {
    const chain = ikChain(model.doc, node, { values: Object.fromEntries(playView.value!.inputs.map((i) => [i.input.key, i.value])), inputsOnly: true });
    asDrawn(() =>
      chain.links.forEach((link, k) => {
        const o = objectOf(chain.nodes[k]!)!;
        Object.assign(link, { scale: o.scale.toArray(), ...(!link.slides && { position: o.position.toArray() }), ...((link.joint === undefined || link.slides) && { rotation: o.quaternion.toArray() }) });
      }),
    );
    return chain;
  };
  const { joints, pose: from } = chainNow();
  if (!joints.some((j) => j.to > j.from)) return null;
  const o = objectOf(node)!;
  o.updateWorldMatrix(true, false);
  const end = o.worldToLocal(point.clone()).toArray() as Vec3;
  return {
    from,
    solve(target, ray) {
      const chain = chainNow();
      const along = underRay(chain, chain.pose, { origin: ray.origin.toArray(), direction: ray.direction.toArray() }, end);
      return solveIk(chain, { target: along ?? (target.toArray() as Vec3), end, pose: chain.pose, rest: from, most: MOST });
    },
  };
}
/** Holds a part of a placed scene's live copy. */
function holdPlaced(object: THREE.Object3D, point: THREE.Vector3): Hold | null {
  const grab = grabPlayed(object, point);
  return grab && { from: grab.from, solve: (target, ray) => asDrawn(() => grab.solve(grab.along(ray) ?? target, { most: MOST })) };
}

/** The icon of a light, a camera or a helper, which a game doesn't draw: what is behind it is what is pointed at. An object shown as its box is still that object. */
const isIcon = (o: THREE.Object3D): boolean => o.userData.helper === true && !o.userData.asBox;
/** The part of what is played that an event is over in a view, as it is drawn; undefined for none. Within `asDrawn`. */
function playedAt(event: PointerEvent | MouseEvent, view?: number | null) {
  const surface = viewports.value?.surfaceAt(event, view, isIcon);
  const node = surface && nodeIdOf(surface.object);
  const of = playView.value!.node;
  return surface && node && model.doc.nodes[node] && (of === null || node === of) ? { surface, node } : undefined;
}

let over: PointerEvent | null = null;
/** The pointer is a hand, named for what the click does, by this file. */
let hand = false;
/** Shows what can be clicked, looked for once a frame however often the pointer moves. */
function hover(event: PointerEvent): void {
  if (!hand && !playView.value?.clicks) return;
  if (!over) requestAnimationFrame(pointed);
  over = event;
}
function pointed(): void {
  const event = over;
  over = null;
  const v = viewports.value;
  // A handle's mark lies over the parts, and says its own name; a button down is a drag's.
  if (!event || !v || event.buttons || v.pointerTool || v.mode) return;
  const canvas = v.renderer.domElement;
  const view = playView.value;
  const click = view?.ready && view.clicks && !handleUnder.value && event.target === canvas ? asDrawn(() => ((at) => at && playClickOf(at.node, at.surface.object))(playedAt(event))) : null;
  if (click || (hand && !handleUnder.value)) {
    canvas.style.cursor = click ? "pointer" : "";
    canvas.title = click ? click.label : "";
  }
  hand = !!click;
}

/** What a press takes hold of, of what is played; null for a press that is the views' own. */
function take(hit: ToolHit): PointerTool | null {
  const view = playView.value;
  if (!view?.ready || !(drawable.value || view.clicks)) return null;
  return asDrawn(() => {
    const under = playedAt(hit.event, hit.view);
    if (!under) return null;
    const { node, surface } = under;
    const click = view.clicks ? playClickOf(node, surface.object) : null;
    const hold = !drawable.value ? null : view.node === null ? holdPart(node, surface.point) : holdPlaced(surface.object, surface.point);
    end(true);
    const from = hit.event;
    const still = (at: MouseEvent) => Math.hypot(at.clientX - from.clientX, at.clientY - from.clientY) < STILL;
    if (!hold) {
      if (!click) return null;
      const mine = (press = {});
      return { cursor: "pointer", view: hit.view, move: (to) => void (press === mine && !still(to.event) && (press = null)), up: () => void (press === mine && playClick(click)) };
    }
    // In the plane that faces the viewer, at the depth of the point held.
    const camera = viewports.value!.views[hit.view]!.camera;
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(camera.getWorldDirection(new THREE.Vector3()), surface.point);
    const p: Pull = (pull = { ...hold, plane, target: null, let: false, frame: 0 });
    dragSays.value = "";
    let moved = !click;
    const pick = () => selection.set([pickTarget(model.doc, node)]);
    if (moved) pick();
    return {
      cursor: click ? "pointer" : "grabbing",
      view: hit.view,
      move(to) {
        if (!moved) {
          if (still(to.event)) return;
          moved = true;
          this.cursor = "grabbing";
          pick();
        }
        const target = pull === p && !p.let && to.ray.intersectPlane(p.plane, new THREE.Vector3());
        if (!target) return;
        p.target = { at: target, ray: to.ray.clone() };
        p.frame ||= requestAnimationFrame(step);
      },
      up() {
        p.let = true;
        // Escape has ended one that is no longer the pull.
        if (!moved && pull === p) playClick(click!);
        // One pressed and let go without moving has nothing to follow.
        if (pull === p && !p.frame) end(true);
      },
    };
  });
}
function step(): void {
  const p = pull;
  if (!p?.target || !playView.value) return void (pull = null);
  p.frame = 0;
  const out = p.solve(p.target.at, p.target.ray);
  playInputs(out.values);
  dragSays.value = out.atLimit.length ? `At a limit: ${out.atLimit.join(", ")}` : "";
  // Still on its way: it goes on without the pointer moving, and after the button is up.
  if (!out.settled) p.frame = requestAnimationFrame(step);
  else if (p.let) end(true);
}
/** The end of a drag: the pose played on, or put back as it was taken. */
function end(keep: boolean): void {
  const p = pull;
  if (!p) return;
  pull = null;
  if (p.frame) cancelAnimationFrame(p.frame);
  if (!keep) playInputs(p.from);
}

/** Presses while the panel is open, and Escape in a drag; the panel calls it, once every module has loaded. */
export function registerPlayDrag(): void {
  playPress.take = take;
  playPress.over = hover;
  modeExits.add(() => {
    press = null;
    end(false);
  });
}

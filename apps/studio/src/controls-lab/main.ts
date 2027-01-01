// A small game-like page: a scene driven through what it publishes, as a game has it. Without one it shows the lamp box
// (game.ts is the game's whole side of it): click the lid or the switch, use the keys, move the sliders; the last buttons
// reach past the scene's controls.
//   /controls.html                      the box
//   ?scene=<address>                    that scene alone, its panel folded to its name
//   &also=<address>,<address>           other scenes beside it, each with its own panel, all of it made from what they publish
//   ?copies=50&by=scene|hand|none       times a frame with that many boxes moving: through the scene's controls, or by the game's own code
import { materialFor } from "@3js-studio/materials";
import { type AssetCopy, type Grab, loadAsset } from "@3js-studio/runtime";
import { webgpuRenderer } from "@3js-studio/viewport";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { PMREMGenerator } from "three/webgpu";

import BOX from "../../../../packages/runtime/example/lamp-box/v1.scene.json?url";
import { timeCopies } from "./copies.ts";
import { lampBox } from "./game.ts";
import { panelFor } from "./panel.ts";

const q = new URLSearchParams(location.search);
const canvas = document.getElementById("view") as HTMLCanvasElement;
const log = document.getElementById("log")!;
const lines: string[] = [];
const said = (line: string) => {
  lines.push(line);
  log.textContent = lines.slice(-6).join("\n");
};

const renderer = webgpuRenderer({ canvas, antialias: true });
await renderer.init();
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.toneMapping = THREE.AgXToneMapping;
renderer.toneMappingExposure = 1.25;
renderer.shadowMap.enabled = true;
const world = new THREE.Scene();
world.background = new THREE.Color("#15161a");
world.environment = new PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.04).texture;
world.environmentIntensity = 0.22;
const key = new THREE.DirectionalLight("#ffe9d0", 1.6);
key.position.set(-1.2, 1.8, 1.4);
key.castShadow = true;
key.shadow.mapSize.set(2048, 2048);
Object.assign(key.shadow.camera, { left: -1, right: 1, top: 1, bottom: -1, near: 0.1, far: 5 });
key.shadow.normalBias = 0.002;
const table = new THREE.Mesh(new THREE.CircleGeometry(12, 96).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: "#3b3029", roughness: 0.62 }));
table.receiveShadow = true;
world.add(key, table);
const camera = new THREE.PerspectiveCamera(32, 1, 0.01, 30);
const orbit = new OrbitControls(camera, canvas);
orbit.enableDamping = true;

const panels = document.getElementById("panels")!;
/** The part of the page the panels leave: beside one panel, above a row of them. */
const free = () => {
  const taken = panels.getBoundingClientRect();
  // One folded to its name leaves it all.
  if (!panels.querySelector(".panel:not(.folded)")) return { width: innerWidth, height: innerHeight };
  return panels.childElementCount === 1 ? { width: taken.left, height: innerHeight } : { width: innerWidth, height: taken.top };
};
const resize = () => {
  const { width, height } = free();
  camera.aspect = width / height;
  // Centred on the free part, and drawn on under the panels.
  camera.setViewOffset(width, height, 0, 0, innerWidth, innerHeight);
  renderer.setSize(innerWidth, innerHeight);
};
addEventListener("resize", resize);
resize();

const shadows = (o: THREE.Object3D) =>
  o.traverse((x) => {
    x.castShadow = true;
    x.receiveShadow = true;
    // The lamp inside: its shadow keeps its light in the box until the lid opens.
    if (x instanceof THREE.PointLight) Object.assign(x.shadow, { normalBias: 0.001, bias: -0.0005 });
    if (x instanceof THREE.PointLight) Object.assign(x.shadow.camera, { near: 0.021, far: 3 });
    // The bulb's own glass doesn't shade its light.
    if (x.name === "bulb") x.castShadow = false;
  });

/** Looks at a box from the front, a little above, as near as all of it stays in view. */
function frame(box: THREE.Box3) {
  resize();
  const from = new THREE.Vector3(0.32, 0.5, 1).normalize();
  box.getCenter(orbit.target);
  camera.position.copy(orbit.target).add(from);
  camera.lookAt(orbit.target);
  camera.updateMatrixWorld();
  const tall = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * 0.92;
  let far = 0;
  for (let k = 0; k < 8; k++) {
    const p = new THREE.Vector3(k & 1 ? box.max.x : box.min.x, k & 2 ? box.max.y : box.min.y, k & 4 ? box.max.z : box.min.z).applyMatrix4(camera.matrixWorldInverse);
    far = Math.max(far, 1 + p.z + Math.max(Math.abs(p.y) / tall, Math.abs(p.x) / tall / camera.aspect));
  }
  camera.position.copy(orbit.target).addScaledVector(from, far);
  orbit.update();
}

/** The key light and its shadow over a box, however large. */
function light(box: THREE.Box3) {
  const { center, radius } = box.getBoundingSphere(new THREE.Sphere());
  const size = Math.max(radius, 1);
  key.position.copy(center).add(new THREE.Vector3(-1.2, 1.8, 1.4).multiplyScalar(size));
  key.target.position.copy(center);
  Object.assign(key.shadow.camera, { left: -size, right: size, top: size, bottom: -size, near: 0.1, far: 5 * size });
  world.add(key.target);
  camera.far = Math.max(30, 20 * size);
}

/** The space a copy takes in every state it publishes: a lid needs its room when it opens. */
function reach(copy: AssetCopy): THREE.Box3 {
  const box = new THREE.Box3().setFromObject(copy.object);
  for (const { key, states, start } of copy.asset.interface.parts ?? []) {
    for (const { name } of states) {
      copy.state[key] = name;
      copy.update(0);
      box.expandByObject(copy.object);
    }
    copy.state[key] = start;
    copy.update(0);
  }
  return box;
}

if (q.has("copies")) await timeCopies({ renderer, world, camera, frame, address: BOX, count: Number(q.get("copies")), by: q.get("by") ?? "scene", said });
else await play();

async function play() {
  const all = new THREE.Box3();
  const copies: { copy: AssetCopy; panel: ReturnType<typeof panelFor> }[] = [];
  const keys: Record<string, () => void> = {};
  const add = (copy: AssetCopy, title: string, by: Record<string, string>, extra: Node[] = [], folded = false) => {
    const panel = panelFor(copy, title, by, extra, { folded, onFold: resize });
    panels.append(panel.root);
    copies.push({ copy, panel });
    for (const [k, event] of Object.entries(by)) keys[k] = () => panel.send(event);
    copy.on("state", (e) => said(`${title}  ${e.on ? `${e.on} → ` : ""}${e.part}: ${e.from} → ${e.to}`));
    copy.on("arrived", (e) => said(`${title}  ${e.part} is ${e.state}`));
    for (const problem of copy.asset.problems) console.warn(`${title}: ${problem}`);
    shadows(copy.object);
  };

  const alone = q.get("scene");
  let edge = 0;
  // What the game does between a copy's step and the draw.
  let after = (_dt: number) => {};
  if (!alone) {
    const box = await lampBox(world, BOX);
    all.union(reach(box));
    edge = 0.12 + 0.14;
    after = pastControls(box);
  }

  // Any other scene, known only by what it publishes.
  const spare = ["q", "w", "e", "r", "t", "y"];
  for (const address of [alone, ...(q.get("also") ?? "").split(",")]) {
    if (!address) continue;
    const asset = await loadAsset(address, { material: materialFor }).catch((error: unknown) => {
      said(`${address} can't be read: ${error instanceof Error ? error.message : String(error)}`);
      throw error;
    });
    const copy = asset.make();
    const size = reach(copy);
    copy.object.position.set(edge - size.min.x, -size.min.y, 0);
    edge += size.max.x - size.min.x + 0.14;
    all.union(size.translate(copy.object.position));
    world.add(copy.object);
    // A version by its folder's name (window/v3.scene.json), any other file by its own.
    const file = address.split("/").at(-1)!.replace(/\.scene\.json$/, "") || "scene";
    const name = /^v\d+$/.test(file) ? (address.split("/").at(-2) ?? file) : file;
    add(copy, name[0]!.toUpperCase() + name.slice(1), Object.fromEntries(asset.interface.inputs.filter((i) => i.type === "trigger").flatMap((i) => (spare.length ? [[spare.shift()!, i.key]] : []))), [], address === alone);
  }
  light(all);
  frame(all);

  /**
   * Past the scene's controls: the objects are the game's as any other's. The lid taken over floats by the game's own
   * code, whatever the scene's events say, until it is given back.
   */
  function pastControls(box: AssetCopy): (dt: number) => void {
    const lid = box.part("lid");
    let floats = 0;
    const take = Object.assign(document.createElement("button"), { type: "button", textContent: "Take the lid" });
    take.onclick = () => {
      const taken = take.getAttribute("aria-pressed") !== "true";
      take.setAttribute("aria-pressed", String(taken));
      if (taken) box.takeOver("lid");
      else {
        lid.position.copy(rest);
        box.giveBack("lid");
      }
      floats = taken ? 1e-6 : 0;
      said(taken ? "game  takes the lid" : "game  gives the lid back");
    };
    const rest = lid.position.clone();
    const paint = Object.assign(document.createElement("button"), { type: "button", textContent: "Paint the plate" });
    paint.onclick = () => {
      const plate = box.part("lid-plate").children[0] as THREE.Mesh;
      plate.material = new THREE.MeshStandardMaterial({ color: "#2f7f8c", roughness: 0.3, side: THREE.DoubleSide });
      said("game  paints the plate");
    };
    const past = document.createElement("div");
    past.className = "row";
    past.append(take, paint);
    add(box, "Box", { " ": "press", l: "flip" }, [past]);
    return (dt) => {
      if (!floats) return;
      floats += dt;
      const up = 1 - Math.exp(-3 * floats);
      lid.position.set(rest.x, rest.y + 0.1 * up + 0.006 * Math.sin(2 * floats) * up, rest.z);
      lid.rotation.set(0.25 * Math.sin(1.3 * floats) * up, 0.35 * Math.sin(0.7 * floats) * up, 0);
    };
  }

  const ray = new THREE.Raycaster();
  const aim = (e: PointerEvent | MouseEvent) => {
    // As the picture is drawn: the camera's view is offset to leave the panels free.
    ray.setFromCamera(new THREE.Vector2((e.clientX / innerWidth) * 2 - 1, 1 - (e.clientY / innerHeight) * 2), camera);
    return ray;
  };
  const under = (e: MouseEvent) => aim(e).intersectObject(world, true).find((h) => (h.object as THREE.Mesh).isMesh && h.object.visible);
  let pressed: [number, number] = [0, 0];
  canvas.addEventListener("pointerdown", (e) => void (pressed = [e.clientX, e.clientY]), { capture: true });
  // What a click does is the scene's to say: the game only tells each copy what was clicked. The ray is its own here, so that a copy in front hides
  // one behind it.
  canvas.addEventListener("click", (e) => {
    // A drag ends in a click too, and isn't one.
    const hit = Math.hypot(e.clientX - pressed[0], e.clientY - pressed[1]) < 4 && under(e);
    if (hit) for (const { copy } of copies) copy.click(hit.object);
  });
  canvas.addEventListener("pointermove", (e) => {
    const hit = e.buttons ? undefined : under(e);
    canvas.style.cursor = hit && copies.some(({ copy }) => copy.clickable(hit.object)) ? "pointer" : "";
  });
  // A part that published joints carry is dragged by hand: taken by the point pressed, which follows the pointer in the
  // plane that faces the camera. Each frame turns it no more than 12°, so it swings where it can't slide.
  let hold: Grab | null = null;
  const plane = new THREE.Plane(), wanted = new THREE.Vector3();
  canvas.addEventListener("pointerdown", (e) => {
    const hit = e.button === 0 && under(e);
    hold = (hit && copies.map(({ copy }) => copy.nodeOf(hit.object) && copy.grab(hit.object, hit.point)).find(Boolean)) || null;
    if (!hit || !hold) return;
    e.stopImmediatePropagation();
    canvas.setPointerCapture(e.pointerId);
    plane.setFromNormalAndCoplanarPoint(camera.getWorldDirection(new THREE.Vector3()), wanted.copy(hit.point));
  }, { capture: true });
  canvas.addEventListener("pointermove", (e) => void (hold && aim(e).ray.intersectPlane(plane, wanted)));
  for (const end of ["pointerup", "pointercancel"]) canvas.addEventListener(end, () => void (hold = null));
  // Clicked with the mouse, a button or a slider gives the keys back to the game.
  panels.addEventListener("click", (e) => void (e.detail && (e.target as HTMLElement).closest<HTMLElement>("button, [type=range], [type=checkbox]")?.blur()));
  addEventListener("keydown", (e) => {
    if (e.repeat || !keys[e.key.toLowerCase()] || e.target instanceof HTMLSelectElement) return;
    // Space is the focused button's own, reached by Tab.
    if (e.key === " " && (e.target instanceof HTMLButtonElement || e.target instanceof HTMLInputElement)) return;
    e.preventDefault();
    keys[e.key.toLowerCase()]!();
  });

  // Shaders first, or the page stands still for seconds after it looks ready.
  said("compiling shaders");
  await renderer.compileAsync(world, camera);
  const clock = new THREE.Timer();
  renderer.setAnimationLoop((time) => {
    clock.update(time);
    const dt = Math.min(clock.getDelta(), 0.1);
    hold?.to(wanted, { most: 12 });
    for (const { copy, panel } of copies) {
      copy.update(dt);
      panel.refresh();
    }
    after(dt);
    orbit.update();
    renderer.render(world, camera);
  });
  // Two frames drawn: the first waits for whatever was still compiling, shadows included.
  await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  lines.length = 0;
  said("ready");
  Object.assign(window, { lab: { copies: copies.map((c) => c.copy), send: (k: string) => keys[k]?.(), orbit, camera, ready: true } });
}

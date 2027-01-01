// A frame's cost with many boxes moving, each lid, latch, lamp and switch: through the scene's controls, and by the
// code a game would write without them, which is here for that comparison.
import { materialFor } from "@3js-studio/materials";
import { type AssetCopy, loadAsset } from "@3js-studio/runtime";
import * as THREE from "three";
import type { WebGPURenderer } from "three/webgpu";

export interface CopiesTest {
  renderer: WebGPURenderer;
  world: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  frame(box: THREE.Box3): void;
  address: string;
  count: number;
  by: string;
  said(line: string): void;
}

const X = new THREE.Vector3(1, 0, 0);
const turn = (o: THREE.Object3D, degrees: number) => void o.quaternion.setFromAxisAngle(X, THREE.MathUtils.degToRad(degrees));

/** A box's lid and lamp moved by hand: the two flags and two amounts, what each piece does along them, and the hinge's own numbers. */
class ByHand {
  open = false;
  lit = false;
  #opened = 0;
  #lamp = 0;
  readonly #lid;
  readonly #latch;
  readonly #switch;
  readonly #bulb;
  readonly #jewel;
  constructor(copy: AssetCopy) {
    const own = (name: string) => (copy.part(name).children.find((o) => (o as THREE.Mesh).isMesh) as THREE.Mesh).material as THREE.MeshPhysicalMaterial;
    this.#lid = copy.part("lid");
    this.#latch = copy.part("latch");
    this.#switch = copy.part("switch");
    this.#bulb = own("bulb");
    this.#jewel = own("jewel");
  }
  get done() {
    return this.#opened === Number(this.open) && this.#lamp === Number(this.lit);
  }
  update(dt: number) {
    const to = (now: number, on: boolean, seconds: number) => THREE.MathUtils.clamp(now + ((on ? 1 : -1) * dt) / seconds, 0, 1);
    this.#opened = to(this.#opened, this.open, this.open ? 1.3 : 1);
    this.#lamp = to(this.#lamp, this.lit, this.lit ? 0.25 : 0.4);
    const smooth = THREE.MathUtils.smoothstep;
    const frame = smooth(this.#opened, 0, 1) * 36;
    turn(this.#latch, -75 * smooth(frame, 0, 9));
    turn(this.#lid, -104 * smooth(frame, 7, 36));
    const lamp = smooth(this.#lamp, 0, 1);
    turn(this.#switch, 118 - 56 * lamp);
    this.#bulb.emissiveIntensity = 5 * lamp;
    this.#jewel.emissiveIntensity = 4 * lamp;
  }
}

const median = (list: number[]) => [...list].sort((a, b) => a - b)[list.length >> 1]!;

export async function timeCopies({ renderer, world, camera, frame, address, count, by, said }: CopiesTest): Promise<void> {
  // No lamp lights: fifty of them are the renderer's cost, the same either way.
  const asset = await loadAsset(address, { material: materialFor, lights: false });
  const copies = Array.from({ length: count }, (_, k) => {
    const copy = asset.make();
    const across = Math.ceil(Math.sqrt(count));
    copy.object.position.set((k % across) * 0.34, 0, -Math.floor(k / across) * 0.36);
    world.add(copy.object);
    return copy;
  });
  const hands = copies.map((c) => new ByHand(c));
  frame(copies.reduce((all, c) => all.expandByObject(c.object), new THREE.Box3()));
  const [driven, frames, gaps]: number[][] = [[], [], []];
  let last = 0;
  let n = 0;
  const DT = 1 / 60;
  await new Promise<void>((done) => {
    renderer.setAnimationLoop((time) => {
      const t0 = performance.now();
      if (by === "scene")
        for (const copy of copies) {
          if (!copy.moving("lid")) copy.send("press");
          if (!copy.moving("light")) copy.send("flip");
          copy.update(DT);
        }
      else if (by === "hand")
        for (const hand of hands) {
          if (hand.done) {
            hand.open = !hand.open;
            hand.lit = !hand.lit;
          }
          hand.update(DT);
        }
      const t1 = performance.now();
      renderer.render(world, camera);
      const t2 = performance.now();
      if (++n > 120) {
        driven!.push(t1 - t0);
        frames!.push(t2 - t0);
        gaps!.push(time - last);
      }
      last = time;
      if (n === 1020) done();
    });
  });
  const mean = (list: number[]) => list.reduce((a, b) => a + b, 0) / list.length;
  const result = { copies: count, by, drivenMs: +mean(driven!).toFixed(4), frameCpuMs: +median(frames!).toFixed(3), betweenFramesMs: +median(gaps!).toFixed(2) };
  said(JSON.stringify(result));
  Object.assign(window, { times: result });
}

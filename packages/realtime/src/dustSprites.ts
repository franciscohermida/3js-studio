// Dust in the air of a scene, seen from a camera that moves: the Dust plugin's motes (plugins/dust, filling a box of air) moved by its
// own laws (its Walk: the room's drift, the eddies, the settling, each mote's wandering) and its flakes turned (its `turned`), on the GPU,
// drawn as sprites in the scene, so what stands in front hides them.
//
// The air is wide and loose (the plugin's drifts, clumps and empty air) and every mote in it is lit by the scene's lamps where it is: the
// lamp table, their lobes and what shadows them (shaders/filmLamps.ts lampsAtMote). The main lamp's light is the light volume the haze is
// drawn from too (litAir.ts), and the motes crowd where that haze is thick, so the dust and the haze show one place: its edges are the
// light's, and the air's own bounds lie in the dark (they thin to nothing too, in case).
//
// Only the near ones are drawn. The same dust twice as far has four times the motes on each patch of the screen, every one too small to see
// by itself: a real shaft shows haze there. So past `specks[0]` metres fewer are drawn, to keep their number on the screen even, and none from
// `specks[1]`; the light of those left out goes to the haze (fogPointGlow, by `scatter`).
//
// Each mote has its real size (the plugin's law: a long-tailed spread, many fine and a few large) and is drawn at the size it has in the
// frame, no larger. Nearly all are under a pixel: such a one is one pixel, whose light is what the mote covers of it, so the fine ones are at
// the edge of seeing and the few large ones are points. One near enough to cover a few pixels is a fleck: an uneven outline, longer than
// wide, foreshortened and rolling as it tumbles, one side of it lighter. No soft disc: the eye here has no lens blur, and the look record's
// glow is the only one. What makes dust read is its light: each flickers as it tumbles (its lit and its seen side, a flake's flash) and goes with
// the angle to the lamp: dust sends most of its light on ahead, so it glows looking toward the lamp and is dim with the lamp behind.
import * as THREE from "three";
import { type ComputeNode, SpriteNodeMaterial, type WebGPURenderer } from "three/webgpu";
import { abs, atan, cameraProjectionMatrix, cameraViewMatrix, cos, float, floor, Fn, fract, instancedArray, instanceIndex, max, min, mix, normalize, positionGeometry, pow, screenSize, select, sin, smoothstep, step, textureLoad, uniform, varying, vec2, vec3, vec4, wgslFn } from "three/tsl";
import { type DustMade, makeMotes, SUB } from "../../../plugins/dust/dust/motes.ts";
import { type DustSettings, FILM } from "../../../plugins/dust/dust/settings.ts";
import type { LitAir } from "./litAir.ts";
import { fl_haze, fl_specks, lampsAtMote } from "./shaders/filmLamps.ts";

/**
 * Where the dust is: a volume of air (metres, the lamps' space: Max's axes) by its centre, its axes (unit, the first along it) and its
 * size along each, filled by the plugin's box; and how it is drawn. The air thins to none toward the rim across it and toward its ends
 * (an ellipse across, `soft` of each half the fall), so no edge of the box it is filled in shows even where light reaches it.
 */
export interface DustSpriteOptions {
  centre: THREE.Vector3;
  axes?: [THREE.Vector3, THREE.Vector3, THREE.Vector3];
  size: THREE.Vector3;
  /**
   * The share of each half over which the air thins to none: across (from the axis out), along toward its start, along toward its end
   * (an end something closes, a wall or a door, needs none).
   */
  soft?: [number, number, number];
  /** The plugin's settings over its defaults (its box filled; motes a litre, sizes, drift…). */
  settings?: Partial<DustSettings>;
  /** A lit mote's radiance over the irradiance it catches, seen from the side (set by eye, about 30 times what dust gives back). */
  level: number;
  /** How much of its light a mote sends on ahead (Henyey and Greenstein's g). */
  forward: number;
  /** How much brighter a flake's flash is than its plain light. */
  glint: number;
  /** How unlike each other the motes' light is (a log-normal's width, its mean kept): many barely there, a few bright. */
  uneven: number;
  /** Every mote drawn within the first (m), none from the second: between, few enough that they are no denser on the screen. Their light is the haze's. */
  specks: [number, number];
}

/** A mote's middle width on the screen (pixels) from which it is drawn as a fleck of its own shape; under it, as one pixel. */
const FLECK = 1.4;
/**
 * The brightest a mote is drawn (linear, 1 the look record's white), its colour kept: a single pixel's, and a fleck's of a few, which would
 * otherwise be a flat white patch (the dust's level is lifted far over what dust gives back, so that the fine ones show at all).
 */
const MOST = [1.2, 0.4] as const;
/** The most walk steps a frame catches up (a jump of the clock, as at the start, goes on from where it is). */
const MOST_STEPS = 240;

/**
 * The plugin's walk, steps of `dt` seconds from `t0`: the room's drift and seven eddies (a row each in `air`), less the mote's settling
 * (along `up`, the world's up in the box's axes: the drift and the settling are the room's, whichever way the box is turned).
 */
const dustWalk = wgslFn(/* wgsl */ `
fn dustWalk(air: texture_2d<f32>, p: vec3<f32>, fall: f32, t0: f32, dt: f32, steps: i32, drift: vec3<f32>, up: vec3<f32>) -> vec3<f32> {
  var q = p;
  for (var s = 0; s < steps; s++) {
    let t = t0 + f32(s) * dt;
    var v = drift;
    for (var e = 0; e < 7; e++) {
      let k = textureLoad(air, vec2<i32>(0, e), 0);
      let a = textureLoad(air, vec2<i32>(1, e), 0);
      v += cos(dot(q, k.xyz) + k.w * t + a.w) * a.xyz;
    }
    v -= fall * up;
    q += v * dt;
  }
  return q;
}
`);

/** Each mote's own wandering at time t (three sines on each axis), less its value at 0 so it starts where it was made. */
const dustWander = wgslFn(/* wgsl */ `
fn dustWander(t: f32, f0: vec3<f32>, f1: vec3<f32>, f2: vec3<f32>, w0: vec3<f32>, w1: vec3<f32>, w2: vec3<f32>, rest: vec3<f32>, amp: f32) -> vec3<f32> {
  return amp * (sin(f0 * t + w0) / f0 + sin(f1 * t + w1) / f1 + sin(f2 * t + w2) / f2) - rest;
}
`);

/** A mote's own point on the lamp, fixed: two numbers from −1 to 1 hashed from its index. */
const dustOn = wgslFn(/* wgsl */ `
fn dustOn(i: u32) -> vec2<f32> {
  var h = i * 747796405u + 2891336453u;
  h = ((h >> ((h >> 28u) + 4u)) ^ h) * 277803737u;
  h = (h >> 22u) ^ h;
  var g = h * 1664525u + 1013904223u;
  g = ((g >> ((g >> 28u) + 4u)) ^ g) * 277803737u;
  g = (g >> 22u) ^ g;
  return vec2<f32>(f32(h & 65535u), f32(g & 65535u)) / 32767.5 - 1.0;
}
`);

export class DustSprites {
  readonly sprite: THREE.Sprite;
  readonly made: DustMade;
  readonly settings: DustSettings;
  /** The motes' own size and shade, all of a cubic metre's together (m²/m³): times a level and the light on them, the haze they make from afar. */
  readonly scatter: number;
  readonly #renderer: WebGPURenderer;
  readonly #compute: ComputeNode;
  readonly #dt: number;
  #step = 0;
  readonly #u = {
    t: uniform(0),
    t0: uniform(0),
    dt: uniform(0),
    steps: uniform(0, "int"),
    drift: uniform(new THREE.Vector3()),
    up: uniform(new THREE.Vector3(0, 0, 1)),
    amp: uniform(0),
    box: uniform(new THREE.Vector3(1, 1, 1)),
    centre: uniform(new THREE.Vector3()),
    ax: uniform(new THREE.Vector3(1, 0, 0)),
    ay: uniform(new THREE.Vector3(0, 1, 0)),
    az: uniform(new THREE.Vector3(0, 0, 1)),
    soft: uniform(new THREE.Vector3(0.6, 0.35, 0.35)),
    door: uniform(new THREE.Vector4(0, 0, 1, 0)),
    rows: uniform(0, "int"),
    occStart: uniform(0, "int"),
    occCount: uniform(0, "int"),
    eye: uniform(new THREE.Vector3()),
    toward: uniform(new THREE.Vector3(0, 0, 1)),
    level: uniform(1),
    gain: uniform(1),
  };
  /** A lit mote's radiance over the irradiance it catches (the options' `level`, changeable for checks). */
  get gain(): number {
    return this.#u.gain.value;
  }
  set gain(v: number) {
    this.#u.gain.value = v;
  }

  constructor(renderer: WebGPURenderer, lampTable: THREE.Texture, air: LitAir, o: DustSpriteOptions) {
    this.#renderer = renderer;
    const box: [number, number, number] = [o.size.x * 1000, o.size.y * 1000, o.size.z * 1000];
    this.settings = { ...FILM, near: 0, ...o.settings, fill: "box", box };
    const s = this.settings;
    this.made = makeMotes(s, null);
    const m = this.made.motes;
    const room = this.made.air;
    const n = m.n;
    this.#dt = s.pace / s.fps / (2 * SUB);

    // Per mote: where it is in the box (mm, the walk's state); its settling, turn, phase, albedo; its size (m) and whether a flake; its
    // face and the axis it turns about; its wandering's frequencies and phases (three a component); the wandering's value at 0.
    const amp = (s.wander / Math.sqrt(3)) * 1.4;
    const v4 = (f: (i: number) => [number, number, number, number]) => {
      const a = new Float32Array(n * 4);
      for (let i = 0; i < n; i++) a.set(f(i), i * 4);
      return a;
    };
    const P0 = v4((i) => [m.P0[i * 3]!, m.P0[i * 3 + 1]!, m.P0[i * 3 + 2]!, 0]);
    const misc = v4((i) => [m.fall[i]!, m.spin[i]!, m.ph[i * 4]!, m.alb[i]!]);
    // Its place in the order they give way to haze with distance (0 the last to go, 1 the first): the large ones last, as they are the last that a
    // lens resolves, not strictly. And its own share of light.
    const chance = (i: number, k: number) => (((Math.sin(i * 12.9898 + k * 78.233) * 43758.5453) % 1) + 1) % 1;
    const large = Array.from({ length: n }, (_, i) => i).sort((a, b) => m.size[b]! - m.size[a]!);
    const place = new Float32Array(n);
    large.forEach((i, r) => (place[i] = r / n));
    const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => place[a]! + 0.5 * chance(a, 1) - place[b]! - 0.5 * chance(b, 1));
    order.forEach((i, r) => (place[i] = (r + 0.5) / n));
    const own1 = Float32Array.from({ length: n }, (_, i) => Math.exp(o.uneven * Math.sqrt(-2 * Math.log(1 - 0.999 * chance(i, 2))) * Math.cos(6.2832 * chance(i, 3)) - (o.uneven * o.uneven) / 2));
    const kind = v4((i) => [(m.size[i] ?? s.size) / 1000, m.flake[i] ?? 0, place[i]!, own1[i]!]);
    // What a cubic metre of the air's motes gives back of the light on them, all told (their middle turn: DustSprites' own law below), for the haze.
    let area = 0;
    for (let i = 0; i < n; i++) area += (Math.PI / 4) * (m.size[i]! / 1000) ** 2 * m.alb[i]!;
    this.scatter = (area / (o.size.x * o.size.y * o.size.z)) * 0.5;
    air.specks.value.x = o.specks[0];
    air.specks.value.y = o.specks[1];
    const N = v4((i) => [m.N[i * 3]!, m.N[i * 3 + 1]!, m.N[i * 3 + 2]!, 0]);
    const axis = v4((i) => [m.axis[i * 3]!, m.axis[i * 3 + 1]!, m.axis[i * 3 + 2]!, 0]);
    // freq and wph are laid out k·3 + c: the k-th sine of component c.
    const fk = (k: number) => v4((i) => [m.freq[i * 9 + k * 3]!, m.freq[i * 9 + k * 3 + 1]!, m.freq[i * 9 + k * 3 + 2]!, 0]);
    const wk = (k: number) => v4((i) => [m.wph[i * 9 + k * 3]!, m.wph[i * 9 + k * 3 + 1]!, m.wph[i * 9 + k * 3 + 2]!, 0]);
    const rest = v4((i) => {
      const r = [0, 0, 0];
      for (let c = 0; c < 3; c++) for (let k = 0; k < 3; k++) r[c]! += (amp / m.freq[i * 9 + k * 3 + c]!) * Math.sin(m.wph[i * 9 + k * 3 + c]!);
      return [r[0]!, r[1]!, r[2]!, 0];
    });
    // The room's seven eddies, a row each: K and its speed W; A and its phase Q.
    const airData = new Float32Array(2 * 7 * 4);
    for (let e = 0; e < 7; e++) {
      airData.set([room.K[e * 3]!, room.K[e * 3 + 1]!, room.K[e * 3 + 2]!, room.W[e]!], e * 8);
      airData.set([room.A[e * 3]!, room.A[e * 3 + 1]!, room.A[e * 3 + 2]!, room.Q[e]!], e * 8 + 4);
    }
    const airTex = new THREE.DataTexture(airData, 2, 7, THREE.RGBAFormat, THREE.FloatType);
    airTex.needsUpdate = true;

    /* eslint-disable @typescript-eslint/no-explicit-any */
    // Every mote's fixed numbers in one buffer, STRIDE vec4s a mote (a stage holds few storage buffers): misc, kind, N, axis, the
    // wandering's rest, its three frequencies and its three phases.
    const STRIDE = 11;
    const fixed = [misc, kind, N, axis, rest, fk(0), fk(1), fk(2), wk(0), wk(1), wk(2)];
    const packed = new Float32Array(n * STRIDE * 4);
    for (let i = 0; i < n; i++) fixed.forEach((a, j) => packed.set(a.subarray(i * 4, i * 4 + 4), (i * STRIDE + j) * 4));
    const bFixed: any = instancedArray(packed, "vec4");
    const F = (i: any, j: number): any => bFixed.element(i.mul(STRIDE).add(j));
    const state: any = instancedArray(P0, "vec4");
    const world: any = instancedArray(n, "vec4");
    const light: any = instancedArray(n, "vec4");
    const u = this.#u;
    u.amp.value = amp;
    const [ax, ay, az] = o.axes ?? [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1)];
    // The room's drift (Max's axes) and its up, in the box's.
    const drift = new THREE.Vector3(...room.drift);
    u.drift.value.set(drift.dot(ax), drift.dot(ay), drift.dot(az));
    u.up.value.set(ax.z, ay.z, az.z);
    u.box.value.set(...box);
    u.centre.value.copy(o.centre);
    u.ax.value.copy(ax);
    u.ay.value.copy(ay);
    u.az.value.copy(az);
    u.soft.value.set(...(o.soft ?? [0.6, 0.35, 0.35]));
    u.gain.value = o.level;

    this.#compute = Fn(() => {
      const i = instanceIndex;
      const st: any = state.element(i);
      const me: any = F(i, 0);
      const q: any = dustWalk({ air: textureLoad(airTex), p: st.xyz, fall: me.x, t0: u.t0, dt: u.dt, steps: u.steps, drift: u.drift, up: u.up } as never);
      st.assign(vec4(q, 0));
      const wob: any = dustWander({ t: u.t, f0: F(i, 5).xyz, f1: F(i, 6).xyz, f2: F(i, 7).xyz, w0: F(i, 8).xyz, w1: F(i, 9).xyz, w2: F(i, 10).xyz, rest: F(i, 4).xyz, amp: u.amp } as never);
      // Wrapped into the box, so the drift carries it out one side and in at the other.
      const p: any = q.add(wob);
      const b: any = u.box;
      const w: any = p.sub(b.mul(floor(p.div(b).add(0.5))));
      // Its share of the air: full on the axis, none at the rim across or at either end.
      const across = vec2(w.y.mul(2).div(b.y), w.z.mul(2).div(b.z)).length();
      const along: any = w.x.mul(2).div(b.x);
      const fade = (k: any, x: any) => float(1).sub(smoothstep(float(1).sub(k), 1, x));
      const ends: any = select(along.lessThan(0), fade(u.soft.y, along.negate()), fade(u.soft.z, along));
      const share: any = fade(u.soft.x, across).mul(ends);
      // In the lamps' space (metres), then in three's world as the door stands (x, y and the turn's cos and sin, Max's axes).
      const P: any = u.centre.add(u.ax.mul(w.x.div(1000))).add(u.ay.mul(w.y.div(1000))).add(u.az.mul(w.z.div(1000)));
      const d: any = u.door;
      world.element(i).assign(vec4(d.x.add(P.x.mul(d.z)).sub(P.y.mul(d.w)), P.z, d.y.add(P.x.mul(d.w)).add(P.y.mul(d.z)).negate(), 0));
      // Its light: the lamps the fog shows, through what shadows them from its own point on each lamp.
      const own: any = dustOn({ i } as never);
      const toEye: any = normalize(u.eye.sub(P));
      // The motes crowd where the haze is thick: each has its own share of the crowd it shows in, and fades about it rather than going at once.
      const { haze, hazeS, bm, vol, volS, vm, air: even, specks } = air.args();
      const thick: any = (fl_haze({ haze, hazeS, bm, p: P, air: even } as never) as any).y;
      // Farther off fewer are drawn, each going over a stretch of its own.
      const drawnAt: any = fl_specks({ d: u.eye.sub(P).length(), specks } as never);
      const kept: any = smoothstep(0, 0.2, thick.mul(0.75).add(0.1).sub(fract(own.x.mul(own.y).mul(917.3)).abs())).mul(smoothstep(0.75, 1.1, drawnAt.div(F(i, 1).z)));
      const E: any = select(
        kept.greaterThan(0),
        vec3(lampsAtMote({ tab: textureLoad(lampTable), p: P, count: u.rows, occStart: u.occStart, occCount: u.occCount, on: own, toEye, g: float(o.forward), vol, volS, vm, air: even } as never) as never),
        vec3(0),
      );
      // Its face, turned about its axis as it tumbles (plugin `turned`): a flake shows by how much of it faces the lamp and the eye, a
      // grain a little less evenly than a ball, so each mote's light comes and goes slowly at a pace of its own. A flake flashes besides
      // where its face halves the way to the main lamp and the eye.
      const nn: any = F(i, 2).xyz;
      const xx: any = F(i, 3).xyz;
      const a: any = me.y.mul(u.t).add(sin(u.t.mul(0.9).add(me.z)).mul(0.4));
      const ca: any = cos(a);
      const face: any = nn.mul(ca).add(xx.cross(nn).mul(sin(a))).add(xx.mul(xx.dot(nn)).mul(float(1).sub(ca)));
      const H: any = normalize(toEye.add(u.toward));
      const lies: any = abs(face.dot(u.toward));
      const turnedTo: any = select(F(i, 1).y.greaterThan(0.5), lies.mul(abs(face.dot(toEye))).mul(3.2).add(0.05), lies.mul(lies).mul(2.1).add(0.3));
      const flash: any = pow(max(abs(face.dot(H)), 0), 80).mul(F(i, 1).y).mul(o.glint);
      // How far its flat side is turned to the eye goes along: a flake edge-on is a sliver.
      light.element(i).assign(vec4(E.mul(me.w.mul(turnedTo).add(flash)).mul(share).mul(kept).mul(F(i, 1).w).mul(u.level).mul(u.gain), abs(face.dot(toEye))));
    })().compute(n);

    const mat = new SpriteNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide });
    const lit: any = light.element(instanceIndex);
    const eyeAt: any = cameraViewMatrix.mul(vec4(world.element(instanceIndex).xyz, 1));
    // Its width in this frame's pixels (the water's mirrored view has its own size), as the lens projects it.
    const px: any = F(instanceIndex, 1).x.mul((cameraProjectionMatrix as any).element(1).y).mul(screenSize.y).mul(0.5).div(max(eyeAt.z.negate(), 1e-3));
    const fleck: any = px.greaterThan(FLECK);
    // Its own numbers, 0 to 1: its outline and how it lies.
    const own: any = (k: number) => fract(sin(float(instanceIndex).mul(12.9898 + k * 4.137).add(k)).mul(43758.5453));
    // A fleck is up to half again as long as its middle width; its square has a pixel round it for the edge.
    const drawn: any = select(fleck, px.mul(1.6).add(1), 1);
    mat.vertexNode = Fn(() => {
      const clip: any = cameraProjectionMatrix.mul(eyeAt).toVar();
      const at: any = clip.xy.div(clip.w).mul(0.5).add(0.5).mul(screenSize);
      // One under a pixel fills the pixel it falls in, exactly: between two it would be a smear of both.
      const on: any = select(fleck, at, floor(at).add(0.5));
      const there: any = on.add(positionGeometry.xy.mul(drawn)).div(screenSize).mul(2).sub(1);
      // One with no light is drawn nowhere.
      const none = max(lit.x, max(lit.y, lit.z)).lessThan(1e-6);
      return select(none, vec4(2, 2, 2, 1), vec4(there.mul(clip.w), clip.z, clip.w));
    })() as never;
    const vCorner: any = varying(positionGeometry.xy.mul(drawn));
    const vPx: any = varying(px);
    const vLit: any = varying(lit);
    const vRoll: any = varying(F(instanceIndex, 0).y.mul(u.t).mul(0.45).add(own(1).mul(6.2832)));
    const vOwn: any = varying(vec4(own(2), own(3), own(4), own(5)));
    mat.colorNode = Fn(() => {
      // The share of its one pixel a mote covers, its outline an ellipse seen aslant.
      const slant: any = vLit.w.mul(0.65).add(0.35);
      const cover: any = min(vPx.mul(vPx).mul(Math.PI / 4).mul(slant), 1);
      // A fleck in its own axes, rolled and foreshortened: an outline of a few uneven lobes, a facet lighter on one side of a crooked line.
      const c = cos(vRoll);
      const s = sin(vRoll);
      const q: any = vec2(vCorner.x.mul(c).sub(vCorner.y.mul(s)).div(vOwn.x.mul(0.5).add(0.95)), vCorner.x.mul(s).add(vCorner.y.mul(c)).div(slant)).div(vPx.mul(0.5));
      const a: any = atan(q.y, q.x);
      const rim: any = float(0.8).add(sin(a.mul(2).add(vOwn.y.mul(6.28))).mul(0.12)).add(sin(a.mul(3).add(vOwn.z.mul(6.28))).mul(0.16)).add(sin(a.mul(5).add(vOwn.w.mul(6.28))).mul(0.08));
      const inside: any = rim.sub(q.length()).mul(vPx.mul(0.5)).add(0.5).clamp(0, 1);
      const facet: any = mix(float(0.55), float(1.3), step(0, q.x.mul(vOwn.y.sub(0.5)).add(q.y.mul(0.5)).add(vOwn.z.sub(0.5).mul(0.5))));
      const shape = select(vPx.greaterThan(FLECK), inside.mul(facet), cover);
      const sent: any = vLit.xyz.mul(shape);
      const most: any = mix(float(MOST[0]), float(MOST[1]), smoothstep(0.8, 2.5, vPx)).mul(select(vPx.greaterThan(FLECK), shape, 1));
      return vec4(sent.mul(min(1, most.div(max(max(sent.x, max(sent.y, sent.z)), 1e-6)))), 1);
    })();
    /* eslint-enable @typescript-eslint/no-explicit-any */
    this.sprite = new THREE.Sprite(mat);
    this.sprite.count = n;
    this.sprite.frustumCulled = false;
  }

  /**
   * The motes at time `t` (seconds), in the lamps' space, placed in three's world as the door stands (`door`: its place on the water and
   * its turn, Max's axes), lit by the table's lamp rows and occluders, the main lamp `toward`
   * (from a mote toward it, the lamps' space) and the eye at `eye` (the lamps' space), at `level` (0 hides them).
   */
  update(t: number, door: { x: number; y: number; yaw: number }, table: { rows: number; occStart: number; occCount: number }, eye: THREE.Vector3, toward: THREE.Vector3, level: number): void {
    const u = this.#u;
    const target = Math.max(0, Math.round(t / this.#dt));
    if (target < this.#step || target - this.#step > MOST_STEPS) this.#step = Math.max(0, target - MOST_STEPS);
    u.t0.value = this.#step * this.#dt;
    u.dt.value = this.#dt;
    u.steps.value = target - this.#step;
    this.#step = target;
    u.t.value = target * this.#dt;
    u.door.value.set(door.x, door.y, Math.cos(door.yaw), Math.sin(door.yaw));
    u.rows.value = table.rows;
    u.occStart.value = table.occStart;
    u.occCount.value = table.occCount;
    u.eye.value.copy(eye);
    u.toward.value.copy(toward).normalize();
    u.level.value = level;
    this.sprite.visible = level > 0;
    if (level > 0) this.#renderer.compute(this.#compute);
  }
}

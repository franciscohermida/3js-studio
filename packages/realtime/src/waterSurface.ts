// Still water rung by footsteps, in real time: its waves from plugins/water (its tiles of idle water and breath, the same random draws,
// and the steps on two grids that follow the viewer, field.ts), shaded as an OpenPBR water (a base
// under a dielectric mirror: the scene's water material, or plugins/water's) and lit by the scene's lamps (lamps.ts: its plane lights
// and flags, in groups the page gives them, each at its own keys). A planar reflection carries the door, and the water marches the
// light in the fog along its mirror rays.
//
// Spaces: three's world (Y up) for drawing; Max's (Z up, metres) for the water (mx = x, my = −z); the shot's own space, the door
// at its origin, for the lamps and the grade (the door may stand anywhere in a walk).
import * as THREE from "three";
import { MeshBasicNodeMaterial, RenderTarget, type Storage3DTexture, StorageTexture, type WebGPURenderer } from "three/webgpu";
import {
  abs,
  atan,
  cameraPosition,
  clamp,
  cos,
  dot,
  exp,
  float,
  floor,
  fract,
  Fn,
  fwidth,
  int,
  length,
  max,
  min,
  mix,
  normalize,
  positionWorld,
  pow,
  reflect,
  screenUV,
  select,
  sign,
  sin,
  smoothstep,
  sqrt,
  texture,
  textureLoad,
  uniform,
  vec2,
  vec3,
  vec4,
} from "three/tsl";
import { type GridFrame, type WaterField } from "../../../plugins/water/water/field.ts";
import type { Water } from "../../../plugins/water/water/water.ts";
import { type LampTable, PASS_ORDER } from "./lamps.ts";
import { PlaneLight } from "./planeLight.ts";
import type { LitAir } from "./litAir.ts";
import { filmLampsDiffuse, filmLampsMirror, fogPointGlow } from "./shaders/filmLamps.ts";

/** What a shot's grade gives each light pass: a level, a colour, a mask. */
export interface CompValues {
  play: number;
  play_far: number;
  play_fade: number;
  play_rings: number;
  play_body: number;
  play_top: number;
  out_tint: [number, number, number];
  out_far: number;
  out_near: number;
  out_side: number;
  out_even: number;
  gold: number;
  gold_life: number;
  gold_shoulder: number;
  gold_lower: number;
  gold_columns: [number, number][];
  edge_inner: number;
  edge_outer: number;
  beam_door: number;
  beam_far: number;
  sheen: number;
  sheen_cap: number;
}

/** A ring the gold pass follows: where its step landed (shot space), how long ago (seconds), and its column. */
export interface GoldRing {
  x: number;
  y: number;
  age: number;
  column: number;
  wide: number;
}

export interface WaterShot {
  /** Where the door stands in the water's world (Max's axes) and which way its own X points (radians from the world's X). */
  door: { x: number; y: number; yaw: number };
  /** The surround's level (0 to 1, a factor on linear light) and the warm pass's level (1 full). */
  surround: number;
  warm: number;
  /** Levels for the passes that only an ending has (gold, sheen) and the walker's own lamp. */
  gold: number;
  sheen: number;
  walker: number;
  rings: GoldRing[];
  /** The idle breath's level. */
  breath: number;
  /**
   * A faint light the eye carries (a walk's own): the water round it mirrors a dim dome of this radiance straight up (linear RGB),
   * falling as the mirror ray leans, so its ripples and rings show by their slopes; full within `inner` metres of the eye, gone by
   * `outer`. No source: nothing in it is brighter than the sky straight up.
   */
  near?: { radiance: THREE.Color; inner: number; outer: number };
}

function storageTex(w: number, h: number, wrap: THREE.Wrapping): StorageTexture {
  const t = new StorageTexture(w, h);
  t.type = THREE.HalfFloatType;
  t.format = THREE.RGBAFormat;
  t.minFilter = THREE.LinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.wrapS = wrap;
  t.wrapT = wrap;
  t.generateMipmaps = false;
  return t;
}

export function getWebGpuDevice(renderer: WebGPURenderer): GPUDevice {
  const backend = (renderer as unknown as { backend?: { device?: GPUDevice } }).backend;
  if (!backend?.device) throw new Error("The WebGPU renderer isn't started (no GPUDevice).");
  return backend.device;
}

/** The GPUTexture behind a three StorageTexture, made now if it isn't yet. */
export const ensureStorageGpuTexture = (renderer: WebGPURenderer, tex: StorageTexture): GPUTexture => gpuTextureOf(renderer, tex);

export function gpuTextureOf(renderer: WebGPURenderer, tex: StorageTexture | Storage3DTexture): GPUTexture {
  const r = renderer as unknown as { initTexture?(t: THREE.Texture): void; backend: { get(o: object): { texture?: GPUTexture } } };
  let data = r.backend.get(tex);
  if (!data?.texture) {
    r.initTexture?.(tex);
    data = r.backend.get(tex);
  }
  if (!data?.texture) throw new Error("Couldn't make the water's texture.");
  return data.texture;
}

/** Catmull-Rom of a filtered texture at uv in 9 bilinear reads (the weights of the 4×4 taps folded in pairs). */
function catmullRom(tex: THREE.Texture, uv: any, size: any): any {
  const p: any = uv.mul(size);
  const t1: any = floor(p.sub(0.5)).add(0.5);
  const f: any = p.sub(t1);
  const w0: any = f.mul(f.mul(f.mul(-0.5).add(1.0)).sub(0.5));
  const w1: any = f.mul(f).mul(f.mul(1.5).sub(2.5)).add(1.0);
  const w2: any = f.mul(f.mul(f.mul(-1.5).add(2.0)).add(0.5));
  const w3: any = f.mul(f).mul(f.mul(0.5).sub(0.5));
  const w12: any = w1.add(w2);
  const o12: any = w2.div(w12);
  const u0: any = t1.sub(1.0).div(size);
  const u3: any = t1.add(2.0).div(size);
  const u12: any = t1.add(o12).div(size);
  const s = (x: any, y: any) => texture(tex, vec2(x, y));
  return s(u0.x, u0.y)
    .mul(w0.x.mul(w0.y))
    .add(s(u12.x, u0.y).mul(w12.x.mul(w0.y)))
    .add(s(u3.x, u0.y).mul(w3.x.mul(w0.y)))
    .add(s(u0.x, u12.y).mul(w0.x.mul(w12.y)))
    .add(s(u12.x, u12.y).mul(w12.x.mul(w12.y)))
    .add(s(u3.x, u12.y).mul(w3.x.mul(w12.y)))
    .add(s(u0.x, u3.y).mul(w0.x.mul(w3.y)))
    .add(s(u12.x, u3.y).mul(w12.x.mul(w3.y)))
    .add(s(u3.x, u3.y).mul(w3.x.mul(w3.y)));
}

const LAMP_ROWS = 256;
/** The plane the door's light, the warm light and the surround are baked over, in the shot's space: 1.1 cm texels over their reach. */
// 2.2 cm texels: the lamps' light on the water is smooth at that scale (its lobes 10 cm and more, its shadows soft).
const PLANE = { size: [320, 594] as [number, number], extent: [-3, -8, 4, 5] as [number, number, number, number] };

export class RealtimeWater {
  readonly mesh: THREE.Mesh;
  readonly reflectionTarget: RenderTarget;
  readonly reflectionCamera = new THREE.PerspectiveCamera();
  /** Layer the planar reflection leaves out (what the water already mirrors as lamps). */
  static readonly NOT_IN_REFLECTION = 3;

  readonly #renderer: WebGPURenderer;
  readonly #tiles: Water;
  readonly #field: WaterField;
  readonly #comp: CompValues;
  #checks = false;
  readonly #tex: { ambient: StorageTexture; breath0: StorageTexture; breath1: StorageTexture; mask: StorageTexture; fine: StorageTexture; wide: StorageTexture };
  readonly #gpuTex: Record<string, GPUTexture> = {};
  readonly #lampTex: THREE.DataTexture;
  readonly #plane: PlaneLight;
  readonly #planeTex: [StorageTexture, StorageTexture, StorageTexture];
  #table: LampTable | null = null;
  #tableKey = "";

  // The uniforms a frame sets.
  readonly #u = {
    fineFrame: uniform(new THREE.Vector4()), // origin x, y, cos, sin
    wideFrame: uniform(new THREE.Vector4()),
    door: uniform(new THREE.Vector4(0, 0, 1, 0)), // x, y, cos, sin of the door's yaw
    breath: uniform(1),
    surround: uniform(0),
    warm: uniform(1),
    gold: uniform(0),
    sheen: uniform(0),
    walker: uniform(0),
    near: uniform(new THREE.Vector3(0, 0, 0)),
    nearReach: uniform(new THREE.Vector2(2, 6)),
    reflections: uniform(1),
    /** What to show instead, for checks: 0 the water; 1..7 a pass's direct light alone (a, e, b, c, d, f, w), 11..17 its mirror; 21..27 what each pass gives the water after the grade (a, e, b, c, d, the planar mirror, the fog's light mirrored); 31..37 a pass's mirror times Fresnel, over 16. */
    debug: uniform(0),
    /** For checks: 1 holds the surface's normal straight up (a still mirror). */
    flat: uniform(0),
    /** The sky's radiance (linear RGB), mirrored by the water. */
    sky: uniform(new THREE.Vector3(0, 0, 0)),
    reflMatrix: uniform(new THREE.Matrix4()),
    ranges: [0, 1, 2, 3, 4, 5, 6].map(() => uniform(new THREE.Vector2(0, 0))), // PASS_ORDER: a, e, b, c, d, f, w (the walker's): first row, count
    occ: uniform(new THREE.Vector2(0, 0)),
    rings: [0, 1, 2].map(() => uniform(new THREE.Vector4(0, 0, 0, -1))), // x, y, age, column
    ringWide: uniform(new THREE.Vector3(0.22, 0.16, 0.08)),
    /** The main lamp of the baked passes (e, b), where a rippled surface turns their light toward. */
    lampDir: [uniform(new THREE.Vector3()), uniform(new THREE.Vector3()), uniform(new THREE.Vector3())],
    /** The light in the fog (postProcess.ts setFog): where the waves mirror it. */
    fog: { light: uniform(new THREE.Vector3()), intensity: uniform(new THREE.Vector3()), sigma: uniform(0), g: uniform(0), steps: uniform(0), occ: uniform(new THREE.Vector2()), reach: uniform(30) },
  };
  get u() {
    return this.#u;
  }

  readonly #air: LitAir;
  readonly #materialParams: Water["p"]["material"] | undefined;

  /** `material`: the water's own (the scene's), in place of its params' (plugins/water's default); `air`: the light and the haze it mirrors. */
  constructor(renderer: WebGPURenderer, tiles: Water, field: WaterField, comp: CompValues, material: Water["p"]["material"] | undefined, air: LitAir) {
    this.#air = air;
    this.#materialParams = material;
    this.#renderer = renderer;
    this.#tiles = tiles;
    this.#field = field;
    const [fine, wide] = field.grids;
    const bn = tiles.breath?.tiles[0]?.n ?? 768;
    this.#tex = {
      ambient: storageTex(tiles.ambient.n, tiles.ambient.n, THREE.RepeatWrapping),
      breath0: storageTex(bn, bn, THREE.RepeatWrapping),
      breath1: storageTex(bn, bn, THREE.RepeatWrapping),
      mask: storageTex(96, 96, THREE.RepeatWrapping),
      fine: storageTex(fine.spec.cells[0], fine.spec.cells[1], THREE.ClampToEdgeWrapping),
      wide: storageTex(wide.spec.cells[0], wide.spec.cells[1], THREE.ClampToEdgeWrapping),
    };
    for (const [k, t] of Object.entries(this.#tex)) this.#gpuTex[k] = gpuTextureOf(renderer, t);

    // Room for every lamp and occluder a shot has (about 90 rows for a film's six passes); a texture keeps its size.
    this.#lampTex = new THREE.DataTexture(new Float32Array(8 * 4 * LAMP_ROWS), 8, LAMP_ROWS, THREE.RGBAFormat, THREE.FloatType);
    this.#lampTex.minFilter = THREE.NearestFilter;
    this.#lampTex.magFilter = THREE.NearestFilter;
    this.#lampTex.needsUpdate = true;

    // The warm pass's and the surround's light on the water, baked live where the door and its flags shape them (planeLight.ts).
    const [pw, ph] = PLANE.size;
    this.#planeTex = [0, 1, 2].map(() => storageTex(pw, ph, THREE.ClampToEdgeWrapping)) as [StorageTexture, StorageTexture, StorageTexture];
    this.#plane = new PlaneLight(getWebGpuDevice(renderer), { size: PLANE.size, extent: PLANE.extent, passes: ["a", "e", "b"], rows: LAMP_ROWS });
    this.#plane.setTargets(...this.#planeTex.map((t) => gpuTextureOf(renderer, t)));
    // Where each baked pass's light comes from, for a rippled surface's turn of it: the line under the door, the light through it, the light round it.
    this.u.lampDir[0]!.value.set(0.0, 0.0, 0.02);
    this.u.lampDir[1]!.value.set(0.139, 6, 1.25);
    this.u.lampDir[2]!.value.set(-0.1, 3.7, 0.6);

    this.reflectionTarget = new RenderTarget(512, 512, { type: THREE.HalfFloatType, format: THREE.RGBAFormat, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: true });
    this.reflectionCamera.layers.enableAll();
    this.reflectionCamera.layers.disable(RealtimeWater.NOT_IN_REFLECTION);

    // A flat plane far enough out; the waves are in its normals (a render's mesh past 2 to 3 m, and nearer at eye height, where
    // a millimetre of height moves nothing on screen).
    const geom = new THREE.PlaneGeometry(240, 240, 1, 1);
    geom.rotateX(-Math.PI / 2);
    this.#comp = comp;
    this.mesh = new THREE.Mesh(geom, this.#material(comp));
    this.mesh.name = "RealtimeWater";
    this.mesh.frustumCulled = false;
    this.mesh.layers.enable(RealtimeWater.NOT_IN_REFLECTION);
  }

  /**
   * The water's surface. With `checks`, each pass can be shown alone (setDebug): kept out otherwise, since every one of those views writes the
   * waves out again in its own branch (24 times over, and most of the driver's seven seconds compiling it).
   */
  #material(comp: CompValues, checks = false): MeshBasicNodeMaterial {
    const mat = new MeshBasicNodeMaterial();
    mat.toneMapped = false;
    const u = this.#u;
    const t = this.#tex;
    const tiles = this.#tiles;
    const b = tiles.p.breath!;
    const [fineG, wideG] = this.#field.grids;
    const ambL = tiles.ambient.L;
    const b0 = tiles.breath!.tiles[0]!;
    const b1 = tiles.breath!.tiles[1]!;
    const maskL = tiles.breath!.mask.L;
    const lampTex = this.#lampTex;
    const p = tiles.p;
    const wind = (b.wind * Math.PI) / 180;
    const mtl = this.#materialParams ?? p.material;
    const base = new THREE.Color(mtl.base_color);
    // three's colours are linear already (its colour management reads the hex as sRGB).
    const albedo = vec3(base.r, base.g, base.b).mul(mtl.base_weight);
    const f0 = ((mtl.specular_ior - 1) / (mtl.specular_ior + 1)) ** 2;
    const alpha = mtl.specular_roughness ** 2;

    mat.colorNode = Fn(() => {
      const wp = positionWorld;
      const mx = wp.x;
      const my = wp.z.negate();

      // ---- The waves at (mx, my): plugins/water's own sampling, its grids moved with the viewer ---------------------------------
      const amb = texture(t.ambient, vec2(mx, my).div(ambL)).xyz;

      // The door's own space: where the breath curves round it, the lamps stand, and the grade measures.
      const rx = mx.sub(u.door.x);
      const ry = my.sub(u.door.y);
      const dc = u.door.z;
      const ds = u.door.w;
      const dx = rx.mul(dc).add(ry.mul(ds));
      const dy = rx.mul(ds).negate().add(ry.mul(dc));

      // Breath: curved round the door, two turned tiles, its patches.
      const bx = dx.sub(b.bend_centre[0]);
      const by = dy.sub(b.bend_centre[1]);
      const r = sqrt(bx.mul(bx).add(by.mul(by))).add(1e-6);
      const th = atan(by, bx).sub(wind);
      const w = float(b.bend ?? 0).mul(exp(r.div(b.bend_radius).mul(r.div(b.bend_radius)).negate()));
      const t2 = th.sub(w.mul(0.5).mul(sin(th.mul(2))));
      const tr = w.mul(r).div(b.bend_radius * b.bend_radius).mul(sin(th.mul(2)));
      const tt = float(1).sub(w.mul(cos(th.mul(2))));
      const ux = bx.div(r);
      const uy = by.div(r);
      const c2 = cos(t2);
      const s2 = sin(t2);
      const C = Math.cos(wind);
      const S = Math.sin(wind);
      const along = r.mul(c2);
      const across = r.mul(sin(th));
      const ax = c2.mul(ux).sub(s2.mul(tr.mul(r).mul(ux).sub(tt.mul(uy))));
      const ay = c2.mul(uy).sub(s2.mul(tr.mul(r).mul(uy).add(tt.mul(ux))));
      // The curved place, back in the world, where the tiles are read.
      const cdx = along.mul(C).sub(across.mul(S)).add(b.bend_centre[0]);
      const cdy = along.mul(S).add(across.mul(C)).add(b.bend_centre[1]);
      const cmx = cdx.mul(dc).sub(cdy.mul(ds)).add(u.door.x);
      const cmy = cdx.mul(ds).add(cdy.mul(dc)).add(u.door.y);
      const J0 = ax.mul(C).add(S * S);
      const J1 = ay.mul(C).sub(C * S);
      const J2 = ax.mul(S).sub(S * C);
      const J3 = ay.mul(S).add(C * C);
      const g = texture(t.mask, vec2(mx, my).div(maskL)).x;
      const qm = clamp(g.sub(b.cover[0]).div(b.cover[1] - b.cover[0]), 0, 1);
      const q = float(b.calm).add(qm.mul(qm).mul(float(3).sub(qm.mul(2))).mul(1 - b.calm)).mul(u.breath);
      const tile = (tex: THREE.Texture, L: number, n: number, turn: number) => {
        const tc = Math.cos(turn);
        const ts = Math.sin(turn);
        const v = catmullRom(tex, vec2(cmx.mul(tc).add(cmy.mul(ts)), cmy.mul(tc).sub(cmx.mul(ts))).div(L), float(n)).xyz;
        return vec3(v.x, v.y.mul(tc).sub(v.z.mul(ts)), v.y.mul(ts).add(v.z.mul(tc)));
      };
      const bt = tile(t.breath0, b0.L, b0.n, b0.turn).add(tile(t.breath1, b1.L, b1.n, b1.turn));
      // The slopes turned by the curve in the door's axes, keeping their size.
      const sdx = bt.y.mul(dc).add(bt.z.mul(ds));
      const sdy = bt.y.mul(ds).negate().add(bt.z.mul(dc));
      const bu = J0.mul(sdx).add(J2.mul(sdy));
      const bv = J1.mul(sdx).add(J3.mul(sdy));
      const keepSize = sqrt(sdx.mul(sdx).add(sdy.mul(sdy)).div(max(bu.mul(bu).add(bv.mul(bv)), 1e-12)));
      const bdx = bu.mul(keepSize);
      const bdy = bv.mul(keepSize);
      const breath = vec3(bt.x, bdx.mul(dc).sub(bdy.mul(ds)), bdx.mul(ds).add(bdy.mul(dc))).mul(q);

      // The steps: both grids, each in its own frame, faded at its edges (where it holds nothing).
      const grid = (tex: THREE.Texture, fr: any, cells: [number, number], d: number, fade: number) => {
        const ox: any = mx.sub(fr.x);
        const oy: any = my.sub(fr.y);
        const gu: any = ox.mul(fr.z).add(oy.mul(fr.w));
        const gv: any = ox.mul(fr.w).negate().add(oy.mul(fr.z));
        const L = vec2(cells[0] * d, cells[1] * d);
        const edge = min(min(gu, L.x.sub(gu)), min(gv, L.y.sub(gv)));
        const k = smoothstep(0, fade, edge);
        const v = catmullRom(tex, vec2(gu.div(d).add(0.5).div(cells[0]), gv.div(d).add(0.5).div(cells[1])), vec2(cells[0], cells[1]));
        return vec3(v.x, v.y.mul(fr.z).sub(v.z.mul(fr.w)), v.y.mul(fr.w).add(v.z.mul(fr.z))).mul(k);
      };
      const F = grid(t.fine, u.fineFrame, fineG.spec.cells, fineG.spec.cell, fineG.spec.fade).add(grid(t.wide, u.wideFrame, wideG.spec.cells, wideG.spec.cell, wideG.spec.fade));
      const fs2 = F.y.mul(F.y).add(F.z.mul(F.z));
      const ease = float(1).div(sqrt(float(1).add(fs2.div(p.max_slope * p.max_slope))));
      const keep = float(1).div(float(1).add(fs2.add(F.x.mul(150).mul(F.x.mul(150))).div(b.rings * b.rings)));
      const wave = amb.add(F.mul(ease)).add(breath.mul(keep));

      // ---- Shading, in the door's space -------------------------------------------------------------------------------------
      // The normal: (−dh/dx, −dh/dy, 1) in Max's axes, turned into the door's.
      const nwx = wave.y.negate();
      const nwy = wave.z.negate();
      // (For checks, `flat` holds it straight up: a still mirror, which shows each lamp's own shape.)
      const N = normalize(mix(vec3(nwx.mul(dc).add(nwy.mul(ds)), nwx.mul(ds).negate().add(nwy.mul(dc)), 1), vec3(0, 0, 1), u.flat));
      const camMx = cameraPosition.x;
      const camMy = cameraPosition.z.negate();
      const crx = camMx.sub(u.door.x);
      const cry = camMy.sub(u.door.y);
      const cam = vec3(crx.mul(dc).add(cry.mul(ds)), crx.mul(ds).negate().add(cry.mul(dc)), cameraPosition.y);
      const P = vec3(dx, dy, wave.x);
      const V = normalize(cam.sub(P));
      const NoV = clamp(dot(N, V), 1e-3, 1);
      const R = reflect(V.negate(), N);
      // The pixel's footprint: how far the mirror ray turns across it, and the surface's own spread, its GGX lobe's width in the mirror
      // direction (2α: a facet's turn turns the mirror ray twice as far). With α alone a thin lamp mirrored sharp and too bright: the
      // hinge's 6 mm line read three times a path tracer's.
      const fp = length(fwidth(R)).add(2 * alpha);
      const fres = float(f0).add(float(1 - f0).mul(pow(float(1).sub(NoV), 5)));
      const body = albedo.div(Math.PI).mul(float(1).sub(fres));
      const occ = u.occ;
      const planeT = this.#planeTex;
      const pass = (i: number) => {
        const rg = u.ranges[i]!;
        if (i <= 2) {
          // Baked on the flat plane, turned by this surface's normal toward the pass's main lamp.
          const tex = planeT[i]!;
          const puv = vec2(dx.sub(PLANE.extent[0]).div(PLANE.extent[2] - PLANE.extent[0]), dy.sub(PLANE.extent[1]).div(PLANE.extent[3] - PLANE.extent[1]));
          const inPlane = smoothstep(0, 0.01, puv.x).mul(smoothstep(1, 0.99, puv.x)).mul(smoothstep(0, 0.01, puv.y)).mul(smoothstep(1, 0.99, puv.y));
          const Ld = normalize(u.lampDir[i]!.sub(P));
          // The surface's turn of that light, from its normal filtered over the pixel: where the ripples change faster than the pixels
          // sample them (far off, a grazing light), their mean is flat, and the turn of each sample alone shows as moiré bands.
          const Nf = normalize(mix(N, vec3(0, 0, 1), clamp(length(fwidth(N)).mul(2), 0, 1)));
          const turn = max(dot(Nf, Ld), 0).div(max(Ld.z, 0.05));
          const E: any = texture(tex, puv).rgb.mul(inPlane).mul(turn);
          const M: any = filmLampsMirror({ tab: textureLoad(lampTex), P, R, fp, a: float(alpha), first: int(rg.x), count: int(rg.y), occStart: int(occ.x), occCount: int(occ.y) });
          const light: any = body.mul(E).add(fres.mul(M));
          return { E, M, light };
        }
        if (i === 3 || i === 4 || i === 5) {
          // The gold (inside its rings only), the sheen and the waves' pattern: what the water mirrors of them.
          const count = int(rg.y);
          const M: any = filmLampsMirror({ tab: textureLoad(lampTex), P, R, fp, a: float(alpha), first: int(rg.x), count, occStart: int(occ.x), occCount: int(occ.y) });
          const E: any = vec3(0);
          return { E, M, light: fres.mul(M) };
        }
        const E: any = filmLampsDiffuse({ tab: textureLoad(lampTex), P, N, first: int(rg.x), count: int(rg.y), occStart: int(occ.x), occCount: int(occ.y) });
        const M: any = filmLampsMirror({ tab: textureLoad(lampTex), P, R, fp, a: float(alpha), first: int(rg.x), count: int(rg.y), occStart: int(occ.x), occCount: int(occ.y) });
        const light: any = body.mul(E).add(fres.mul(M));
        return { E, M, light };
      };

      // Each group of lamps at its own keys, with no mask or level of a grade's: the door's own light and the shot's lamps in front of it
      // (a), the lamps behind the door (e, `warm` a level of the page's), the lamps seen only in reflections (c, at `gold`).
      const A = pass(0).light;
      const W = pass(1).light.mul(u.warm);
      const Gold = pass(3).light.mul(u.gold);

      // The walker's own lamp (a walk's only).
      const Wk = pass(6).light.mul(u.walker);

      // ---- The planar reflection of the door, its glow and the frame (the lamps are mirrored above, not in it) ---------------
      // The mirrored camera's view of the point the ray reaches near the door's plane (or 3.5 m on), turned back to three's world.
      const towardDoor = smoothstep(0.0, 0.15, R.y.mul(sign(P.y.negate())));
      const tDoor = clamp(abs(P.y).div(max(abs(R.y), 1e-3)), 0.15, 12);
      const reach = mix(float(3.5), tDoor, towardDoor);
      const hit = P.add(R.mul(reach));
      // Back to the world: door space to Max's world to three's.
      const hmx = hit.x.mul(dc).sub(hit.y.mul(ds)).add(u.door.x);
      const hmy = hit.x.mul(ds).add(hit.y.mul(dc)).add(u.door.y);
      const hw = vec3(hmx, max(hit.z, 0.005), hmy.negate());
      const clip = u.reflMatrix.mul(vec4(hw, 1));
      const ndc = clip.xy.div(max(clip.w, 1e-4));
      const ruv = vec2(ndc.x.mul(0.5).add(0.5), float(0.5).sub(ndc.y.mul(0.5)));
      const inside = smoothstep(0, 0.02, ruv.x).mul(smoothstep(1, 0.98, ruv.x)).mul(smoothstep(0, 0.02, ruv.y)).mul(smoothstep(1, 0.98, ruv.y)).mul(smoothstep(0, 0.05, clip.w));
      const mirror = texture(this.reflectionTarget.texture, clamp(ruv, 0.001, 0.999)).rgb.mul(inside).mul(u.reflections).mul(fres);

      // The light in the fog, mirrored: its glow along the mirror ray and the lamps' shafts in it, as far as the door and its frame let the
      // ray see (the rings' slopes catch DoorLight's shaft as gold).
      const fg = u.fog;
      const jitter = fract(sin(dot(screenUV, vec2(12.9898, 78.233))).mul(43758.5453));
      const Fog: any = (fogPointGlow({ tab: textureLoad(lampTex), o: P, dir: R, tMax: fg.reach, L: fg.light, I: fg.intensity, sigma: fg.sigma, g: fg.g, occStart: int(fg.occ.x), occCount: int(fg.occ.y), mask: int(1).toUint(), steps: int(fg.steps), jitter, seen: int(1).toUint(), ...this.#air.args() } as any) as any).mul(fres);

      // A sky (an even radiance), mirrored by the waves.
      const Sky: any = u.sky.mul(fres);

      // The eye's faint light (WaterShot.near): a dome brightest straight up (falling as the square of the mirror ray's height, so
      // a ripple's slope shows), mirrored near the eye and caught a little by the body.
      const nearFade = float(1).sub(smoothstep(u.nearReach.x, u.nearReach.y, length(vec2(dx, dy).sub(cam.xy))));
      const Near: any = u.near.mul(nearFade).mul(fres.mul(pow(max(R.z, 0), 2)).add(body.mul(Math.PI / 2).mul(max(N.z, 0))));

      const out = A.add(W).add(Gold).add(Wk).add(mirror).add(Fog).add(Sky).add(Near);

      if (!checks) return vec4(out, 1);
      const dbg = u.debug;
      const comps: any[] = [A, W, vec3(0), Gold, vec3(0), mirror, Fog];
      const pick0: any = comps.reduce((acc: any, c: any, i: number) => select(dbg.equal(i + 21), c, acc), out);
      // 31..37: a pass's mirror as the water gives it back (Fresnel times what it sees), linear over 16, for reading radiance.
      const pick: any = [0, 1, 2, 3, 4, 5, 6].reduce((acc: any, i) => select(dbg.equal(i + 1), pass(i).E.mul(0.05), select(dbg.equal(i + 11), pass(i).M.mul(0.02), select(dbg.equal(i + 31), pass(i).M.mul(fres).div(16), acc))), pick0);
      return vec4(pick, 1);
    })();
    return mat;
  }

  /** The lamp table for this frame (lamps.ts packLamps), and each pass's rows. */
  setLamps(table: LampTable, key = ""): void {
    this.#table = table;
    this.#tableKey = key;
    const rows = Math.min(LAMP_ROWS, Math.max(1, table.rows));
    if (table.rows > LAMP_ROWS) throw new Error(`A shot of ${table.rows} lamps and occluders: the table holds ${LAMP_ROWS}.`);
    (this.#lampTex.image.data as Float32Array).set(table.data.subarray(0, rows * 8 * 4));
    this.#lampTex.needsUpdate = true;
    PASS_ORDER.split("").forEach((p, i) => {
      const r = table.passes[p];
      this.#u.ranges[i]!.value.set(r?.[0] ?? 0, r?.[1] ?? 0);
    });
    this.#u.occ.value.set(table.occluders[0], table.occluders[1]);
  }

  /** Shows one pass's light alone (see the `debug` uniform), or the water (0). The first asked for makes the material again with them in. */
  setDebug(mode: number): void {
    if (mode && !this.#checks) {
      this.#checks = true;
      (this.mesh.material as THREE.Material).dispose();
      this.mesh.material = this.#material(this.#comp, true);
    }
    this.#u.debug.value = mode;
  }

  /** Steps along each mirror ray through the fog (fewer than the eye's ray: the waves spread what the water mirrors). */
  fogSteps = 4;

  /** The light in the fog this frame, in the lamps' space (as postProcess.ts setFog has it, with the occluders that stop it), for the waves to mirror. */
  setFog(f: { light: THREE.Vector3; intensity: THREE.Color; sigma: number; g: number; occ: [number, number]; lamps?: boolean; reach?: number }): void {
    const u = this.#u.fog;
    u.occ.value.set(f.occ[0], f.occ[1]);
    u.light.value.copy(f.light);
    u.intensity.value.set(f.intensity.r, f.intensity.g, f.intensity.b);
    u.sigma.value = f.sigma;
    u.g.value = f.g;
    u.reach.value = f.reach ?? 30;
    u.steps.value = Math.max(f.intensity.r, f.intensity.g, f.intensity.b) > 1e-6 || f.lamps ? this.fogSteps : 0;
  }

  /** The shot's state this frame. */
  setShot(shot: WaterShot): void {
    const u = this.#u;
    u.door.value.set(shot.door.x, shot.door.y, Math.cos(shot.door.yaw), Math.sin(shot.door.yaw));
    u.surround.value = shot.surround;
    u.warm.value = shot.warm;
    u.gold.value = shot.gold;
    u.sheen.value = shot.sheen;
    u.walker.value = shot.walker;
    u.near.value.set(shot.near?.radiance.r ?? 0, shot.near?.radiance.g ?? 0, shot.near?.radiance.b ?? 0);
    u.nearReach.value.set(shot.near?.inner ?? 2, shot.near?.outer ?? 6);
    u.breath.value = shot.breath;
    u.rings.forEach((r, i) => {
      const g = shot.rings[i];
      r.value.set(g?.x ?? 0, g?.y ?? 0, g ? g.age : -1, g?.column ?? 0);
    });
    u.ringWide.value.set(shot.rings[0]?.wide ?? 0.22, shot.rings[1]?.wide ?? 0.16, shot.rings[2]?.wide ?? 0.08);
  }

  /**
   * Cooks the water at time t (the tiles and both grids), into the textures the material reads, on `encoder`: all of it, or only some of its
   * `parts` (the idle water and the breath's first tile, `near`; the breath's second, `far`; the steps' two grids), the others left as they were
   * last cooked, for a GPU the whole is too much for every frame.
   */
  cook(t: number, frames: { fine: GridFrame; wide: GridFrame }, tilesGpu: import("../../../plugins/water/water/gpu.ts").WaterGpu, encoder: GPUCommandEncoder, timestamps?: (GPUComputePassTimestampWrites | undefined)[], parts: { near: boolean; far: boolean; fine: boolean; wide: boolean; plane?: boolean } = { near: true, far: true, fine: true, wide: true }): void {
    const g = this.#gpuTex;
    if (this.#table && parts.plane !== false) this.#plane.update(this.#table, this.#tableKey, encoder, timestamps?.[3]);
    // The tiles in WaterGpu's order: ambient, the breath's two, its patches.
    if (parts.near || parts.far) tilesGpu.cookTextures(t, { fine: undefined as unknown as GPUTexture, ambient: g.ambient!, breath0: g.breath0, breath1: g.breath1, mask: g.mask }, { encoder, timestampWrites: timestamps?.[0], tiles: (k) => (k < 2 ? parts.near : parts.far) });
    // A grid not cooked stays where it was cooked, so what it holds stays in its place.
    const was = this.#field.grids.map((grid) => grid.frame);
    this.#field.frames(parts.fine ? frames.fine : was[0]!, parts.wide ? frames.wide : was[1]!);
    this.#field.cook(t, [g.fine!, g.wide!], encoder, [timestamps?.[1], timestamps?.[2]], [parts.fine, parts.wide]);
    for (const [k, fr, cooked] of [
      ["fineFrame", frames.fine, parts.fine],
      ["wideFrame", frames.wide, parts.wide],
    ] as const)
      if (cooked) this.#u[k].value.set(fr.origin[0], fr.origin[1], Math.cos(fr.rotation), Math.sin(fr.rotation));
  }

  resize(width: number, height: number, scale: number): void {
    const w = Math.max(64, Math.round(width * scale));
    const h = Math.max(64, Math.round(height * scale));
    if (this.reflectionTarget.width !== w || this.reflectionTarget.height !== h) this.reflectionTarget.setSize(w, h);
  }

  /** Draws the scene mirrored in the water's plane into the reflection target (the water and the lamps' own quads left out). */
  renderReflection(scene: THREE.Scene, camera: THREE.PerspectiveCamera, enabled: boolean): void {
    this.#u.reflections.value = enabled ? 1 : 0;
    if (!enabled) return;
    const rc = this.reflectionCamera;
    rc.fov = camera.fov;
    rc.aspect = camera.aspect;
    rc.near = camera.near;
    rc.far = camera.far;
    const fwd = camera.getWorldDirection(new THREE.Vector3());
    rc.position.set(camera.position.x, -camera.position.y, camera.position.z);
    rc.up.set(0, 1, 0);
    rc.lookAt(camera.position.x + fwd.x, -camera.position.y - fwd.y, camera.position.z + fwd.z);
    rc.updateMatrixWorld();
    rc.projectionMatrix.copy(camera.projectionMatrix);
    rc.projectionMatrix.elements[9] = -(camera.projectionMatrix.elements[9] ?? 0);
    rc.projectionMatrixInverse.copy(rc.projectionMatrix).invert();
    this.#u.reflMatrix.value.multiplyMatrices(rc.projectionMatrix, rc.matrixWorldInverse);
    const prev = this.#renderer.getRenderTarget();
    const vis = this.mesh.visible;
    this.mesh.visible = false;
    this.#renderer.setRenderTarget(this.reflectionTarget);
    this.#renderer.render(scene, rc);
    this.#renderer.setRenderTarget(prev);
    this.mesh.visible = vis;
  }

  /** The lamp table (lamps.ts packLamps) as the shaders read it, and its occluders' rows: for other passes that light by it. */
  get lampTexture(): THREE.DataTexture {
    return this.#lampTex;
  }
  /** The lamp table the water's light was last baked from, on the GPU, and its rows: lamps, then occluders (first row, count). */
  get lampTableGpu(): { table: GPUTexture; rows: number; occ: [number, number] } | null {
    const t = this.#table;
    return t ? { table: this.#plane.table, rows: t.occluders[0], occ: [t.occluders[0], t.occluders[1]] } : null;
  }
  get occluderRows(): [number, number] {
    return [this.#u.occ.value.x, this.#u.occ.value.y];
  }

  /** The cook's textures, by name (for a GPU timer's or a check's eyes). */
  get textures() {
    return this.#tex;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
    this.reflectionTarget.dispose();
    this.#lampTex.dispose();
    this.#plane.destroy();
    for (const t of this.#planeTex) t.dispose();
    for (const t of Object.values(this.#tex)) t.dispose();
  }
}

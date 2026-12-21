// The lamps' direct light on a flat plane (the water at Z 0), worked out on the GPU into a texture whenever the lamps or what
// shadows them move, and read by the surface's shader: a bake that stays live. A lamp's shadow through a gap is soft by as much
// as the lamp's light, as seen from each point, is cut by the gap's edges: here many rays from each texel to points spread over
// the lamp (where its lobe sends light toward the texel, and over its whole rectangle for its plain share), each stopped or
// not by the occluders, weighted as the light they carry. On a flat plane a texel's light is exact up to its rays' count and
// the texel's size; a rippled surface reads it with its own normal against the lamp's direction (waterSurface.ts).
//
// The same WGSL as the shaders' (filmLamps.ts FL_SOURCE): one source of how a lamp lights and what stops it.
import { FL_SOURCE } from "./shaders/filmLamps.ts";
import { type LampTable, PASS_ORDER, RECORD_TEXELS } from "./lamps.ts";

export interface PlaneLightOptions {
  /** Texels across and along. */
  size: [number, number];
  /** The plane's area in the shot's space: x0, y0, x1, y1 (metres). */
  extent: [number, number, number, number];
  /** The passes it holds, one texture each (their light in linear RGB irradiance). */
  passes: string[];
  /** Rows the lamp table holds. */
  rows: number;
}

const KERNEL = /* wgsl */ `
struct U { size: vec2<u32>, extent0: vec2<f32>, extent1: vec2<f32>, ranges: array<vec4<i32>, 3>, occ: vec2<i32>, _p0: u32, _p1: u32 };
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var tab: texture_2d<f32>;
@group(0) @binding(2) var out0: texture_storage_2d<rgba16float, write>;
@group(0) @binding(3) var out1: texture_storage_2d<rgba16float, write>;
@group(0) @binding(4) var out2: texture_storage_2d<rgba16float, write>;

fn lampAt(row: i32, P: vec3<f32>, occStart: i32, occCount: i32) -> vec3<f32> {
  let N = vec3<f32>(0.0, 0.0, 1.0);
  let c0 = fl_row(tab, row, 0);
  let c1 = fl_row(tab, row, 1);
  let c2 = fl_row(tab, row, 2);
  let c3 = fl_row(tab, row, 3);
  let c4 = fl_row(tab, row, 4);
  let c5 = fl_row(tab, row, 5);
  let L = max(c4.x, max(c4.y, c4.z));
  if (c5.z <= 0.0 || L <= 0.0) { return vec3<f32>(0.0); }
  if (c0.w > 0.5) {
    let b = fl_beam(tab, row, P);
    let facing = b.w * max(dot(N, -normalize(b.xyz + vec3<f32>(0.0, 0.0, 1e-9))), 0.0);
    if (facing * L <= 5e-3) { return vec3<f32>(0.0); }
    return c4.xyz * c5.z * facing * (1.0 - fl_blocked(tab, P, -b.xyz, occStart, occCount, u32(c5.x), false));
  }
  let C = c0.xyz;
  let U = c1.xyz;
  let V = c2.xyz;
  let n = c2.w;
  let F = c3.xyz;
  let s = c3.w;
  let mask = u32(c5.x);
  let d = dot(P - C, F);
  if (d <= 1e-4) { return vec3<f32>(0.0); }
  let hu = max(length(U), 1e-5);
  let hv = max(length(V), 1e-5);
  let uh = U / hu;
  let vh = V / hv;
  var e = 0.0;
  if (s < 1.0) {
    let lam = fl_rectE(P, N, C, U, V);
    // The water's body gives back albedo/π of what falls on it (0.02 for a dark one): irradiance below 5e-3 leaves under
    // 1e-4 on screen, under the finish's toe. No rays for it.
    if (lam * L * (1.0 - s) > 5e-3) {
      var vis = 1.0;
      if (mask != 0u) {
        vis = 0.0;
        for (var j = 0; j < 4; j++) {
          let su = select(-0.5, 0.5, (j & 1) == 1);
          let sv = select(-0.5, 0.5, (j & 2) == 2);
          vis += (1.0 - fl_blocked(tab, P, C + U * su + V * sv - P, occStart, occCount, mask, false)) * 0.25;
        }
      }
      e += (1.0 - s) * lam * vis;
    }
  }
  if (s > 0.0) {
    let cosP = dot(N, -F);
    if (cosP > 0.0) {
      let foot = P - d * F;
      let qu = dot(foot - C, uh);
      let qv = dot(foot - C, vh);
      let sig = d / sqrt(max(n, 1.0));
      let k2 = 0.70710678 / sig;
      let phi = 0.25 * (fl_erf((hu - qu) * k2) + fl_erf((hu + qu) * k2)) * (fl_erf((hv - qv) * k2) + fl_erf((hv + qv) * k2));
      if (6.2831853 * phi * L * s * cosP > 5e-3) {
        var vis = 1.0;
        if (mask != 0u) {
          // Rays to a 4 × 4 grid over the part of the lamp the lobe reaches (2.5 of its widths round P's foot), each weighted by
          // the Gaussian there: the visible share of the light it sends.
          let u0 = max(-hu, qu - 2.5 * sig);
          let u1 = min(hu, qu + 2.5 * sig);
          let v0 = max(-hv, qv - 2.5 * sig);
          let v1 = min(hv, qv + 2.5 * sig);
          var wsum = 0.0;
          var vsum = 0.0;
          // A lamp small from here (under 0.03 radians across) needs only a 2 × 2 grid for its shadow's edge.
          let g = select(4, 2, max(u1 - u0, v1 - v0) / d < 0.03);
          if (u0 < u1 && v0 < v1) {
            for (var j = 0; j < g * g; j++) {
              let pu = mix(u0, u1, (f32(j % g) + 0.5) / f32(g));
              let pv = mix(v0, v1, (f32(j / g) + 0.5) / f32(g));
              let w = exp(-0.5 * ((pu - qu) * (pu - qu) + (pv - qv) * (pv - qv)) / (sig * sig));
              wsum += w;
              vsum += w * (1.0 - fl_blocked(tab, P, C + uh * pu + vh * pv - P, occStart, occCount, mask, false));
            }
          }
          if (wsum <= 0.0) {
            // The lobe's heart is off the lamp: the lamp's nearest point stands for it.
            let Q = C + uh * clamp(qu, -hu, hu) + vh * clamp(qv, -hv, hv);
            vis = 1.0 - fl_blocked(tab, P, Q - P, occStart, occCount, mask, false);
          } else {
            vis = vsum / wsum;
          }
        }
        e += 6.2831853 * s * phi * cosP * vis;
      }
    }
  }
  return c4.xyz * e * c5.z;
}

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let id = gid.xy;
  if (id.x >= u.size.x || id.y >= u.size.y) { return; }
  let t = (vec2<f32>(id.xy) + 0.5) / vec2<f32>(u.size);
  let xy = mix(u.extent0, u.extent1, t);
  let P = vec3<f32>(xy, 0.0);
  var E = array<vec3<f32>, 3>(vec3<f32>(0.0), vec3<f32>(0.0), vec3<f32>(0.0));
  for (var p = 0; p < 3; p++) {
    for (var k = 0; k < u.ranges[p].y; k++) { E[p] += lampAt(u.ranges[p].x + k, P, u.occ.x, u.occ.y); }
  }
  textureStore(out0, vec2<i32>(id.xy), vec4<f32>(E[0], 1.0));
  textureStore(out1, vec2<i32>(id.xy), vec4<f32>(E[1], 1.0));
  textureStore(out2, vec2<i32>(id.xy), vec4<f32>(E[2], 1.0));
}
`;

/** The lamps' light on the water plane for up to three passes, baked live into three textures. */
export class PlaneLight {
  readonly options: PlaneLightOptions;
  readonly #device: GPUDevice;
  readonly #pipeline: GPUComputePipeline;
  readonly #table: GPUTexture;
  /** The lamp table as last worked out from (lamps.ts' layout), on the GPU: for others that light by the same lamps. */
  get table(): GPUTexture {
    return this.#table;
  }
  readonly #u: GPUBuffer;
  #bind: GPUBindGroup | null = null;
  #targets: GPUTexture[] | null = null;
  /** The key the light was last worked out for. */
  #key = "";

  constructor(device: GPUDevice, options: PlaneLightOptions) {
    this.#device = device;
    this.options = options;
    const code = [FL_SOURCE.fl_row, FL_SOURCE.fl_erf, FL_SOURCE.fl_blocked, FL_SOURCE.fl_rectE, FL_SOURCE.fl_beam, KERNEL].join("\n");
    this.#pipeline = device.createComputePipeline({ label: "plane light", layout: "auto", compute: { module: device.createShaderModule({ label: "plane light", code }), entryPoint: "main" } });
    this.#table = device.createTexture({ label: "plane light lamps", size: [RECORD_TEXELS, options.rows], format: "rgba32float", usage: 0x04 | 0x02 /* TEXTURE_BINDING | COPY_DST */ });
    this.#u = device.createBuffer({ label: "plane light u", size: 96, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  }

  /** The textures it writes (rgba16float storage, the caller's: the material samples them). */
  setTargets(...t: GPUTexture[]): void {
    this.#targets = t;
    this.#bind = null;
  }

  /**
   * Works the light out again when `key` changes (the frame's door and levels): returns whether it did. Its cost is in the
   * frames the door or a lamp moves, nothing in the others.
   */
  update(table: LampTable, key: string, encoder: GPUCommandEncoder, timestampWrites?: GPUComputePassTimestampWrites): boolean {
    if (!this.#targets) return false;
    // Every row at once: half the rows a frame left alternate rows a frame apart whenever the light moved, which a grazing beam's
    // light shows as bands across the water.
    if (this.#key === key) return false;
    this.#key = key;
    const rows = Math.min(table.rows, this.options.rows);
    this.#device.queue.writeTexture({ texture: this.#table }, table.data.buffer as ArrayBuffer, { offset: table.data.byteOffset, bytesPerRow: RECORD_TEXELS * 16, rowsPerImage: rows }, [RECORD_TEXELS, rows]);
    const { size, extent, passes } = this.options;
    const data = new ArrayBuffer(96);
    const U32 = new Uint32Array(data);
    const F32 = new Float32Array(data);
    const I32 = new Int32Array(data);
    U32.set(size, 0);
    F32.set([extent[0], extent[1], extent[2], extent[3]], 2);
    passes.slice(0, 3).forEach((p, i) => {
      const r = table.passes[p];
      I32.set([r?.[0] ?? 0, r?.[1] ?? 0, 0, 0], 8 + i * 4);
    });
    I32.set([table.occluders[0], table.occluders[1]], 20);
    this.#device.queue.writeBuffer(this.#u, 0, data);
    this.#bind ??= this.#device.createBindGroup({
      layout: this.#pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.#u } },
        { binding: 1, resource: this.#table.createView() },
        { binding: 2, resource: this.#targets[0]!.createView() },
        { binding: 3, resource: this.#targets[1]!.createView() },
        { binding: 4, resource: this.#targets[2]!.createView() },
      ],
    });
    const pass = encoder.beginComputePass({ label: "plane light", timestampWrites });
    pass.setPipeline(this.#pipeline);
    pass.setBindGroup(0, this.#bind);
    pass.dispatchWorkgroups(Math.ceil(size[0] / 8), Math.ceil(size[1] / 8));
    pass.end();
    return true;
  }

  destroy(): void {
    this.#table.destroy();
    this.#u.destroy();
  }
}

export { PASS_ORDER };

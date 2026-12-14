// The Sun light's sun and sky, the same for the views and every tracer: V-Ray's VRaySun with its VRaySky, and Max's Sun
// Positioner with Physical Sun & Sky, as one light, to compare the tracers under the same
// daylight: MuTracer has a sun (a directional light) and a sky of its own (set by a time of day at one latitude, not by
// a direction), the others neither, so the sky is made here, once, from the sun's direction, and each tracer is handed
// the same image and the same directional light.
//
// The sky is Preetham, Shirley and Smits' (1999) clear-sky model: Perez's luminance distribution, its zenith luminance and
// chromaticity from the turbidity, in absolute units (kcd/m²). The sun's light is the extraterrestrial illuminance thinned
// by Rayleigh and aerosol optical depth over the air mass. Both are then given in the light's own units: Intensity is the
// sun's irradiance overhead, as a Free Direct's, and the sky's radiance keeps Preetham's ratio to the sun's illuminance,
// so a lower sun dims and reddens and the sky's share grows, as outside. The sun's disc is not in the image: the
// directional light is the sun, so it isn't counted twice.
import * as THREE from "three";

type Params = Record<string, unknown>;
const num = (p: Params, name: string, d: number) => (typeof p[name] === "number" && Number.isFinite(p[name]) ? (p[name] as number) : d);

/** The sky image's size: a smooth sky needs few pixels, and every tracer samples it by importance. */
const WIDTH = 512;
const HEIGHT = 256;
/** The ground below the horizon reflects this much of the light falling on it. */
const GROUND_ALBEDO = 0.2;
/** Extraterrestrial illuminance, lux. */
const SOLAR_LUX = 128_000;

export interface SunAndSky {
  /** Toward the sun, in the world (three's axes, Y up). */
  toSun: THREE.Vector3;
  /** The directional light's colour and strength (0 below the horizon). */
  color: THREE.Color;
  intensity: number;
  /** The sky as an equirectangular image in three's layout (first row at the bottom), linear RGB; null when Sky is off. */
  texture: THREE.DataTexture | null;
  /**
   * The same sky as a Radiance .hdr for boa-ray's dome, in V-Ray's `spherical_vray` layout (first row at the top, and
   * mirrored left to right: three's azimuth turns from +X towards Max's −Y, V-Ray's towards +Y).
   */
  hdr: () => Uint8Array;
  /** Changes when the image does. */
  key: string;
}

// Perez's coefficients for luminance Y and chromaticity x, y, linear in turbidity (Preetham et al., table 2).
const perez = (T: number) => ({
  Y: [0.1787 * T - 1.463, -0.3554 * T + 0.4275, -0.0227 * T + 5.3251, 0.1206 * T - 2.5771, -0.067 * T + 0.3703],
  x: [-0.0193 * T - 0.2592, -0.0665 * T + 0.0008, -0.0004 * T + 0.2125, -0.0641 * T - 0.8989, -0.0033 * T + 0.0452],
  y: [-0.0167 * T - 0.2608, -0.095 * T + 0.0092, -0.0079 * T + 0.2102, -0.0441 * T - 1.6537, -0.0109 * T + 0.0529],
});
const F = ([A, B, C, D, E]: number[], cosTheta: number, gamma: number) =>
  (1 + A! * Math.exp(B! / Math.max(cosTheta, 0.01))) * (1 + C! * Math.exp(D! * gamma) + E! * Math.cos(gamma) ** 2);

/** Zenith luminance (kcd/m²) and chromaticity for a sun `theta` radians from the zenith. */
function zenith(T: number, theta: number) {
  const chi = (4 / 9 - T / 120) * (Math.PI - 2 * theta);
  const Y = (4.0453 * T - 4.971) * Math.tan(chi) - 0.2155 * T + 2.4192;
  const t3 = [theta ** 3, theta ** 2, theta, 1];
  const row = (m: number[][]) => [T * T, T, 1].reduce((sum, k, i) => sum + k * m[i]!.reduce((s, c, j) => s + c * t3[j]!, 0), 0);
  const x = row([
    [0.00166, -0.00375, 0.00209, 0],
    [-0.02903, 0.06377, -0.03202, 0.00394],
    [0.11693, -0.21196, 0.06052, 0.25886],
  ]);
  const y = row([
    [0.00275, -0.0061, 0.00317, 0],
    [-0.04214, 0.0897, -0.04153, 0.00516],
    [0.15346, -0.26756, 0.0667, 0.26688],
  ]);
  return { Y: Math.max(Y, 0), x, y };
}

/** CIE xyY to linear sRGB. */
function xyYToRgb(x: number, y: number, Y: number, out: number[]) {
  const X = (x * Y) / y;
  const Z = ((1 - x - y) * Y) / y;
  out[0] = Math.max(0, 3.2406 * X - 1.5372 * Y - 0.4986 * Z);
  out[1] = Math.max(0, -0.9689 * X + 1.8758 * Y + 0.0415 * Z);
  out[2] = Math.max(0, 0.0557 * X - 0.204 * Y + 1.057 * Z);
}

/** The sun's light through the atmosphere, per channel (680, 550 and 440 nm), for a sun `theta` from the zenith. */
function transmittance(T: number, theta: number): [number, number, number] {
  const deg = THREE.MathUtils.radToDeg(Math.min(theta, Math.PI / 2));
  // Kasten and Young's air mass.
  const m = 1 / (Math.cos(THREE.MathUtils.degToRad(deg)) + 0.50572 * (96.07995 - deg) ** -1.6364);
  const beta = 0.04608 * T - 0.04586;
  return [0.68, 0.55, 0.44].map((l) => Math.exp(-(0.008735 * l ** -4.08 + beta * l ** -1.3) * m)) as [number, number, number];
}

const made = new Map<string, SunAndSky>();

/**
 * The sun and sky for a Sun light's settings and the direction it shines (its −Z in the world, from its node's
 * matrix). Kept by settings and direction, to a quarter of a degree, so a light dragged round makes few images.
 *
 * For an app outside the studio: `params` are `intensity` (the sun's irradiance overhead, default 3), `turbidity` (haze,
 * 1.7 to 10, default 2.5), `sky` (false for the sun alone), `skyIntensity` (default 1) and `color` (a tint, "#rrggbb");
 * `shining` is the way the light travels, from the sun toward the ground, in three's axes. Put `texture` in
 * `scene.environment` (and the background) and a DirectionalLight with `color` and `intensity` pointing along `shining`,
 * in the raster view and the tracer's scene alike. The last 8 results are kept and an older one's texture is disposed:
 * ask again rather than hold one.
 */
export function sunAndSky(params: Params, shining: THREE.Vector3): SunAndSky {
  const toSun = shining.clone().negate().normalize();
  const T = THREE.MathUtils.clamp(num(params, "turbidity", 2.5), 1.7, 10);
  const intensity = num(params, "intensity", 3);
  const skyOn = params.sky !== false;
  const skyIntensity = num(params, "skyIntensity", 1);
  const tint = new THREE.Color(typeof params.color === "string" ? params.color : "#ffffff");
  const q = (v: number) => Math.round(v * 240) / 240;
  const key = [q(toSun.x), q(toSun.y), q(toSun.z), T, intensity, skyOn, skyIntensity, tint.getHexString()].join("/");
  const held = made.get(key);
  if (held) return held;

  const elevation = Math.asin(THREE.MathUtils.clamp(toSun.y, -1, 1));
  // Below the horizon the sun goes out and the sky fades through civil twilight (6°).
  const above = elevation > 0;
  const twilight = THREE.MathUtils.smoothstep(THREE.MathUtils.radToDeg(elevation), -6, 1);
  const thetaS = Math.PI / 2 - Math.max(elevation, THREE.MathUtils.degToRad(1));
  const t = transmittance(T, thetaS);
  const t0 = transmittance(T, 0)[1];
  // Overhead, the sun is Intensity in green; lower, each channel thins by its own depth.
  const color = new THREE.Color(t[0] / t0, t[1] / t0, t[2] / t0).multiply(tint);
  const sunIntensity = above ? intensity : 0;

  let texture: THREE.DataTexture | null = null;
  let rows: Float32Array | null = null;
  if (skyOn) {
    const c = perez(T);
    const z = zenith(T, thetaS);
    // Radiance in the light's units: Preetham's luminance over the sun's illuminance overhead, times Intensity.
    const k = ((z.Y * 1000) / (SOLAR_LUX * t0)) * intensity * skyIntensity * twilight;
    const fY = F(c.Y, 1, thetaS);
    const fx = F(c.x, 1, thetaS);
    const fy = F(c.y, 1, thetaS);
    const sun = toSun.clone().setY(Math.sin(Math.PI / 2 - thetaS)).normalize();
    // Rows bottom first, as three lays an equirectangular DataTexture (v = asin(y) / π + 0.5, u = atan2(z, x) / 2π + 0.5).
    rows = new Float32Array(WIDTH * HEIGHT * 4);
    const rgb = [0, 0, 0];
    const dir = new THREE.Vector3();
    let skyHorizontal = 0;
    for (let j = 0; j < HEIGHT; j++) {
      const v = (j + 0.5) / HEIGHT;
      const lat = (v - 0.5) * Math.PI;
      const sinLat = Math.sin(lat);
      const cosLat = Math.cos(lat);
      for (let i = 0; i < WIDTH; i++) {
        const o = (j * WIDTH + i) * 4;
        rows[o + 3] = 1;
        if (sinLat <= 0) continue;
        const phi = ((i + 0.5) / WIDTH - 0.5) * 2 * Math.PI;
        dir.set(Math.cos(phi) * cosLat, sinLat, Math.sin(phi) * cosLat);
        const gamma = Math.acos(THREE.MathUtils.clamp(dir.dot(sun), -1, 1));
        const Y = (k * F(c.Y, sinLat, gamma)) / fY;
        const x = (z.x * F(c.x, sinLat, gamma)) / fx;
        const y = (z.y * F(c.y, sinLat, gamma)) / fy;
        xyYToRgb(x, y, Y, rgb);
        rows.set(rgb, o);
        // The sky's light on the ground: radiance · cos · solid angle of the pixel.
        skyHorizontal += Y * sinLat * cosLat * (Math.PI / HEIGHT) * ((2 * Math.PI) / WIDTH);
      }
    }
    // Below the horizon, a grey ground lit by the sun and the sky.
    const ground = (GROUND_ALBEDO * (skyHorizontal + sunIntensity * Math.max(Math.sin(elevation), 0) * color.g)) / Math.PI;
    for (let j = 0; j < HEIGHT / 2; j++)
      for (let i = 0; i < WIDTH; i++) rows.set([ground * color.r, ground * color.g, ground * color.b], (j * WIDTH + i) * 4);
    texture = new THREE.DataTexture(rows, WIDTH, HEIGHT, THREE.RGBAFormat, THREE.FloatType);
    texture.mapping = THREE.EquirectangularReflectionMapping;
    texture.colorSpace = THREE.LinearSRGBColorSpace;
    texture.magFilter = texture.minFilter = THREE.LinearFilter;
    texture.needsUpdate = true;
  }
  let hdr: Uint8Array | null = null;
  const out: SunAndSky = {
    toSun,
    color,
    intensity: sunIntensity,
    texture,
    hdr: () => (hdr ??= rows ? radianceHdr(rows, WIDTH, HEIGHT) : new Uint8Array()),
    key,
  };
  // A few directions kept: a light being dragged makes many, and an image is 2 MB.
  if (made.size > 8) {
    const [oldest] = made.keys();
    made.get(oldest!)?.texture?.dispose();
    made.delete(oldest!);
  }
  made.set(key, out);
  return out;
}

/**
 * A Radiance .hdr from RGBA float rows laid bottom first, written top first as the format is, each scanline in the
 * adaptive RLE form (four channels apart, literal runs of up to 128): what every reader takes, where a flat file was
 * read wrong by boa-ray's (the image crate's) and the sky came out black.
 */
function radianceHdr(rows: Float32Array, width: number, height: number): Uint8Array {
  // Mirrored left to right (u → 1 − u) into V-Ray's layout: unmirrored, boa-ray showed the sky with east and west swapped,
  // the sun's glow where the views and MuTracer have blue sky.
  const header = new TextEncoder().encode(`#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y ${height} +X ${width}\n`);
  const out = new Uint8Array(header.length + height * (4 + width * 4 + 4 * Math.ceil(width / 128)));
  out.set(header);
  let o = header.length;
  const line = [new Uint8Array(width), new Uint8Array(width), new Uint8Array(width), new Uint8Array(width)];
  for (let j = height - 1; j >= 0; j--) {
    for (let i = 0; i < width; i++) {
      const p = (j * width + (width - 1 - i)) * 4;
      const r = rows[p]!;
      const g = rows[p + 1]!;
      const b = rows[p + 2]!;
      const m = Math.max(r, g, b);
      if (m < 1e-32) {
        line[0]![i] = line[1]![i] = line[2]![i] = line[3]![i] = 0;
        continue;
      }
      const e = Math.ceil(Math.log2(m) + 1e-9);
      const scale = 256 / 2 ** e;
      line[0]![i] = Math.min(255, Math.floor(r * scale));
      line[1]![i] = Math.min(255, Math.floor(g * scale));
      line[2]![i] = Math.min(255, Math.floor(b * scale));
      line[3]![i] = e + 128;
    }
    out[o++] = 2;
    out[o++] = 2;
    out[o++] = width >> 8;
    out[o++] = width & 255;
    for (const channel of line)
      for (let i = 0; i < width; i += 128) {
        const n = Math.min(128, width - i);
        out[o++] = n;
        out.set(channel.subarray(i, i + n), o);
        o += n;
      }
  }
  return out.subarray(0, o);
}

/** Which way a light shines in the world: its own −Z through its node's matrix. */
export const shiningOf = (space: THREE.Matrix4) => new THREE.Vector3(0, 0, -1).transformDirection(space);

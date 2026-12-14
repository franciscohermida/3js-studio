// The views' look, for a tracer drawing in a view (ActiveShade): the light at the scene's view exposure, then three's
// NeutralToneMapping (Khronos PBR Neutral), then sRGB. The views scale their lights by the exposure and tone map with
// Neutral; a traced view without the same showed the linear image cut at 1, brighter or darker than the view it
// replaced and with its highlights flat. Captures for the Frame Window stay linear: its corrections come after.

const START = 0.8 - 0.04;
const DESATURATION = 0.15;

/** Khronos PBR Neutral on a linear colour, as three's NeutralToneMapping: identity below 0.76, a soft shoulder above. */
export function neutral(rgb: [number, number, number]): [number, number, number] {
  let [r, g, b] = rgb;
  const x = Math.min(r, g, b);
  const offset = x < 0.08 ? x - 6.25 * x * x : 0.04;
  r -= offset;
  g -= offset;
  b -= offset;
  const peak = Math.max(r, g, b);
  if (peak < START) return [r, g, b];
  const d = 1 - START;
  const newPeak = 1 - (d * d) / (peak + d - START);
  const k = newPeak / peak;
  const mix = 1 - 1 / (DESATURATION * (peak - newPeak) + 1);
  return [r * k * (1 - mix) + newPeak * mix, g * k * (1 - mix) + newPeak * mix, b * k * (1 - mix) + newPeak * mix];
}

/** The same curve in WGSL, with sRGB both ways. */
export const NEUTRAL_WGSL = /* wgsl */ `
fn srgbToLinear(c: vec3f) -> vec3f {
  let a = max(c, vec3f(0.0));
  return select(pow((a + 0.055) / 1.055, vec3f(2.4)), a / 12.92, a <= vec3f(0.04045));
}
fn linearToSrgbEncoded(c: vec3f) -> vec3f {
  let a = max(c, vec3f(0.0));
  return select(1.055 * pow(a, vec3f(1.0 / 2.4)) - 0.055, a * 12.92, a <= vec3f(0.0031308));
}
fn neutralToneMap(input: vec3f) -> vec3f {
  let x = min(input.r, min(input.g, input.b));
  let offset = select(0.04, x - 6.25 * x * x, x < 0.08);
  var color = input - offset;
  let peak = max(color.r, max(color.g, color.b));
  if (peak < ${START}) { return color; }
  let d = 1.0 - ${START};
  let newPeak = 1.0 - d * d / (peak + d - ${START});
  color *= newPeak / peak;
  let g = 1.0 - 1.0 / (${DESATURATION} * (peak - newPeak) + 1.0);
  return mix(color, vec3f(newPeak), g);
}
`;

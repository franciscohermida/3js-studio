// The Code Map: a map written as one WGSL function, for what no other map or node does. It is shader source kept as
// data and run on the GPU only, so a scene that carries one runs no code in the page. The views and cooked games draw
// it live (three's `wgslFn`); the path tracers get its result baked (the material bake), as they can't run code.
//
// The function comes first; helper functions may follow it. Its parameters are taken by name, any of:
//   uv: vec2f    the surface's UVs (map channel 1)
//   p: vec3f     the point in the object's own space (Max's axes as the object's: Z up)
//   wp: vec3f    the point in the world
//   n: vec3f     the surface normal in the world
//   time: f32    the scene's time in seconds (the timeline's frame over its rate), so a rendered sequence animates
//   a, b: vec3f  two colours of its own, each a map slot
//   x, y: f32    two numbers of its own, each a map slot
// and it returns vec3f (a colour; a number slot reads its luminance) or f32 (a grey).

/** The parameters a code map's function may take, by name, with their WGSL types. */
export const CODE_MAP_INPUTS: Record<string, readonly string[]> = {
  uv: ["vec2f", "vec2<f32>"],
  p: ["vec3f", "vec3<f32>"],
  wp: ["vec3f", "vec3<f32>"],
  n: ["vec3f", "vec3<f32>"],
  time: ["f32"],
  a: ["vec3f", "vec3<f32>"],
  b: ["vec3f", "vec3<f32>"],
  x: ["f32"],
  y: ["f32"],
};

/** What a new code map holds: stripes between its two colours, X of them across the UVs, moving at Y per second. */
export const CODE_MAP_DEFAULT = `fn map(uv: vec2f, time: f32, a: vec3f, b: vec3f, x: f32, y: f32) -> vec3f {
  let t = 0.5 + 0.5 * sin((uv.x + uv.y) * x * 6.2831853 + time * y);
  return mix(a, b, t);
}`;

/** The function's declaration as three reads it: after any leading comments, the first `fn`. */
const DECLARATION = /^fn\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([\s\S]*?)\)\s*->\s*([A-Za-z0-9_<>]+)/;

/**
 * Why a code map's function can't be drawn, or null: the declaration's shape, its parameters' names and types, its
 * return type, and balanced braces. Errors inside the body are the GPU compiler's, found when it draws.
 */
export function codeMapProblem(code: string): string | null {
  const source = code.replace(/^(?:\s*\/\/[^\r\n]*|\s*\/\*[\s\S]*?\*\/|\s*)+/, "");
  const found = source.match(DECLARATION);
  if (!found) return "A code map is one WGSL function first, as fn name(uv: vec2f, …) -> vec3f { … }, with any helpers after it.";
  const returns = found[3]!;
  if (!["vec3f", "vec3<f32>", "f32"].includes(returns)) return `The function returns ${returns}: a code map returns vec3f (a colour) or f32 (a grey).`;
  for (const param of found[2]!.split(",").map((s) => s.trim()).filter(Boolean)) {
    const [name, type] = param.split(":").map((s) => s.trim());
    const types = CODE_MAP_INPUTS[name ?? ""];
    if (!types) return `The function takes ${name}, which a code map doesn't give: it may take ${Object.keys(CODE_MAP_INPUTS).join(", ")}.`;
    if (!types.includes(type ?? "")) return `${name} is ${types[0]}, not ${type}.`;
  }
  let depth = 0;
  for (const c of source) {
    if (c === "{") depth++;
    else if (c === "}" && --depth < 0) break;
  }
  if (depth !== 0) return "The function's braces don't balance.";
  return null;
}

/** Whether the function returns a single number (drawn as a grey). */
export const codeMapReturnsFloat = (code: string) => /\)\s*->\s*f32\b/.test(code.replace(/^(?:\s*\/\/[^\r\n]*|\s*\/\*[\s\S]*?\*\/|\s*)+/, "").split("{")[0] ?? "");

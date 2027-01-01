// A Code Map's own inputs (@3js-studio/materials, codeMap.ts): the parameters of its function that aren't the surface's, read
// from its text, with what the text can't say beside it in the map's settings. Here, free of three.js, so that the panels,
// the shaders, the script API and its sandbox read the same inputs from the same record.
//
// A map's settings (`params`) hold its function (`code`), each input's value under the input's own name (`wear`), and
// `inputs`: an entry by name, { label, default, min, max }, every part of it optional. A name the function stops taking keeps
// its value, its entry and its wire in the record, unread: written back, it is as it was.
import type { Params, Value } from "./document.ts";

/** What the surface gives a function, by name, with the WGSL types it may be written as. */
export const SURFACE_INPUTS: Record<string, readonly string[]> = {
  uv: ["vec2f", "vec2<f32>"],
  p: ["vec3f", "vec3<f32>"],
  wp: ["vec3f", "vec3<f32>"],
  n: ["vec3f", "vec3<f32>"],
  px: ["f32"],
  time: ["f32"],
};
/** The types an input of its own may have, by what it holds. */
const OWN_TYPES: Record<"color" | "number", readonly string[]> = { color: ["vec3f", "vec3<f32>"], number: ["f32"] };
/** Four inputs every scene knew before a function could name its own: their types are fixed, and so is what they start at. */
const FIRST: Record<string, { kind: "color" | "number"; default: string | number }> = {
  a: { kind: "color", default: "#1a1a1a" },
  b: { kind: "color", default: "#e0e0e0" },
  x: { kind: "number", default: 4 },
  y: { kind: "number", default: 1 },
};

/** The most inputs of its own a function may name beside `a`, `b`, `x` and `y`, and the most of a map's inputs, those four counted, that may be wired: boa-ray's limits too. */
export const MOST_OWN_INPUTS = 16;
export const MOST_WIRED_INPUTS = 8;

/** An input of a Code Map as its panel shows it and its shader reads it. */
export interface CodeInput {
  name: string;
  kind: "color" | "number";
  label: string;
  default: string | number;
  min?: number;
  max?: number;
  /** Its range is only what a number starts with, nobody gave it: a drag keeps to it, a value typed or set may be past it. */
  loose?: boolean;
}

/** What a new code map holds, and one whose record has no function: stripes between its two colours, X of them across the UVs, moving at Y per second. */
export const CODE_MAP_DEFAULT = `fn map(uv: vec2f, time: f32, a: vec3f, b: vec3f, x: f32, y: f32) -> vec3f {
  let t = 0.5 + 0.5 * sin((uv.x + uv.y) * x * 6.2831853 + time * y);
  return mix(a, b, t);
}`;
/** A map's function as its settings hold it. */
export const codeText = (params: Params): string => (typeof params.code === "string" ? params.code : CODE_MAP_DEFAULT);

const LINE_END = /[\n\v\f\r\u0085\u2028\u2029]/;
/** WGSL text with its comments as spaces, every character left in its place. A line comment ends where WGSL's do, at more than a new line; block comments nest. */
export function withoutComments(text: string): string {
  if (!text.includes("/")) return text;
  const out: string[] = [];
  let from = 0;
  for (let k = text.indexOf("/"); k >= 0; k = text.indexOf("/", k)) {
    const next = text[k + 1];
    if (next !== "/" && next !== "*") {
      k++;
      continue;
    }
    let end = k + 2;
    if (next === "/") while (end < text.length && !LINE_END.test(text[end]!)) end++;
    else
      for (let deep = 1; deep > 0 && end < text.length; ) {
        const two = text[end] + (text[end + 1] ?? "");
        if (two === "/*") deep++;
        else if (two === "*/") deep--;
        end += two === "/*" || two === "*/" ? 2 : 1;
      }
    out.push(text.slice(from, k), text.slice(k, end).replace(/[^\n]/g, " "));
    from = k = end;
  }
  return out.join("") + text.slice(from);
}

/** The function's declaration as three reads it: after any leading comments, the first `fn`. */
const DECLARATION = /^fn\s+([A-Za-z_]\w*)\s*\(([\s\S]*?)\)\s*->\s*([A-Za-z0-9_<>]+)/;

/** The first function's name, its parameters as written and its return type; null when the text doesn't begin with one. */
export function codeSignature(code: string): { name: string; params: { name: string; type: string }[]; returns: string } | null {
  const found = withoutComments(code).trimStart().match(DECLARATION);
  if (!found) return null;
  const params = found[2]!.split(",").map((s) => s.trim()).filter(Boolean).map((param) => {
    const [name = "", type = ""] = param.split(":").map((s) => s.trim());
    return { name, type };
  });
  return { name: found[1]!, params, returns: found[3]! };
}

/** Why a name can't be an input's, or null. */
function nameProblem(name: string): string | null {
  if (name === "eye") return "eye is kept for the direction to the eye, which a code map isn't given yet";
  // Its settings are kept by these names, beside its inputs' values.
  if (name === "code" || name === "inputs") return `${name} is the map's own setting`;
  if (name in Object.prototype || !/^[A-Za-z_]\w*$/.test(name)) return `${name || "an empty name"} can't be an input's name`;
  return null;
}

/** What is wrong with the parameters a function takes, or null. */
export function parametersProblem(code: string): string | null {
  let own = 0;
  for (const { name, type } of codeSignature(code)?.params ?? []) {
    const surface = Object.hasOwn(SURFACE_INPUTS, name) ? SURFACE_INPUTS[name] : undefined;
    const first = Object.hasOwn(FIRST, name) ? OWN_TYPES[FIRST[name]!.kind] : undefined;
    const types = surface ?? first;
    if (types && !types.includes(type)) return `${name} is ${types[0]}, not ${type || "without a type"}.`;
    if (types) continue;
    const wrong = nameProblem(name);
    if (wrong) return `The function takes ${name}, but ${wrong}: give the input another name.`;
    if (!kindOf(name, type)) return `The input ${name} is ${type || "without a type"}: an input is vec3f (a colour, or three numbers) or f32 (a number).`;
    if (++own > MOST_OWN_INPUTS) return `The function names more than ${MOST_OWN_INPUTS} inputs of its own (beside a, b, x and y): ${name} is one too many.`;
  }
  return null;
}

function kindOf(name: string, type: string): CodeInput["kind"] | null {
  const kind = OWN_TYPES.color.includes(type) ? "color" : OWN_TYPES.number.includes(type) ? "number" : null;
  return Object.hasOwn(FIRST, name) && FIRST[name]!.kind !== kind ? null : kind;
}

/** "wornEdge" and "worn_edge" as a person reads them: "Worn Edge". */
const labelOf = (name: string): string =>
  name.replace(/_+/g, " ").replace(/([a-z\d])([A-Z])/g, "$1 $2").trim().replace(/(^|\s)[a-z]/g, (c) => c.toUpperCase()) || name;

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
/** Three numbers as they are, "0.5, 0, -1": what a `vec3f` holds that no "#rrggbb" can say (a direction, an offset, a colour above 1). */
export const isTriple = (v: unknown): v is string => typeof v === "string" && v.split(",").length === 3 && v.split(",").every((x) => x.trim() !== "" && Number.isFinite(Number(x)));
/** Whether a value is one an input of this kind can hold. */
const fits = (kind: CodeInput["kind"], v: unknown): v is string | number => (kind === "number" ? isNumber(v) : isTriple(v) || (typeof v === "string" && /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(v)));

/** Every input whose name and type can be read, in the function's order: a mistake elsewhere in the text loses none. `code`: the function, when it isn't the settings' own (an earlier version still drawn). */
export function codeInputs(params: Params, code = codeText(params)): CodeInput[] {
  const out: CodeInput[] = [];
  let own = 0;
  for (const { name, type } of codeSignature(code)?.params ?? []) {
    if (Object.hasOwn(SURFACE_INPUTS, name) || nameProblem(name) || out.some((i) => i.name === name)) continue;
    const kind = kindOf(name, type);
    if (!kind) continue;
    const first = Object.hasOwn(FIRST, name) ? FIRST[name] : undefined;
    if (!first && ++own > MOST_OWN_INPUTS) break;
    const entry = isRecord(params.inputs) && Object.hasOwn(params.inputs, name) && isRecord(params.inputs[name]) ? params.inputs[name] : {};
    const label = typeof entry.label === "string" && entry.label.trim() ? entry.label.trim() : labelOf(name);
    if (kind === "color") {
      out.push({ name, kind, label, default: fits(kind, entry.default) ? entry.default : (first?.default ?? "#808080") });
      continue;
    }
    const [min, max] = [isNumber(entry.min) ? entry.min : undefined, isNumber(entry.max) ? entry.max : undefined];
    // Half way along the range it was given, or as near 0 to 1 as that leaves.
    const start = isNumber(entry.default) ? entry.default : ((first?.default as number | undefined) ?? (min !== undefined && max !== undefined ? (min + max) / 2 : Math.min(max ?? Infinity, Math.max(min ?? -Infinity, 0.5))));
    const given = min !== undefined || max !== undefined;
    if (given) out.push({ name, kind, label, default: Math.min(max ?? Infinity, Math.max(min ?? -Infinity, start)), ...(min !== undefined && { min }), ...(max !== undefined && { max }) });
    else out.push({ name, kind, label, default: start, ...(!first && { min: Math.min(0, start), max: Math.max(1, start), loose: true }) });
  }
  return out;
}

/** An input's value: the map's own, or its default where the map has none, or one of another kind (a number once a colour). */
export function codeInputValue(params: Params, input: CodeInput): string | number {
  const value = Object.hasOwn(params, input.name) ? params[input.name] : undefined;
  // A number kept as text, as a script could once leave one.
  if (input.kind === "number" && typeof value === "string" && value.trim() && Number.isFinite(Number(value))) return Number(value);
  // `a` and `b` have always read a number as a grey, as it is.
  if ((input.name === "a" || input.name === "b") && (isNumber(value) || (typeof value === "string" && value.trim() && Number.isFinite(Number(value))))) return Array(3).fill(Number(value)).join(", ");
  return fits(input.kind, value) ? value : input.default;
}

/** The inputs of a map that are wired and read, in the function's order (past the most there may be, one stands at its own value), and those left out. */
export function codeWires(maps: Record<string, Value>, inputs: readonly CodeInput[]): { read: CodeInput[]; past: CodeInput[] } {
  const wired = inputs.filter((i) => Object.hasOwn(maps, i.name) && !!maps[i.name]);
  return { read: wired.slice(0, MOST_WIRED_INPUTS), past: wired.slice(MOST_WIRED_INPUTS) };
}

/** Said of a map with more inputs wired than are read; null for any other. */
export function wiresProblem(map: { params: Params; maps: Record<string, Value> }): string | null {
  const { read, past } = codeWires(map.maps, codeInputs(map.params));
  return past.length ? `${read.length + past.length} of its inputs are wired, and a code map reads ${MOST_WIRED_INPUTS} at most: ${past.map((i) => i.name).join(", ")} ${past.length > 1 ? "are" : "is"} at ${past.length > 1 ? "their" : "its"} own value.` : null;
}

/** The wires a map keeps for names its function doesn't take now. */
export const wiresKept = (map: { params: Params; maps: Record<string, Value> }): string[] => {
  const inputs = codeInputs(map.params);
  return Object.keys(map.maps).filter((name) => map.maps[name] && !inputs.some((i) => i.name === name));
};

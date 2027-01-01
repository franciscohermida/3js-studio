// A Code Map as boa-ray's BoaCodeMap plugin takes it: the function's text, and which of the map's inputs each of the plugin's
// settings holds. Two writers stand here. `namedForRay` is the form agreed with boa-ray, an input's value as `in_<name>`.
// `constantForRay` is what goes out until boa-ray reads that: it knows `a`, `b`, `x` and `y` alone, so a value nothing is wired
// into is written into the function, and a wired one goes through one of the four that the function leaves free.
//
// When boa-ray reads `in_<name>`: point `codeMapForRay` at `namedForRay`, and delete `constantForRay`, `rayRefuses` and `before`.
import { type CodeInput, codeSignature, codeWires } from "@3js-studio/scene";
import type { MapRecord } from "@3js-studio/scene";
import { codeMapSource, declaredNames } from "./codeMap.ts";

/** An input of the function, with its value (linear, a number three times) where no map is wired into it. */
export interface RayInput extends Pick<CodeInput, "name" | "kind"> {
  value?: readonly [number, number, number];
}
export interface RayCodeMap {
  /** The function whole by itself, as the file beside the scene holds it. */
  source: string;
  /** The plugin's settings that hold an input, each with the input's name. */
  settings: [setting: string, input: string][];
  /** How many characters stand before the author's own on the first line. */
  before: number;
}

const FOUR = ["a", "b", "x", "y"];
/** The four first, in their order, then the function's own. */
const ordered = <T extends { name: string }>(inputs: readonly T[]): T[] => [...FOUR.flatMap((name) => inputs.filter((i) => i.name === name)), ...inputs.filter((i) => !FOUR.includes(i.name))];

export function namedForRay(code: string, inputs: readonly RayInput[]): RayCodeMap {
  return { source: codeMapSource(code), settings: ordered(inputs).map(({ name }) => [FOUR.includes(name) ? name : `in_${name}`, name]), before: 0 };
}

/** A number as WGSL has it, to the last bit an f32 holds. */
function literal(value: number): string {
  const v = Math.fround(Math.min(3.4028234e38, Math.max(-3.4028234e38, Number.isFinite(value) ? value : 0)));
  const text = String(v);
  return /[.e]/.test(text) ? text : `${text}.0`;
}

/** Which of the four each wired input goes through; the ones there is no room for. */
function through(code: string, inputs: readonly Pick<CodeInput, "name" | "kind">[], wired: (name: string) => boolean) {
  // One the text declares for itself, beside the function, can't be a parameter's name as well.
  const taken = new Set([...declaredNames(code), ...inputs.map((i) => i.name)]);
  const free = { color: ["a", "b"].filter((n) => !taken.has(n)), number: ["x", "y"].filter((n) => !taken.has(n)) };
  const by = new Map<string, string>();
  const past: Pick<CodeInput, "name" | "kind">[] = [];
  for (const i of inputs) {
    if (FOUR.includes(i.name) || !wired(i.name)) continue;
    const setting = free[i.kind].shift();
    if (setting) by.set(i.name, setting);
    else past.push(i);
  }
  return { by, past };
}

/** Null where the function wires more of its inputs than the four can carry (`rayRefuses` says which). */
export function constantForRay(code: string, inputs: readonly RayInput[]): RayCodeMap | null {
  const own = inputs.filter((i) => !FOUR.includes(i.name));
  if (!own.length) return namedForRay(code, inputs);
  const { by, past } = through(code, inputs, (name) => !inputs.find((i) => i.name === name)?.value);
  if (past.length) return null;
  const { name, params, returns } = codeSignature(code)!;
  const taken: string[] = [];
  const given = params.map((p) => {
    const input = own.find((i) => i.name === p.name);
    const setting = input && by.get(p.name);
    if (!input || setting) taken.push(`${setting ?? p.name}: ${p.type}`);
    if (!input) return p.name;
    if (setting) return setting;
    const [r, g, b] = input.value!;
    return input.kind === "number" ? literal(r) : `vec3f(${[r, g, b].map(literal).join(", ")})`;
  });
  const source = codeMapSource(code);
  // A name nothing in the text has (boa-ray takes none that begins with cm_).
  let outer = "with_values";
  const names = declaredNames(source);
  while (names.has(outer)) outer += "_";
  // In front, on the author's first line, so that every line keeps its number.
  const front = `fn ${outer}(${taken.join(", ")}) -> ${returns} { return ${name}(${given.join(", ")}); } `;
  // A function the library also names has been given another name there.
  const called = codeSignature(source)!.name;
  const settings = ordered(inputs).flatMap((i): [string, string][] => (FOUR.includes(i.name) ? [[i.name, i.name]] : by.has(i.name) ? [[by.get(i.name)!, i.name]] : []));
  return { source: (called === name ? front : front.replace(`return ${name}(`, `return ${called}(`)) + source, settings, before: front.length };
}

/** The writer in use. */
export const codeMapForRay: (code: string, inputs: readonly RayInput[]) => RayCodeMap | null = constantForRay;

/** Why boa-ray can't be given a map as it is wired, said before a render; null when it can. */
export function rayRefuses(map: Pick<MapRecord, "maps">, code: string, inputs: readonly CodeInput[]): string | null {
  const wired = new Set(codeWires(map.maps, inputs).read.map((i) => i.name));
  const { past } = through(code, inputs, (name) => wired.has(name));
  return past.length ? `boa-ray can't be given the map${past.length > 1 ? "s" : ""} wired into ${past.map((i) => i.name).join(", ")}: for now it takes two wired colours and two wired numbers of a Code Map, less those of a, b, x and y the function uses itself` : null;
}

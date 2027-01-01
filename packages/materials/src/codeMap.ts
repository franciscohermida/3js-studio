// The Code Map: a map written as one WGSL function, for what no other map or node does. It is shader source kept as
// data and run on the GPU only, so a scene that carries one runs no code in the page. The views and cooked games draw
// it live (three's `wgslFn`); boa-ray builds to the same form; what can't run code gets its result baked (the material bake).
//
// The function comes first; helper functions, structs and `const`s may follow it. Its parameters are taken by name, any of:
//   uv: vec2f    the surface's UVs (map channel 1)
//   p: vec3f     the point in the object's own space (Max's axes as the object's: Z up), in the scene's unit; in a scene
//                placed inside another, the inner object's own, in the inner scene's unit, wherever and however large it is placed
//   wp: vec3f    the point in the world, on Max's axes: Z up
//   n: vec3f     the surface normal in the world, on Max's axes: n.z is 1 where it faces up
//   px: f32      how wide a pixel is on the surface, in p's unit: detail finer than it should fade to its mean, or it
//                shimmers far away. 0 where a renderer's samples do the smoothing: then the function gives its full detail,
//                so it never divides by it
//   time: f32    the scene's time in seconds (the timeline's frame over its rate), so a rendered sequence animates
// and inputs of its own, by names of its own: `paint: vec3f` (a colour, or three numbers as they are, "0.5, 0, -1") and `wear: f32`, each a map slot too.
// What the text can't say of one (its label, default, smallest and largest value) stands beside the code in the map's settings
// (codeInputs.ts, @3js-studio/scene), and so does its value: the shader is given it, so changing it compiles nothing.
//   a, b: vec3f and x, y: f32 are inputs like any other, with the defaults every scene knew before there were names.
// It returns vec3f (a colour; a number slot reads its luminance) or f32 (a grey). In a bump slot the number is a height
// in the scene's unit, times the slot's amount.
//
// It may call the function library (codeLibrary.ts) by name. A renderer is given `codeMapSource`: the function with the
// library's functions it calls after it, whole by itself.
//
// Every renderer must draw it alike, so it can't read neighbouring pixels (derivatives, fwidth), textures, or anything
// outside itself, and its loops end: past LOOP_TURNS turns in one evaluation it draws magenta (a number: 1).
import { codeSignature, parametersProblem, withoutComments } from "@3js-studio/scene";
import { LIBRARY, type LibraryFunction } from "./codeLibrary.ts";

/** The most loop turns one evaluation may take, as boa-ray counts them. */
export const LOOP_TURNS = 4096;

/** The longest text a code map may hold, and the most times its functions may call one another in one evaluation. */
export const CODE_MAP_LONGEST = 65_536;
const CALLS = 4096;

/** What is wrong with a code map's function, at its own line and column (from 1) where that is known. */
export interface CodeMapProblem {
  reason: string;
  line?: number;
  column?: number;
}

/** A problem as a person or an agent reads it: its place, the reason, and the line itself. */
export function problemText(code: string, problem: CodeMapProblem): string {
  if (!problem.line) return problem.reason;
  const line = code.split("\n")[problem.line - 1]?.trim();
  return `line ${problem.line}${problem.column ? `, column ${problem.column}` : ""}: ${problem.reason}${line ? `\n  ${line}` : ""}`;
}

// ---- reading the text

interface Token {
  text: string;
  at: number;
  /** How many braces, brackets and parentheses it stands in (an opening one counts as outside itself). */
  depth: number;
  word: boolean;
}

/** The text's words, numbers and signs, comments left out. */
function tokensOf(code: string): Token[] {
  const out: Token[] = [];
  let depth = 0;
  for (const found of withoutComments(code).matchAll(/[A-Za-z_]\w*|\d[\w.]*|\S/g)) {
    const text = found[0];
    if (/^[)\]}]$/.test(text)) depth--;
    out.push({ text, at: found.index, depth, word: /^[A-Za-z_]/.test(text) });
    if (/^[([{]$/.test(text)) depth++;
  }
  return out;
}

const placeOf = (code: string, at: number): { line: number; column: number } => {
  const before = code.slice(0, at).split("\n");
  return { line: before.length, column: before.at(-1)!.length + 1 };
};

/** The names a text declares outside its functions: functions, constants, structs, aliases. */
function declared(tokens: Token[]): Set<string> {
  const names = new Set<string>();
  tokens.forEach((t, k) => {
    if (t.depth === 0 && /^(fn|const|struct|alias)$/.test(t.text) && tokens[k + 1]?.word) names.add(tokens[k + 1]!.text);
  });
  return names;
}

/** The names a text declares beside its functions' insides. */
export const declaredNames = (code: string): Set<string> => declared(tokensOf(code));

/** What reads the pixels beside it, a texture, or time and place a path tracer has none of. */
const OUTSIDE = /^(dpdx|dpdy|fwidth|dpdxCoarse|dpdyCoarse|fwidthCoarse|dpdxFine|dpdyFine|fwidthFine|texture\w+|\w+Barrier|atomic\w+|workgroupUniformLoad)$/;

/** How many calls one evaluation makes among the text's own functions, each loop counted once; a function that calls itself is the compiler's to refuse. */
function callsMade(tokens: Token[]): number {
  const calls = new Map<string, string[]>();
  let within: string[] = [];
  tokens.forEach((t, k) => {
    if (t.depth === 0 && t.text === "fn") calls.set(tokens[k + 1]?.text ?? "", (within = []));
    else if (t.word && tokens[k + 1]?.text === "(" && tokens[k - 1]?.text !== "fn") within.push(t.text);
  });
  const made = new Map<string, number>();
  const count = (name: string): number => {
    const known = made.get(name);
    if (known !== undefined) return known;
    made.set(name, 1);
    const n = 1 + (calls.get(name) ?? []).reduce((sum, callee) => sum + (calls.has(callee) ? count(callee) : 0), 0);
    made.set(name, n);
    return n;
  };
  return Math.max(0, ...[...calls.keys()].map(count));
}

/**
 * Why a code map's function can't be drawn, as far as its text says it, or null: the declaration's shape, its parameters'
 * names and types, its return type, what it may not use, and balanced braces. Errors inside the body are the GPU
 * compiler's (codeMapCheck.ts).
 */
export function codeMapProblem(code: string): CodeMapProblem | null {
  if (code.length > CODE_MAP_LONGEST) return { reason: `A code map holds at most ${CODE_MAP_LONGEST} characters, and this is ${code.length}.` };
  const bare = withoutComments(code);
  const start = placeOf(code, bare.length - bare.trimStart().length);
  const signature = codeSignature(code);
  if (!signature) return { ...start, reason: "A code map is one WGSL function first, as fn name(uv: vec2f, …) -> vec3f { … }, with any helpers after it." };
  if (!["vec3f", "vec3<f32>", "f32"].includes(signature.returns)) return { ...start, reason: `The function returns ${signature.returns}: a code map returns vec3f (a colour) or f32 (a grey).` };
  const wrong = parametersProblem(code);
  if (wrong) return { ...start, reason: wrong };
  // WGSL has letters and spaces this doesn't read as such: it would miss a name or a loop the compiler sees.
  const strange = bare.search(/[^\t\n\r\x20-\x7e]/);
  if (strange >= 0) return { ...placeOf(code, strange), reason: `Outside comments a code map is written in plain ASCII, without U+${bare.codePointAt(strange)!.toString(16).toUpperCase().padStart(4, "0")}.` };
  const tokens = tokensOf(code);
  const own = declared(tokens);
  const both = codeMapInputs(code).find((name) => own.has(name));
  if (both) return { ...start, reason: `${both} is an input of the function and a name declared beside it: give one of them another name.` };
  for (const [k, t] of tokens.entries()) {
    if (t.depth < 0) return { ...placeOf(code, t.at), reason: `This ${t.text} closes nothing.` };
    if (OUTSIDE.test(t.text) && !own.has(t.text) && tokens[k + 1]?.text === "(") return { ...placeOf(code, t.at), reason: `A code map can't use ${t.text}: it sees one point, not the pixels beside it or a texture. For how wide a pixel is, take px: f32.` };
    if (/^cm_/.test(t.text)) return { ...placeOf(code, t.at), reason: `Names that begin with cm_ are the studio's own: call ${t.text} something else.` };
    if (t.text === "discard" || t.text === "@") return { ...placeOf(code, t.at), reason: `A code map can't use ${t.text}.` };
    if (t.depth === 0 && /^(var|override|enable|requires|diagnostic)$/.test(t.text)) return { ...placeOf(code, t.at), reason: `Outside its functions a code map may only declare fn, const, struct and alias, not ${t.text}.` };
  }
  let open: Token[] = [];
  for (const t of tokens) {
    if (/^[([{]$/.test(t.text)) open.push(t);
    else if (/^[)\]}]$/.test(t.text)) open = open.slice(0, -1);
  }
  if (open.length) return { ...placeOf(code, open.at(-1)!.at), reason: `This ${open.at(-1)!.text} is never closed.` };
  const calls = callsMade(tokens);
  if (calls > CALLS) return { ...start, reason: `Its functions call one another ${calls} times for one point: at most ${CALLS}.` };
  return null;
}

/** Whether the function returns a single number (drawn as a grey). */
export const codeMapReturnsFloat = (code: string) => codeSignature(code)?.returns === "f32";

/** The function's own name. */
export const codeMapName = (code: string): string => codeSignature(code)?.name ?? "map";

/** The parameters its function takes, by name: the surface's and its own. */
export const codeMapInputs = (code: string): string[] => (codeSignature(code)?.params ?? []).map((p) => p.name);

// ---- with the library

const byName = new Map(LIBRARY.map((f) => [f.name, f]));

/** The library's functions a text calls, with what those call, in the library's order. Its own of the same name stands. */
export function libraryUsed(code: string): LibraryFunction[] {
  const tokens = tokensOf(code);
  const own = declared(tokens);
  const used = new Set<string>();
  const take = (name: string) => {
    const found = byName.get(name);
    if (!found || used.has(name)) return;
    used.add(name);
    found.uses.forEach(take);
  };
  for (const t of tokens) if (t.word && !own.has(t.text)) take(t.text);
  return LIBRARY.filter((f) => used.has(f.name));
}

/** The text with names it declares changed (`to` gives each its new one), wherever they are used; a struct's member isn't one. */
function renamed(code: string, names: Set<string>, to: (name: string) => string): string {
  if (!names.size) return code;
  const tokens = tokensOf(code);
  let out = "";
  let from = 0;
  let struct = false;
  tokens.forEach((t, k) => {
    if (t.depth === 0 && t.text !== "{") struct = t.text === "struct" || (struct && t.word);
    if (!t.word || !names.has(t.text) || tokens[k - 1]?.text === "." || (struct && t.depth === 1 && tokens[k + 1]?.text === ":")) return;
    out += code.slice(from, t.at) + to(t.text);
    from = t.at + t.text.length;
  });
  return out + code.slice(from);
}

/**
 * The function whole by itself, as a renderer takes it: the text as written, then the library's functions it calls. Its
 * lines are the person's own, so a compiler's line is theirs. A name of its own that a library function it calls also
 * needs is given an underscore.
 */
export function codeMapSource(code: string): string {
  const library = libraryUsed(code);
  const own = declared(tokensOf(code));
  const clash = new Set(library.map((f) => f.name).filter((name) => own.has(name)));
  return [renamed(code, clash, (name) => `${name}_`), ...library.map((f) => f.source)].join("\n");
}

const hashOf = (text: string): string => {
  let h = 0x811c9dc5;
  for (let k = 0; k < text.length; k++) h = Math.imul(h ^ text.charCodeAt(k), 0x01000193);
  return (h >>> 0).toString(36);
};

/** The text with every loop counted, so none goes on for ever: `turns` past the most breaks out of it. */
function loopsBounded(code: string, turns: string): { code: string; counted: boolean } {
  const tokens = tokensOf(code);
  const inserts: number[] = [];
  tokens.forEach((t, k) => {
    if (!/^(for|while|loop)$/.test(t.text)) return;
    // The body's brace: the next one at the loop's own depth.
    const body = tokens.findIndex((b, j) => j > k && b.depth === t.depth && b.text === "{");
    if (body < 0) return;
    inserts.push(tokens[body]!.at + 1);
  });
  let out = "";
  let from = 0;
  for (const at of inserts.sort((a, b) => a - b)) {
    out += `${code.slice(from, at)} ${turns} += 1; if (${turns} > ${LOOP_TURNS}) { break; }`;
    from = at;
  }
  return { code: out + code.slice(from), counted: inserts.length > 0 };
}

/**
 * The function ready to stand in a larger shader beside others: every name it declares its own (two maps may each have a
 * `noise`), its loops bounded, the library's functions apart (`library`: each once in a shader, however many maps call
 * it). `code` begins with the function to call.
 */
export function codeMapForShader(text: string): { code: string; library: LibraryFunction[]; turns: string | null } {
  const code = withoutComments(text).trim();
  const signature = codeSignature(code)!;
  const prefix = `cm_${hashOf(code)}_`;
  // Names no function of the map's own can have, which all start with the prefix whole.
  const ours = (name: string) => `${prefix.slice(0, -1)}0${name}`;
  const turns = ours("turns");
  const names = declared(tokensOf(code));
  const own = loopsBounded(renamed(code, names, (name) => prefix + name), turns);
  const library = libraryUsed(code);
  if (!own.counted) return { code: own.code, library, turns: null };
  // Counted: the count starts again for each evaluation, and one that ran out draws magenta. Its parameters have the author's
  // names, so it says no plain name of its own, a built-in's either (`value`, `select`).
  const args = codeMapInputs(code).join(", ");
  const magenta = signature.returns === "f32" ? "1.0" : "vec3f(1.0, 0.0, 1.0)";
  const outer = `fn ${ours("bounded")}(${signature.params.map((p) => `${p.name}: ${p.type}`).join(", ")}) -> ${signature.returns} {
  ${turns} = 0;
  let ${ours("value")} = ${prefix}${signature.name}(${args});
  if (${turns} > ${LOOP_TURNS}) { return ${magenta}; }
  return ${ours("value")};
}`;
  return { code: `${outer}\n${own.code}`, library, turns };
}

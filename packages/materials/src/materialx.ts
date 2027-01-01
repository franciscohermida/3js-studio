/// <reference path="./three-materialx.d.ts" />
// MaterialX's standard nodes as maps, and a material wired from them as a MaterialX document. The nodes' types and
// inputs are three's own registry of MaterialX's standard library (the one its MaterialX loader compiles with), not
// written here, so the list grows with three. A material is
// drawn by writing it as a `.mtlx` and letting three's loader compile it: one writer serves the views now, and `.mtlx`
// export, MuTracer (`parseMaterialX`) and boa-ray (a `.mtlx` beside its scene) later, with no compiler of our own.
//
// A map record of type `mx_<category>` has a `signature` (the nodedef's output type: `float`, `color3`, `vector3`…) and
// the nodedef's inputs as settings, each one wireable. A wire may name an output, `<id>#outx` (separate3), the plain id
// meaning `out` (wiredId, below).
import { type Id, type MapRecord, type MaterialRecord, type SceneDocument, wiredId } from "@3js-studio/scene";
import * as THREE from "three";
import { MaterialXLoader } from "three/addons/loaders/MaterialXLoader.js";
import registry from "three/addons/loaders/materialx/MaterialXNodeInterfaceRegistry.js";
import { abs, cross, dot, float, normalize, positionWorld, sign, vec3 } from "three/tsl";
import type { MeshPhysicalNodeMaterial } from "three/webgpu";
import { isBitmap, type placeRows } from "./mapPlace.ts";
import type { MaterialSpec, SettingSpec } from "./specs.ts";

interface NodeDef {
  node: string;
  inputs: Record<string, { type: string; value?: string; defaultgeomprop?: string }>;
  outputs: Record<string, string>;
}
const NODEDEFS = (registry as { nodedefs: Record<string, NodeDef> }).nodedefs;

/**
 * The categories offered, first the 46 MuTracer's 55 procedural samples use, then the
 * neighbours a graph built by hand reaches for.
 */
const CATEGORIES = [
  "add", "subtract", "multiply", "divide", "modulo", "power", "sqrt", "absval", "sign", "floor", "min", "max", "clamp",
  "invert", "sin", "cos", "atan2", "dotproduct", "crossproduct", "normalize", "smoothstep", "remap", "range", "mix",
  "ifgreater", "combine2", "combine3", "separate2", "separate3", "noise2d", "noise3d", "fractal3d", "cellnoise2d",
  "cellnoise3d", "worleynoise2d", "worleynoise3d", "position", "normal", "tangent", "bitangent", "texcoord",
  "transformnormal", "transformvector", "normalmap", "hsvtorgb", "hsvadjust",
  // Beyond the samples:
  "ceil", "round", "exp", "ln", "magnitude", "dot", "fractal2d", "checkerboard", "ramplr", "ramptb", "rgbtohsv",
  "luminance", "contrast", "saturate", "place2d", "rotate2d", "constant", "time",
  // What the geometry carries (the cooker's per-vertex bakes: occlusion, edge, height, propHeight), and a height as a
  // normal (`bump` is ours, `resolveNode`, below).
  "geompropvalue", "bump",
] as const;

/**
 * The nodedefs of a category, by the part of the nodedef's name after `ND_<category>_`: its output type, with a suffix
 * where several share one (`vector3FA`, multiply by a float; `color3_color3`, mix by a colour).
 */
const signatureCache = new Map<string, Map<string, NodeDef>>();
function signaturesOf(category: string): Map<string, NodeDef> {
  let out = signatureCache.get(category);
  if (out) return out;
  out = new Map();
  const prefix = `ND_${category}_`;
  for (const [name, def] of Object.entries(NODEDEFS)) {
    if (def.node !== category) continue;
    // A versioned nodedef (`_v2` and the like) stands behind the default one of the same signature.
    if (/_\d+_\d+$|_v\d+$/.test(name)) continue;
    const outputs = Object.values(def.outputs);
    const key = name.startsWith(prefix) ? name.slice(prefix.length) : outputs.length > 1 ? "multioutput" : (outputs[0] ?? "float");
    if (!out.has(key)) out.set(key, def);
  }
  signatureCache.set(category, out);
  return out;
}

/** A record's signature among the category's nodedefs (an early `multioutput:<input type>` read as the one it meant). */
function resolveSignature(signatures: Map<string, NodeDef>, signature: string): NodeDef | undefined {
  const exact = signatures.get(signature);
  if (exact || !signature.startsWith("multioutput:")) return exact;
  const input = signature.slice("multioutput:".length);
  return [...signatures.values()].find((d) => Object.keys(d.outputs).length > 1 && Object.values(d.inputs)[0]?.type === input);
}

/** The signature a new node starts with: colour where it has one, else a number. */
function defaultSignature(signatures: Map<string, NodeDef>): string {
  for (const want of ["color3", "float", "vector3"]) if (signatures.has(want)) return want;
  return [...signatures.keys()][0] ?? "float";
}

/** A MaterialX value as a setting's: colours as linear `#rrggbb`, numbers as numbers, the rest as written. */
function settingOf(name: string, input: NodeDef["inputs"][string]): SettingSpec {
  const label = name;
  const group = "Inputs";
  if (input.defaultgeomprop) return { name, label, kind: "text", default: "", map: true, group };
  const v = input.value ?? "";
  switch (input.type) {
    case "float":
      return { name, label, kind: "number", default: Number(v) || 0, step: 0.05, map: true, group };
    case "integer":
      return { name, label, kind: "number", default: Number(v) || 0, step: 1, map: true, group };
    case "boolean":
      return { name, label, kind: "boolean", default: v === "true" ? 1 : 0, group };
    case "color3": {
      const [r, g, b] = v.split(",").map(Number);
      return { name, label, kind: "color", default: `#${new THREE.Color().setRGB(r ?? 0, g ?? 0, b ?? 0, THREE.LinearSRGBColorSpace).getHexString()}`, map: true, group };
    }
    default:
      return { name, label, kind: "text", default: v, map: input.type !== "string" && input.type !== "filename", group };
  }
}

/** The map types of the MaterialX family, from three's registry. */
export const MATERIALX_MAPS: MaterialSpec[] = CATEGORIES.flatMap((category) => {
  const signatures = signaturesOf(category);
  if (!signatures.size) return [];
  const first = signatures.get(defaultSignature(signatures))!;
  const inputs = new Map<string, SettingSpec>();
  // Every signature's inputs, the default one's first: a setting a signature lacks is left out when written.
  for (const def of [first, ...signatures.values()]) for (const [name, input] of Object.entries(def.inputs)) if (!inputs.has(name)) inputs.set(name, settingOf(name, input));
  const spec: MaterialSpec = {
    type: `mx_${category}`,
    label: category,
    category: "map",
    family: "MaterialX",
    settings: [{ name: "signature", label: "Type", kind: "choice", choices: [...signatures.keys()], default: defaultSignature(signatures), group: "Node" }, ...inputs.values()],
  };
  return [spec];
});

export const isMaterialXMap = (type: string) => type.startsWith("mx_");

/**
 * The signature a node read from a document has: its output type, or for a multi-output node the nodedef whose inputs'
 * types match the ones the document gives (`separate2` on a vector2). Null when the registry has no such node.
 */
export function signatureFor(category: string, type: string, inputTypes: Record<string, string>): string | null {
  for (const [key, def] of signaturesOf(category)) {
    const outputs = Object.values(def.outputs);
    const fits = type === "multioutput" ? outputs.length > 1 : outputs.length === 1 && outputs[0] === type;
    if (fits && Object.entries(inputTypes).every(([n, t]) => def.inputs[n]?.type === t)) return key;
  }
  return null;
}

/** A MaterialX map's nodedef for its record's signature. */
function nodeDefOf(record: { type: string; params: Record<string, unknown> }): NodeDef | undefined {
  if (!isMaterialXMap(record.type)) return undefined;
  const signatures = signaturesOf(record.type.slice(3));
  return resolveSignature(signatures, String(record.params.signature ?? "")) ?? signatures.get(defaultSignature(signatures));
}

/** A map's outputs, by name: `out` for most, `outx`, `outy`, `outz` for separate3 and its like. */
export function outputsOf(record: { type: string; params: Record<string, unknown> }): string[] {
  const def = nodeDefOf(record);
  return def ? Object.keys(def.outputs) : ["out"];
}

/**
 * A MaterialX map's setting as its own signature has it: the type spec carries every signature's inputs under the
 * first one's kinds, so `add` switched from colour to float would still offer a colour. Slate shows these.
 */
export function settingsOf(record: { type: string; params: Record<string, unknown> }, settings: SettingSpec[]): SettingSpec[] {
  const def = nodeDefOf(record);
  if (!def) return settings;
  return settings.map((s) => (def.inputs[s.name] ? { ...settingOf(s.name, def.inputs[s.name]!), label: s.label, group: s.group } : s));
}

/** The inputs a MaterialX map's signature has (its settings are every signature's): what Slate shows and wires. */
export function inputsOf(record: { type: string; params: Record<string, unknown> }): Set<string> | null {
  const def = nodeDefOf(record);
  return def ? new Set(Object.keys(def.inputs)) : null;
}

/**
 * Whether a MaterialX map reads the world: a space it names, or an input left to the geometry whose default is the
 * world's. A normal map's or a bump's own frame doesn't count: what they draw is turned back to the surface.
 */
export function worldInputs(map: MapRecord): boolean {
  if (!isMaterialXMap(map.type) || map.type === "mx_normalmap" || map.type === "mx_bump") return false;
  const inputs = Object.entries(nodeDefOf(map)?.inputs ?? {});
  return inputs.some(([name, input]) => (/space$/.test(name) ? String(map.params[name] || input.value || "").toLowerCase() === "world" : !map.maps[name] && /world$/.test(input.defaultgeomprop ?? "")));
}

// ---- the document

const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
const nodeName = (id: Id) => `n_${id.replace(/[^A-Za-z0-9_]/g, "_")}`;

/** How many numbers a MaterialX type holds. */
const WIDTH: Record<string, number> = { float: 1, integer: 1, vector2: 2, vector3: 3, color3: 3, vector4: 4, color4: 4 };

/**
 * A setting's value in MaterialX's text, for an input of `type`; null (the node's default) for one that doesn't fit it,
 * as a colour left on an input a changed signature made a number.
 */
function valueText(value: unknown, type: string): string | null {
  if (value === undefined || value === null || value === "") return null;
  // A colour written as #rrggbb: its linear numbers, on any input of three or four (a vector3 took it as nothing, and
  // the input fell back to its default).
  if (typeof value === "string" && value.startsWith("#") && (WIDTH[type] ?? 0) >= 3) {
    const c = new THREE.Color(value);
    const rgb = [+c.r.toFixed(6), +c.g.toFixed(6), +c.b.toFixed(6)];
    return (WIDTH[type] === 4 ? [...rgb, 1] : rgb).join(", ");
  }
  if (type === "boolean") return value === true || value === 1 || value === "true" ? "true" : "false";
  const width = WIDTH[type];
  if (width) {
    const numbers = typeof value === "number" ? [value] : Array.isArray(value) ? value.map(Number) : String(value).split(",").map((v) => Number(v.trim()));
    if (numbers.some((n) => !Number.isFinite(n))) return null;
    if (numbers.length === 1 && width > 1) return Array(width).fill(String(numbers[0])).join(", ");
    if (numbers.length !== width) return null;
    return type === "integer" ? String(Math.round(numbers[0]!)) : numbers.join(", ");
  }
  return String(value);
}

/**
 * A Max map (Bitmap, Checker, Noise, Gradient) as the image the views draw it from, for a document: the image as a URL,
 * and where it lies as the views place it (`placeRows`: what u' and v' each take of u and v, and add). Given by build.ts, which
 * bakes those images; null while a bitmap's image hasn't loaded. `broken`: a Bitmap with Break Up Tiling as the views' own node, for
 * an input of a type; a document says it by an attribute of the studio's (`breakup`, the map's id), which another reader passes
 * over, repeating the image.
 */
export type MaxMapImage = (doc: SceneDocument, id: Id) => { url: string; rows: ReturnType<typeof placeRows>; repeat: [boolean, boolean]; broken?: (type: string) => AnyNode } | null;
let maxMapImage: MaxMapImage | null = null;
export const setMaxMapImages = (resolve: MaxMapImage) => void (maxMapImage = resolve);

/**
 * The MaterialX document of an OpenPBR material and the maps it wires: MaterialX maps as their nodes, and a Max map
 * (Bitmap, Checker, Noise, Gradient) on a colour or a number as an `image` node of the very image the views bake, so
 * the views and both tracers draw one picture (2026-12-08: with one MaterialX map on a material, its Max maps were left
 * out of the document and drew as constants everywhere). The image's coordinates are turned, scaled and offset by nodes before
 * it, not by `tiledimage`, whose `uvoffset` MaterialX subtracts where the views add theirs. Other maps are left out,
 * drawn constant.
 */
/** A Bitmap's Map Channel as a texcoord index (0 for channel 1). */
function channelIndex(doc: SceneDocument, id: Id): number {
  const map = doc.maps?.[id];
  const channel = map && isBitmap(map) ? Number(map.params.mapChannel ?? 1) : 1;
  return Number.isFinite(channel) ? Math.min(3, Math.max(0, Math.round(channel) - 1)) : 0;
}

/**
 * Options for a document: `tracers`, for the
 * path tracers that read the document themselves and lack a node: MuTracer 0.4.0 drops a material's whole graph for one
 * `geompropvalue` or `bump` (a test model traced white, 2026-12-13), boa-ray reads them as 0 (grime everywhere). For them a
 * `geompropvalue` is its default and a `bump` the surface's own normal: what a geometry without the attribute shows.
 */
export interface MaterialXOptions {
  tracers?: boolean;
  /**
   * For a renderer whose world is Max's (Z up: boa-ray and V-Ray reading the .vrscene): world-space position, normal,
   * tangent and bitangent nodes turned into three's world (Y up), which the graph was made in, and a wired normal turned
   * back. Height and depth were swapped in boa-ray (a position mask on a test model, 2026-12-13).
   */
  maxAxes?: boolean;
}

export function materialXDocument(doc: SceneDocument, record: MaterialRecord, name = "material", options: MaterialXOptions = {}): string {
  const nodes: string[] = [];
  const written = new Set<Id>();
  const surfaceDef = Object.values(NODEDEFS).find((d) => d.node === "open_pbr_surface")!;

  /** A Max map as an image node of `type` (color3 or float), its name; null when it has no image yet. */
  const imageNode = (id: Id, type: string): string | null => {
    // vector3: a normal map's image (a normalmap node's `in`), its numbers as they are.
    if (!maxMapImage || (type !== "color3" && type !== "float" && type !== "vector3")) return null;
    const n = `${nodeName(id)}_${type}`;
    if (written.has(n)) return n;
    const image = maxMapImage(doc, id);
    if (!image) return null;
    written.add(n);
    const pair = (v: [number, number]) => `${+v[0].toFixed(6)}, ${+v[1].toFixed(6)}`;
    const [across, up] = image.rows;
    // Turned (a Bitmap's W Angle), each of u' and v' takes from both: a dot product, not a scale. By the
    // rule's own numbers: every reader does the same with those, where `rotate2d` leaves the way round to each.
    const row = (name: string, [a, b]: readonly number[]) => `  <dotproduct name="${name}" type="float">\n    <input name="in1" type="vector2" nodename="${n}_uv" />\n    <input name="in2" type="vector2" value="${pair([a!, b!])}" />\n  </dotproduct>`;
    const address = (on: boolean) => (on ? "periodic" : "clamp");
    nodes.push(
      // Max's Map Channel as MaterialX's texcoord index (channel 1 is index 0, a bake's channel 2 is 1).
      `  <texcoord name="${n}_uv" type="vector2">${channelIndex(doc, id) ? `
    <input name="index" type="integer" value="${channelIndex(doc, id)}" />
  ` : ""}</texcoord>`,
      ...(across[1] || up[0]
        ? [row(`${n}_across`, across), row(`${n}_up`, up), `  <combine2 name="${n}_tiled" type="vector2">\n    <input name="in1" type="float" nodename="${n}_across" />\n    <input name="in2" type="float" nodename="${n}_up" />\n  </combine2>`]
        : [`  <multiply name="${n}_tiled" type="vector2">\n    <input name="in1" type="vector2" nodename="${n}_uv" />\n    <input name="in2" type="vector2" value="${pair([across[0], up[1]])}" />\n  </multiply>`]),
      `  <add name="${n}_placed" type="vector2">\n    <input name="in1" type="vector2" nodename="${n}_tiled" />\n    <input name="in2" type="vector2" value="${pair([across[2], up[2]])}" />\n  </add>`,
      `  <image name="${n}" type="${type}"${image.broken && !options.tracers ? ` breakup="${xml(id)}"` : ""}>\n    <input name="file" type="filename" value="${xml(image.url)}"${type === "color3" ? ` colorspace="srgb_texture"` : ""} />\n    <input name="texcoord" type="vector2" nodename="${n}_placed" />\n    <input name="uaddressmode" type="string" value="${address(image.repeat[0])}" />\n    <input name="vaddressmode" type="string" value="${address(image.repeat[1])}" />\n  </image>`,
    );
    return n;
  };

  /** An input: its wire or its value. */
  const input = (inputName: string, type: string, wire: string | undefined, value: unknown): string | null => {
    if (wire) {
      const { id, output } = wiredId(wire);
      const map = doc.maps?.[id];
      if (map && isMaterialXMap(map.type) && writeNode(id, map)) {
        const multi = outputsOf(map).length > 1;
        return `<input name="${xml(inputName)}" type="${type}" nodename="${nodeName(id)}"${multi ? ` output="${xml(output ?? "outx")}"` : ""} />`;
      }
      const own = map && !isMaterialXMap(map.type) ? ownNode(id, map, type) : null;
      if (own) return `<input name="${xml(inputName)}" type="${type}" nodename="${own}" />`;
      const image = map && !isMaterialXMap(map.type) ? imageNode(id, type) : null;
      if (image) return `<input name="${xml(inputName)}" type="${type}" nodename="${image}" />`;
    }
    const text = valueText(value, type);
    return text === null ? null : `<input name="${xml(inputName)}" type="${type}" value="${xml(text)}" />`;
  };

  /** A node written once under `name`: its XML, given only the first time. */
  const once = (n: string, text: () => string): string => {
    if (!written.has(n)) {
      written.add(n);
      nodes.push(text());
    }
    return n;
  };
  const line = (inputName: string, type: string, wireOrValue: { node?: string | null; value?: unknown }) =>
    wireOrValue.node ? `    <input name="${inputName}" type="${type}" nodename="${wireOrValue.node}" />` : `    <input name="${inputName}" type="${type}" value="${xml(valueText(wireOrValue.value, type) ?? "0")}" />`;
  /** A linear colour's numbers (a #rrggbb setting as the views read it), as one number for a float input. */
  const colourOf = (v: unknown, type: string): unknown => {
    if (type !== "float") return v;
    const c = new THREE.Color(typeof v === "string" ? v : "#808080");
    return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
  };

  /**
   * The studio's own maps a MaterialX graph can wire, written as MaterialX's nodes (they were left out, the input taking
   * its constant: two test models' grime read nothing, 2026-12-13): the Attribute map (geompropvalue between
   * two colours), VRayUserColor and VRayUserScalar, Vertex Color, and a normal map (Normal Bump, VRayNormalMap) on a
   * normal. Null for the rest (a Max texture becomes an image, `imageNode`).
   */
  function ownNode(id: Id, map: MapRecord, type: string): string | null {
    const p = map.params;
    const n = `${nodeName(id)}_${type}`;
    const attr = (geomprop: string, attrType: string, fallback: unknown) =>
      options.tracers
        ? once(`${n}_attr`, () => `  <constant name="${n}_attr" type="${attrType}">
${line("value", attrType, { value: fallback })}
  </constant>`)
        : once(`${n}_attr`, () => `  <geompropvalue name="${n}_attr" type="${attrType}">\n    <input name="geomprop" type="string" value="${xml(geomprop)}" />\n${line("default", attrType, { value: fallback })}\n  </geompropvalue>`);
    switch (map.type) {
      case "geompropvalue": {
        if (!["float", "color3", "vector3"].includes(type)) return null;
        const raw = attr(String(p.geomprop || "color"), "float", 0);
        const t = once(`${n}_t`, () => [`  <range name="${n}_t" type="float">`, `    <input name="in" type="float" nodename="${raw}" />`, line("inlow", "float", { value: Number(p.low ?? 0) }), line("inhigh", "float", { value: Number(p.high ?? 1) }), `    <input name="doclamp" type="boolean" value="true" />`, `  </range>`].join("\n"));
        const mixType = type === "float" ? "float" : type;
        return once(n, () => [`  <mix name="${n}" type="${mixType}">`, line("bg", mixType, { value: colourOf(p.color1 ?? "#000000", type) }), line("fg", mixType, { value: colourOf(p.color2 ?? "#ffffff", type) }), `    <input name="mix" type="float" nodename="${t}" />`, `  </mix>`].join("\n"));
      }
      case "vrayUserColor":
        if (!String(p.attribute_name ?? "") || !["color3", "vector3"].includes(type)) return null;
        return attr(String(p.attribute_name), type, p.default_color ?? "#808080");
      case "vrayUserScalar":
        if (!String(p.attribute_name ?? "") || type !== "float") return null;
        return attr(String(p.attribute_name), "float", Number(p.default_value ?? 0));
      case "vertexColor":
        return type === "color3" || type === "vector3" ? attr("color", type, "#ffffff") : null;
      case "normalBump":
      case "vrayNormalMap": {
        if (type !== "vector3") return null;
        const image = map.maps.normal_map;
        const inner = image ? input("in", "vector3", image, undefined) : null;
        if (!inner) return null;
        const scale = Number(p[map.type === "normalBump" ? "mult_spin" : "normal_map_multiplier"] ?? 1);
        return once(n, () => [`  <normalmap name="${n}" type="vector3">`, `  ${inner}`, line("scale", "float", { value: scale }), `  </normalmap>`].join("\n"));
      }
    }
    return null;
  }

  /** A Max texture on a normal: a height, as Max reads a map in a bump slot, through MaterialX's bump. */
  function heightAsNormal(wire: string): string | null {
    const { id } = wiredId(wire);
    const map = doc.maps?.[id];
    if (!map || isMaterialXMap(map.type) || ownNode(id, map, "vector3")) return null;
    const height = imageNode(id, "float");
    if (!height) return null;
    return once(`${nodeName(id)}_bump`, () => `  <bump name="${nodeName(id)}_bump" type="vector3">\n    <input name="height" type="float" nodename="${height}" />\n  </bump>`);
  }

  function writeNode(id: Id, map: MapRecord, depth = 0): boolean {
    if (written.has(id)) return true;
    // `written` holds image nodes' names too (`<node>_<type>`), never a map's id.
    if (depth > 64) return false;
    // Marked written only once it can be: a second wire to a node with no nodedef named a node never written.
    if (!nodeDefOf(map)) return false;
    written.add(id);
    const category = map.type.slice(3);
    const def = nodeDefOf(map);
    if (!def) return false;
    if (options.tracers && category === "geompropvalue") {
      const type = Object.values(def.outputs)[0] ?? "float";
      const fallback = input("value", type, map.maps.default, map.params.default ?? def.inputs.default?.value);
      nodes.push(`  <constant name="${nodeName(id)}" type="${type}">
${fallback ? `    ${fallback}
` : ""}  </constant>`);
      return true;
    }
    if (options.maxAxes && ["position", "normal", "tangent", "bitangent"].includes(category) && String(map.params.space ?? "object") === "world") {
      // Max's world (X, Y, Z) is three's (X, Z, −Y).
      const n = nodeName(id);
      nodes.push(
        `  <${category} name="${n}_max" type="vector3">
    <input name="space" type="string" value="world" />
  </${category}>`,
        `  <separate3 name="${n}_parts" type="multioutput">
    <input name="in" type="vector3" nodename="${n}_max" />
  </separate3>`,
        `  <multiply name="${n}_back" type="float">
    <input name="in1" type="float" nodename="${n}_parts" output="outy" />
    <input name="in2" type="float" value="-1" />
  </multiply>`,
        `  <combine3 name="${n}" type="vector3">
    <input name="in1" type="float" nodename="${n}_parts" output="outx" />
    <input name="in2" type="float" nodename="${n}_parts" output="outz" />
    <input name="in3" type="float" nodename="${n}_back" />
  </combine3>`,
      );
      return true;
    }
    if (options.tracers && category === "bump") {
      const normal = map.maps.normal ? input("in", "vector3", map.maps.normal, undefined) : null;
      nodes.push(normal ? `  <normalize name="${nodeName(id)}" type="vector3">
    ${normal}
  </normalize>` : `  <normal name="${nodeName(id)}" type="vector3">
    <input name="space" type="string" value="world" />
  </normal>`);
      return true;
    }
    const outputs = Object.values(def.outputs);
    const type = outputs.length > 1 ? "multioutput" : (outputs[0] ?? "float");
    const lines = Object.entries(def.inputs).flatMap(([n, i]) => {
      // A geometry input left empty is the node's own default (its position, its UV set).
      const line = input(n, i.type, map.maps[n], i.defaultgeomprop && !map.params[n] ? undefined : map.params[n]);
      return line ? [`    ${line}`] : [];
    });
    nodes.push(`  <${category} name="${nodeName(id)}" type="${type}">\n${lines.join("\n")}\n  </${category}>`);
    return true;
  }

  const NORMALS = new Set(["geometry_normal", "geometry_coat_normal"]);
  const surface = Object.entries(surfaceDef.inputs).flatMap(([n, i]) => {
    const value = record.params[n];
    const wire = record.maps[n];
    const bump = wire && NORMALS.has(n) ? heightAsNormal(wire) : null;
    let text = bump ? `<input name="${n}" type="vector3" nodename="${bump}" />` : input(n, i.type, wire, i.defaultgeomprop ? undefined : value);
    // MaterialX's normals are in world space (Nworld), and three's loader, MuTracer and MaterialX's own renderers all
    // read a wired one so: one graph draws the same in the views, the tracers and a game.
    // In Max's world, a normal the graph made in three's (X, Y, Z) is (X, −Z, Y). Not one that bends the
    // surface's own normal (a normal map, a bump): the renderer gives it that one, in its world already, and turned again
    // an upright wall's faced the ground.
    const mapped = wire ? doc.maps?.[wiredId(wire).id] : undefined;
    const ownNormal = !!bump || mapped?.type === "normalBump" || mapped?.type === "vrayNormalMap" || ((mapped?.type === "mx_normalmap" || mapped?.type === "mx_bump") && !mapped.maps.normal);
    if (text && options.maxAxes && !ownNormal && NORMALS.has(n) && text.includes("nodename=")) {
      const from = /nodename="([^"]+)"(?: output="([^"]+)")?/.exec(text)!;
      const p = `max_${n}`;
      nodes.push(
        `  <separate3 name="${p}_parts" type="multioutput">
    <input name="in" type="vector3" nodename="${from[1]}"${from[2] ? ` output="${from[2]}"` : ""} />
  </separate3>`,
        `  <multiply name="${p}_back" type="float">
    <input name="in1" type="float" nodename="${p}_parts" output="outz" />
    <input name="in2" type="float" value="-1" />
  </multiply>`,
        `  <combine3 name="${p}" type="vector3">
    <input name="in1" type="float" nodename="${p}_parts" output="outx" />
    <input name="in2" type="float" nodename="${p}_back" />
    <input name="in3" type="float" nodename="${p}_parts" output="outy" />
  </combine3>`,
      );
      text = `<input name="${n}" type="vector3" nodename="${p}" />`;
    }
    return text ? [`    ${text}`] : [];
  });
  return [
    `<?xml version="1.0"?>`,
    `<materialx version="1.39" colorspace="lin_rec709">`,
    ...nodes,
    `  <open_pbr_surface name="surface" type="surfaceshader">`,
    ...surface,
    `  </open_pbr_surface>`,
    `  <surfacematerial name="${xml(name)}" type="material">`,
    `    <input name="surfaceshader" type="surfaceshader" nodename="surface" />`,
    `  </surfacematerial>`,
    `</materialx>`,
  ].join("\n");
}

/** Whether a material is drawn through MaterialX: an OpenPBR material wiring a MaterialX map. */
export function drawsThroughMaterialX(doc: SceneDocument, record: MaterialRecord): boolean {
  if (record.type !== "openPBR") return false;
  return Object.values(record.maps).some((wire) => isMaterialXMap(doc.maps?.[wiredId(wire).id]?.type ?? ""));
}

/** What loads the files a MaterialX map names by address: an app says here which it asks for (three's `setURLModifier`). */
export const materialXFiles = new THREE.LoadingManager();
const loader = new MaterialXLoader(materialXFiles);

/** The node material three's MaterialX loader makes of a material's document; what went wrong in `problems`. */
export function materialXMaterial(doc: SceneDocument, record: MaterialRecord): { material: MeshPhysicalNodeMaterial | null; problems: string[]; text: string } {
  const text = materialXDocument(doc, record, "material");
  const heights = new Map<string, AnyNode>();
  try {
    const result = loader.parse(text, { materialName: "material", nodeResolver: (nodeX: MaterialXNode) => brokenUp(doc, nodeX) ?? resolveNode(nodeX, heights) } as never) as unknown as { materials: Record<string, MeshPhysicalNodeMaterial>; errors?: { message: string }[]; warnings?: { message: string }[] };
    const material = result.materials.material ?? Object.values(result.materials)[0] ?? null;
    if (material) bumpHeights.set(material, heights);
    return { material, problems: [...(result.errors ?? []), ...(result.warnings ?? [])].map((e) => e.message), text };
  } catch (error) {
    return { material: null, problems: [error instanceof Error ? error.message : String(error)], text };
  }
}

// ---- what three's loader builds differently

type MaterialXNode = { element: string; type: string; name: string; getAttribute(name: string): string | null; getNodeByName(name: string): unknown };
// TSL's node types are generic over their kind; one loose type keeps these short.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyNode = any;

/** The height each `bump` of a made material takes, in the scene's unit times its scale, by the bump's name in the document. */
const bumpHeights = new WeakMap<object, Map<string, AnyNode>>();

/**
 * The height under a graph's normal, before it is one: a `bump`'s, with those of the bumps its `normal` input stacks it on added. Null
 * where no bump is wired. `others`: maps on the way that make a normal some way the height can't be told from, by name.
 */
export function materialXHeight(material: object, doc: SceneDocument, wire: string | undefined): { height: AnyNode | null; others: string[] } {
  const made = bumpHeights.get(material);
  const others: string[] = [];
  let height: AnyNode | null = null;
  const seen = new Set<Id>();
  for (let id = wire ? wiredId(wire).id : undefined; id && made && !seen.has(id); ) {
    seen.add(id);
    const map = doc.maps?.[id];
    if (!map) break;
    // A Max map straight in the normal has a bump of its own in the document (`heightAsNormal`).
    const own = made.get(map.type === "mx_bump" ? nodeName(id) : `${nodeName(id)}_bump`);
    if (own) height = height ? height.add(own) : own;
    else if (!FLAT_NORMALS.has(map.type)) others.push(map.name);
    id = map.type === "mx_bump" && map.maps.normal ? wiredId(map.maps.normal).id : undefined;
  }
  return { height, others };
}
/** What a normal comes from with no height in it: a normal map, the surface's own. */
const FLAT_NORMALS = new Set(["mx_normalmap", "mx_normal", "normalBump", "vrayNormalMap"]);

/** A Bitmap with Break Up Tiling, in its patches, in place of its image repeated. */
function brokenUp(doc: SceneDocument, nodeX: MaterialXNode): AnyNode | null {
  const id = nodeX.element === "image" ? nodeX.getAttribute("breakup") : null;
  return id ? (maxMapImage?.(doc, id)?.broken?.(nodeX.type) ?? null) : null;
}

/**
 * MaterialX's `bump` (a height as a normal in world space) by the surface gradient (Mikkelsen's, from the height's and
 * the position's screen derivatives), as three's loader's `nodeResolver` builds it: needs no UVs. three's own takes the
 * slopes against the UVs' and scales them by 1/16, so a procedural height drew nothing (2026-12-13). Its height in scene
 * units, times `scale`.
 */
function resolveNode(nodeX: MaterialXNode, heights: Map<string, AnyNode>): AnyNode | null {
  if (nodeX.element === "bump") {
    const height = float(nodeX.getNodeByName("height") as AnyNode).mul(float(nodeX.getNodeByName("scale") as AnyNode));
    heights.set(nodeX.name, height);
    const normal = normalize(vec3(nodeX.getNodeByName("normal") as AnyNode));
    const sx = positionWorld.dFdx();
    const sy = positionWorld.dFdy();
    const r1 = cross(sy, normal);
    const r2 = cross(normal, sx);
    const det = dot(sx, r1);
    const gradient = sign(det).mul(r1.mul(height.dFdx()).add(r2.mul(height.dFdy())));
    return normalize(abs(det).mul(normal).sub(gradient));
  }
  return null;
}

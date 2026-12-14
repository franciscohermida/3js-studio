/// <reference path="./three-materialx.d.ts" />
// A MaterialX document read into the scene's records (work scope item 3): its OpenPBR surface as an `openPBR`
// material, every node behind it as an `mx_<category>` map, wired as the document wires them. What the writer
// (materialx.ts) makes of the records is the document again, so a material read, edited and saved stays MaterialX.
//
// Read: nodes at the document's top level and inside node graphs (a graph's outputs and its interface inputs followed
// through), `nodename` and `nodegraph` connections with their `output`, values of every type. Not read: surfaces
// other than OpenPBR's (Standard Surface, glTF PBR: said in `problems`), displacement, images (a `file` input is kept
// as its text, drawing nothing until images are read in).
import type { Id, MapRecord, MaterialRecord, Params } from "@3js-studio/scene";
import * as THREE from "three";
import registry from "three/addons/loaders/materialx/MaterialXNodeInterfaceRegistry.js";
import { signatureFor } from "./materialx.ts";
import { specOf } from "./specs.ts";

export interface ImportedMaterialX {
  material: MaterialRecord;
  maps: MapRecord[];
  problems: string[];
}

/** OpenPBR's inputs, from three's registry; and names from before 1.1 that documents still use, as MuTracer reads them. */
const OPENPBR_INPUTS = Object.values(registry.nodedefs).find((d) => d.node === "open_pbr_surface")!.inputs;
const OPENPBR_ALIASES: Record<string, string> = {
  specular_anisotropy: "specular_roughness_anisotropy",
  coat_anisotropy: "coat_roughness_anisotropy",
};

/** A MaterialX value as a record's setting: a colour as `#rrggbb` (the value linear), numbers, the rest as written. */
function settingValue(text: string, type: string): string | number {
  if (type === "float" || type === "integer") return Number(text) || 0;
  if (type === "boolean") return text.trim() === "true" ? 1 : 0;
  if (type === "color3") {
    const [r, g, b] = text.split(",").map((v) => Number(v) || 0);
    // As `#rrggbb` (Slate's colour picker) only when that holds it: above 1, below 0 or finer than 8 bits of sRGB
    // (patina bronze multiplies by 1.6), it stays as its numbers, which the writer passes through as they are.
    const hex = `#${new THREE.Color().setRGB(r!, g!, b!, THREE.LinearSRGBColorSpace).getHexString()}`;
    const back = new THREE.Color(hex);
    const exact = [back.r - r!, back.g - g!, back.b - b!].every((d) => Math.abs(d) < 1e-4);
    return exact ? hex : [r, g, b].join(", ");
  }
  return text;
}

/**
 * The material `name` (or the document's first) and its nodes, as records with ids from `newId`. Throws when the
 * document has no material or its surface isn't OpenPBR.
 */
export function readMaterialX(text: string, newId: () => Id, name?: string): ImportedMaterialX {
  const xml = new DOMParser().parseFromString(text, "application/xml");
  if (xml.querySelector("parsererror")) throw new Error("not a MaterialX document (the XML doesn't parse)");
  const root = xml.documentElement;
  const problems: string[] = [];
  const children = (el: Element) => [...el.children];
  const materials = children(root).filter((e) => e.tagName === "surfacematerial");
  const materialEl = (name && materials.find((m) => m.getAttribute("name") === name)) || materials[0];
  if (!materialEl) throw new Error("the document has no surfacematerial");
  // A node by name: a graph's interface inputs and outputs may share a node's name (Silk Satin's `sheen_color`).
  const byName = (scope: Element, n: string | null) =>
    n ? children(scope).find((e) => e.getAttribute("name") === n && e.tagName !== "input" && e.tagName !== "output") : undefined;
  const shaderInput = children(materialEl).find((e) => e.getAttribute("name") === "surfaceshader");
  const surface = byName(root, shaderInput?.getAttribute("nodename") ?? null);
  if (!surface) throw new Error("the material names no surface shader");
  if (surface.tagName !== "open_pbr_surface") throw new Error(`its surface is ${surface.tagName}: only OpenPBR is read so far`);

  const maps: MapRecord[] = [];
  /** Each node read once, by its element. */
  const ids = new Map<Element, Id>();

  /** A connection's wire: the node behind it, through a node graph's output, as `<id>` or `<id>#<output>`. */
  function wireOf(input: Element, scope: Element, graphInputs: Map<string, Element>): string | null {
    const iface = input.getAttribute("interfacename");
    if (iface) {
      const outer = graphInputs.get(iface);
      return outer ? wireOf(outer, outer.parentElement!.parentElement ?? root, new Map()) : null;
    }
    const graphName = input.getAttribute("nodegraph");
    if (graphName) {
      const graph = byName(root, graphName);
      if (!graph) return null;
      const outputName = input.getAttribute("output");
      const outputs = children(graph).filter((e) => e.tagName === "output");
      const out = (outputName && outputs.find((o) => o.getAttribute("name") === outputName)) || outputs[0];
      if (!out) return null;
      // The graph's interface: its own inputs, which nodes inside reach by `interfacename`.
      const inner = new Map(children(graph).filter((e) => e.tagName === "input").map((e) => [e.getAttribute("name")!, e]));
      return wireOf(out, graph, inner);
    }
    const nodeName = input.getAttribute("nodename");
    if (!nodeName) return null;
    const node = byName(scope, nodeName) ?? byName(root, nodeName);
    if (!node) return null;
    const id = readNode(node, node.parentElement === root ? root : scope, graphInputs);
    const output = input.getAttribute("output");
    return output && output !== "out" ? `${id}#${output}` : id;
  }

  function readNode(node: Element, scope: Element, graphInputs: Map<string, Element>): Id {
    const known = ids.get(node);
    if (known) return known;
    const id = newId();
    ids.set(node, id);
    const type = node.getAttribute("type") ?? "float";
    const inputTypes = Object.fromEntries(children(node).filter((e) => e.tagName === "input").map((e) => [e.getAttribute("name")!, e.getAttribute("type") ?? ""]));
    const signature = signatureFor(node.tagName, type, inputTypes);
    if (!specOf(`mx_${node.tagName}`)) problems.push(`${node.tagName} isn't among the MaterialX nodes offered`);
    else if (!signature) problems.push(`${node.getAttribute("name")}: ${node.tagName} has no ${type} form`);
    const params: Params = { signature: signature ?? type };
    const wires: Record<string, Id> = {};
    for (const input of children(node).filter((e) => e.tagName === "input")) {
      const inputName = input.getAttribute("name")!;
      const wire = wireOf(input, scope, graphInputs);
      if (wire) wires[inputName] = wire;
      else {
        const value = input.getAttribute("value") ?? (input.getAttribute("interfacename") ? graphInputs.get(input.getAttribute("interfacename")!)?.getAttribute("value") : null);
        if (value !== null && value !== undefined) params[inputName] = settingValue(value, input.getAttribute("type") ?? "float");
      }
    }
    maps.push({ id, name: node.getAttribute("name") ?? node.tagName, type: `mx_${node.tagName}`, params, maps: wires });
    return id;
  }

  const params: Params = {};
  const wires: Record<string, Id> = {};
  for (const input of children(surface).filter((e) => e.tagName === "input")) {
    const written = input.getAttribute("name")!;
    const inputName = OPENPBR_ALIASES[written] ?? written;
    if (!(inputName in OPENPBR_INPUTS)) {
      problems.push(`the surface's ${written} isn't an OpenPBR input`);
      continue;
    }
    const wire = wireOf(input, root, new Map());
    if (wire) wires[inputName] = wire;
    else if (input.getAttribute("value") !== null) params[inputName] = settingValue(input.getAttribute("value")!, input.getAttribute("type") ?? "float");
  }
  if (children(materialEl).some((e) => e.getAttribute("name") === "displacementshader")) problems.push("its displacement isn't read");
  const material: MaterialRecord = { id: newId(), name: materialEl.getAttribute("name") ?? "MaterialX", type: "openPBR", params, maps: wires };
  return { material, maps, problems: [...new Set(problems)] };
}

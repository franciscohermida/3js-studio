// The cooker's contract with an app, run in Node (`vpx ./scripts/check-cook.ts`): a primitive with a Bend, a builder's
// two outputs (a Noise on the shell, the decal conformed onto the dented shell), a piece, and an exposed seed.
import { loadModifiers } from "@open-formats/three-modifiers";
import * as THREE from "three";
import { byMaterial, cookAsset, type CookHost, type CookPart, inOwnSpace } from "../src/index.ts";
import { mergeParts, splitParts } from "../src/parts.ts";

await loadModifiers();

// Engine objects alive: each WebAssembly class's wrap (made) and destroy (freed) counted, so a cook that leaves one
// behind shows as a count that grows from one cook to the next (wasm-bindgen's finalizers would free it only when the
// garbage collector runs, so a leak still costs memory until then).
const engine = (await import(new URL("../node_modules/@open-formats/three-modifiers/pkg/open_formats_geometry_wasm.js", import.meta.url).href)) as Record<string, any>;
let alive = 0;
const POINTER = Symbol("pointer");
for (const name of ["PolyMesh", "PolyEdit", "Evaluated", "ConformSurface", "ConformTargets"]) {
  const cls = engine[name];
  if (!cls) continue;
  // Every way one is made (its constructor, a static wrap) sets its pointer, and every way it goes sets it to 0.
  Object.defineProperty(cls.prototype, "__wbg_ptr", {
    configurable: true,
    get(this: Record<symbol, number>) {
      return this[POINTER] ?? 0;
    },
    set(this: Record<symbol, number>, ptr: number) {
      const was = this[POINTER] ?? 0;
      if (!was && ptr) alive++;
      else if (was && !ptr) alive--;
      this[POINTER] = ptr;
    },
  });
}
const T = { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] } as const;
const node = (id: string, object: string | null, extra: Record<string, unknown> = {}) => ({ id, name: id, parent: null, object, layer: "0", wireColor: "#888888", transform: structuredClone(T), ...extra });
const doc: any = {
  format: "3js-studio.scene", v: 1, currentLayer: "0",
  layers: { "0": { id: "0", name: "0 (default)", parent: null, hidden: false, frozen: false, renderable: true } },
  objects: {
    box: { id: "box", base: { kind: "primitive", type: "box", params: { length: 0.2, width: 0.2, height: 2, lengthSegs: 1, widthSegs: 1, heightSegs: 20 } }, modifiers: ["bend"] },
    gen: { id: "gen", base: { kind: "generator", type: "bin", seed: 1, params: {}, guides: {} }, modifiers: [] },
    shell: { id: "shell", base: { kind: "output", key: "shell" }, modifiers: ["dent"] },
    decal: { id: "decal", base: { kind: "output", key: "decal" }, modifiers: ["lay"] },
    lid: { id: "lid", base: { kind: "primitive", type: "box", params: { length: 1, width: 1, height: 0.05 } }, modifiers: [] },
  },
  modifiers: {
    bend: { id: "bend", type: "bend", params: { angle: 90, axis: "z" }, enabled: true },
    dent: { id: "dent", type: "noise", params: { strength: [0.05, 0.05, 0.05], scale: 0.3, seed: 1 }, enabled: true },
    lay: { id: "lay", type: "conform", params: { targets: ["shellNode"], method: "along", along: [0, -1, 0], reach: 0.5, standOff: 0.0025 }, enabled: true },
  },
  nodes: {
    boxNode: node("boxNode", "box"),
    genNode: node("genNode", "gen", { transform: { ...structuredClone(T), position: [0, 0, 5] } }),
    shellNode: node("shellNode", "shell", { parent: "genNode" }),
    decalNode: node("decalNode", "decal", { parent: "genNode" }),
    lidNode: node("lidNode", "lid", { piece: true, transform: { ...structuredClone(T), position: [0, 1, 5] } }),
  },
  asset: { exposed: [{ key: "dent", path: "modifier:dent/params/seed" }] },
  units: "m",
};
// A stand-in app: a bin's shell (a wall, 1 m square, facing +Z in three's axes, at the asset's 0, 0, 5) and a decal 0.1 m in front of it.
const plane = (z: number, size: number, segs: number) => new THREE.PlaneGeometry(size, size, segs, segs).translate(0, 0.5, 5 + z);
const host: CookHost = {
  guidesOf: (type) => (type === "bin" ? [] : undefined),
  cookParts: () => [
    { key: "shell", material: "paint", geometry: plane(0, 1, 16) },
    { key: "decal", material: "decal", geometry: plane(0.1, 0.3, 4) },
  ],
};
const show = (g: THREE.BufferGeometry) => { g.computeBoundingBox(); const b = g.boundingBox!; const r = (v: THREE.Vector3) => [v.x, v.y, v.z].map((c) => +c.toFixed(3)); return { verts: g.getAttribute("position").count, min: r(b.min), max: r(b.max) }; };
const a = cookAsset(doc, host);
console.log("problems", a.problems);
for (const m of a.meshes) console.log(m.node, m.material, JSON.stringify(show(m.geometry)));
for (const p of a.pieces) console.log("piece", p.name, p.pivot.elements.slice(12, 15), p.meshes.map((m) => JSON.stringify(show(m.geometry))));
console.log("by material", [...byMaterial(a.meshes).keys()]);
const b = cookAsset(doc, host, { values: { dent: 7 } });
const shellA = a.meshes.find((m) => m.node === "shellNode")!.geometry, shellB = b.meshes.find((m) => m.node === "shellNode")!.geometry;
console.log("seed changes the dent:", shellA.getAttribute("position").array.some((v, i) => Math.abs(v - shellB.getAttribute("position").array[i]!) > 1e-6), "| document untouched:", doc.modifiers.dent.params.seed === 1);
// The decal's distance in front of the dented shell, sampled at its middle.
const decal = a.meshes.find((m) => m.node === "decalNode")!.geometry;
const zs = Array.from({ length: decal.getAttribute("position").count }, (_, i) => decal.getAttribute("position").getZ(i));
console.log("decal z from", Math.min(...zs).toFixed(3), "to", Math.max(...zs).toFixed(3), "(the flat decal stood at 5.1; laid on the shell it follows the dent)");

// ── Cases that went wrong once ──
const base = (extra: Record<string, unknown>) => ({ format: "3js-studio.scene", v: 1, currentLayer: "0", units: "m", layers: { "0": { id: "0", name: "0", parent: null, hidden: false, frozen: false, renderable: true }, hid: { id: "hid", name: "hidden", parent: null, hidden: true, frozen: false, renderable: true } }, objects: {}, modifiers: {}, nodes: {}, ...extra }) as any;
const none: CookHost = { guidesOf: () => undefined, cookParts: () => null };
const bounds = (g: THREE.BufferGeometry) => { g.computeBoundingBox(); const b = g.boundingBox!; return [b.min.x, b.min.y, b.min.z, b.max.x, b.max.y, b.max.z].map((c) => +c.toFixed(3)); };
const say = (label: string, ok: boolean, detail: unknown = "") => {
  if (!ok) process.exitCode = 1;
  console.log(ok ? "ok  " : "FAIL", label, detail);
};
{
  // A mirrored node with a Bend cooks, its faces outward.
  const d = base({ objects: { b: { id: "b", base: { kind: "primitive", type: "box", params: { length: 1, width: 1, height: 2, heightSegs: 8 } }, modifiers: ["bend"] } }, modifiers: { bend: { id: "bend", type: "bend", params: { angle: 60, axis: "z" }, enabled: true } }, nodes: { n: node("n", "b", { transform: { position: [3, 0, 0], rotation: [0, 0, 0, 1], scale: [-1, 1, 1] } }) } });
  const a = cookAsset(d, none);
  const g = a.meshes[0]?.geometry;
  let outward = false;
  if (g) { g.computeVertexNormals(); const p = g.getAttribute("position"), n = g.getAttribute("normal"); const c = new THREE.Vector3(); g.computeBoundingBox(); g.boundingBox!.getCenter(c); let dot = 0; for (let i = 0; i < p.count; i++) dot += new THREE.Vector3().fromBufferAttribute(p, i).sub(c).dot(new THREE.Vector3().fromBufferAttribute(n, i)); outward = dot > 0; }
  say("mirrored node with a Bend", !!g && !a.problems.length && outward, { problems: a.problems, bounds: g && bounds(g) });
}
{
  // A Boolean: a box minus a sphere comes out with more than a box's vertices.
  const d = base({ objects: { b: { id: "b", base: { kind: "primitive", type: "box", params: { length: 1, width: 1, height: 1 } }, modifiers: ["cut"] }, s: { id: "s", base: { kind: "primitive", type: "sphere", params: { radius: 0.4, segments: 16 } }, modifiers: [] } }, modifiers: { cut: { id: "cut", type: "boolean", params: { operands: [{ id: "sn", operation: "subtract" }] }, enabled: true } }, nodes: { bn: node("bn", "b"), sn: node("sn", "s", { hidden: true, transform: { position: [0, 1, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] } }) } });
  const a = cookAsset(d, none);
  const g = a.meshes.find((m) => m.node === "bn")?.geometry;
  say("Boolean subtract", !!g && g.getAttribute("position").count > 24 && !a.problems.length, { verts: g?.getAttribute("position").count, problems: a.problems });
}
{
  // A Rectangle with Extrude is a mesh.
  const d = base({ objects: { r: { id: "r", base: { kind: "shape", type: "rectangle", params: { length: 1, width: 2 } }, modifiers: ["ex"] } }, modifiers: { ex: { id: "ex", type: "extrude", params: { amount: 0.5 }, enabled: true } }, nodes: { rn: node("rn", "r") } });
  const a = cookAsset(d, none);
  const g = a.meshes[0]?.geometry;
  say("extruded rectangle", !!g && !a.problems.length, { bounds: g && bounds(g), problems: a.problems });
}
{
  // A stale exposed path is said, and the rest still cooks.
  const d = base({ objects: { b: { id: "b", base: { kind: "primitive", type: "box", params: { length: 1, width: 1, height: 1 } }, modifiers: [] } }, nodes: { bn: node("bn", "b") }, asset: { exposed: [{ key: "dent", path: "modifier:gone/params/seed" }] } });
  const a = cookAsset(d, none, { values: { dent: 3 } });
  say("stale exposed path", a.meshes.length === 1 && a.problems.some((p) => p.includes("dent")), a.problems);
}
{
  // Two outputs of one key, both pieces: each moved once into its own space.
  const parts = (): CookPart[] => [{ key: "k", material: "m", geometry: new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute([5, 0, 0, 5, 1, 0, 5, 0, 1], 3)) }];
  const d = base({ objects: { g: { id: "g", base: { kind: "generator", type: "t", seed: 1, params: {}, guides: {} }, modifiers: [] }, o: { id: "o", base: { kind: "output", key: "k" }, modifiers: [] } }, nodes: { gn: node("gn", "g"), p1: node("p1", "o", { parent: "gn", piece: true, transform: { position: [0, 1, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] } }), p2: node("p2", "o", { parent: "gn", piece: true, transform: { position: [0, 2, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] } }) } });
  const a = cookAsset(d, { guidesOf: () => [], cookParts: parts });
  const firsts = a.pieces.map((p) => [p.name, ...[0, 1, 2].map((c) => p.meshes[0]!.geometry.getAttribute("position").getComponent(0, c))]);
  say("shared part in two pieces", JSON.stringify(firsts) === JSON.stringify([["p1", 5, -1, 0], ["p2", 5, -2, 0]]), firsts);
}
{
  // A node on a hidden layer doesn't ship; a centimetre asset comes back in metres.
  const d = base({ units: "cm", objects: { b: { id: "b", base: { kind: "primitive", type: "box", params: { length: 100, width: 100, height: 100 } }, modifiers: [] } }, nodes: { shown: node("shown", "b"), gone: { ...node("gone", "b"), layer: "hid" } } });
  const a = cookAsset(d, none);
  say("hidden layer left out; cm in metres", a.meshes.length === 1 && bounds(a.meshes[0]!.geometry)[4] === 1, { meshes: a.meshes.length, bounds: a.meshes[0] && bounds(a.meshes[0].geometry) });
}
{
  // One stack over an output's many parts: two stacked 1 m panels bend as the one 2 m panel would, each keeping its material.
  const panel = (y: number, h: number, material: string): CookPart => ({ key: "k", material, geometry: new THREE.BoxGeometry(1, h, 0.1, 2, 4 * h, 1).translate(0, y + h / 2, 0) });
  const asset = (parts: () => CookPart[]) => cookAsset(base({ objects: { g: { id: "g", base: { kind: "generator", type: "t", seed: 1, params: {}, guides: {} }, modifiers: [] }, o: { id: "o", base: { kind: "output", key: "k" }, modifiers: ["bend"] } }, modifiers: { bend: { id: "bend", type: "bend", params: { angle: 90, axis: "z" }, enabled: true } }, nodes: { gn: node("gn", "g"), on: node("on", "o", { parent: "gn" }) } }), { guidesOf: () => [], cookParts: parts });
  const box = (meshes: { geometry: THREE.BufferGeometry }[]) => { const all = new THREE.Box3(); for (const m of meshes) { m.geometry.computeBoundingBox(); all.union(m.geometry.boundingBox!); } return [all.min.x, all.min.y, all.max.x, all.max.y].map((v) => +v.toFixed(3)); };
  const two = asset(() => [panel(0, 1, "low"), panel(1, 1, "high")]);
  const one = asset(() => [panel(0, 2, "all")]);
  say("one stack over an output's parts", two.meshes.map((m) => m.material).join() === "low,high" && JSON.stringify(box(two.meshes)) === JSON.stringify(box(one.meshes)) && !two.problems.length, { two: box(two.meshes), one: box(one.meshes) });
}
{
  // Scenes in scenes: a kitchen (in centimetres) places one fridge scene (in metres) twice, each with its own exposed size; the
  // fridge's drawer stays a piece, named under the node that places it; an asset that places itself is refused.
  const fridge = base({
    objects: { body: { id: "body", base: { kind: "primitive", type: "box", params: { length: 0.6, width: 0.6, height: 1.8 } }, modifiers: [] }, drawer: { id: "drawer", base: { kind: "primitive", type: "box", params: { length: 0.5, width: 0.5, height: 0.2 } }, modifiers: [] } },
    nodes: { bodyN: node("bodyN", "body"), drawerN: node("drawerN", "drawer", { piece: true, transform: { position: [0, 0.3, 0.4], rotation: [0, 0, 0, 1], scale: [1, 1, 1] } }) },
    asset: { exposed: [{ key: "height", path: "object:body/base/params/height" }] },
  });
  const kitchen = base({
    units: "cm",
    objects: { a: { id: "a", base: { kind: "scene", file: "fridge/v1.scene.json", values: { height: 1.8 } }, modifiers: [] }, b: { id: "b", base: { kind: "scene", file: "fridge/v1.scene.json", values: { height: 2.2 } }, modifiers: [] } },
    nodes: { left: node("left", "a"), right: node("right", "b", { transform: { position: [100, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] } }) },
  });
  const loop = base({ objects: { me: { id: "me", base: { kind: "scene", file: "loop.scene.json" }, modifiers: [] } }, nodes: { me: node("me", "me") } });
  const files: Record<string, any> = { "fridge/v1.scene.json": fridge, "loop.scene.json": loop };
  const host: CookHost = { guidesOf: () => undefined, cookParts: () => null, sceneOf: (file) => files[file] ?? null };
  const a = cookAsset(kitchen, host);
  const boxOf = (node: string) => bounds(a.meshes.find((m) => m.node === node)!.geometry);
  const r = boxOf("right");
  say("placed scenes: each its own height, in metres, where its node stands", JSON.stringify(boxOf("left")) === JSON.stringify([-0.3, 0, -0.3, 0.3, 1.8, 0.3]) && r[0] === 0.7 && r[4] === 2.2 && !a.problems.length, { left: boxOf("left"), right: r, problems: a.problems });
  const drawers = a.pieces.map((p) => [p.name, ...p.pivot.elements.slice(12, 15).map((c) => +c.toFixed(3))]);
  say("their pieces named under the placing node, pivots in metres", JSON.stringify(drawers) === JSON.stringify([["left/drawerN", 0, 0.3, 0.4], ["right/drawerN", 1, 0.3, 0.4]]), drawers);
  const l = cookAsset(loop, host);
  say("a scene placing itself is refused", l.problems.some((p) => p.includes("places")), l.problems);
}
{
  // A material that reads the object's own space (a Code Map's `p`) gets it back wherever the scene is placed: a label (in
  // centimetres) cooked by itself, placed twice in a room (in metres), and that room placed in a house. Only such a
  // material's meshes carry the space; its neighbour's don't.
  const turned = (x: number, y: number, z: number, angle: number) => { const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(angle, 2 * angle, 0)); return { position: [x, y, z], rotation: [q.x, q.y, q.z, q.w], scale: [1.5, 0.5, 2] }; };
  const label = { id: "label", base: { kind: "primitive", type: "box", params: { length: 10, width: 20, height: 30 } }, modifiers: [] };
  const inner = base({
    units: "cm",
    objects: { label },
    materials: { print: { id: "print", name: "print", type: "physical", params: {}, maps: { base_color_map: "code" } }, plain: { id: "plain", name: "plain", type: "physical", params: {}, maps: {} } },
    maps: { code: { id: "code", name: "code", type: "code", params: { code: "fn look(p: vec3f) -> vec3f { return fract(p); }" }, maps: {} } },
    nodes: { l: node("l", "label", { material: "print", transform: turned(40, 5, 0, 0.4) }), beside: node("beside", "label", { material: "plain" }), drawer: node("drawer", "label", { material: "print", piece: true, transform: turned(0, 80, 0, -0.3) }) },
  });
  const placing = (file: string, units: string, transforms: unknown[]) => base({ units, objects: { s: { id: "s", base: { kind: "scene", file }, modifiers: [] } }, nodes: Object.fromEntries(transforms.map((transform, i) => [`s${i}`, node(`s${i}`, "s", { transform })])) });
  const room = placing("inner.scene.json", "m", [T, turned(3, 1, -2, 1.1)]), house = placing("room.scene.json", "cm", [turned(-200, 0, 50, 0.7)]);
  const files: Record<string, any> = { "inner.scene.json": inner, "room.scene.json": room };
  const host: CookHost = { guidesOf: () => undefined, cookParts: () => null, sceneOf: (file) => files[file] ?? null };
  const own = [-10, -5, 0, 10, 5, 30];
  const read = (doc: any) => { const c = cookAsset(doc, host); const all = [...c.meshes, ...c.pieces.flatMap((p) => p.meshes)]; return { print: all.filter((m) => m.material === "print").map((m) => m.space && bounds(inOwnSpace(m))), plain: all.filter((m) => m.material !== "print").map((m) => !!m.space) }; };
  const seen = { alone: read(inner), room: read(room), house: read(house) };
  const right = (r: ReturnType<typeof read>, copies: number) => r.print.length === 2 * copies && r.print.every((b) => b?.every((c, i) => Math.abs(c - own[i]!) < 0.002)) && r.plain.length === copies && !r.plain.includes(true);
  // Flattened to nothing, there is no way back into it: the geometry stays finite.
  const flat = cookAsset(placing("room.scene.json", "cm", [{ ...T, scale: [1, 0, 1] }]), host);
  const flattened = [...flat.meshes, ...flat.pieces.flatMap((p) => p.meshes)].every((m) => bounds(inOwnSpace(m)).every(Number.isFinite));
  say("a material that reads the object's own space has it wherever its scene is placed", right(seen.alone, 1) && right(seen.room, 2) && right(seen.house, 2) && flattened, { ...seen, flattened });
  // Its material keys are its own document's, so each mesh says whose.
  const whose = (doc: any) => { const c = cookAsset(doc, host); return [...new Set([...c.meshes, ...c.pieces.flatMap((p) => p.meshes)].map((m) => m.scene))]; };
  say("a placed scene's meshes say whose document has their material, however deep", JSON.stringify([whose(inner), whose(room), whose(house)]) === JSON.stringify([[undefined], ["inner.scene.json"], ["inner.scene.json"]]), [whose(inner), whose(room), whose(house)]);
}
{
  // A scene a script builds, from a placement's values, then cooked: a box whose height and bend the values set.
  const { sceneFromScript } = await import("../src/index.ts");
  const script = (studio: any, values: { height?: number; bend?: number }) => {
    const box = studio.create("box", { name: "Post", length: 0.2, width: 0.2, height: values.height ?? 1, heightSegs: 12 });
    box.addModifier("bend", { angle: values.bend ?? 0, axis: "z" });
  };
  const tall = cookAsset(sceneFromScript(script, { height: 2 }), none);
  const bent = cookAsset(sceneFromScript(script, { height: 2, bend: 90 }), none);
  const b1 = bounds(tall.meshes[0]!.geometry), b2 = bounds(bent.meshes[0]!.geometry);
  say("a scene from a script, cooked from its values", b1[4] === 2 && b2[3] > 1 && !tall.problems.length && !bent.problems.length, { units: sceneFromScript(script).units, tall: b1, bent: b2, problems: [...tall.problems, ...bent.problems] });
}
{
  // A setting nothing reads is said, not passed over: a sphere's `segs` (Max says `segments`), a Bend's `angel`.
  const slip = base({
    objects: { ball: { id: "ball", base: { kind: "primitive", type: "sphere", params: { radius: 1, segs: 8 } }, modifiers: ["m"] } },
    nodes: { ballN: node("ballN", "ball") },
    modifiers: { m: { id: "m", type: "bend", enabled: true, params: { angel: 30 } } },
  });
  const s = cookAsset(slip, none);
  say("unknown settings are said", s.problems.some((p) => p.includes("segs")) && s.problems.some((p) => p.includes("angel")), s.problems);
}
{
  // Conform's targets and a picked path, named in the script by name or handle and kept as ids.
  const { sceneFromScript } = await import("../src/index.ts");
  const doc = sceneFromScript((studio: any) => {
    const ground = studio.create("plane", { name: "Ground", length: 4, width: 4 });
    const path = studio.line([[0, 0, 0], [1, 0, 0], [1, 1, 0]], { name: "Rail" });
    const box = studio.create("box", { name: "Crate", length: 0.2, width: 0.2, height: 0.2, heightSegs: 4 });
    box.addModifier("conform", { targets: ["Ground"], before: [ground] });
    box.addModifier("pathdeform", { path });
  });
  const byName = (n: string) => Object.values(doc.nodes).find((x: any) => x.name === n)!.id;
  const mods = Object.values(doc.modifiers) as any[];
  const conform = mods.find((m) => m.type === "conform"), deform = mods.find((m) => m.type === "pathdeform");
  say("a script names Conform's targets and a picked path", JSON.stringify(conform.params.targets) === JSON.stringify([byName("Ground")]) && conform.params.before[0] === byName("Ground") && deform.params.path.node === byName("Rail"), { conform: conform.params, deform: deform.params });
}
{
  // Max's Text, extruded: words as closed splines laid out from the typeface, centred on the pivot, in metres.
  const { sceneFromScript, textShape } = await import("../src/index.ts");
  const doc = sceneFromScript((studio: any) => {
    const t = studio.create("text", { name: "Sign", text: "RECLAIM", size: 0.2, bold: true });
    t.addModifier("extrude", { amount: 0.02 });
  });
  const c = cookAsset(doc, none);
  const b = bounds(c.meshes[0]!.geometry);
  const two = textShape({ text: "AB\nC", size: 1, alignment: "center" });
  const italic = textShape({ text: "I", size: 1, italic: true });
  const lean = Math.max(...italic.splines[0]!.knots.map((k) => k.point[0])) - Math.min(...italic.splines[0]!.knots.map((k) => k.point[0]));
  say("text extruded: RECLAIM in bold, 2 cm deep, centred", c.meshes.length === 1 && !c.problems.length && Math.abs(b[0] + b[3]) < 1e-6 && b[3] - b[0] > 1 && b[3] - b[0] < 1.4 && Math.abs(b[4] - b[1] - 0.02) < 1e-6, { bounds: b, problems: c.problems, splines: textShape({ text: "RECLAIM", size: 0.2, bold: true }).splines.length, twoLines: two.splines.length, italicWidth: +lean.toFixed(3) });
}
{
  // Two pieces of one name in a placed scene stay two; a scene that places itself, cooked with its own file in
  // `within`, is refused at once (no nested copy).
  const box = (id: string) => ({ id, base: { kind: "primitive", type: "box", params: { length: 0.2, width: 0.2, height: 0.2 } }, modifiers: [] });
  const fridge = base({ objects: { a: box("a"), b: box("b") }, nodes: { d1: node("d1", "a", { name: "drawer", piece: true }), d2: node("d2", "b", { name: "drawer", piece: true }) } });
  const kitchen = base({ objects: { f: { id: "f", base: { kind: "scene", file: "fridge.scene.json" }, modifiers: [] } }, nodes: { f: node("f", "f") } });
  const me = base({ objects: { k: box("k"), me: { id: "me", base: { kind: "scene", file: "me.scene.json" }, modifiers: [] } }, nodes: { k: node("k", "k"), me: node("me", "me") } });
  const files: Record<string, any> = { "fridge.scene.json": fridge, "me.scene.json": me };
  const host: CookHost = { guidesOf: () => undefined, cookParts: () => null, sceneOf: (file) => files[file] ?? null };
  const k = cookAsset(kitchen, host);
  const self = cookAsset(me, host, { within: ["me.scene.json"] });
  say("placed pieces of one name stay apart; self-placement refused at once", k.pieces.length === 2 && self.meshes.length === 1 && self.problems.some((p) => p.includes("places")), { pieces: k.pieces.map((p) => p.name), selfMeshes: self.meshes.length });
}
{
  // A modifier two objects share runs in each one's own context (SceneObject.contexts), as the studio fits one gizmo
  // over both: B's frame put 1 m off bends it differently from A, which fits itself.
  const box = (id: string, extra: Record<string, unknown> = {}) => ({ id, base: { kind: "primitive", type: "box", params: { length: 0.4, width: 0.4, height: 3, heightSegs: 24 } }, modifiers: ["bend"], ...extra });
  const frame = [[1, 0, 0], [0, 1, 0], [0, 0, 1], [-1, 0, -1.5]];
  const doc = base({
    objects: { a: box("a"), b: box("b", { contexts: { bend: { frame, box: [[-1.2, -0.2, -1.5], [1.2, 0.2, 1.5]] } } }) },
    nodes: { an: node("an", "a"), bn: node("bn", "b") },
    modifiers: { bend: { id: "bend", type: "bend", enabled: true, params: { angle: 90 } } },
  });
  const c = cookAsset(doc, none);
  const ba = bounds(c.meshes.find((m) => m.node === "an")!.geometry), bb = bounds(c.meshes.find((m) => m.node === "bn")!.geometry);
  say("a shared modifier runs in each object's own context", !c.problems.length && JSON.stringify(ba) !== JSON.stringify(bb), { a: ba, b: bb, problems: c.problems });
}
{
  // Memory: the same scenes cooked again and again leave no engine object behind (a Bend, a Boolean, a Conform, a
  // placed scene, an extruded text), so what a game cooks a thousand times costs what one cook does.
  const { sceneFromScript } = await import("../src/index.ts");
  const scene = sceneFromScript((studio: any) => {
    const ground = studio.create("plane", { name: "Ground", length: 4, width: 4, lengthSegs: 4, widthSegs: 4 });
    const post = studio.create("box", { name: "Post", length: 0.2, width: 0.2, height: 2, heightSegs: 8 });
    post.addModifier("bend", { angle: 40 });
    const cut = studio.create("sphere", { name: "Cut", radius: 0.3, segments: 12 });
    post.boolean("subtract", cut);
    const crate = studio.create("box", { name: "Crate", length: 0.3, width: 0.3, height: 0.3, heightSegs: 3, pos: [1, 1, 0.5] });
    crate.addModifier("conform", { targets: [ground] });
    studio.create("text", { name: "Sign", text: "AB", size: 0.2 }).addModifier("extrude", { amount: 0.02 });
  });
  const cookOnce = () => {
    const c = cookAsset(scene, none);
    for (const m of c.meshes) m.geometry.dispose();
    return c.problems;
  };
  const problems = cookOnce();
  const after1 = alive;
  for (let k = 0; k < 20; k++) cookOnce();
  say("cooking again leaves no engine object behind", !problems.length && alive === after1, { problems, afterOne: after1, afterTwentyOne: alive });
}
{
  // A procedural graph cooks as the studio draws it: its output under the object's own modifiers, Z up as Max's;
  // a failing operator says which node and hands on nothing; a second cook finds every node's result kept.
  const { evaluateGraph } = await import("../src/graph.ts");
  const graph = {
    output: "lift",
    nodes: {
      ball: { op: "sphere@1", params: { radius: 1, detail: 3 }, inputs: [] },
      up: { op: "transform@1", params: { x: 0, y: 0, z: 2, rx: 0, ry: 0, rz: 0, scale: 1 }, inputs: ["ball"] },
      lift: { op: "noise@1", params: { attribute: "noise", amplitude: 1, offset: 0, size: 1, octaves: 2, ridged: false, seed: 1 }, inputs: ["up"] },
    },
  };
  const d = base({ objects: { g: { id: "g", base: { kind: "graph", graph }, modifiers: [] } }, nodes: { gn: node("gn", "g") } });
  const c = cookAsset(d, none);
  const b = bounds(c.meshes[0]!.geometry);
  // Z up in the graph is Y up in three.js: the sphere lifted 2 stands from 1 to 3 on Y.
  say("a graph cooks, its Z up", !c.problems.length && b[1] === 1 && b[4] === 3, { bounds: b, problems: c.problems });
  const again = evaluateGraph(graph as never);
  say("a graph cooked again finds its results kept", Object.values(again.stats).every((s) => s.cached));
  const broken = base({ objects: { g: { id: "g", base: { kind: "graph", graph: { output: "d", nodes: { s: graph.nodes.ball, d: { op: "displace@1", params: { attribute: "nothing", scale: 1 }, inputs: ["s"] } } } }, modifiers: [] } }, nodes: { gn: node("gn", "g") } });
  const cb = cookAsset(broken, none);
  say("a failing operator says which node", cb.problems.some((p) => p.includes("Displace") && p.includes("nothing")), cb.problems);
}
{
  // Object Merge: a graph reads another object's by name, and the cooker cooks what it reads; packed copies (Copy to
  // Points with pack on) cook as real geometry, as many triangles as the copies would have.
  const ground = { output: "g", nodes: { g: { op: "grid@1", params: { width: 2, length: 2, columns: 4, rows: 4 }, inputs: [] } } };
  const reader = {
    output: "c",
    nodes: {
      m: { op: "objectMerge@1", params: { object: "Ground" }, inputs: [] },
      s: { op: "sphere@1", params: { radius: 0.1, detail: 1 }, inputs: [] },
      c: { op: "copyToPoints@1", params: { scale: 1, scaleAttribute: "scale", align: false, spin: false, seed: 1, pack: true }, inputs: ["s", "m"] },
    },
  };
  const d = base({
    objects: { a: { id: "a", base: { kind: "graph", graph: ground }, modifiers: [] }, b: { id: "b", base: { kind: "graph", graph: reader }, modifiers: [] } },
    nodes: { an: node("an", "a", { name: "Ground" }), bn: node("bn", "b") },
  });
  const c = cookAsset(d, none);
  const copies = c.meshes.find((m) => m.node === "bn")?.geometry;
  // 25 points of the grid, each an 80-triangle sphere.
  const triangles = copies ? (copies.index ? copies.index.count : copies.getAttribute("position").count) / 3 : 0;
  say("Object Merge reads another graph by name; packed copies cook real", !c.problems.length && triangles === 25 * 80, { triangles, problems: c.problems });
}
{
  // Attribute Math: an expression over attributes, never run as code; a group from one; PolyWire on a polyline.
  const { evaluateGraph } = await import("../src/graph.ts");
  const g = {
    output: "wire",
    nodes: {
      grid: { op: "grid@1", params: { width: 2, length: 2, columns: 2, rows: 2 }, inputs: [] },
      h: { op: "attributeMath@1", params: { attribute: "h", expression: "P.x * 2 + (P.y > 0 ? 1 : 0)", group: false }, inputs: ["grid"] },
      top: { op: "attributeMath@1", params: { attribute: "top", expression: "h >= 1", group: true }, inputs: ["h"] },
      wire: { op: "polyWire@1", params: { curves: "", radius: "none", radiusScale: 1, minRadius: 0.05, sides: 4 }, inputs: ["top"] },
    },
  };
  const r = evaluateGraph(g as never, "top");
  const h = r.geometry?.get("point", "h")?.data, top = r.geometry?.get("point", "top")?.data;
  // The grid's points run x −1, 0, 1 along each row, rows y −1, 0, 1.
  const ok = !!h && !!top && h[0] === -2 && h[8] === 3 && top[0] === 0 && top[8] === 1;
  say("Attribute Math writes values and groups from an expression", ok && !r.problems.length, { h: h && [...h], problems: r.problems });
  const bad = evaluateGraph({ output: "m", nodes: { s: g.nodes.grid, m: { op: "attributeMath@1", params: { attribute: "x", expression: "alert(1)", group: false }, inputs: ["s"] } } } as never);
  say("an expression can't call what isn't its own", bad.problems.some((p) => p.includes("no function")), bad.problems);
}
{
  // Graph settings: a number written over them, Attribute Math reading one, a missing one refused by name; a Switch
  // cooks only the input it picks (the other, failing, is never run); Blast deletes a group's primitives.
  const { evaluateGraph } = await import("../src/graph.ts");
  const g = {
    output: "pick",
    settings: { size: { value: 3 }, which: { value: 1 } },
    nodes: {
      grid: { op: "grid@1", params: { width: "=size * 2", length: 2, columns: 2, rows: 2 }, inputs: [] },
      far: { op: "attributeMath@1", params: { attribute: "far", expression: "P.x > size", group: true }, inputs: ["grid"] },
      broken: { op: "displace@1", params: { attribute: "nothing", scale: 1 }, inputs: ["grid"] },
      pick: { op: "switch@1", params: { index: "=which" }, inputs: ["broken", "far"] },
      cut: { op: "blast@1", params: { domain: "point", pattern: "far", keep: false }, inputs: ["far"] },
    },
  };
  const r = evaluateGraph(g as never);
  const P = r.geometry?.get("point", "position")?.data;
  const far = r.geometry?.get("point", "far")?.data;
  // A grid 6 wide: x −3, 0, 3; none past 3.
  say("a setting steers a node's number and an expression", !!P && P[2 * 3] === 3 && !!far && [...far].every((v) => v === 0) && !r.problems.length, { x: P && P[6], problems: r.problems });
  say("a Switch cooks only the input it picks", !r.stats.broken, Object.keys(r.stats));
  const missing = evaluateGraph({ ...g, nodes: { ...g.nodes, grid: { ...g.nodes.grid, params: { ...g.nodes.grid.params, width: "=nope" } } } } as never, "grid");
  say("a formula naming no setting says so", missing.problems.some((p) => p.includes('no setting "nope"')), missing.problems);
  // A grid 2 wide (x −1, 0, 1) with its points right of the middle picked: Blast takes the two quads that touch them.
  const cut = evaluateGraph({ output: "cut", settings: { edge: { value: 0 } }, nodes: { grid: { op: "grid@1", params: { width: 2, length: 2, columns: 2, rows: 2 }, inputs: [] }, right: { op: "attributeMath@1", params: { attribute: "right", expression: "P.x > edge", group: true }, inputs: ["grid"] }, cut: { op: "blast@1", params: { domain: "point", pattern: "right", keep: false }, inputs: ["right"] } } } as never);
  say("Blast deletes the primitives a point group touches", cut.geometry?.primitiveCount === 2, { prims: cut.geometry?.primitiveCount });
  // A setting read only inside an expression (nothing upstream changes with it) still cooks the node again (the
  // key held the expression's text, not the setting's value, so k 1 and k 2 both gave 10).
  const scaled = (k: number) => {
    const r = evaluateGraph({ output: "m", settings: { k: { value: k } }, nodes: { grid: { op: "grid@1", params: { width: 1, length: 1, columns: 1, rows: 1 }, inputs: [] }, m: { op: "attributeMath@1", params: { attribute: "v", expression: "k * 10", group: false }, inputs: ["grid"] } } } as never);
    return r.geometry?.get("point", "v")?.data[0];
  };
  const [one, two] = [scaled(1), scaled(2)];
  say("a setting read in an expression cooks it again", one === 10 && two === 20, { one, two });
}
{
  // A graph as a digital asset: a scene file holding a graph object whose setting is exposed, placed twice with its own
  // value each (and a third placement that sets none, following the file).
  const graph = {
    output: "ball",
    settings: { size: { value: 0.5, min: 0.1, max: 2 } },
    nodes: { ball: { op: "sphere@1", params: { radius: "=size", detail: 2 }, inputs: [] } },
  };
  const asset = base({ objects: { g: { id: "g", base: { kind: "graph", graph }, modifiers: [] } }, nodes: { gn: node("gn", "g") }, asset: { exposed: [{ key: "size", label: "Size", path: "object:g/base/graph/settings/size/value" }] } });
  const files: Record<string, unknown> = { "pebble/v1.scene.json": asset };
  const place = (id: string, values?: Record<string, number>) => ({ id, base: { kind: "scene", file: "pebble/v1.scene.json", ...(values ? { values } : {}) }, modifiers: [] });
  const d = base({ objects: { a: place("a", { size: 1 }), b: place("b", { size: 2 }), c: place("c") }, nodes: { an: node("an", "a"), bn: node("bn", "b"), cn: node("cn", "c") } });
  const c = cookAsset(d, { guidesOf: () => undefined, cookParts: () => null, sceneOf: (file) => (files[file] as never) ?? null });
  const width = (n: string) => { const m = c.meshes.find((x) => x.node === n); return m ? bounds(m.geometry)[3]! - bounds(m.geometry)[0]! : -1; };
  say("a graph asset placed with its own values, or following the file", Math.abs(width("an") - 2) < 0.05 && Math.abs(width("bn") - 4) < 0.1 && Math.abs(width("cn") - 1) < 0.05, { a: width("an"), b: width("bn"), c: width("cn"), problems: c.problems });
}
{
  // An Editable Poly (studio.poly) with an Edit Poly step on it (a low-poly ground tweaked by
  // hand): cooked from its polygons, so the step's polygon index names the polygon it was recorded on. A 2 × 1 quad strip in
  // Max's XY plane; polygon 1 (x from 1 to 2) extruded up 0.5 along its normal (+Z in Max, +Y in three's axes).
  const mesh = { positions: [0, 0, 0, 1, 0, 0, 2, 0, 0, 0, 1, 0, 1, 1, 0, 2, 1, 0], polygons: [[0, 1, 4, 3], [1, 2, 5, 4]] };
  const d = base({
    objects: { p: { id: "p", base: { kind: "poly", mesh }, modifiers: ["ep"] } },
    modifiers: { ep: { id: "ep", type: "editpoly", enabled: true, params: { ops: [{ op: "extrude", level: "polygon", selection: [1], type: "group", height: 0.5 }] } } },
    nodes: { pn: node("pn", "p") },
  });
  const c = cookAsset(d, none);
  const m = c.meshes.find((x) => x.node === "pn");
  const b = m ? bounds(m.geometry) : null;
  // Three's axes: Max's Z up is three's Y up. The extruded polygon reaches 0.5 up; the other stays at 0.
  say("an Editable Poly cooks, its Edit Poly step on the polygon it names", !!b && Math.abs(b[4]! - 0.5) < 1e-3 && Math.abs(b[0]!) < 1e-3 && Math.abs(b[3]! - 2) < 1e-3 && !c.problems.length, { bounds: b, problems: c.problems });
}
{
  // The same with a Boolean above the Edit Poly (a stack taking other objects was cooked from the
  // triangles, so the step's polygon index named another part than the studio shows). A unit cube, its top (polygon 1)
  // extruded 1 up to 2; a wide box from 1.5 up subtracted, so the result stands 1.5 high. From the triangles, polygon 1
  // is a side's half, and the top stays at 1.
  const mesh = {
    positions: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1],
    polygons: [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]],
  };
  const d = base({
    objects: {
      p: { id: "p", base: { kind: "poly", mesh }, modifiers: ["ep", "cut"] },
      k: { id: "k", base: { kind: "primitive", type: "box", params: { length: 3, width: 3, height: 2 } }, modifiers: [] },
    },
    modifiers: {
      ep: { id: "ep", type: "editpoly", enabled: true, params: { ops: [{ op: "extrude", level: "polygon", selection: [1], type: "group", height: 1 }] } },
      cut: { id: "cut", type: "boolean", enabled: true, params: { operands: [{ id: "kn", operation: "subtract" }] } },
    },
    nodes: { pn: node("pn", "p"), kn: node("kn", "k", { hidden: true, transform: { position: [0, 1.5, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] } }) },
  });
  const c = cookAsset(d, none);
  const m = c.meshes.find((x) => x.node === "pn");
  const b = m ? bounds(m.geometry) : null;
  say("an Editable Poly with a Boolean cooks from its polygons, the operand cutting it", !!b && Math.abs(b[4]! - 1.5) < 1e-3 && Math.abs(b[1]!) < 1e-3 && !c.problems.length, { bounds: b, problems: c.problems });
}
{
  // An Editable Poly's own selection passed up its stack (`poly_select` with `keep` writes it, the
  // views passed it to the Chamfer above, the cooker didn't, so a game chamfered every edge). A unit cube, four of its
  // edges kept, chamfered at 0.1: a volume less than the cube by four edges' cut, not twelve.
  const positions = [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1];
  const polygons = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]];
  const cut = (selection: unknown) => {
    const d = base({
      objects: { p: { id: "p", base: { kind: "poly", mesh: { positions, polygons, ...(selection ? { selection } : {}) } }, modifiers: ["ch"] } },
      modifiers: { ch: { id: "ch", type: "chamfer", enabled: true, params: { amount: 0.1, segments: 1 } } },
      nodes: { pn: node("pn", "p") },
    });
    const g = cookAsset(d, none).meshes.find((x) => x.node === "pn")!.geometry;
    const p = g.getAttribute("position"), index = g.index!;
    let v = 0;
    const at = (k: number) => new THREE.Vector3().fromBufferAttribute(p as never, index.getX(k));
    for (let k = 0; k < index.count; k += 3) v += at(k).dot(at(k + 1).cross(at(k + 2))) / 6;
    return 1 - Math.abs(v);
  };
  const four = cut({ level: "edge", edge: [0, 1, 2, 3] }), all = cut(null);
  say("an Editable Poly's kept selection reaches the modifier above", four > 0 && all > 2.5 * four, { four, all });
}
{
  // A Loft (Max's, as a modifier on its path; open-formats' engine, 2026-12-07): a straight path 10 up Max's Z, a 2 × 2
  // square picked at 0 % and a circle of radius 1 at 100 %, kept by node. It stands 10 high (three's y), 2 wide at its
  // foot; the circle made larger widens its top: the Loft follows the shape it picked.
  const loft = (radius: number) => {
    const d = base({
      objects: {
        path: { id: "path", base: { kind: "spline", shape: { splines: [{ closed: false, knots: [{ kind: "corner", point: [0, 0, 0] }, { kind: "corner", point: [0, 0, 10] }] }] } }, modifiers: ["lo"] },
        sq: { id: "sq", base: { kind: "shape", type: "rectangle", params: { length: 2, width: 2 } }, modifiers: [] },
        ci: { id: "ci", base: { kind: "shape", type: "circle", params: { radius } }, modifiers: [] },
      },
      modifiers: { lo: { id: "lo", type: "loft", enabled: true, params: { shapes: [{ at: 0, node: "sqn" }, { at: 100, node: "cin" }] } } },
      nodes: { pathn: node("pathn", "path"), sqn: node("sqn", "sq", { transform: { position: [5, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] } }), cin: node("cin", "ci", { transform: { position: [9, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] } }) },
    });
    const c = cookAsset(d, none);
    const m = c.meshes.find((x) => x.node === "pathn");
    return { b: m ? bounds(m.geometry) : null, problems: c.problems, triangles: m ? (m.geometry.index ? m.geometry.index.count : m.geometry.getAttribute("position").count) / 3 : 0 };
  };
  const small = loft(1), large = loft(3);
  const height = small.b ? small.b[4]! - small.b[1]! : 0;
  say("a Loft cooks along its path from the shapes it picked, and follows them", !!small.b && Math.abs(height - 10) < 1e-3 && small.triangles > 0 && !small.problems.length && !!large.b && large.b[3]! - large.b[0]! > small.b[3]! - small.b[0]! + 1, { small, large: large.b });
}
{
  // A scene's named ranges as clips (a ring "waking", its blocks linked under the ring, a
  // number its shaders read, a named time). The parent moves 2 along x and turns 90 degrees about three's y over frames 0
  // to 10; its child, 1 along its x, ends at (2, 0, -1). The keyed number reads 0.5 half way; the tag is an event.
  const q90 = [0, Math.SQRT1_2, 0, Math.SQRT1_2];
  const d = base({
    objects: { b: { id: "b", base: { kind: "primitive", type: "box", params: { length: 0.2, width: 0.2, height: 0.2 } }, modifiers: [] } },
    nodes: { pa: node("pa", "b", { extensions: { game: { wake: 0 } } }), ch: node("ch", "b", { parent: "pa", transform: { position: [1, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] } }) },
    animation: {
      start: 0,
      end: 20,
      fps: 30,
      tracks: {
        "node:pa|transform|position": { path: "node:pa/transform/position", keys: [{ t: 0, v: [0, 0, 0], kind: "linear" }, { t: 10, v: [2, 0, 0], kind: "linear" }] },
        "node:pa|transform|rotation": { path: "node:pa/transform/rotation", keys: [{ t: 0, v: [0, 0, 0, 1], kind: "linear" }, { t: 10, v: q90, kind: "linear" }] },
        "node:pa|extensions|game|wake": { path: "node:pa/extensions/game/wake", keys: [{ t: 0, v: 0, kind: "linear" }, { t: 10, v: 1, kind: "linear" }] },
      },
      clips: [{ name: "waking", start: 0, end: 10 }, { name: "luring", start: 12, end: 20, loop: true }],
      tags: [{ name: "through", t: 5 }],
    },
  });
  const c = cookAsset(d, none);
  const waking = c.clips.find((x) => x.name === "waking");
  const track = (name: string) => waking?.clip.tracks.find((t) => t.name === name);
  const at = (node: string) => {
    const [p, q, s] = [track(`${node}.position`), track(`${node}.quaternion`), track(`${node}.scale`)];
    if (!p || !q || !s) return null;
    const last = (t: THREE.KeyframeTrack, n: number) => [...t.values.slice(t.values.length - n)];
    const m = new THREE.Matrix4().compose(new THREE.Vector3(...last(p, 3)), new THREE.Quaternion(...last(q, 4)), new THREE.Vector3(...last(s, 3)));
    return m;
  };
  const child = at("ch")?.clone();
  const childEnd = child ? new THREE.Vector3(1, 0, 0).applyMatrix4(child).toArray().map((v) => +v.toFixed(3)) : null;
  const wake = waking?.params.find((p) => p.name === "game/wake");
  const half = wake?.sample(5 / 30);
  const luring = c.clips.find((x) => x.name === "luring");
  say(
    "named ranges cook as clips: a linked node moves with its parent, a keyed extension samples, a tag is an event",
    !!childEnd && Math.abs(childEnd[0]! - 2) < 1e-3 && Math.abs(childEnd[1]!) < 1e-3 && Math.abs(childEnd[2]! + 1) < 1e-3 && half === 0.5 && waking?.events[0]?.name === "through" && Math.abs(waking.events[0].time - 5 / 30) < 1e-9 && luring?.loop === true && waking?.clip.duration === 10 / 30 && !c.problems.length,
    { childEnd, half, events: waking?.events, tracks: waking?.clip.tracks.map((t) => t.name), problems: c.problems },
  );
}
{
  // Instances (2026-12-07): forty copies of one bent box, each placed and turned its own way, cook once and come out as
  // one geometry with forty places; each copy placed by its matrix covers what the same node cooks to as a mesh. A
  // mirrored copy and one with its own material stay apart; without the option, nothing changes. In metres and in cm.
  for (const units of ["m", "cm"]) {
    const nodes: Record<string, unknown> = {};
    for (let i = 0; i < 40; i++) {
      const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, i * 0.3, i * 0.1));
      nodes[`n${i}`] = node(`n${i}`, "b", { transform: { position: [i % 8, 0, Math.floor(i / 8)], rotation: [q.x, q.y, q.z, q.w], scale: [1, 1 + (i % 3) * 0.5, 1] } });
    }
    nodes.mirrored = node("mirrored", "b", { transform: { position: [0, 0, -3], rotation: [0, 0, 0, 1], scale: [-1, 1, 1] } });
    nodes.red = node("red", "b", { material: "red" });
    const d = base({
      units,
      objects: { b: { id: "b", base: { kind: "primitive", type: "box", params: { length: 0.3, width: 0.3, height: 1, heightSegs: 6 } }, modifiers: ["bend"] } },
      modifiers: { bend: { id: "bend", type: "bend", params: { angle: 40, axis: "z" }, enabled: true } },
      nodes,
    });
    const asMeshes = cookAsset(d, none);
    const asInstances = cookAsset(d, none, { instances: true });
    const group = asInstances.instances[0];
    let worst = 0;
    if (group)
      group.nodes.forEach((id, k) => {
        const placedCopy = group.geometry.clone().applyMatrix4(group.matrices[k]!);
        const mesh = asMeshes.meshes.find((m) => m.node === id)!;
        const [a, b] = [bounds(placedCopy), bounds(mesh.geometry)];
        worst = Math.max(worst, ...a.map((v, j) => Math.abs(v - b[j]!)));
      });
    const apart = asInstances.meshes.map((m) => m.node).sort();
    say(
      `instances (${units}): forty copies as one geometry, each placed as its mesh; the mirrored and the red apart`,
      asInstances.instances.length === 1 && group?.nodes.length === 40 && worst < 1e-4 && apart.join() === "mirrored,red" && asMeshes.instances.length === 0 && asMeshes.meshes.length === 42 && !asInstances.problems.filter((p) => !p.includes("material")).length,
      { groups: asInstances.instances.length, copies: group?.nodes.length, worst, apart, problems: asInstances.problems },
    );
  }
}
{
  // A graph's packed copies as instances (2026-12-25): eighty bent leaves (two materials in one leaf) and three stones packed at the points of a grid
  // and of a disc, one inside the other, with loose geometry beside them. Asked for, each kind is one geometry an entry and its places; drawn at them, the
  // asset covers what it does as meshes: as many triangles a material, the same corners, the same way round. Mirrored, in centimetres, and placed twice.
  const leaf = {
    g: { op: "grid@1", params: { width: 0.1, length: 0.2, columns: 1, rows: 2 }, inputs: [] },
    r: { op: "attributeMath@1", params: { attribute: "P", expression: "P.x, P.y, P.y * P.y * 4 + P.x", group: false, size: 3 }, inputs: ["g"] },
    tip: { op: "group@1", params: { name: "tip", domain: "primitive", pattern: "0" }, inputs: ["r"] },
    two: { op: "materialId@1", params: { group: "tip", id: 2 }, inputs: ["tip"] },
  };
  const copy = (a: string, b: string, more = {}) => ({ op: "copyToPoints@1", params: { scale: 1, align: true, spin: true, seed: 3, pack: true, ...more }, inputs: [a, b] });
  const nodesOf = {
    ...leaf,
    twig: { op: "phyllotaxis@1", params: { count: 8, radius: 0.5, angle: 137.508, dome: 0.2, facing: "dome", layout: "disc", up: false }, inputs: [] },
    sprig: copy("two", "twig"),
    ground: { op: "grid@1", params: { width: 6, length: 4, columns: 4, rows: 1 }, inputs: [] },
    tree: copy("sprig", "ground"),
    stone: { op: "sphere@1", params: { radius: 0.2, detail: 1 }, inputs: [] },
    three: { op: "phyllotaxis@1", params: { count: 3, radius: 2, angle: 137.508, dome: 0, facing: "up", layout: "disc", up: false }, inputs: [] },
    stones: copy("stone", "three"),
    all: { op: "merge@1", params: {}, inputs: ["tree", "stones", "ground"] },
  };
  const graph = { output: "all", nodes: nodesOf };
  const material = (id: string, extra = {}) => ({ id, name: id, type: "openpbr", params: {}, maps: {}, ...extra });
  const place = (scale: number[], position = [1, 2, 3]) => ({ transform: { position, rotation: new THREE.Quaternion().setFromEuler(new THREE.Euler(0.3, 0.8, 0)).toArray(), scale } });
  const scene = (extra = {}, more: Record<string, unknown> = {}) =>
    base({
      materials: { green: material("green"), red: material("red"), m: { ...material("m", { type: "multi" }), params: { count: 2 }, maps: { slot1: "green", slot2: "red" } } },
      objects: { o: { id: "o", base: { kind: "graph", graph }, modifiers: [] } },
      nodes: { n: node("n", "o", { material: "m", ...place([1, 1, 1]), ...extra }) },
      ...more,
    });
  type Cooked = ReturnType<typeof cookAsset>;
  /** Every triangle's corners by material, each turned to start at its lowest corner so its way round is kept, as they are drawn. */
  const drawn = (c: Cooked) => {
    const out: string[] = [];
    const add = (g: THREE.BufferGeometry, material: string, m?: THREE.Matrix4) => {
      const p = g.getAttribute("position"), count = g.index?.count ?? p.count, v = new THREE.Vector3();
      for (let k = 0; k < count; k += 3) {
        const corners = [0, 1, 2].map((j) => { v.fromBufferAttribute(p, g.index ? g.index.getX(k + j) : k + j); if (m) v.applyMatrix4(m); return v.toArray().map((x) => Math.round(x * 200) + 0).join(); });
        const low = corners.indexOf([...corners].sort()[0]!);
        out.push(`${material} ${[0, 1, 2].map((j) => corners[(low + j) % 3]).join(" ")}`);
      }
    };
    for (const m of c.meshes) add(m.geometry, `${m.scene ?? ""}/${m.material}`);
    for (const g of c.instances) for (const m of g.matrices) add(g.geometry, `${g.scene ?? ""}/${g.material}`, m);
    return out.sort();
  };
  /** The share of one's triangles that aren't among the other's: a corner on a step of the rounding may fall either side. */
  const apartBy = (a: string[], b: string[]) => {
    const left = new Map<string, number>();
    for (const t of a) left.set(t, (left.get(t) ?? 0) + 1);
    let missing = Math.abs(a.length - b.length);
    for (const t of b) (left.get(t) ?? 0) > 0 ? left.set(t, left.get(t)! - 1) : missing++;
    return missing / Math.max(1, a.length);
  };
  const host: CookHost = { ...none, sceneOf: (file) => (file === "tree.3js" ? scene() : null) };
  const cases: [string, ReturnType<typeof scene>, number, number][] = [
    ["as they stand", scene(), 3, 163],
    ["under a mirrored node", scene(place([-1, 1, 1.5])), 3, 163],
    ["in centimetres", scene({}, { units: "cm" }), 3, 163],
    ["in a placed scene, mirrored", base({ objects: { s: { id: "s", base: { kind: "scene", file: "tree.3js" }, modifiers: [] } }, nodes: { a: node("a", "s", place([2, 2, 2])), b: node("b", "s", place([-1, 1, 1], [9, 0, 0])) } }), 6, 326],
  ];
  for (const [label, d, entries, copies] of cases) {
    const whole = cookAsset(d, host), asked = cookAsset(d, host, { instances: true });
    const by = apartBy(drawn(whole), drawn(asked));
    const flat = asked.instances.every((g) => g.matrices.every((m) => m.determinant() > 0) && g.nodes.length === g.matrices.length && !!g.geometry.getAttribute("normal"));
    const got = asked.instances.reduce((sum, g) => sum + g.matrices.length, 0);
    say(`packed copies as instances, ${label}: what is drawn is what the meshes draw`, by < 0.02 && flat && !whole.instances.length && asked.instances.length === entries && got === copies && asked.problems.join() === whole.problems.join(), { by: +by.toFixed(4), triangles: drawn(whole).length, entries: asked.instances.map((g) => [g.scene ?? "", g.material, g.matrices.length]), meshes: asked.meshes.length, problems: asked.problems });
  }
  // What stays a mesh, and says why; and a material ID each copy is given goes with it.
  const bend = { modifiers: { bend: { id: "bend", type: "bend", params: { angle: 40, axis: "z" }, enabled: true } }, objects: { o: { id: "o", base: { kind: "graph", graph }, modifiers: ["bend"] } } };
  const clip = { animation: { fps: 30, start: 0, end: 30, clips: [{ name: "go", start: 0, end: 30 }], tracks: { t: { path: "node:n/transform/position", keys: [{ t: 0, v: [0, 0, 0], kind: "linear" }, { t: 30, v: [1, 0, 0], kind: "linear" }] } } } };
  const tinted = { objects: { o: { id: "o", base: { kind: "graph", graph: { output: "t", nodes: { ...nodesOf, v: { op: "attributeMath@1", params: { attribute: "tint", expression: "ptnum", group: false }, inputs: ["stones"] }, t: { op: "attributePromote@1", params: { name: "tint", from: "point", to: "primitive" }, inputs: ["v"] } } } }, modifiers: [] } } };
  for (const [label, d, why] of [["in a piece", scene({ piece: true }), "piece"], ["moved by a clip", scene({}, clip), "clip"], ["bent by a modifier", scene({}, bend), "modifiers"], ["each with a value of its own", scene({}, tinted), "tint"]] as const) {
    const c = cookAsset(d, none, { instances: true });
    say(`packed copies ${label} stay in the mesh, and it says so`, !c.instances.length && c.problems.filter((p) => p.includes("packed copies") && p.includes(why)).length === 1, c.problems);
  }
  // For an app that moves each node itself: its copies apart, and the clip that moves it.
  const alone = { ...clip, objects: { o: { id: "o", base: { kind: "graph", graph: { output: "stones", nodes: nodesOf } }, modifiers: [] } } };
  const moved = cookAsset(scene({}, alone), none, { instances: { clones: false } });
  const tracksOf = (c: typeof moved) => c.clips.flatMap((k) => k.clip.tracks.map((t) => t.name)).sort().join();
  say("packed copies apart from a node a clip moves: the clip has its tracks", moved.instances.length > 0 && !moved.meshes.length && tracksOf(moved) !== "" && tracksOf(moved) === tracksOf(cookAsset(scene({}, alone), none)), tracksOf(moved));
  const fog = { objects: { o: { id: "o", base: { kind: "graph", graph: { output: "t", nodes: { ...nodesOf, fog: { op: "volumeFromMesh@1", params: {}, inputs: ["stone"] }, thin: { op: "blast@1", params: { kind: "volume", keep: true }, inputs: ["fog"] }, t: copy("thin", "three") } } }, modifiers: [] } } };
  const unseen = cookAsset(scene({}, fog), none, { instances: true });
  say("packed copies of what draws no surface (a volume) are no instances", unseen.graphs.n?.thin?.primitives === 1 && !unseen.instances.length && !unseen.problems.length, { made: unseen.graphs.n?.thin, instances: unseen.instances.length, problems: unseen.problems });
  const byId = { objects: { o: { id: "o", base: { kind: "graph", graph: { output: "t", nodes: { ...nodesOf, one: { op: "group@1", params: { name: "one", domain: "primitive", pattern: "0" }, inputs: ["stones"] }, t: { op: "materialId@1", params: { group: "one", id: 2 }, inputs: ["one"] } } } }, modifiers: [] } } };
  const c = cookAsset(scene({}, byId), none, { instances: true });
  say("a material ID given to a copy is that copy's", c.instances.map((g) => `${g.material} ${g.matrices.length}`).join() === "green 2" && c.meshes.map((m) => m.material).join() === "red", { instances: c.instances.map((g) => [g.material, g.matrices.length]), meshes: c.meshes.map((m) => m.material), problems: c.problems });
}
{
  // Color Ramp and colour settings (2026-12-07): a number through stops into `color`, linear; a stop naming a colour
  // setting ("=tip") takes it, and changing the setting cooks it again; a colour setting isn't a number to expressions.
  const { evaluateGraph } = await import("../src/graph.ts");
  const graph = (tip: string) => ({
    output: "ramp",
    settings: { tip: { value: 0, color: tip }, k: { value: 2 } },
    nodes: {
      grid: { op: "grid@1", params: { width: 2, length: 2, columns: 2, rows: 2 }, inputs: [] },
      h: { op: "attributeMath@1", params: { attribute: "h", expression: "P.x * k", group: false }, inputs: ["grid"] },
      ramp: { op: "colorRamp@1", params: { domain: "point", attribute: "h", from: -2, to: 2, stops: [{ at: 0, color: "#000000" }, { at: 1, color: "=tip" }], output: "color" }, inputs: ["h"] },
    },
  });
  const white = evaluateGraph(graph("#ffffff") as never);
  const red = evaluateGraph(graph("#ff0000") as never);
  const c = (r: typeof white, i: number) => [...(r.geometry?.get("point", "color")?.data.slice(i * 3, i * 3 + 3) ?? [])].map((v) => +v.toFixed(3));
  // x −1, 0, 1 → h −2, 0, 2 → t 0, 0.5, 1: black, half way in linear light, the tip.
  const ok = c(white, 0).join() === "0,0,0" && c(white, 1).join() === "0.5,0.5,0.5" && c(white, 2).join() === "1,1,1" && c(red, 2).join() === "1,0,0" && c(red, 1).join() === "0.5,0,0";
  const notANumber = evaluateGraph({ ...graph("#ffffff"), output: "bad", nodes: { ...graph("#ffffff").nodes, bad: { op: "attributeMath@1", params: { attribute: "x", expression: "tip", group: false }, inputs: ["grid"] } } } as never);
  say("Color Ramp writes linear colour from stops, a colour setting named in one; expressions don't read colours", ok && !white.problems.length && notANumber.problems.length > 0, { white: [c(white, 0), c(white, 1), c(white, 2)], red: [c(red, 1), c(red, 2)], problems: [...white.problems, ...notANumber.problems.slice(0, 1)] });
}
{
  // A Boolean on a shape's stack (found in testing, 2026-12-07: a hex nut, an NGon with Extrude less a cylinder,
  // cooked without its bore, while the studio drew it): an extruded rectangle 2 x 2 x 1 less a cylinder of radius 0.5
  // through it keeps 4 - pi/4 of volume, in the cooker as in the studio.
  const d = base({
    objects: {
      plate: { id: "plate", base: { kind: "shape", type: "rectangle", params: { length: 2, width: 2 } }, modifiers: ["ext", "cut"] },
      bore: { id: "bore", base: { kind: "primitive", type: "cylinder", params: { radius: 0.5, height: 3, sides: 64 } }, modifiers: [] },
    },
    modifiers: {
      ext: { id: "ext", type: "extrude", enabled: true, params: { amount: 1 } },
      cut: { id: "cut", type: "boolean", enabled: true, params: { operands: [{ id: "boren", operation: "subtract" }] } },
    },
    nodes: { platen: node("platen", "plate"), boren: node("boren", "bore", { hidden: true, transform: { position: [0, -1, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] } }) },
  });
  const c = cookAsset(d, none);
  const m = c.meshes.find((x) => x.node === "platen");
  let volume = 0;
  if (m) {
    const g = m.geometry, p = g.getAttribute("position"), index = g.index;
    const at = (k: number) => new THREE.Vector3().fromBufferAttribute(p, index ? index.getX(k) : k);
    for (let k = 0; k + 2 < (index ? index.count : p.count); k += 3) volume += at(k).dot(at(k + 1).cross(at(k + 2))) / 6;
  }
  const want = 4 - Math.PI * 0.25;
  say("a Boolean on a shape's stack cooks its cut", Math.abs(Math.abs(volume) - want) < 0.01 && !c.problems.length, { volume: +Math.abs(volume).toFixed(4), want: +want.toFixed(4), problems: c.problems });
}
{
  // A placed scene's lights, at any depth: where they stand, in metres and in the unit of the scene that places them, with the values it gives. A lamp in
  // centimetres (its bulb turned with its arm, a second light kept to it, a Dome) on a desk in metres, in a room; the lamp marked a piece in one.
  const lit = (id: string, type: string, params: Record<string, unknown>) => ({ id, base: { kind: "light", type, params: { enabled: true, color: "#ffffff", intensity: 2, ...params } }, modifiers: [] });
  const box = { id: "box", base: { kind: "primitive", type: "box", params: { length: 0.1, width: 0.1, height: 0.1 } }, modifiers: [] };
  const lamp = base({
    units: "cm",
    objects: { box, bulb: lit("bulb", "sphereLight", { radius: 3 }), own: lit("own", "omniLight", { placed: false }), sky: lit("sky", "domeLight", {}), off: lit("off", "omniLight", { enabled: false }) },
    nodes: { arm: node("arm", "box", { transform: { ...structuredClone(T), position: [0, 10, 0] } }), bulbn: node("bulbn", "bulb", { parent: "arm", transform: { ...structuredClone(T), position: [20, 0, 0] } }), ownn: node("ownn", "own"), skyn: node("skyn", "sky"), offn: node("offn", "off") },
    asset: { exposed: [], interface: { inputs: [{ key: "bright", label: "Bright", type: "number", default: 2, drives: [{ path: "object:bulb/base/params/intensity" }] }] } },
  });
  const placing = (file: string, extra: Record<string, unknown>, values?: Record<string, number>) => base({ units: "m", objects: { s: { id: "s", base: { kind: "scene", file, ...(values && { values }) }, modifiers: [] } }, nodes: { s: node("s", "s", extra) } });
  const quarter = Math.SQRT1_2;
  const files: Record<string, any> = {
    "lamp.3js": lamp,
    "desk.3js": placing("lamp.3js", { transform: { position: [1, 0.7, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] } }, { bright: 5 }),
    "piece.3js": placing("lamp.3js", { piece: true, transform: { position: [1, 0.7, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] } }),
  };
  const host: CookHost = { ...none, sceneOf: (file) => files[file] ?? null };
  const at = (m: THREE.Matrix4) => m.elements.slice(12, 15).map((v) => +v.toFixed(4));
  const alone = cookAsset(lamp, none);
  const room = cookAsset(placing("desk.3js", { transform: { position: [0, 0, 0], rotation: [0, quarter, 0, quarter], scale: [1, 1, 1] } }), host);
  const piece = cookAsset(files["piece.3js"], host);
  const [bulb] = room.lights;
  say("a scene alone gives its own lights, in metres, its Dome with them", alone.lights.map((l) => l.node).join() === "bulbn,ownn,skyn" && at(alone.lights[0]!.matrix).join() === "0.2,0.1,0", alone.lights.map((l) => [l.node, at(l.matrix)]));
  say("a placed scene's light comes from two deep, at its place, with its value; one kept to its scene and a Dome don't", room.lights.length === 1 && bulb!.scene === "lamp.3js" && at(bulb!.matrix).join() === "0,0.8,-1.2" && bulb!.params.intensity === 5 && Math.abs((bulb!.params.radius as number) - 0.03) < 1e-9, { lights: room.lights.map((l) => [l.node, l.scene, at(l.matrix), l.params]), problems: room.problems });
  // Object Properties inside it, a piece of it as well: the lamp's arm casts nothing, the desk placing it takes no shadows.
  const quiet = structuredClone(lamp);
  quiet.nodes.arm.render = { castShadows: false };
  const flagged = (extra: Record<string, unknown>) => ({ ...files, "lamp.3js": quiet, "desk.3js": placing("lamp.3js", { render: { receiveShadows: false }, ...extra }) }) as Record<string, any>;
  const flagsOf = (extra: Record<string, unknown>) => {
    const own = flagged(extra);
    const made = cookAsset(placing("desk.3js", {}), { ...none, sceneOf: (file) => own[file] ?? null });
    return [...made.meshes, ...made.pieces.flatMap((q) => q.meshes)].map((m) => [m.render?.castShadows, m.render?.receiveShadows, m.render?.renderable]);
  };
  const said = [flagsOf({}), flagsOf({ piece: true }), room.meshes.map((m) => m.render)];
  say("a placed scene's mesh says what of its Object Properties is off, however deep, and nothing where none is", JSON.stringify(said) === JSON.stringify([[[false, false, true]], [[false, false, true]], [null]]), said);
  const p = piece.pieces[0];
  const stands = p?.lights[0] && at(p.pivot.clone().multiply(p.lights[0].matrix));
  say("a piece's lights go with the piece", !piece.lights.length && piece.pieces.length === 1 && p!.lights.length === 1 && stands!.join() === "1.2,0.8,0", { lights: piece.lights.length, pieces: piece.pieces.map((q) => [q.name, q.lights.length]), stands });
}
{
  // World, from the document itself, as the studio gives it: what stands in the box, in the graph's own space, whoever draws it.
  const reads = (extra: Record<string, unknown> = {}) => ({ kind: "graph", graph: { output: "w", nodes: { w: { op: "world@1", params: { size: 4, below: 3, above: 3 }, inputs: [] }, ...extra } } });
  const at = (x: number, y = 0, z = 0) => ({ transform: { ...structuredClone(T), position: [x, y, z] } });
  const cube = { id: "cube", base: { kind: "primitive", type: "box", params: { length: 1, width: 1, height: 1 } }, modifiers: [] as string[] };
  const inner = base({ objects: { cube: { ...cube, id: "cube" } }, nodes: { shelf: node("shelf", "cube", at(0, 0, 0)), drawer: node("drawer", "cube", { ...at(0, 0.5, 0), piece: true }) } });
  const app: CookHost = { ...none, sceneOf: () => inner };
  const scene = (objects: Record<string, unknown>, nodes: Record<string, unknown>, more: Record<string, unknown> = {}) => base({ objects: { cube, r: { id: "r", base: reads(), modifiers: [] }, ...objects }, nodes: { near: node("near", "cube", at(11)), far: node("far", "cube", at(30)), hid: node("hid", "cube", { ...at(9), hidden: true }), rn: node("rn", "r", at(10)), ...nodes }, ...more });
  const of = (c: ReturnType<typeof cookAsset>, id: string) => c.meshes.filter((m) => m.node === id).map((m) => bounds(m.geometry)).join("|");
  const triangles = (c: ReturnType<typeof cookAsset>, id = "rn") => c.meshes.filter((m) => m.node === id).reduce((n, m) => n + (m.geometry.index ?? m.geometry.getAttribute("position")).count / 3, 0);
  const alone = cookAsset(scene({}, {}), app);
  say("a World reads the scene's other meshes, what stands in its box and is shown", !alone.problems.length && triangles(alone) === 12 && of(alone, "rn") === "10.5,0,-0.5,11.5,1,0.5", { problems: alone.problems, box: of(alone, "rn"), triangles: triangles(alone) });
  say("cooked again it is kept, and moved it is not", cookAsset(scene({}, {}), app).graphs.rn!.w!.cached && !cookAsset(scene({}, { near: node("near", "cube", at(11.25)) }), app).graphs.rn!.w!.cached);
  // A placed scene and its piece; a clone drawn as an instance; a cube whose piece has its own pivot.
  const placedIn = cookAsset(scene({ p: { id: "p", base: { kind: "scene", file: "shelf" }, modifiers: [] } }, { near: node("near", null), pn: node("pn", "p", at(9)), a: node("a", "cube", { ...at(11), piece: true }), b: node("b", "cube", at(10, 2)) }), app, { instances: true });
  say("a World reads placed scenes, their pieces, and copies drawn as instances", !placedIn.problems.length && triangles(placedIn) === 48 && of(placedIn, "rn") === "8.5,0,-0.5,11.5,3,0.5" && placedIn.pieces.length === 2, { problems: placedIn.problems, box: of(placedIn, "rn"), triangles: triangles(placedIn), pieces: placedIn.pieces.map((p) => p.name) });
  // Two readers, a cube conformed to one and a graph that merges it: none is world to the readers, whichever is cooked first.
  const round = {
    r2: { id: "r2", base: reads(), modifiers: [] },
    laid: { id: "laid", base: cube.base, modifiers: ["lay"] },
    m: { id: "m", base: { kind: "graph", graph: { output: "m", nodes: { m: { op: "objectMerge@1", params: { object: "rn" }, inputs: [] } } } }, modifiers: [] },
  };
  const others = { r2n: node("r2n", "r2", at(10)), ln: node("ln", "laid", at(10, 1.5)), mn: node("mn", "m", at(10)) };
  const modifiers = { lay: { id: "lay", type: "conform", params: { targets: ["rn"], method: "along", along: [0, -1, 0], reach: 5, standOff: 0 }, enabled: true } };
  const circle = scene(round, others, { modifiers });
  const turned = structuredClone(circle);
  turned.nodes = Object.fromEntries(Object.entries(turned.nodes).reverse());
  const [one, two] = [cookAsset(circle, app), cookAsset(turned, app)];
  say("graphs that read the scene, and what is made from one, are no world to each other, in any order", [one, two].every((c) => !c.problems.length && ["rn", "r2n", "mn"].every((id) => triangles(c, id) === 12)) && of(one, "ln") === of(two, "ln"), { problems: [one.problems, two.problems], triangles: ["rn", "r2n", "mn"].map((id) => triangles(one, id)) });
  // Guides are the document's too, in the graph's space; an app's own answer comes first.
  const guided = { g: { id: "g", base: { kind: "graph", graph: { output: "c", nodes: { g: { op: "guide@1", params: { object: "mark" }, inputs: [] }, s: { op: "sphere@1", params: { radius: 0.5, detail: 1 }, inputs: [] }, c: { op: "copyToPoints@1", params: { scale: 1, scaleAttribute: "scale", align: false, spin: false, seed: 1, pack: false }, inputs: ["s", "g"] } } } }, modifiers: [] }, h: { id: "h", base: { kind: "helper", type: "point", params: {} }, modifiers: [] } };
  const marked = cookAsset(scene(guided, { gn: node("gn", "g", at(5)), mark: node("mark", "h", at(7, 2)) }), app);
  const [x0, y0, , x1, y1] = marked.meshes.filter((m) => m.node === "gn").map((m) => bounds(m.geometry))[0] ?? [];
  say("a Guide reads the document's Point, where it stands", !marked.problems.length && Math.abs((x0! + x1!) / 2 - 7) < 0.01 && Math.abs((y0! + y1!) / 2 - 2) < 0.01, { problems: marked.problems, x: [x0, x1], y: [y0, y1] });
  const room = cookAsset(scene({}, {}), { ...app, graphContext: () => ({ world: () => ({ key: "room", triangles: () => new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]) }) }) });
  say("an app's own World comes before the document's", !room.problems.length && triangles(room) === 1, { problems: room.problems, triangles: triangles(room) });
}
{
  // A setting the engine reads beside its table of spinners is no slip; one it doesn't read is.
  const { unknownSettings } = await import("../src/settings.ts");
  const beside = { sweep: { sectionSize: { width: 1 }, customSection: null }, pathdeform: { pathNode: "x" }, chamfer: { edges: [] }, array: { referenceSplineNode: "x" }, unwrap: { vertices: [] }, loft: { shapes: [] }, boolean: { clean: true } };
  const with_ = (more: object) => unknownSettings(base({ objects: { b: { id: "b", base: { kind: "primitive", type: "box", params: {} }, modifiers: Object.keys(beside) } }, modifiers: Object.fromEntries(Object.entries(beside).map(([type, params]) => [type, { id: type, type, enabled: true, params: { ...params, ...more } }])), nodes: { bn: node("bn", "b") } }));
  say("Sweep's sectionSize and the like are no unknown settings, a slip still is", !with_({}).length && with_({ sectionsize: 1 }).length === Object.keys(beside).length, { said: with_({}), slips: with_({ sectionsize: 1 }).length });
}
{
  // A graph that comes out empty says which of its nodes left nothing, and why.
  const { evaluateGraph, graphSays } = await import("../src/graph.ts");
  const ball = { op: "sphere@1", params: { radius: 1, detail: 1 }, inputs: [] as string[] };
  const math = (attribute: string, expression: string, more: Record<string, unknown> = {}) => ({ op: "attributeMath@1", params: { attribute, expression, ...more }, inputs: ["ball"] });
  const made = (output: string | null, nodes: Record<string, unknown>) => evaluateGraph({ output, nodes: { ball, ...nodes } } as never);
  const why = (output: string | null, nodes: Record<string, unknown>) => { const m = made(output, nodes); return m.empty?.why ?? m.problems.join(); };
  const cut = { clip: { op: "clip@1", params: { attribute: "position", threshold: 1e6 }, inputs: ["ball"] }, high: math("high", "0") };
  const clip = { ...cut.clip, params: { attribute: "high", threshold: 5 }, inputs: ["high"] };
  const says = {
    clipped: why("push", { ...cut, clip, push: { op: "smooth@1", params: { iterations: 1, strength: 0.5 }, inputs: ["clip"] } }),
    copies: why("copy", { ...cut, clip, copy: { op: "copyToPoints@1", params: { scale: 1, scaleAttribute: "scale", align: false, spin: false, seed: 1, pack: false }, inputs: ["ball", "clip"] } }),
    unwired: why("smooth", { smooth: { op: "smooth@1", params: { iterations: 1, strength: 0.5 }, inputs: [null] } }),
    lost: why("smooth", { smooth: { op: "smooth@1", params: { iterations: 1, strength: 0.5 }, inputs: ["bal"] } }),
    none: why(null, {}),
    gone: why("nowhere", {}),
  };
  say(
    "an empty graph says which node left nothing, and why",
    says.clipped.startsWith("Clip by Attribute: nothing is left of the 42 points") && says.copies.includes("nothing comes into") && says.copies.includes("Clip by Attribute: nothing is left") && says.unwired.includes("nothing is wired into") && says.lost.includes("(bal)") && says.none.includes("output") && says.gone.includes("nowhere") && !why("ball", {}),
    says,
  );
  const d = (graph: object, more: Record<string, unknown> = {}) => base({ objects: { g: { id: "g", base: { kind: "graph", graph }, modifiers: [] } }, nodes: { gn: node("gn", "g", { name: "rock" }) }, ...more });
  const cooked = (output: string, nodes: object) => cookAsset(d({ output, nodes: { ball, ...nodes } }), none).problems;
  const optional = cooked("g", { g: { op: "guide@1", params: { object: "mark", optional: true }, inputs: [] } });
  const asked = evaluateGraph({ output: "g", nodes: { g: { op: "guide@1", params: { object: "mark", optional: true }, inputs: [] } } } as never);
  say("whoever asks the graph itself hears the same, and still why it is empty", !graphSays(asked).length && asked.empty?.meant === true && asked.empty.why.includes('"mark"') && graphSays(made(null, {})).length === 1, asked.empty);
  const [bare, alone] = [cooked("clip", { ...cut, clip }), cooked("w", { w: { op: "world@1", params: { size: 4, below: 3, above: 3 }, inputs: [] } })];
  say("the cooker says so by the object's name, but not for want of a Guide it can do without", bare.length === 1 && bare[0]!.startsWith("rock: comes out empty: Clip") && alone[0]!.includes("World") && !optional.length, { bare, alone, optional });
  const wrong = made("m", { m: math("d", "size(P)") });
  say("a function it doesn't have is named, with the node", wrong.problems.length === 1 && wrong.problems[0]!.startsWith('Attribute Math: there is no function "size"') && !wrong.empty, wrong.problems);
  // P and N are the position and the normal, written as they are read.
  const span = (g: ReturnType<typeof made>) => { const P = g.geometry!.get("point", "position")!; const z = Array.from({ length: g.geometry!.pointCount }, (_, i) => P.data[i * 3 + 2]!); return [P.size, +Math.min(...z).toFixed(3), +Math.max(...z).toFixed(3)]; };
  const flat = made("m", { m: math("P", "P.x, P.y, P.z * 0.5") });
  const part = made("m", { m: math("P.z", "P.z + 2") });
  const short = made("m", { m: math("P", "P.z * 0.5") });
  say("Attribute Math writes the position as P, whole or a part; one number for all of it is refused", span(flat).join() === "3,-0.5,0.5" && span(part).join() === "3,1,3" && !flat.geometry!.get("point", "P") && short.problems[0]!.includes("3 parts") && made("ball", {}).geometry!.get("point", "position")!.size === 3, { flat: span(flat), part: span(part), short: short.problems });
  // A group keeps the name it is given; a part of a normal the points don't have yet makes the whole of it.
  const group = made("m", { m: math("N", "P.z > 0", { group: true }) }), taken = made("m", { m: math("position", "1", { group: true }) });
  const lone = { output: "m", nodes: { line: { op: "grid@1", params: { width: 1, length: 1, columns: 1, rows: 1 }, inputs: [] }, m: { ...math("N.x", "2"), inputs: ["line"] } } };
  const turned = evaluateGraph(lone as never), had = evaluateGraph({ ...lone, output: "line" } as never).geometry!.get("point", "normal");
  say("a group may be called N, and N.x is written where there is no normal yet", group.geometry?.get("point", "N")?.group === true && taken.problems[0]!.includes("something else") && !had && turned.geometry?.get("point", "normal")?.size === 3 && turned.geometry.get("point", "normal")!.data[0] === 2, { group: group.problems, taken: taken.problems, turned: turned.problems, had: !!had });
  const far = made("m", { m: math("d", "length(P) + length(P.x, P.y, P.z) + length(3, 4)") }).geometry!.get("point", "d")!.data;
  say("length takes a whole attribute, or numbers", [...far].every((v) => Math.abs(v - 7) < 1e-5), far[0]);
}

// The polygon edges a wireframe draws go with a builder's parts after one stack over them all.
{
  const merged = mergeParts([0, 3].map((x) => new THREE.BoxGeometry(1, 1, 1, 2, 2, 2).translate(x, 0, 0)));
  merged.userData.modifiers = { polygons: 48, edges: Uint32Array.from(merged.index!.array.slice(0, merged.index!.count)) };
  const back = splitParts(merged, 2).map((g) => ({ edges: (g.userData.modifiers as { edges: Uint32Array }).edges, vertices: g.getAttribute("position").count }));
  say("a builder's parts keep their polygon edges after a stack, each on its own vertices", back.every((b) => b.edges.length === merged.index!.count / 2 && Math.max(...b.edges) < b.vertices), back.map((b) => b.edges.length));
}

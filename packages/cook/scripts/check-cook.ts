// The cooker's contract with an app, run in Node (`vpx ./scripts/check-cook.ts`): a primitive with a Bend, a builder's
// two outputs (a Noise on the shell, the decal conformed onto the dented shell), a piece, and an exposed seed.
import { loadModifiers } from "@open-formats/three-modifiers";
import * as THREE from "three";
import { byMaterial, cookAsset, type CookHost, type CookPart } from "../src/index.ts";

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

// ── The review's cases (2026-11-13) ──
const base = (extra: Record<string, unknown>) => ({ format: "3js-studio.scene", v: 1, currentLayer: "0", units: "m", layers: { "0": { id: "0", name: "0", parent: null, hidden: false, frozen: false, renderable: true }, hid: { id: "hid", name: "hidden", parent: null, hidden: true, frozen: false, renderable: true } }, objects: {}, modifiers: {}, nodes: {}, ...extra }) as any;
const none: CookHost = { guidesOf: () => undefined, cookParts: () => null };
const bounds = (g: THREE.BufferGeometry) => { g.computeBoundingBox(); const b = g.boundingBox!; return [b.min.x, b.min.y, b.min.z, b.max.x, b.max.y, b.max.z].map((c) => +c.toFixed(3)); };
const say = (label: string, ok: boolean, detail: unknown = "") => console.log(ok ? "ok  " : "FAIL", label, detail);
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
  // A setting read only inside an expression (nothing upstream changes with it) still cooks the node again (the review,
  // 2026-11-15: the key held the expression's text, not the setting's value, so k 1 and k 2 both gave 10).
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
  // The same with a Boolean above the Edit Poly (a review, 2026-12-05: a stack taking other objects was cooked from the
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
  // An Editable Poly's own selection passed up its stack (a review, 2026-12-07: `poly_select` with `keep` writes it, the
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

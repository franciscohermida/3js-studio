// The Slate Material Editor's work on the document: making materials and maps, wiring a map's
// output into a setting's slot, Assign Material to Selection, settings, deleting. Where each node
// sits in the editor's view is the editor's own (kept in this browser), not the scene's.
import type { Id, MapRecord, MaterialRecord, Value } from "@3js-studio/scene";
import { newId, wiredId } from "@3js-studio/scene";
import { useLocalStorage } from "@vueuse/core";
import { ref } from "vue";

import { actions, model, selected } from "../studio.ts";
import { addAsset } from "./assets.ts";
import { defaultsOf, readMaterialX, specOf } from "@3js-studio/materials";
import { mapSlotsHolding } from "@3js-studio/script";

export type RecordKind = "material" | "map";
export interface Picked {
  kind: RecordKind;
  id: Id;
}

export const editorOpen = ref(false);
/** The node shown in the Parameter Editor. */
export const picked = ref<Picked | null>(null);
/** Each node's place in the view, by record id. */
export const positions = useLocalStorage<Record<Id, { x: number; y: number }>>(
  "3js-studio:slate-positions",
  {},
);

export const recordOf = (p: Picked): MaterialRecord | MapRecord | undefined =>
  p.kind === "material" ? model.doc.materials?.[p.id] : model.doc.maps?.[p.id];
const table = (kind: RecordKind) => (kind === "material" ? "materials" : "maps");

/** A new record's name, as Slate names them: its type and the next free number ("Noise 001"). */
export function nextName(kind: RecordKind, label: string): string {
  const taken = new Set(Object.values(model.doc[table(kind)] ?? {}).map((r) => r.name));
  for (let n = 1; ; n++) {
    const name = `${label} ${String(n).padStart(3, "0")}`;
    if (!taken.has(name)) return name;
  }
}

/** A new material or map of `type`, placed at `at` in the view; returns its id. */
export function create(type: string, at: { x: number; y: number }): Id | null {
  const spec = specOf(type);
  if (!spec) return null;
  const kind: RecordKind = spec.category;
  const id = newId();
  const record = { id, name: nextName(kind, spec.label), type, params: defaultsOf(type), maps: {} };
  model.transact(`New ${spec.label}`, () => model.set(`${kind}:${id}`, record));
  positions.value = { ...positions.value, [id]: at };
  picked.value = { kind, id };
  return id;
}

/**
 * A `.mtlx` file's material taken into the scene (File > Open or Merge, or dropped on the page or on Slate): its OpenPBR
 * material and its nodes as MaterialX maps, laid out in Slate right to left from the material at `at`, each node a
 * column further than the deepest that reads it. Objects selected take it. Returns its id and what wasn't read.
 */
export function addMaterialX(fileName: string, text: string, at?: { x: number; y: number }): { id: Id; name: string; assigned: number; problems: string[] } {
  const { material, maps, problems } = readMaterialX(text, newId);
  const taken = new Set(Object.values(model.doc.materials ?? {}).map((r) => r.name));
  const base = material.name;
  for (let n = 2; taken.has(material.name); n++) material.name = `${base} (${n})`;
  const nodes = selected.value.filter((id) => model.doc.nodes[id]?.object);
  model.transact(`Take ${fileName}`, () => {
    for (const m of maps) model.set(`map:${m.id}`, m);
    model.set(`material:${material.id}`, material);
    for (const id of nodes) model.set(`node:${id}/material`, material.id);
  });
  // Columns by depth: the material, then what it reads, then what that reads.
  const byId = new Map(maps.map((m) => [m.id, m]));
  const depth = new Map<Id, number>();
  const visit = (wires: Record<string, Id>, d: number) => {
    for (const wire of Object.values(wires)) {
      const id = wiredId(wire).id;
      const m = byId.get(id);
      if (!m || (depth.get(id) ?? -1) >= d) continue;
      depth.set(id, d);
      if (d < 64) visit(m.maps, d + 1);
    }
  };
  visit(material.maps, 1);
  const origin = at ?? { x: 0, y: Math.max(0, ...Object.values(positions.value).map((p) => p.y + 200)) };
  const placed: Record<Id, { x: number; y: number }> = { [material.id]: origin };
  const rows = new Map<number, number>();
  for (const m of maps) {
    const d = depth.get(m.id) ?? 1;
    const row = rows.get(d) ?? 0;
    rows.set(d, row + 1);
    placed[m.id] = { x: origin.x - d * 240, y: origin.y + row * 90 };
  }
  positions.value = { ...positions.value, ...placed };
  picked.value = { kind: "material", id: material.id };
  return { id: material.id, name: material.name, assigned: nodes.length, problems };
}

/** Wires `map` into a material's or map's slot; null takes the wire out. */
/** Whether wiring `map` into `target` would close a loop: the target is reached from the map through its own wires. */
export function wouldLoop(target: Id, map: Id): boolean {
  const seen = new Set<Id>();
  const walk = (id: Id): boolean => {
    if (id === target) return true;
    if (seen.has(id)) return false;
    seen.add(id);
    return Object.values((model.doc.maps?.[id] ?? model.doc.materials?.[id])?.maps ?? {}).some((wire) => walk(wiredId(wire).id));
  };
  return walk(wiredId(map).id);
}

export function connect(target: Picked, slot: string, map: Id | null): void {
  const record = recordOf(target);
  if (!record || (map && wouldLoop(target.id, map))) return;
  model.transact(map ? "Wire Map" : "Remove Wire", () =>
    model.set(`${target.kind}:${target.id}/maps/${slot}`, map ?? undefined),
  );
}

/** A setting changed in the Parameter Editor; a drag's changes merge into one undo step. */
export function setParam(target: Picked, name: string, value: Value): void {
  model.transact(
    `Change ${name}`,
    () => model.set(`${target.kind}:${target.id}/params/${name}`, value),
    { merge: `param:${target.id}/${name}` },
  );
}

export function rename(target: Picked, name: string): void {
  if (name.trim())
    model.transact("Rename", () => model.set(`${target.kind}:${target.id}/name`, name.trim()));
}

/** A Bitmap's image, from a file the user chose. */
export async function chooseImage(target: Picked, file: File): Promise<void> {
  const key = await addAsset(
    file.name,
    file.type || "image/png",
    new Uint8Array(await file.arrayBuffer()),
  );
  model.transact("Choose Bitmap", () => {
    model.set(`map:${target.id}/params/asset`, key);
    model.set(`map:${target.id}/name`, file.name.replace(/\.[^.]+$/, ""));
  });
}

/** Max's Assign Material to Selection: the selected objects take the material. */
export function assignToSelection(material: Id): void {
  const nodes = selected.value.filter((id) => model.doc.nodes[id]?.object);
  if (!nodes.length) return;
  model.transact("Assign Material", () => {
    for (const id of nodes) model.set(`node:${id}/material`, material);
  });
}

/** Deletes a material or map, and every wire and assignment that named it. */
export function remove(target: Picked): void {
  model.transact("Delete", () => {
    if (target.kind === "material")
      for (const n of Object.values(model.doc.nodes))
        if (n.material === target.id) model.set(`node:${n.id}/material`, undefined);
    // Wires out of it: a map's into settings, a material's into a Multi/Sub-Object's slots.
    for (const kind of ["material", "map"] as const)
      for (const r of Object.values(model.doc[table(kind)] ?? {}))
        for (const [slot, m] of Object.entries(r.maps))
          // A wire may name one of the node's outputs (`<id>#outx`): it goes too.
          if (wiredId(m).id === target.id) model.set(`${kind}:${r.id}/maps/${slot}`, undefined);
    // An object's map slot (a Fog Volume's Density Map) holding it is emptied: the fog goes even.
    if (target.kind === "map") for (const path of mapSlotsHolding(model.doc, target.id)) model.set(path, "");
    model.set(`${target.kind}:${target.id}`, undefined);
  });
  if (picked.value?.id === target.id) picked.value = null;
}

/**
 * The view holds what was brought into it, as Max's Slate View does: a material and the maps wired below it come in when
 * picked (in the Scene Materials list, or from an object), and leave it again without leaving the scene. Materials made
 * elsewhere (an agent's script, a file) stay in the list until asked for: the view had every material, one column long.
 */
export const slateView: { centre: (() => { x: number; y: number }) | null } = { centre: null };
/** A node to bring into sight in the view (SlateEditor pans to it). */
export const focusRequest = ref<{ id: Id; at: number } | null>(null);

/** Brings a material or map into the view with what is wired below it, near the view's middle, picked and in sight. */
export function bringIntoView(id: Id, at?: { x: number; y: number }): void {
  const kind = model.doc.materials?.[id] ? "material" : model.doc.maps?.[id] ? "map" : null;
  if (!kind) return;
  picked.value = { kind, id };
  const start = positions.value[id] ?? at ?? slateView.centre?.() ?? { x: 420, y: 40 };
  const next = { ...positions.value };
  const place = (record: Id, x: number, y: number, depth = 0) => {
    if (!next[record]) next[record] = { x, y };
    const wired = Object.values((model.doc.materials?.[record] ?? model.doc.maps?.[record])?.maps ?? {}).map((w) => wiredId(w).id);
    wired.forEach((w, k) => depth < 6 && place(w, x - 260, y + k * 150, depth + 1));
  };
  place(id, start.x, start.y);
  positions.value = next;
  focusRequest.value = { id, at: Date.now() };
}

/** Takes nodes out of the view; the materials and maps stay in the scene (Max's Delete in a View). */
export function removeFromView(ids: Id[]): void {
  const next = { ...positions.value };
  for (const id of ids) delete next[id];
  positions.value = next;
  if (picked.value && ids.includes(picked.value.id)) picked.value = null;
}

/** Clears the view of this scene's nodes, deleting nothing. */
export function clearView(): void {
  const mine = new Set([...Object.keys(model.doc.materials ?? {}), ...Object.keys(model.doc.maps ?? {})]);
  positions.value = Object.fromEntries(Object.entries(positions.value).filter(([id]) => !mine.has(id)));
  picked.value = null;
}

/** The selected object's material, picked in the editor (Max's Pick Material from Object). */
export function pickFromSelection(): void {
  const id = selected.value.map((n) => model.doc.nodes[n]?.material).find(Boolean);
  if (id) bringIntoView(id);
}

/** Registers the editor's actions; studio.ts calls it once it has loaded (the two import each other). */
export function registerMaterialActions(): void {
  actions.register("material.editor", () => (editorOpen.value = !editorOpen.value));
}

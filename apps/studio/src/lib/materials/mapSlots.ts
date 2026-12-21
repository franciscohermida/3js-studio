// Map slots outside Slate (a Fog Volume's Density Map), as Max's map buttons: which maps fit a slot and which its
// renderers draw, the map a slot makes new, Max's copy buffer for Copy and Paste, and drops onto a slot from Slate.
//
// What a slot offers comes from the renderers' own reader (lightView.ts `densityOf`, which the views, boa-ray and the
// V-Ray export share), never from a list kept here: a map type renders in a density when a new one made for the slot reads
// there. What fits is the registry's (catalog.ts): a density takes the maps tagged 3d (Max's 3D maps and MaterialX's
// Procedural 3D) and planar (Max's 2D maps that can read space, as Max's Coordinates' Planar from World XYZ). A map that
// fits but doesn't render is shown greyed with the reader's reason, not hidden.
import { type CatalogEntry, catalogOf, defaultsOf, specOf } from "@3js-studio/materials";
import type { Id, MapRecord, Params, PrimitiveParameter } from "@3js-studio/scene";
import { metresPerUnit, newId, wiredId } from "@3js-studio/scene";
import { shallowRef } from "vue";

import { densityOf } from "../lightView.ts";
import { model } from "../studio.ts";
import { nextName } from "./editor.ts";

/** A record as plain data, apart from the scene's (which Vue watches, and structuredClone refuses). */
const plain = <T>(record: T): T => JSON.parse(JSON.stringify(record)) as T;

/** What a slot feeds; a slot that says nothing takes any map and puts no renderer's limits on it. */
export type SlotUse = NonNullable<PrimitiveParameter["feeds"]> | "any";

interface SlotKind {
  /** Whether a type belongs in the slot at all: shown in its browser. */
  fits(entry: CatalogEntry): boolean;
  /** Why the renderers can't draw this map in the slot, or null when they do. */
  problem(map: Pick<MapRecord, "type" | "params">): string | null;
  /** The settings a new map takes in the slot. */
  made(type: string): Params;
}

const SLOTS: Record<SlotUse, SlotKind> = {
  density: {
    fits: (e) => e.kind === "map" && (e.tags.includes("3d") || e.tags.includes("planar")),
    problem: (map) => {
      const read = densityOf(map, model.doc.maps);
      return "problem" in read ? read.problem : null;
    },
    made: throughSpace,
  },
  any: { fits: (e) => e.kind === "map", problem: () => null, made: (type) => defaultsOf(type) },
};

/**
 * A map made for a 3D slot: through space in the world's coordinates, as V-Ray's fog takes it, its Size (Max's, in inches,
 * Max's own unit) in the scene's unit: Max's 25 in a metre scene would make patches 25 m across. A 2D map planar from the
 * world's X and Y, one repeat a metre (Max's Tiling 1 is one a scene unit: a centimetre scene would repeat it every centimetre).
 */
function throughSpace(type: string): Params {
  const params = defaultsOf(type);
  const coords = specOf(type)?.settings.find((s) => s.name === "coords");
  if (coords?.choices?.includes("World XYZ")) params.coords = "World XYZ";
  else if (coords?.choices?.includes("Planar from World XYZ")) {
    params.coords = "Planar from World XYZ";
    params.uTiling = params.vTiling = metresPerUnit(model.doc);
  }
  if (typeof params.size === "number") params.size = params.size * (0.0254 / metresPerUnit(model.doc));
  return params;
}

export const slotOf = (use: SlotUse | undefined): SlotKind => SLOTS[use ?? "any"];

/** Whether a type belongs in the slot (its browser lists it). */
export const fitsSlot = (use: SlotUse | undefined, type: string): boolean => {
  const entry = catalogOf(type);
  return !!entry && slotOf(use).fits(entry);
};

/** Why a new map of `type` wouldn't render in the slot, or null when it would. */
export const typeProblem = (use: SlotUse | undefined, type: string): string | null => slotOf(use).problem({ type, params: slotOf(use).made(type) });

/** Why a map in the scene can't go in the slot (it doesn't fit, or wouldn't render there), or null when it can. */
export function mapProblem(use: SlotUse | undefined, map: MapRecord): string | null {
  if (!fitsSlot(use, map.type)) return `${specOf(map.type)?.label ?? map.type} isn't a 3D map, nor a 2D one that can read space: it needs UVs, which this slot has none of.`;
  return slotOf(use).problem(map);
}

/**
 * A scene map the slot turns away only for its coordinates (a Noise left on the UVs, Explicit Map Channel): the setting
 * that puts it through space in the world, which the slot sets as it takes the map, and whether a surface wears the map,
 * when the slot takes a copy instead and the surface's map stays as it is. Null when the map is taken as it is, or when
 * its coordinates aren't what stops it (a map the renderers don't read stays turned away).
 */
export interface SpaceFix {
  /** The coordinates setting and the value that reads space: coords, "World XYZ" (a 2D map: "Planar from World XYZ"). */
  name: string;
  value: string;
  /** The setting's label, "Source" (a 2D map's "Mapping"), and the change as it reads: "Source World XYZ". */
  setting: string;
  label: string;
  /** Whether a material wears the map (wired into it, directly or through other maps). */
  onSurface: boolean;
}

export function spaceFixOf(use: SlotUse | undefined, map: MapRecord): SpaceFix | null {
  if (!fitsSlot(use, map.type) || !slotOf(use).problem(map)) return null;
  const setting = specOf(map.type)?.settings.find((s) => s.name === "coords");
  const value = ["World XYZ", "Planar from World XYZ"].find((v) => setting?.choices?.includes(v));
  if (!setting || !value || map.params.coords === value) return null;
  if (slotOf(use).problem({ ...map, params: { ...map.params, coords: value } })) return null;
  return { name: setting.name, value, setting: setting.label, label: `${setting.label} ${value}`, onSurface: onSurface(map.id) };
}

/** Whether a material wears a map: wired into it, directly or through the maps between. */
export function onSurface(id: Id): boolean {
  const seen = new Set<Id>();
  const reaches = (wires: Record<string, string>): boolean =>
    Object.values(wires).some((wire) => {
      const child = wiredId(wire).id;
      if (child === id) return true;
      if (seen.has(child)) return false;
      seen.add(child);
      const record = model.doc.maps?.[child];
      return !!record && reaches(record.maps);
    });
  return Object.values(model.doc.materials ?? {}).some((m) => reaches(m.maps));
}

/**
 * The map put through space for the slot (inside the caller's undo step): its own coordinates changed when no surface
 * wears it; else a copy, with the maps wired below it, so the surface's map stays as it is. Returns the map the slot takes.
 */
export function placeInSpace(map: MapRecord, fix: SpaceFix): Id {
  if (!fix.onSurface) {
    model.set(`map:${map.id}/params/${fix.name}`, fix.value);
    return map.id;
  }
  const taken = new Set(Object.values(model.doc.maps ?? {}).map((m) => m.name));
  let name = `${map.name} ${fix.value}`;
  for (let k = 2; taken.has(name); k++) name = `${map.name} ${fix.value} ${k}`;
  return duplicate(map.id, { [fix.name]: fix.value }, name) ?? map.id;
}

/** A copy of a map and the maps wired below it, each new (inside the caller's undo step); returns the copy's id. */
function duplicate(id: Id, params: Params, name: string): Id | null {
  const root = model.doc.maps?.[id];
  if (!root) return null;
  const below = belowOf(root);
  const ids = new Map<Id, Id>([root, ...below].map((r) => [r.id, newId()]));
  for (const r of [root, ...below]) {
    const to = ids.get(r.id)!;
    const own = r.id === root.id;
    model.set(`map:${to}`, { ...plain(r), id: to, name: own ? name : nextName("map", specOf(r.type)?.label ?? r.type), params: own ? { ...plain(r.params), ...params } : plain(r.params), maps: rewired(r.maps, ids) });
  }
  return ids.get(root.id)!;
}

/** The maps wired below a map, each once, as plain data. */
function belowOf(record: MapRecord): MapRecord[] {
  const below: MapRecord[] = [];
  const seen = new Set<Id>([record.id]);
  const walk = (r: MapRecord) => {
    for (const wire of Object.values(r.maps)) {
      const child = model.doc.maps?.[wiredId(wire).id];
      if (!child || seen.has(child.id)) continue;
      seen.add(child.id);
      below.push(plain(child));
      walk(child);
    }
  };
  walk(record);
  return below;
}

/** A record's wires pointed at the copies made of what they named (a named output kept). */
const rewired = (maps: Record<string, Id>, ids: Map<Id, Id>) =>
  Object.fromEntries(
    Object.entries(maps).map(([slot, wire]) => {
      const { id, output } = wiredId(wire);
      const to = ids.get(id) ?? id;
      return [slot, output ? `${to}#${output}` : to];
    }),
  );

/** A new map of `type` made for the slot, written to the scene (inside the caller's undo step); returns its id. */
export function makeForSlot(use: SlotUse | undefined, type: string): Id {
  const id = newId();
  const label = specOf(type)?.label ?? type;
  model.set(`map:${id}`, { id, name: nextName("map", label), type, params: slotOf(use).made(type), maps: {} });
  return id;
}

/** Max's copy buffer for map buttons: the map copied, and its record then, which Paste (Copy) copies from. */
export const copiedMap = shallowRef<{ id: Id; record: MapRecord; below: MapRecord[] } | null>(null);

/** Copy on a map button: the map, with the maps wired below it, kept as they are now. */
export function copyMap(id: Id): void {
  const record = model.doc.maps?.[id];
  if (record) copiedMap.value = { id, record: plain(record), below: belowOf(record) };
}

/**
 * Paste (Copy): a map of its own made from the copy buffer, and the maps wired below it, each new and named as Slate names a
 * new one (inside the caller's undo step). Returns the new map's id.
 */
export function pasteCopy(): Id | null {
  const copied = copiedMap.value;
  if (!copied) return null;
  const ids = new Map<Id, Id>([copied.record, ...copied.below].map((r) => [r.id, newId()]));
  for (const r of [copied.record, ...copied.below]) {
    const id = ids.get(r.id)!;
    model.set(`map:${id}`, { ...plain(r), id, name: nextName("map", specOf(r.type)?.label ?? r.type), maps: rewired(r.maps, ids) });
  }
  return ids.get(copied.record.id)!;
}

/** The map copied as it is to paste: still in the scene for Paste (Instance), its record for Paste (Copy). */
export const pastable = (): { instance: MapRecord | null; copy: MapRecord | null } => {
  const copied = copiedMap.value;
  return { instance: copied ? (model.doc.maps?.[copied.id] ?? null) : null, copy: copied?.record ?? null };
};

/** The event a map slot hears when a map is dropped on it from outside the page's drag and drop (a wire out of Slate). */
export const MAP_DROP = "map-slot-drop";

/**
 * A map let go at a point on the page (a wire dragged out of a Slate node's output): the map slot there, if one is on top,
 * takes it as an instance, as Max's map buttons take a node's output. Whether it was dropped on one.
 */
export function dropOnSlot(at: { x: number; y: number }, map: Id): boolean {
  hoverSlot(null);
  const slot = slotAt(at);
  if (!slot) return false;
  slot.dispatchEvent(new CustomEvent(MAP_DROP, { detail: { map } }));
  return true;
}

const slotAt = (at: { x: number; y: number }) => document.elementFromPoint(at.x, at.y)?.closest<HTMLElement>("[data-map-slot]") ?? null;
let hovered: HTMLElement | null = null;
/** Marks the map slot under a drag out of Slate (which the page's drag and drop doesn't see), so it shows it would take the map; null unmarks it. */
export function hoverSlot(at: { x: number; y: number } | null): void {
  const slot = at ? slotAt(at) : null;
  if (slot === hovered) return;
  hovered?.removeAttribute("data-drop-hover");
  slot?.setAttribute("data-drop-hover", "");
  hovered = slot;
}

// A material's maps as a renderer that runs code maps itself takes them (boa-ray, through the studio's .vrscene writer):
// each slot the views draw, as a tree of functions, images and plain values. Only for a material with a Code Map or a Bitmap with
// Break Up Tiling under it; any other goes out by its plain twin (build.ts). What such a renderer has no way to draw is named, never left out silently.
import type { CodeInput, Id, MapRecord, SceneDocument } from "@3js-studio/scene";
import { codeInputs, codeWires, wiredId } from "@3js-studio/scene";
import type * as THREE from "three";
import { breaksUp, patchTurn } from "./breakUp.ts";
import { codeMapInputs, codeMapSource } from "./codeMap.ts";
import { codeMapState } from "./codeMapCheck.ts";
import { rayRefuses } from "./codeMapForRay.ts";
import { isBitmap } from "./mapPlace.ts";
import { codeInputLinear, codeMapDrawn, isTextureMap } from "./nodes.ts";
import { setting, specOf } from "./specs.ts";

/** One map, or a value where there is none. `key` tells it from the material's other maps, the same one from write to write. */
export type DrawnMap =
  /** Linear colour; a number is a grey. */
  | { kind: "value"; value: [number, number, number] }
  /** The function as written and whole by itself (`codeMapSource`), and its own inputs with what each holds; `time` when it reads the scene's. */
  | { kind: "code"; key: string; id: Id; code: string; source: string; uv: boolean; time: boolean; inputs: (Pick<CodeInput, "name" | "kind"> & { of: DrawnMap })[] }
  | { kind: "image"; key: string; texture: THREE.Texture }
  /** A Bitmap with Break Up Tiling (breakUp.ts): how far its patches turn, in degrees; `slopes` when it is read as a normal map. */
  | { kind: "broken"; key: string; texture: THREE.Texture; turn: number; slopes: boolean }
  /** A value the geometry carries by name, from one colour at `low` to another at `high`. */
  | { kind: "attribute"; key: string; name: string; low: number; high: number; from: [number, number, number]; to: [number, number, number] };

/** What a slot is, whichever family the material is of. `height` and `normal` are the bump slot's two readings. */
export type DrawnSlot = "base" | "rough" | "metal" | "emit" | "height" | "normal" | "cutout" | "coat" | "coatRough" | "specular" | "fuzz" | "transmission";

export interface DrawnMaps {
  slots: Partial<Record<DrawnSlot, DrawnMap>>;
  /** What the bump slot's height or normal is multiplied by. */
  bump: number;
  /** Whether any of it reads the first UVs, and the attributes it reads (at most two, and none beside those UVs: both go out as the mesh's channel 1). */
  uv: boolean;
  attributes: string[];
  /** The map channels past the first its images read (Max's numbers, from 2). */
  channels: number[];
  /** The Code Maps under the material. */
  codes: Id[];
  /** The Bitmaps under it with Break Up Tiling, by name. */
  broken: string[];
  /** The maps no renderer but the views can draw, by name and kind; their slots are at their own values here. */
  without: string[];
}

const drawnMaps = new WeakMap<THREE.Material, DrawnMaps>();
/** The maps of a material with a Code Map or a Bitmap with Break Up Tiling under it, for a renderer that runs those; undefined for any other. */
export const drawnMapsOf = (material: THREE.Material): DrawnMaps | undefined => drawnMaps.get(material);
export function setDrawnMaps(material: THREE.Material, maps: DrawnMaps | null): void {
  if (maps) drawnMaps.set(material, maps);
  else drawnMaps.delete(material);
}

type ColorOf = (value: unknown) => THREE.Color;
type TextureOf = (id: Id, colorData: boolean) => THREE.Texture | null;

/** Reads the maps wired into slots (`wires`: the map's wire, and whether the slot holds colour). */
export function readDrawnMaps(doc: SceneDocument, wires: { slot: DrawnSlot; wire: string | undefined; color: boolean }[], bump: number, textureOf: TextureOf, colorOf: ColorOf, withAttributes = true): DrawnMaps {
  const out: DrawnMaps = { slots: {}, bump, uv: false, attributes: [], channels: [], codes: [], broken: [], without: [] };
  const made = new Map<string, DrawnMap | null>();
  const flat = (c: THREE.Color): [number, number, number] => [c.r, c.g, c.b];
  const without = (map: MapRecord, why = specOf(map.type)?.label ?? map.type) => {
    const said = `${map.name} (${why})`;
    if (!out.without.includes(said)) out.without.push(said);
    return null;
  };
  /** A map, or null where it can't be drawn: then what wires it stands at its own value. `slopes`: read as a normal map. */
  const read = (wire: string | undefined, color: boolean, open: Id[], slopes: boolean): DrawnMap | null => {
    const id = wire ? wiredId(wire).id : undefined;
    const map = id ? doc.maps?.[id] : undefined;
    if (!id || !map || open.includes(id)) return null;
    const key = `${id}${slopes ? "_n" : color ? "_c" : ""}`;
    const known = made.get(key);
    if (known !== undefined) return known;
    const drawn = one(map, color, key, [...open, id], slopes);
    made.set(key, drawn);
    return drawn;
  };
  const one = (map: MapRecord, color: boolean, key: string, open: Id[], slopes: boolean): DrawnMap | null => {
    const p = (name: string) => setting(map.params, specOf(map.type), name);
    if (map.type === "code") {
      out.codes.push(map.id);
      const code = codeMapDrawn(map.id);
      // None of its versions has worked: what the views show, grey while the compiler reads it and magenta after.
      if (code === undefined) return { kind: "value", value: codeMapState(String(p("code") ?? "")) === "checking" ? [0.5, 0.5, 0.5] : [1, 0, 1] };
      const takes = codeMapInputs(code);
      const own = codeInputs(map.params, code);
      const refused = rayRefuses(map, code, own);
      if (refused) return without(map, refused);
      const wires = codeWires(map.maps, own).read;
      const inputs = own.map((input) => {
        const { name, kind } = input;
        const wired = wires.includes(input) ? read(map.maps[name], color && kind === "color", open, slopes && kind === "color") : null;
        return { name, kind, of: wired ?? { kind: "value" as const, value: codeInputLinear(map, input) } };
      });
      const uv = takes.includes("uv");
      out.uv ||= uv;
      return { kind: "code", key, id: map.id, code, source: codeMapSource(code), uv, time: takes.includes("time"), inputs };
    }
    if (isTextureMap(map) || isBitmap(map)) {
      const texture = textureOf(map.id, color);
      if (!texture) return null;
      if (!texture.channel) out.uv = true;
      else if (!out.channels.includes(texture.channel + 1)) out.channels.push(texture.channel + 1);
      if (!breaksUp(map)) return { kind: "image", key, texture };
      if (!out.broken.includes(map.name)) out.broken.push(map.name);
      return { kind: "broken", key, texture, turn: patchTurn(map), slopes };
    }
    if (map.type === "geompropvalue") {
      if (!withAttributes) return without(map);
      const name = String(p("geomprop") || "color");
      if (!out.attributes.includes(name)) out.attributes.push(name);
      return { kind: "attribute", key, name, low: Number(p("low")) || 0, high: Number(p("high")) || 0, from: flat(colorOf(p("color1"))), to: flat(colorOf(p("color2"))) };
    }
    return without(map);
  };
  for (const { slot, wire, color } of wires) {
    const drawn = read(wire, color, [], slot === "normal");
    if (drawn) out.slots[slot] = drawn;
  }
  // A normal map takes its frame from the first UVs, whichever its image reads.
  if (out.slots.normal && out.channels.length) out.uv = true;
  out.codes = [...new Set(out.codes)];
  // More than the mesh's one set of coordinates holds: read again without them, what wires them at its own value.
  return out.attributes.length > (out.uv ? 0 : 2) ? readDrawnMaps(doc, wires, bump, textureOf, colorOf, false) : out;
}

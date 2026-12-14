// The script API with material and map records checked against their types' settings, from data alone: the page
// passes its specs (@3js-studio/materials), the in-page sandbox a copy of them (apps/studio/src/sandbox), so both
// refuse the same unknown setting with the same list. An unknown setting was once stored without a word and ignored
// (agents gave glass `transmission`, 2026-12-08); map slots are each named on their own (matched by position, two keys
// for one slot shifted the rest, a review, 2026-12-08).
import { type Editable, ScriptError, Studio } from "./index.ts";

/** What a check needs of a material or map type: its settings' names and labels, and which take a map. */
export interface TypeSpec {
  type: string;
  label: string;
  kind: "material" | "map";
  settings: { name: string; label: string; map?: boolean; kind?: string; choices?: readonly string[] }[];
}

/** A record's settings and map slots by their settings' names, refused where the type has no such setting. */
export function checkRecord(types: TypeSpec[], type: string, params: Record<string, unknown> = {}, maps: Record<string, string> = {}, kind: "material" | "map" = "material") {
  const spec = types.find((t) => t.type === type);
  if (!spec || spec.kind !== kind) throw new ScriptError(`There is no ${kind} type ${type}. Types: ${types.filter((t) => t.kind === kind).map((t) => t.type).join(", ")} (script_reference "materials").`);
  const find = (name: string) => spec.settings.find((x) => x.name === name) ?? spec.settings.find((x) => x.name.toLowerCase() === name.toLowerCase() || x.label.toLowerCase() === name.toLowerCase());
  const named = Object.fromEntries(
    Object.entries(params).map(([name, value]) => {
      const found = find(name);
      if (!found) throw new ScriptError(`${spec.label} has no setting ${name}. It has: ${spec.settings.map((x) => x.name).join(", ")} (script_reference "${type}").`);
      return [found.name, checkedValue(spec.label, found, value, type.startsWith("mx_"))];
    }),
  );
  for (const slot of Object.keys(maps)) if (!find(slot)?.map) throw new ScriptError(`${spec.label} has no map slot ${slot}. Its slots: ${spec.settings.filter((x) => x.map).map((x) => x.name).join(", ")}.`);
  return { params: named, maps: Object.fromEntries(Object.entries(maps).map(([slot, id]) => [find(slot)!.name, id])) };
}

/**
 * A setting's value checked by its kind: a colour "#rrggbb" (or [r, g, b] from 0 to 1, taken as that colour), a number,
 * true or false, one of a choice's names. A colour given as [0.16, 0.42, 0.42] was stored as it was and drew white,
 * without a word (the notes video's radio, 2026-12-13).
 */
function checkedValue(type: string, setting: { name: string; kind?: string; choices?: readonly string[] }, value: unknown, materialX = false): unknown {
  const said = JSON.stringify(value);
  switch (setting.kind) {
    case "color": {
      // A MaterialX node's colour is a value in its math (mx_multiply's in2, mx_constant's value): any finite numbers,
      // kept as they are, not clamped to 0–1 and rounded to 8-bit hex.
      if (materialX && Array.isArray(value) && value.length >= 1 && value.length <= 4 && value.every((v) => typeof v === "number" && Number.isFinite(v))) return value;
      if (materialX && typeof value === "number" && Number.isFinite(value)) return value;
      if (typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value)) return value;
      if (typeof value === "string" && /^#[0-9a-f]{3}$/i.test(value)) return `#${[...value.slice(1)].map((c) => c + c).join("")}`;
      if (Array.isArray(value) && value.length === 3 && value.every((v) => typeof v === "number" && v >= 0 && v <= 1))
        return `#${value.map((v) => Math.round((v as number) * 255).toString(16).padStart(2, "0")).join("")}`;
      throw new ScriptError(`${type}'s ${setting.name} is a colour, "#rrggbb" (or [r, g, b] from 0 to 1${materialX ? "; any numbers on a MaterialX node" : ""}), not ${said}.`);
    }
    case "number":
      if (typeof value === "number" && Number.isFinite(value)) return value;
      throw new ScriptError(`${type}'s ${setting.name} is a number, not ${said}.`);
    case "boolean":
      if (typeof value === "boolean") return value;
      throw new ScriptError(`${type}'s ${setting.name} is true or false, not ${said}.`);
    case "choice":
      if (typeof value === "string" && (!setting.choices || setting.choices.includes(value))) return value;
      throw new ScriptError(`${type}'s ${setting.name} is one of ${setting.choices?.join(", ")}, not ${said}.`);
    default:
      return value;
  }
}

/** Map slots by their setting's name, each checked on its own. */
export function slotsNamed(types: TypeSpec[], type: string, maps: Record<string, string | null>, kind: "material" | "map"): Record<string, string | null> {
  return Object.fromEntries(Object.entries(maps).map(([slot, value]) => [Object.keys(checkRecord(types, type, {}, { [slot]: "x" }, kind).maps)[0]!, value]));
}

/** The script API, its materials and maps checked by their types (`types`), `defaultMaterial` made when none is named. */
export class CheckedStudio extends Studio {
  readonly types: TypeSpec[];
  readonly defaultMaterial: string;
  constructor(model: Editable, types: TypeSpec[], defaultMaterial: string) {
    super(model);
    this.types = types;
    this.defaultMaterial = defaultMaterial;
  }
  override material(type?: string, options: { name?: string; params?: Record<string, unknown>; maps?: Record<string, string> } = {}): string {
    const t = type ?? this.defaultMaterial;
    const { params, maps } = checkRecord(this.types, t, options.params, options.maps);
    return super.material(t, { ...options, params, maps });
  }
  override map(type: string, options: { name?: string; params?: Record<string, unknown>; maps?: Record<string, string> } = {}): string {
    const { params, maps } = checkRecord(this.types, type, options.params, options.maps, "map");
    return super.map(type, { ...options, params, maps });
  }
  override setMaterial(which: string, params: Record<string, unknown> = {}, maps: Record<string, string | null> = {}): string {
    const type = this.materialOf(which).type;
    return super.setMaterial(which, checkRecord(this.types, type, params).params, slotsNamed(this.types, type, maps, "material"));
  }
  override setMap(which: string, params: Record<string, unknown> = {}, maps: Record<string, string | null> = {}): string {
    const found = this.maps().find((m) => m.id === which || m.name === which);
    if (!found) return super.setMap(which, params, maps);
    return super.setMap(which, checkRecord(this.types, found.type, params, {}, "map").params, slotsNamed(this.types, found.type, maps, "map"));
  }
  protected override mapTypes(): string[] {
    return this.types.filter((t) => t.kind === "map").map((t) => t.type);
  }
}

// The script API with material and map records checked against their types' settings, from data alone: the page
// passes its specs (@3js-studio/materials), the in-page sandbox a copy of them (apps/studio/src/sandbox), so both
// refuse the same unknown setting with the same list. An unknown setting was once stored without a word and ignored
// (agents gave glass `transmission`, 2026-12-08); map slots are each named on their own (matched by position, two keys
// for one slot shifted the rest).
import { type CodeInput, codeInputs, codeInputValue, isTriple, type Params, type Value } from "@3js-studio/scene";
import { type Editable, multiSlot, ScriptError, type Slotted, Studio } from "./index.ts";

/** What a check needs of a material or map type: its settings' names and labels, and which take a map. */
export interface TypeSpec {
  type: string;
  label: string;
  kind: "material" | "map";
  settings: { name: string; label: string; map?: boolean; kind?: string; choices?: readonly string[]; triple?: boolean }[];
}

/** What a type's settings are for one record: a Code Map's are its function's own inputs too. */
function specFor(types: TypeSpec[], { type, params }: Slotted, kind: "material" | "map"): TypeSpec | undefined {
  const spec = types.find((t) => t.type === type && t.kind === kind);
  if (!spec || type !== "code") return spec;
  return { ...spec, settings: [...spec.settings, ...codeInputs(params as Params).map((i) => ({ name: i.name, label: i.label, kind: i.kind, map: true, triple: true }))] };
}

/** One of a Code Map's inputs as a script reads it: `wired`, the map that feeds it. */
export interface CodeMapInput {
  name: string;
  type: "color" | "number";
  label: string;
  value: Value;
  default: string | number;
  min?: number;
  max?: number;
  wired?: string;
}

/** A record's settings and map slots by their settings' names, refused where the type has no such setting. `now`: the settings a record that is there has. */
export function checkRecord(types: TypeSpec[], type: string, params: Record<string, unknown> = {}, maps: Record<string, string> = {}, kind: "material" | "map" = "material", now: Record<string, unknown> = {}) {
  const spec = specFor(types, { type, params: { ...now, ...params } }, kind);
  if (!spec || spec.kind !== kind) throw new ScriptError(`There is no ${kind} type ${type}. Types: ${types.filter((t) => t.kind === kind).map((t) => t.type).join(", ")} (script_reference "materials").`);
  const named = Object.fromEntries(
    Object.entries(params).map(([name, value]) => {
      if (type === "code" && name === "inputs") return [name, checkedEntries(codeInputs({ ...now, ...params } as Params), now.inputs, value)];
      const found = settingNamed(spec, name);
      if (!found) throw new ScriptError(`${spec.label} has no setting ${name}. It has: ${spec.settings.map((x) => x.name).join(", ")} (script_reference "${type}").`);
      return [found.name, checkedValue(spec.label, found, value, type.startsWith("mx_"))];
    }),
  );
  return { params: named, maps: Object.fromEntries(Object.entries(maps).map(([slot, id]) => [slotNamed(types, kind, { type, params: { ...now, ...named } }, slot), id])) };
}

/** What stands beside a Code Map's inputs ({ wear: { label, default, min, max } }), those given laid over what there is; null takes one's away. */
function checkedEntries(inputs: CodeInput[], now: unknown, given: unknown): Record<string, unknown> {
  const isTable = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
  if (!isTable(given)) throw new ScriptError(`A Code Map's inputs are said by name: { wear: { label: "Wear", default: 0.5, min: 0, max: 1 } }, not ${JSON.stringify(given)}.`);
  const out: Record<string, unknown> = { ...(isTable(now) && now) };
  for (const [name, entry] of Object.entries(given)) {
    const input = inputs.find((i) => i.name === name);
    if (!input) throw new ScriptError(`The function has no input ${name}. It has: ${inputs.map((i) => i.name).join(", ") || "none"}.`);
    if (entry === null) {
      delete out[name];
      continue;
    }
    if (!isTable(entry)) throw new ScriptError(`${name} is said as { label, default, min, max }, not ${JSON.stringify(entry)}.`);
    const own: Record<string, unknown> = { ...(isTable(out[name]) && out[name]) };
    for (const [part, value] of Object.entries(entry)) {
      const kind = part === "default" ? input.kind : part === "label" ? "label" : (part === "min" || part === "max") && input.kind === "number" ? "number" : null;
      if (!kind) throw new ScriptError(`${name} has no ${part}: ${input.kind === "number" ? "a number has label, default, min and max" : "a colour has label and default"}.`);
      if (value === null) delete own[part];
      else if (kind !== "label") own[part] = checkedValue(name, { name: part, kind, triple: true }, value);
      else if (typeof value === "string" && value.trim()) own[part] = value.trim();
      else throw new ScriptError(`${name}'s label is a text, not ${JSON.stringify(value)}.`);
    }
    if (typeof own.min === "number" && typeof own.max === "number" && own.min >= own.max) throw new ScriptError(`${name}'s min (${own.min}) is under its max (${own.max}).`);
    out[name] = own;
  }
  return out;
}

/** A slot by its setting's name, refused where the type has no such slot. A type the specs don't know (a file's) keeps its own. */
function slotNamed(types: TypeSpec[], kind: "material" | "map", record: Slotted, slot: string): string {
  const spec = specFor(types, record, kind);
  // A Multi/Sub-Object's slots are its material IDs, not settings.
  if (kind === "material" && record.type === "multi") return multiSlot(record.params, slot);
  if (!spec) return slot;
  const found = settingNamed(spec, slot);
  if (!found?.map) throw new ScriptError(`${spec.label} has no map slot ${slot}. Its slots: ${spec.settings.filter((x) => x.map).map((x) => x.name).join(", ") || "none"}.`);
  return found.name;
}

/** A setting by its name, or by its label in the panel, in any case. */
const settingNamed = (spec: TypeSpec, name: string) => spec.settings.find((x) => x.name === name) ?? spec.settings.find((x) => x.name.toLowerCase() === name.toLowerCase() || x.label.toLowerCase() === name.toLowerCase());

/**
 * A setting's value checked by its kind: a colour "#rrggbb" (or [r, g, b] from 0 to 1, taken as that colour), a number,
 * true or false, one of a choice's names. A colour given as [0.16, 0.42, 0.42] was stored as it was and drew white,
 * without a word (2026-12-13).
 */
function checkedValue(type: string, setting: { name: string; kind?: string; choices?: readonly string[]; triple?: boolean }, value: unknown, materialX = false): unknown {
  const said = JSON.stringify(value);
  switch (setting.kind) {
    case "color": {
      // A MaterialX node's colour is a value in its math (mx_multiply's in2, mx_constant's value): any finite numbers,
      // kept as they are, not clamped to 0–1 and rounded to 8-bit hex.
      if (materialX && Array.isArray(value) && value.length >= 1 && value.length <= 4 && value.every((v) => typeof v === "number" && Number.isFinite(v))) return value;
      if (materialX && typeof value === "number" && Number.isFinite(value)) return value;
      if (typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value)) return value;
      if (typeof value === "string" && /^#[0-9a-f]{3}$/i.test(value)) return `#${[...value.slice(1)].map((c) => c + c).join("")}`;
      // A Code Map's `vec3f` may be three plain numbers.
      if (setting.triple && isTriple(value)) return value;
      if (Array.isArray(value) && value.length === 3 && value.every((v) => typeof v === "number" && v >= 0 && v <= 1))
        return `#${value.map((v) => Math.round((v as number) * 255).toString(16).padStart(2, "0")).join("")}`;
      throw new ScriptError(`${type}'s ${setting.name} is a colour, "#rrggbb" (or [r, g, b] from 0 to 1${materialX ? "; any numbers on a MaterialX node" : ""}${setting.triple ? '; three numbers as they are are a text, "0.5, 0, -1"' : ""}), not ${said}.`);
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
    return super.setMaterial(which, checkRecord(this.types, type, params).params, maps);
  }
  override setMap(which: string, params: Record<string, unknown> = {}, maps: Record<string, string | null> = {}): string {
    const found = Object.values(this.doc.maps ?? {}).find((m) => m.id === which || m.name === which);
    if (!found) return super.setMap(which, params, maps);
    const { inputs, ...own } = checkRecord(this.types, found.type, params, {}, "map", found.params).params;
    // What stands beside a Code Map's inputs, one path each where there is a table: another's, written meanwhile, stays, also after an undo.
    const table = found.type === "code" && !!found.params.inputs && typeof found.params.inputs === "object";
    const beside = inputs === undefined ? {} : table ? Object.fromEntries(Object.keys(params.inputs as object).map((name) => [`inputs/${name}`, (inputs as Record<string, unknown>)[name]])) : { inputs };
    return super.setMap(which, { ...own, ...beside }, maps);
  }
  /** As the scene has them; a Code Map's settings are its function and what its function takes now, and `inputs` says each one's type, range and value. */
  override maps(): (ReturnType<Studio["maps"]>[number] & { inputs?: CodeMapInput[] })[] {
    return super.maps().map((m) => {
      if (m.type !== "code") return m;
      const inputs = codeInputs(m.params as Params).map(({ name, kind, label, default: start, min, max, loose }): CodeMapInput => ({
        name, type: kind, label, value: codeInputValue(m.params as Params, { name, kind, label, default: start }), default: start,
        ...(!loose && min !== undefined && { min }), ...(!loose && max !== undefined && { max }), ...(m.maps[name] && { wired: m.maps[name] }),
      }));
      const kept = new Set(["code", "inputs", ...inputs.map((i) => i.name)]);
      return { ...m, params: Object.fromEntries(Object.entries(m.params).filter(([name]) => kept.has(name))), inputs };
    });
  }
  protected override slotName(kind: "material" | "map", record: Slotted, slot: string): string {
    return slotNamed(this.types, kind, record, slot);
  }
  protected override mapTypes(): string[] {
    return this.types.filter((t) => t.kind === "map").map((t) => t.type);
  }
}

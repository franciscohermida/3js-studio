// Every type an agent can make, as one line each: its settings with their defaults, to be read before the first call
// rather than one `script_reference` read per type. Made from the same specs the panels and the checks read, so the
// lines can't drift from what a script may set.
import { type ModifierSpec, modifierParameters } from "@open-formats/three-modifiers/parameters";
import type { PrimitiveParameter } from "@3js-studio/scene";

import { MODIFIER_GROUPS } from "./catalogue.ts";
import { objectParameters, objectTypes } from "./index.ts";

/** A setting as the specs give it: the panels' (objects, modifiers) and the material registry's alike. */
interface Setting {
  name: string;
  kind: string;
  default?: unknown;
  choices?: readonly string[];
  unit?: string;
  map?: boolean;
}

/** A material or map type, as @3js-studio/materials' registry has it (the script package doesn't depend on it). */
export interface MaterialSignatureSpec {
  type: string;
  category: "material" | "map";
  settings: readonly Setting[];
}

const number = (v: number) => String(Math.round(v * 1e4) / 1e4);

/** One setting: `name=default`, a choice as `a|b`, the default first; a slot only a map can fill as `name<map>`. */
function settingText(s: Setting): string {
  if (s.kind === "slot") return `${s.name}<map>`;
  if (s.kind === "choice" && s.choices?.length) {
    const rest = s.choices.filter((c) => c !== s.default);
    return `${s.name}=${[String(s.default), ...rest].join("|")}`;
  }
  const d = s.default;
  if (s.kind === "boolean") return `${s.name}=${d === true || d === 1 ? "true" : "false"}`;
  // A size the mouse sets as it is drawn starts at 0: a script gives it, so it is listed bare, as wanted.
  if (s.unit === "length" && d === 0) return s.name;
  if (typeof d === "number") return `${s.name}=${number(d)}${s.unit === "degrees" ? "°" : ""}`;
  if (typeof d === "string") return `${s.name}=${d === "" ? '""' : d}`;
  return s.name;
}

const line = (type: string, settings: readonly Setting[]) => `${type}(${settings.map(settingText).join(", ")})`;

export interface SignatureOptions {
  /** Material and map types to list (the page passes its registry); left out, materials aren't listed. */
  materials?: readonly MaterialSignatureSpec[];
  /** Maps listed by name alone, without their settings (there are many MaterialX nodes): the default. */
  mapSettings?: boolean;
}

/**
 * Every object, modifier and (given the registry) material type with its settings and defaults, one line each, under
 * how a script makes it. Lengths are in the scene's units, angles in degrees.
 */
export function apiSignatures(options: SignatureOptions = {}): string {
  const out: string[] = [];
  out.push("Every type, one line each: its settings and their defaults (lengths in scene units, angles in degrees; a|b a choice, the default first).");
  out.push("Objects: studio.<type>({ name, pos, rotation, scale, ...settings }) or studio.create(type, options).");
  for (const type of objectTypes()) {
    const params = (objectParameters(type) ?? []) as readonly PrimitiveParameter[];
    out.push(`  ${line(type, params)}`);
  }
  const specs = modifierParameters as Record<string, ModifierSpec | undefined>;
  out.push("Modifiers: node.addModifier(type, { ...settings }), by purpose; node.modify(type or id, { ...settings }); node.enableModifier(type or id, false) turns one off, true on again.");
  const listed = new Set<string>();
  for (const [group, entries] of Object.entries(MODIFIER_GROUPS)) {
    const types = Object.keys(entries).filter((t) => specs[t]);
    if (!types.length) continue;
    out.push(` ${group}:`);
    for (const t of types) {
      listed.add(t);
      out.push(`  ${line(t, specs[t]!.parameters as readonly Setting[])}`);
    }
  }
  const others = Object.keys(specs).filter((t) => !listed.has(t));
  if (others.length) {
    out.push(" Others:");
    for (const t of others) out.push(`  ${line(t, specs[t]!.parameters as readonly Setting[])}`);
  }
  if (options.materials?.length) {
    out.push('Materials: studio.material(type, { name, params: { ...settings }, maps: { setting: mapId } }) returns an id for node.material; colours "#rrggbb".');
    for (const m of options.materials.filter((m) => m.category === "material")) out.push(`  ${line(m.type, m.settings.filter((s) => s.kind !== "slot"))}`);
    const maps = options.materials.filter((m) => m.category === "map");
    out.push("Maps: studio.map(type, { params }) returns an id for a material's maps.");
    if (options.mapSettings) for (const m of maps) out.push(`  ${line(m.type, m.settings.filter((s) => s.kind !== "slot"))}`);
    else out.push(`  ${maps.map((m) => m.type).join(", ")} (script_reference "<type>" for one's settings)`);
  }
  return out.join("\n");
}

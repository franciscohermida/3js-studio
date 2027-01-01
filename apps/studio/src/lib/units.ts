// Units, as Max's Units Setup has them: the System Unit is the scene's (what one unit of the document is, saved with
// it: metres for new scenes), the Display Unit is the person's (how lengths are shown and typed, kept in this browser:
// "as the scene" unless they pick another). Lengths in the panels, the coordinate display and the grid's label are
// shown in the display unit and typed back in it; the document never changes for it.
import { type LengthUnit, METRES_PER, unitsOf } from "@3js-studio/scene";
import { useLocalStorage } from "@vueuse/core";
import { computed, ref, watch } from "vue";

import { softSelection, splineAmounts } from "./levelState.ts";
import { lastSettings, POLY_OPS } from "./poly/ops.ts";
import { paintSettings } from "./poly/softEdit.ts";
import { actions, docVersion, model } from "./studio.ts";
import { array, mirror } from "./tools.ts";

/** Each unit as Max names it: plural for the Display Unit list, one of it for "1 unit = 1 …". */
export const UNITS: { id: LengthUnit; label: string; one: string }[] = [
  { id: "mm", label: "Millimeters", one: "millimeter" },
  { id: "cm", label: "Centimeters", one: "centimeter" },
  { id: "m", label: "Meters", one: "meter" },
  { id: "km", label: "Kilometers", one: "kilometer" },
  { id: "in", label: "Inches", one: "inch" },
  { id: "ft", label: "Feet", one: "foot" },
];

/** The Display Unit the person picked, or the scene's own. */
export const displayChoice = useLocalStorage<LengthUnit | "scene">("3js-studio:display-unit", "scene");

/** The scene's System Unit. */
export const systemUnit = computed(() => {
  void docVersion.value;
  return unitsOf(model.doc);
});

/** The unit lengths are shown in. */
export const displayUnit = computed<LengthUnit>(() => (displayChoice.value === "scene" ? systemUnit.value : displayChoice.value));

/** Scene units to display units: a length of 1 in the scene reads as this. */
export const toDisplay = computed(() => METRES_PER[systemUnit.value] / METRES_PER[displayUnit.value]);

/** A length in the scene's units, as shown: "2.5 cm". */
export const showLength = (v: number) => `${Number((v * toDisplay.value).toPrecision(4))} ${displayUnit.value}`;

/** A length in the scene's units, exactly as `showLength` rounds it: typing what it shows gives the same length. */
export const asShown = (v: number) => Number((v * toDisplay.value).toPrecision(4)) / toDisplay.value;

/** Sets the scene's System Unit: what its numbers mean, not the numbers (Max's System Unit Setup). One undo step. */
export function setSystemUnit(unit: LengthUnit): void {
  model.set("scene/units", unit, { label: "System Unit Setup" });
}

/**
 * Lengths the tools keep between uses, as Max's spinners do: Soft Selection's falloff, the paint brush, Edit Spline's
 * amounts, the Poly caddies' lengths, the Mirror and Array tools' offsets. Each starts as Max's default, which is in
 * inches, and is held in the scene's unit: when that unit changes (another scene, Units Setup), each is rescaled, so a
 * 20 inch falloff stays 51 cm rather than becoming 20 metres.
 */
// Each read when rescaled, not held: a caddy's OK puts a new record in `lastSettings`.
const toolLengths = (): [() => Record<string, unknown> | undefined, string[]][] => [
  [() => softSelection, ["falloff"]],
  [() => paintSettings, ["size"]],
  [() => splineAmounts, ["weld", "fillet", "chamfer", "outline"]],
  [() => mirror, ["offset"]],
  [() => array, ["move", "row2", "row3"]],
  ...POLY_OPS.flatMap((o): [() => Record<string, unknown> | undefined, string[]][] => {
    const lengths = (o.settings ?? []).filter((s) => s.unit === "length").map((s) => s.name);
    return lengths.length ? [[() => lastSettings[o.op], lengths]] : [];
  }),
];
let toolLengthsIn: LengthUnit = "in";
const rescaled = (v: number, k: number) => Number((v * k).toPrecision(6));
/** The Units Setup window, open or closed. */
export const unitsSetupOpen = ref(false);

/** The tools' lengths follow the System Unit, and the window's action; studio.ts calls it once it has loaded (the two import each other). */
export function registerUnits(): void {
  const lengths = toolLengths();
  watch(
    systemUnit,
    (unit) => {
      const k = METRES_PER[toolLengthsIn] / METRES_PER[unit];
      toolLengthsIn = unit;
      if (k === 1) return;
      for (const [targetOf, keys] of lengths)
        for (const key of keys) {
          const target = targetOf();
          if (!target) continue;
          const v = target[key];
          if (typeof v === "number") target[key] = rescaled(v, k);
          else if (Array.isArray(v)) target[key] = v.map((c: number) => rescaled(c, k));
        }
    },
    { immediate: true },
  );
  actions.register("customize.unitsSetup", () => (unitsSetupOpen.value = !unitsSetupOpen.value));
}

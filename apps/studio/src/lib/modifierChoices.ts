// What Max's Modifier List offers: every modifier the engine evaluates, alphabetical as Max
// lists them, each made with Max's defaults.
import { type Modifier, modifierParameters, restingLattice } from "@open-formats/three-modifiers";
import { STARTING_SETTINGS } from "@3js-studio/script";

export interface ModifierChoice {
  key: string;
  label: string;
  make: () => Modifier;
}

/** A modifier with every setting at Max's default. */
function withDefaults(type: Modifier["type"]): Modifier {
  const made: Record<string, unknown> = { type };
  // Its layout is the UV Editor's and starts from what comes up to it (stacks.ts' addModifier).
  if ((type as string) === "unwrap") Object.assign(made, { coords: [], faces: [] });
  for (const p of modifierParameters[type].parameters) if (p.default !== null && p.default !== undefined) made[p.name] = structuredClone(p.default);
  // Where the studio starts otherwise than Max (a Chamfer limited to sharp edges): the same as scripts get.
  Object.assign(made, structuredClone(STARTING_SETTINGS[type] ?? {}));
  // An Edit Poly starts with no steps; its levels and rollouts record them (PolyPanel).
  if (type === "editpoly" || type === "editspline") made.ops = [];
  // A Boolean starts with no operands; its Add Operands rollout picks them (BooleanPanel).
  if ((type as string) === "boolean") made.operands = [];
  // A Loft starts with no shapes; Get Shape puts them along its path (LoftShapes).
  if ((type as string) === "loft") made.shapes = [];
  // A Poly Select starts at object level, passing nothing up until something is picked.
  if ((type as string) === "polyselect") made.selection = { level: null };
  return made as Modifier;
}

/** The modifiers that take a shape: Max lists them only over one. */
export const SHAPE_MODIFIERS = new Set<string>(["extrude", "lathe", "bevel", "sweep", "renderablespline", "splinechamfer", "normalizespline", "splinemirror", "editspline", "loft"]);

export const modifierChoices: ModifierChoice[] = (Object.keys(modifierParameters) as Modifier["type"][])
  .flatMap((type) =>
    type === "ffd"
      ? ([2, 3, 4] as const).map((size) => ({ key: `ffd${size}`, label: `FFD ${size}x${size}x${size}`, make: (): Modifier => ({ type: "ffd", size, points: restingLattice(size) }) }))
      : [{ key: type, label: modifierParameters[type].label, make: () => withDefaults(type) }],
  )
  .sort((a, b) => a.label.localeCompare(b.label));


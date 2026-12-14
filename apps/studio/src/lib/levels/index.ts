// Every modifier family's sub-object levels, by modifier type. A new modifier with levels is one
// file beside these and one line here. Editable Poly's and Edit Poly's levels are subobjects.ts' own.
import type { LevelHandler } from "./common.ts";
import { deformers } from "./deformers.ts";
import { ffd } from "./ffd.ts";
import { mirror, mirrorCenter } from "./mirror.ts";
import { splineLevels } from "./spline.ts";
import { uvwmap } from "./uvwmap.ts";
import { xform } from "./xform.ts";

export const HANDLERS: Record<string, LevelHandler> = Object.fromEntries([deformers, ffd, uvwmap, xform, mirror, mirrorCenter, splineLevels].flatMap((h) => h.types.map((t) => [t, h])));

export * from "./common.ts";

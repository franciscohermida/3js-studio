// A footstep: where a foot lands, which way it points, when, which foot, and how hard. A helper the renders never see, as Biped's
// footsteps in Max; what the scene's techniques read when someone walks: a water's rings, the steam parting round a walker. Plugins
// read footsteps from the scene and never from each other, so either works without the other (plugins/README.md).
//
// Its place is its pivot; its toes point along its own +X (Max's axes), so its turn about Z is the foot's heading. A walk is a row of
// them, placed one by one or spaced along a path (the studio's footsteps.ts).
import type { PrimitiveSpec } from "./primitives.ts";

export const FOOTSTEP_TYPE = "footstep";

export const FOOTSTEP_SPEC: PrimitiveSpec = {
  type: FOOTSTEP_TYPE,
  label: "Footstep",
  steps: ["point"],
  parameters: [
    { name: "frame", label: "Lands At", kind: "number", default: 0, hint: "The frame the foot lands on" },
    { name: "foot", label: "Foot", kind: "choice", choices: ["left", "right"], default: "left" },
    { name: "strength", label: "Strength", kind: "number", default: 1, min: 0, hint: "How hard it lands: 1 an ordinary step" },
  ],
};

export type Foot = "left" | "right";

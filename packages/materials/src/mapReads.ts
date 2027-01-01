// What a map reads besides its own place on the surface: the eye, the time, or where the object stands. A picture kept of
// it (a baked texture) holds one eye, one moment and one place, so whoever keeps one asks here first.
import { type MapRecord, mapReadsOwnSpace } from "@3js-studio/scene";
import { codeMapInputs } from "./codeMap.ts";
import { worldInputs } from "./materialx.ts";
import { setting, specOf } from "./specs.ts";

export interface MapReads {
  /** Where it is seen from. */
  view: boolean;
  /** The scene's time. */
  time: boolean;
  /** Where the object stands and how it is turned: two copies of one object draw it differently. */
  world: boolean;
  /** The point in the object's own space, which a packed copy is moved about in. */
  space: boolean;
}

/** What one map reads by itself; what is wired into it is asked for on its own. */
export function mapReads(map: MapRecord): MapReads {
  const space = mapReadsOwnSpace(map);
  const view = map.type === "falloff" || map.type === "mx_viewdirection" || map.type === "mx_facingratio";
  if (map.type === "code") {
    const takes = codeMapInputs(String(setting(map.params, specOf(map.type), "code") ?? ""));
    return { view, time: takes.includes("time"), world: takes.includes("wp") || takes.includes("n"), space };
  }
  const coords = map.params.coords === undefined ? "" : String(map.params.coords);
  return {
    view,
    time: map.type === "mx_time" || map.type === "mx_frame",
    world: map.type === "cameraMap" || coords === "World XYZ" || coords === "Planar from World XYZ" || worldInputs(map),
    space,
  };
}

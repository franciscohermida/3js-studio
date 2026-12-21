// Mist's studio side: what it adds to the core when it loads (plugin.json lists it, the core's plugins.ts loads it).
import { registerHelperSpec } from "@3js-studio/scene";

import { registerHelperIcon } from "../../../apps/studio/src/lib/lightView.ts";
import { openDocument } from "../../../apps/studio/src/lib/files.ts";
import { demoOpened, registerCreateEntry, registerObjectPanel, registerPageTools, registerPluginAction, registerWindow } from "../../../apps/studio/src/lib/plugins/plugins.ts";
import { model, problem, sceneView } from "../../../apps/studio/src/lib/studio.ts";
import { registerVolumeSource } from "../../../apps/studio/src/lib/volumes/fileVolume.ts";
import { chimneyDemo, footstepsDemo } from "./demo.ts";
import MistPanel from "./MistPanel.vue";
import MistWindow from "./MistWindow.vue";
import { EMITTER, EMITTER_SPEC, emitterIcon, framesPath, icon, SPEC, TYPE } from "./simulator.ts";
import { windowOpen } from "./state.ts";
import { TOOLS } from "./tools.ts";

export function activate(): void {
  registerHelperSpec(SPEC);
  registerHelperSpec(EMITTER_SPEC);
  registerHelperIcon(TYPE, icon);
  registerHelperIcon(EMITTER, emitterIcon);
  // Its frames, rendered as a volume from a file: metres in the file (its own space), its extinction a metre times Density.
  registerVolumeSource(TYPE, (p, at) => ({
    path: framesPath(at.name),
    grid: "density",
    color: typeof p.color === "string" ? p.color : "#ffffff",
    extinction: (typeof p.density === "number" ? p.density : 8) * at.metresPerUnit,
    anisotropy: typeof p.anisotropy === "number" ? p.anisotropy : 0.5,
    scatterGI: p.scatterGI === true,
    scale: 1 / at.metresPerUnit,
  }));
  registerCreateEntry("geometry", "Mist", [TYPE, EMITTER]);
  registerObjectPanel(TYPE, MistPanel);
  registerWindow(MistWindow);
  registerPluginAction("mist.window", "Mist Window…", () => (windowOpen.value = !windowOpen.value), "Mist");
  const demo = (name: string, make: () => ReturnType<typeof footstepsDemo>) => () =>
    (demoOpened.value = openDocument(name, make()).catch((error: unknown) => {
      problem.value = `The Mist demo couldn't open: ${error instanceof Error ? error.message : String(error)}`;
    }));
  registerPluginAction("mist.demo", "Open Demo Scene: Footsteps", demo("Mist demo: Footsteps", footstepsDemo), "Mist");
  registerPluginAction("mist.demoChimney", "Open Demo Scene: Chimney Smoke", demo("Mist demo: Chimney Smoke", chimneyDemo), "Mist");
  registerPageTools(TOOLS);
  // Simulators already in the scene drew nothing until now: drawn again with their kind known.
  sceneView.redraw(Object.keys(model.doc.nodes));
}

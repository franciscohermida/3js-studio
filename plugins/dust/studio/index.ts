// Dust's studio side: what it adds to the core when it loads (plugin.json lists it, the core's plugins.ts loads it).
import { registerHelperSpec } from "@3js-studio/scene";

import { openDocument } from "../../../apps/studio/src/lib/files.ts";
import { registerHelperIcon } from "../../../apps/studio/src/lib/lightView.ts";
import { demoOpened, registerCreateEntry, registerObjectPanel, registerPageTools, registerPluginAction } from "../../../apps/studio/src/lib/plugins/plugins.ts";
import { model, problem, sceneView } from "../../../apps/studio/src/lib/studio.ts";
import { startCooking } from "./cook.ts";
import { demoScene } from "./demo.ts";
import DustPanel from "./DustPanel.vue";
import { icon, SPEC, TYPE } from "./object.ts";
import { TOOLS } from "./tools.ts";

export function activate(): void {
  registerHelperSpec(SPEC);
  registerHelperIcon(TYPE, icon);
  registerCreateEntry("geometry", "Dust", [TYPE]);
  registerObjectPanel(TYPE, DustPanel);
  registerPluginAction(
    "dust.demo",
    "Open Demo Scene",
    () =>
      (demoOpened.value = openDocument("Dust demo", demoScene()).catch((error: unknown) => {
        problem.value = `The Dust demo couldn't open: ${error instanceof Error ? error.message : String(error)}`;
      })),
    "Dust",
  );
  registerPageTools(TOOLS);
  startCooking();
  // Dust objects already in the scene drew nothing until now: drawn again with their kind known.
  sceneView.redraw(Object.keys(model.doc.nodes));
}

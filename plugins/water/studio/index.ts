// Water's studio side: what it adds to the core when it loads (plugin.json lists it, the core's plugins.ts loads it).
import { mergeWrites, newId, registerHelperSpec } from "@3js-studio/scene";

import { openDocument } from "../../../apps/studio/src/lib/files.ts";
import { registerHelperIcon } from "../../../apps/studio/src/lib/lightView.ts";
import { demoOpened, loadedPlugins, pluginActionLabel, plugins, registerCreateEntry, registerObjectPanel, registerPageTools, registerPluginAction } from "../../../apps/studio/src/lib/plugins/plugins.ts";
import { actions, fileName, model, problem, sceneView } from "../../../apps/studio/src/lib/studio.ts";
import { startCooking } from "./cook.ts";
import { demoScene, HINGE } from "./demo.ts";
import { icon, SPEC, TYPE } from "./surface.ts";
import { TOOLS } from "./tools.ts";
import WaterPanel from "./WaterPanel.vue";

/**
 * The demo: the film's shot. With Mist loaded, Mist's Footsteps demo (its door, footsteps and steam, opened by its demo action)
 * with the water, its camera and its lights merged in, in one undo step: its stand-in water plane and its back light go, the draught
 * follows its door, and the range and the render are the film's shot's.
 */
async function openDemo(): Promise<void> {
  if (!(plugins.has("mist") && loadedPlugins.value.includes("mist") && pluginActionLabel("mist.demo"))) return openDocument("Water demo", demoScene());
  // Mist's action opens its scene and says so in demoOpened (before this function's own promise takes its place there).
  const before = demoOpened.value;
  const ran = actions.run("mist.demo") as unknown;
  await (demoOpened.value !== before ? demoOpened.value : ran);
  const named = (name: string) => Object.values(model.doc.nodes).find((n) => n.name === name);
  const hinge = named(HINGE);
  const incoming = demoScene(true);
  const prefix = newId();
  const surface = Object.values(incoming.nodes).find((n) => incoming.objects[n.object ?? ""]?.base.kind === "helper" && (incoming.objects[n.object!]!.base as { type?: string }).type === TYPE)!;
  model.transact("Water demo", () => {
    // Mist's stand-ins for the water and its light: the water is this one now, lit as the film's shot.
    for (const name of ["Water", "Back Light"]) {
      const node = named(name);
      if (!node) continue;
      model.set(`node:${node.id}`, undefined as never);
      if (node.object) model.set(`object:${node.object}`, undefined as never);
    }
    for (const w of mergeWrites(model.doc, incoming, { prefix }).writes) model.set(w.path, w.value as never);
    if (hinge) model.set(`object:${prefix}:${surface.object}/base/params/draught_door`, { node: hinge.id } as never);
    const r = incoming.renderSettings!;
    model.set("scene/renderSettings", { ...r, camera: `${prefix}:${r.camera}` } as never);
    model.set("scene/animation/start", 0 as never);
    model.set("scene/animation/end", 300 as never);
  });
  fileName.value = "Water demo";
}

export function activate(): void {
  registerHelperSpec(SPEC);
  registerHelperIcon(TYPE, icon);
  registerCreateEntry("geometry", "Water", [TYPE]);
  registerObjectPanel(TYPE, WaterPanel);
  registerPluginAction(
    "water.demo",
    "Open Demo Scene",
    () =>
      (demoOpened.value = openDemo().catch((error: unknown) => {
        problem.value = `The Water demo couldn't open: ${error instanceof Error ? error.message : String(error)}`;
      })),
    "Water",
  );
  registerPageTools(TOOLS);
  startCooking();
  // Surfaces already in the scene drew nothing until now: drawn again with their kind known.
  sceneView.redraw(Object.keys(model.doc.nodes));
}

// Light Lister and Safe Frame: small view and tool switches with no document behind them.
import { useLocalStorage } from "@vueuse/core";
import { ref } from "vue";

import { actions, viewports } from "./studio.ts";

export const lightListerOpen = ref(false);
/** Max's Safe Frame (Shift+F): the render's frame in every view. */
export const safeFrame = useLocalStorage("3js-studio:safe-frame", false);
/** Which transform gizmo the views show: 3ds Max's, or three's TransformControls (kept to compare). Each person's own. */
export const gizmoStyle = useLocalStorage<"max" | "three">("3js-studio:gizmo-style", "max");

export function registerViewSwitches(): void {
  actions.register("tool.lightLister", () => (lightListerOpen.value = !lightListerOpen.value));
  actions.register("gizmo.style", () => {
    gizmoStyle.value = gizmoStyle.value === "max" ? "three" : "max";
    viewports.value?.setGizmoStyle(gizmoStyle.value);
  });
  actions.register("view.safeFrame", () => {
    safeFrame.value = !safeFrame.value;
    viewports.value?.requestRender();
  });
}

// Which docked panels are shown: the Scene Explorer (left, as in Max's default workspace).
import { useLocalStorage } from "@vueuse/core";
import { ref } from "vue";

import { actions } from "./studio.ts";

/** Shown or not, remembered between visits (Tools > Scene Explorer, or the button left of the tools). */
export const explorerOpen = useLocalStorage("3js-studio:scene-explorer", true);
/** Bumped to put the cursor in the Scene Explorer's filter box (Select by Name, H). */
export const explorerFocus = ref(0);
/** Where the quad menu is open (a right click in a view), or null. */
export { quadMenuAt as quadAt } from "./studio.ts";

actions.register("panel.sceneExplorer", () => (explorerOpen.value = !explorerOpen.value));
actions.register("selection.byName", () => {
  explorerOpen.value = true;
  explorerFocus.value++;
});

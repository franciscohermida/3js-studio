// Picking an object in the views for a tool rather than selecting it: Align's target, Attach, a
// Boolean's operands. One slot: the tool waiting for a click, and the prompt the status bar shows
// meanwhile. A right click or Esc cancels it (studio.ts). A leaf, so the tools that pick don't import
// each other for it.
import type { Id } from "@3js-studio/scene";
import type { ToolHit } from "@3js-studio/viewport";
import { ref, shallowRef } from "vue";

/** The tool waiting for an object to be clicked (undefined: a click on nothing), or null. */
export const pickingTarget = shallowRef<((id: Id | undefined, hit?: ToolHit) => void) | null>(null);
/** What the status bar says while a tool waits for a pick. */
export const pickPrompt = ref("");

export function cancelPicking(): void {
  pickingTarget.value = null;
  pickPrompt.value = "";
}

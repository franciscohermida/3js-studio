// Who has the keyboard: a dialog, a menu or a popover has it while it is open, so the studio's own keys pause (a letter typed at a
// menu would change the tool behind it) and Escape closes it and nothing else. The floating windows (ToolWindow.vue) are not of
// these: they are modeless, as Max's are, and take only Escape, while they have the focus.
import { useEventListener } from "@vueuse/core";

/** A reka-ui popup says whether it is open, and stays on the page as it fades; a menu drawn by hand is there only while open. */
const OPEN = "[role=menu]:not([data-state=closed]), [role=dialog][data-state=open]";

export const popupOpen = (): boolean => !!document.querySelector(OPEN);

/**
 * Whether a key is a popup's or a floating window's, for the editors and tools that listen before the page does (Slate's Delete, a
 * note's Escape). `own` is the editor itself: a small dialog inside it is its own.
 */
export function keyTaken(event: KeyboardEvent, own?: HTMLElement | null): boolean {
  const dialog = event.target instanceof Element ? event.target.closest("[role=dialog]") : null;
  return popupOpen() || (!!dialog && !own?.contains(dialog));
}

/**
 * Closes a menu drawn by hand on Escape, wherever the focus is: its item just pressed may be gone, and the quad menu never takes
 * the focus. A field in the menu hears the key first and puts its value back, or closing would set what was typed. Nothing hears it
 * after: the menu is off the page by the time the next listener asks.
 */
export function closeOnEscape(open: () => boolean, close: () => void): void {
  useEventListener(window, "keydown", (event) => {
    if (event.key !== "Escape" || !open()) return;
    event.stopImmediatePropagation();
    close();
  });
}

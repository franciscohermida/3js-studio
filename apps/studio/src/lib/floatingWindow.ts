// A floating window over the views (the Rendered Frame Window, the Slate Material Editor): moved by
// its title bar, resized from its right edge, bottom edge or corner, both remembered in this
// browser under `key`; no bigger than the page, and its title bar within reach when it opens. In front of the other
// windows as it opens, and again when clicked (windowStack.ts): the style carries its z-index, and `raise` goes on the
// window's pointer down and focus.
import { useDraggable, useLocalStorage } from "@vueuse/core";
import { computed, type Ref } from "vue";

import { useWindowOrder } from "./windowStack.ts";

type Size = { width: number; height: number };

export function useFloatingWindow(
  key: string,
  handle: Ref<HTMLElement | null>,
  start: { x: number; y: number } & Size,
  min: Size,
  open: () => boolean,
) {
  const { z, raise } = useWindowOrder(open);
  const position = useLocalStorage(`3js-studio:${key}`, { x: start.x, y: start.y });
  // A place remembered from a bigger screen: the title bar comes back within reach.
  position.value = { x: Math.min(Math.max(position.value.x, 0), Math.max(window.innerWidth - 160, 0)), y: Math.min(Math.max(position.value.y, 0), Math.max(window.innerHeight - 40, 0)) };
  const { style: placed } = useDraggable(handle, {
    initialValue: position.value,
    onEnd: (p) => (position.value = { x: p.x, y: p.y }),
    preventDefault: true,
  });
  const size = useLocalStorage<Size>(`3js-studio:${key}-size`, {
    width: start.width,
    height: start.height,
  });
  const shown = computed(() => ({
    width: Math.min(Math.max(size.value.width, min.width), window.innerWidth - 16),
    height: Math.min(Math.max(size.value.height, min.height), window.innerHeight - 16),
  }));
  const style = computed(
    () => `${placed.value};width:${shown.value.width}px;height:${shown.value.height}px;z-index:${z.value}`,
  );

  /** Pointer down on an edge ("x" right, "y" bottom) or the corner ("xy"). */
  function startResize(event: PointerEvent, edges: "x" | "y" | "xy") {
    const target = event.currentTarget as HTMLElement;
    target.setPointerCapture(event.pointerId);
    const from = { x: event.clientX, y: event.clientY, ...shown.value };
    const move = (e: PointerEvent) => {
      size.value = {
        width: edges.includes("x") ? from.width + e.clientX - from.x : size.value.width,
        height: edges.includes("y") ? from.height + e.clientY - from.y : size.value.height,
      };
    };
    const up = () => {
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", up);
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", up);
  }
  return { style, startResize, raise };
}

// How large ActiveShade sends boa-ray the scene's pictures. boa-ray holds about 8 GB of them, or 2 GB in a browser that allows few buffers:
// where they don't fit, a run writes them at half the size, then half again, and says so, as MuTracer shrinks its own into a budget.
// A Render always takes them whole.
import { useLocalStorage } from "@vueuse/core";

/** Each side divided by this: 1 is the picture as it is. */
export const TEXTURE_SIZES = [
  { value: 1, label: "Full" },
  { value: 2, label: "Half" },
  { value: 4, label: "Quarter" },
] as const;
const LEAST = 8;

/** The size a person asked for (Render Setup, Renderer). */
export const activeShadeTextures = useLocalStorage<number>("3js-studio:active-shade-textures", 1);
if (!TEXTURE_SIZES.some((s) => s.value === activeShadeTextures.value)) activeShadeTextures.value = 1;

/** One run's size: what was asked for, or less once boa-ray has refused that. */
export function texturesOfRun() {
  let least = 1;
  const size = () => Math.max(least, activeShadeTextures.value);
  return {
    size,
    /** Smaller from the next writing on; false at the smallest. */
    smaller: () => size() < LEAST && ((least = size() * 2), true),
    notes: () => (least > activeShadeTextures.value ? [`The scene's textures are at 1/${least} of their size here: whole, they are more than the GPU takes at once. A Render uses them whole.`] : []),
  };
}

// Exporting a .glb as work that takes a while: the maps a .glb can't hold are drawn into images first (bake/forGltf.ts),
// seconds to a minute of it. One at a time in a tab, for the File > Export glTF window and an agent's export_glb alike:
// how far it is shows in both, and either can stop it.
import { useLocalStorage } from "@vueuse/core";
import { ref, shallowRef } from "vue";
import { LARGEST_PAGE, TEXELS_PER_METRE } from "./bake/pages.ts";
import type { GlbFile, GlbOptions } from "./files.ts";
import { beforeReload } from "./reloadOnChange.ts";

export const glbWindowOpen = ref(false);
/** The window's settings, each person's own. */
export const glbSettings = useLocalStorage("3js-studio:glb-export", { drawMaps: true, texelsPerMetre: TEXELS_PER_METRE, largestPage: LARGEST_PAGE, images: "original" as "original" | "jpeg" }, { mergeDefaults: true });

export interface GlbExport {
  /** Objects' pages drawn, of how many, and what it is at now, in words. */
  done: number;
  of: number;
  doing: string;
  started: number;
  /** Whose it is: the window's, or an agent's. */
  by: "person" | "agent";
  stop(): void;
}
/** The export under way, or null. */
export const glbExporting = shallowRef<GlbExport | null>(null);
beforeReload.busy.push(() => (glbExporting.value ? "an export of a .glb" : null));

export const STOPPED = "The export was stopped.";

/** Starts an export; its promise gives the file, or fails saying why (`STOPPED` when it was stopped). */
export async function makeGlb(options: Omit<GlbOptions, "signal" | "progress">, by: GlbExport["by"]): Promise<GlbFile> {
  if (glbExporting.value) throw new Error("A .glb is being exported in this tab already: wait for it, or stop it.");
  const stop = new AbortController();
  // Not after a stop: the work may still tell of the tile it was on, when another export has started.
  const at = (more: Partial<GlbExport>) => stop.signal.aborted || (glbExporting.value = { ...glbExporting.value!, ...more });
  glbExporting.value = { done: 0, of: 0, doing: "waiting for the whole scene and its materials", started: performance.now(), by, stop: () => stop.abort(new Error(STOPPED)) };
  const stopped = new Promise<never>((_, reject) => stop.signal.addEventListener("abort", () => reject(stop.signal.reason), { once: true }));
  stopped.catch(() => {});
  try {
    const { glbFile } = await import("./files.ts");
    const making = glbFile({ ...options, signal: stop.signal, progress: (done, of, doing) => at({ done, of, doing: done < of ? `drawing the maps of ${doing}` : "writing the file" }) });
    // Stopped, it is over at once: what was under way (a wait for the scene, a tile, the file's writing) ends by itself unheard.
    making.catch(() => {});
    return await Promise.race([making, stopped]);
  } finally {
    glbExporting.value = null;
  }
}

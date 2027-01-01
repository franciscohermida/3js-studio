// The Bitmaps whose image isn't there, in words: on the map and the materials that read it (SlateEditor.vue), in a map slot
// (MapSlot.vue), in the status bar, and in what an agent's tools answer. Each draws a plain grey, which looks like a choice.
import { mapsUnder } from "@3js-studio/materials";
import type { Id, SceneDocument } from "@3js-studio/scene";
import { ref } from "vue";

import { diskFileNow, diskScene } from "../project/disk.ts";
import { folderName } from "../projectFolder.ts";
import { missingImage, missingImages, onMissingImages, openHost } from "./build.ts";

/** Grows as an image is found missing, or no longer is, for what shows it to read again. */
export const missingVersion = ref(0);
let telling = false;
onMissingImages(() => {
  if (telling) return;
  telling = true;
  // Said from inside the making of a material: a scene's many at once are one change.
  queueMicrotask(() => {
    telling = false;
    missingVersion.value++;
  });
});

/** Where a path is looked for now, for a file not found to say. */
function lookedIn(path: string): string {
  if (diskScene.value) {
    const why = diskFileNow(path)?.missing;
    return `${why ? `${why[0]!.toUpperCase()}${why.slice(1)}. ` : ""}It was looked for from the scene's folder, in the folders above and under it, and in your search folders: File > Locate Files finds it.`;
  }
  const places = [openHost.value && `${openHost.value}'s folder`, folderName.value && `the project folder (${folderName.value})`].filter(Boolean);
  return places.length ? `It was looked for in ${places.join(", then ")}.` : "A path is read in the open host app's folder or in the project folder, and neither is open: open a scene of the app's, or File > Set Project Folder.";
}

/** Why a Bitmap draws plain grey, for a person or an agent; "" where it has its image, waits for it, or none was chosen (`chosen` false says that too). */
export function missingText(id: Id, chosen = true): string {
  void missingVersion.value;
  const m = missingImage(id);
  if (!m) return "";
  if (m.why === "empty") return chosen ? "" : "No image is chosen: it draws grey. Give it an `asset` (await studio.image(url)) or a `path`.";
  if (m.why === "unreadable") return `${m.file || "Its file"} can't be read as an image: it draws grey.`;
  if (!m.file) return "Its image isn't in this scene: it draws grey. Choose the file again (in a shared scene it may still be on its way).";
  return `No file at ${m.file}: it draws grey. ${lookedIn(m.file)}`;
}

/** The same for every map under a material or a map (what is wired into it, all the way down): one line a map, its name first. */
export function missingUnder(doc: SceneDocument, wires: Record<string, Id>): string {
  void missingVersion.value;
  return mapsUnder(doc, wires)
    .flatMap((map) => {
      const text = missingText(map.id);
      return text ? [`${map.name}: ${text}`] : [];
    })
    .join("\n");
}

/** The scene's Bitmaps without their image, for an agent: those of these maps, or every one a material reads. Those never given an image are said too. */
export function missingReport(doc: SceneDocument, of?: ReadonlySet<Id>): { map: string; id: Id; problem: string }[] {
  const ids = of ? [...of] : missingImages(doc).map((m) => m.map);
  return ids.flatMap((id) => {
    const problem = missingText(id, false);
    return problem ? [{ map: doc.maps?.[id]?.name ?? id, id, problem }] : [];
  });
}
/** The paths no file answers, for the status bar. */
export const missingFiles = (doc: SceneDocument): string[] => missingImages(doc).flatMap((m) => (m.why === "notFound" && m.file ? [m.file] : []));
/** The same in one line, for a render's notes; "" when every image is there. */
export function missingNote(doc: SceneDocument): string {
  const without = missingImages(doc).filter((m) => m.why !== "empty");
  if (!without.length) return "";
  const named = without.slice(0, 6).map((m) => (m.file ? `${m.name} (${m.file})` : m.name));
  return `${without.length === 1 ? "A Bitmap has" : `${without.length} Bitmaps have`} no image, so ${without.length === 1 ? "it draws" : "they draw"} grey: ${named.join(", ")}${without.length > 6 ? "…" : ""}.`;
}

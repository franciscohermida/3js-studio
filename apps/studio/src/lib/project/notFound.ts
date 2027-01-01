// The files the scene open from the disk names and that weren't found (disk.ts): said once the scene has arrived, listed with what names
// each (LocateFiles.vue), and located by the person, after which the rest that lie the same way are found beside it.
//
// A file the open scene's own names led to by hand is written into the scene, from its folder where the file is near it, so the scene
// finds it on any computer it is moved to with its folder. A scene it places is looked for by the place the program remembers: its name
// can say no path outside the folders above. So are the files the placed scenes name, whose own files are never written.
import { computed, ref } from "vue";

import { INSTALLED } from "../program/installed.ts";
import { actions, docVersion, model } from "../studio.ts";
import { diskAnswers, diskFileNow, diskScene, locateFile, lookAgain as lookInFolders, type Missing, missingOnDisk, namedIn, nameHere, onProgramBack, takeChoice } from "./disk.ts";

/** File > Locate Files. */
export const locateOpen = ref(false);
if (INSTALLED) actions.register("file.locate", () => (locateOpen.value = !locateOpen.value));

export const notFound = computed<Missing[]>(() => (void docVersion.value, void diskAnswers.value, missingOnDisk(model.doc)));

export async function lookAgain(): Promise<void> {
  await lookInFolders(model.doc);
  await arrived();
}
onProgramBack(() => void lookAgain());

/** Once what the scene places has been read, all the way down, or `ms` have passed. */
export async function arrived(ms = 60_000): Promise<void> {
  const { hostsReady, readingScenes } = await import("../generators.ts");
  await hostsReady;
  const { doc } = model;
  // Each scene read names more in turn: until none is on its way
  for (let quiet = 0, waited = 0; quiet < 3 && waited < ms && model.doc === doc; quiet = readingScenes() ? 0 : quiet + 1, waited += 100) await new Promise((r) => setTimeout(r, 100));
}

/** Says what wasn't found of a scene just opened; `show`: with the window that finds it, for a person. */
export async function sayNotFound(show: boolean): Promise<void> {
  const scene = diskScene.value;
  await arrived();
  const missing = notFound.value;
  if (!scene || diskScene.value !== scene || !missing.length) return;
  const names = missing.map((m) => m.file.name.split(/[\\/]/).at(-1)!);
  const { fileNotice } = await import("../files.ts");
  fileNotice.value = `${missing.length === 1 ? "A file this scene names wasn't" : `${missing.length} files this scene names weren't`} found: ${names.slice(0, 3).join(", ")}${names.length > 3 ? "…" : ""}. File > Locate Files finds ${missing.length === 1 ? "it" : "them"}.`;
  if (show) locateOpen.value = true;
}

/** The same for an agent: each file, what names it, why, and the files by that name. */
export const notFoundReport = () =>
  notFound.value.map(({ file, by }) => ({ file: file.name, ...(file.from && { in: file.from.path }), namedBy: [...by].slice(0, 8), why: file.missing, ...(file.choices?.length && { sameName: file.choices }), ...(file.stopped && { searchStopped: file.stopped }) }));

/** The person shows where a file is, in Windows' dialog or among those of its name. How many more were found by it. */
export async function locate(missing: Missing, choice?: number): Promise<number | null> {
  const before = notFound.value.length;
  const located = choice === undefined ? await locateFile(missing.file) : await takeChoice(missing.file, choice);
  if (!located) return null;
  await lookInFolders(model.doc);
  await writeLocated();
  await arrived();
  const { fileNotice } = await import("../files.ts");
  if (!notFound.value.length && / names (wasn't|weren't) found: /.test(fileNotice.value)) fileNotice.value = "";
  return before - notFound.value.length;
}

/** The images and volumes of the open scene that were located, named by where they are: one step. */
async function writeLocated(): Promise<void> {
  const scene = diskScene.value;
  if (!scene) return;
  const located = namedIn(model.doc).flatMap((n) => {
    const file = n.kind === "scene" ? undefined : diskFileNow(n.name);
    return file?.how === "located" ? [{ ...n, path: file.path! }] : [];
  });
  if (!located.length) return;
  const names = new Map<string, string>();
  for (const { path } of located) if (!names.has(path)) names.set(path, await nameHere(path));
  if (diskScene.value !== scene) return;
  model.transact("Locate Files", () => {
    for (const { at, path } of located) model.set(at, names.get(path)!);
  });
}

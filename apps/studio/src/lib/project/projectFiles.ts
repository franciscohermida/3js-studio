// Files into and out of the tab's project, through the resolver, so it works in any backend: File > Add Files and Add
// Folder (and Add Files in Browse's dialog) copy what the person picks into the project, which is how a file from
// elsewhere reaches a project in the published studio (a page can't read a path); File > Download Project takes the
// whole project out as one zip, which a project in the browser's private storage needs to leave it.
import { shallowRef } from "vue";

import { fileNotice } from "../files.ts";
import { actions } from "../studio.ts";
import { forgetVolumeHeaders } from "../volumes/fileVolume.ts";
import { storageRoom } from "./browser.ts";
import { AUTOBACK } from "../autobackFiles.ts";
import { backendOf, listProject, writeProjectFile } from "./resolver.ts";
import { sizeText } from "./sequences.ts";
import { tabProject } from "./state.ts";
import { zipOf } from "./zip.ts";

/** What is being copied in or zipped now, for the status bar. */
export const projectWork = shallowRef<{ what: string; done: number; of: number } | null>(null);

/** The browser's file picker, for files or a folder (with its folders, by their paths in it); [] when cancelled. */
export function pickFiles(folder: boolean, accept?: string): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    if (folder) input.webkitdirectory = true;
    if (accept) input.accept = accept;
    input.style.display = "none";
    let settled = false;
    const done = (files: File[]) => {
      if (settled) return;
      settled = true;
      input.remove();
      resolve(files);
    };
    input.addEventListener("change", () => done([...(input.files ?? [])]));
    input.addEventListener("cancel", () => done([]));
    document.body.append(input);
    input.click();
  });
}

/**
 * Copies files into the tab's project under `dir` (a folder in it, `assets/` by default), each streamed from the file
 * picked; a folder's files keep their paths in it. In the browser's private storage, what doesn't fit in what the browser
 * allows is refused before anything is copied, saying what fits. Answers the paths written.
 */
export async function addFiles(files: File[], dir = "assets/"): Promise<string[]> {
  const project = tabProject.value;
  if (!project) throw new Error("This tab has no project: make one (File > New Project) or open one first.");
  if (!files.length) return [];
  const under = dir && !dir.endsWith("/") ? `${dir}/` : dir;
  const total = files.reduce((n, f) => n + f.size, 0);
  if (project.backend === "private") {
    const room = await storageRoom();
    if (room && room.quota && room.usage + total > room.quota * 0.98) {
      const free = Math.max(0, room.quota * 0.98 - room.usage);
      throw new Error(`${sizeText(total)} doesn't fit: this browser lets the studio keep ${sizeText(room.quota)}, ${sizeText(room.usage)} of it used, so about ${sizeText(free)} more fits${room.persisted ? "" : " (allowing persistent storage may raise it)"}.`);
    }
  }
  const written: string[] = [];
  let done = 0;
  projectWork.value = { what: `Adding ${files.length} file${files.length === 1 ? "" : "s"}`, done, of: total };
  try {
    for (const file of files) {
      const path = `${under}${(file.webkitRelativePath || file.name).replaceAll("\\", "/")}`;
      await writeProjectFile(path, file);
      written.push(path);
      done += file.size;
      projectWork.value = { ...projectWork.value!, done };
    }
  } finally {
    projectWork.value = null;
  }
  // A file rewritten under a name read before: its header is read again.
  forgetVolumeHeaders();
  fileNotice.value = `Added ${written.length} file${written.length === 1 ? "" : "s"} (${sizeText(total)}) to ${under || "the project"}.`;
  return written;
}

/** File > Add Files and Add Folder: picked, then copied into the project's assets/. */
export async function pickAndAdd(folder: boolean, dir = "assets/"): Promise<string[]> {
  if (!tabProject.value) {
    fileNotice.value = "Make or open a project first (File > New Project, Open Project): files are added to it.";
    return [];
  }
  const files = await pickFiles(folder);
  try {
    return await addFiles(files, dir);
  } catch (error) {
    fileNotice.value = `The files weren't added: ${error instanceof Error ? error.message : String(error)}`;
    return [];
  }
}

/** The whole project as a zip, one folder named after it (its files streamed in, never held whole by the page). */
export async function projectZip(): Promise<{ blob: Blob; name: string; files: number }> {
  const project = tabProject.value;
  if (!project) throw new Error("This tab has no project.");
  const backend = backendOf(project);
  // Without autosave's copies: a net for this computer, and up to three of each scene.
  const entries = (await listProject("", true)).filter((e) => !e.path.toLowerCase().startsWith(`${AUTOBACK}/`));
  const top = project.name.replace(/[\\/:*?"<>|]+/g, "-") || "project";
  const files = entries.filter((e) => e.kind === "file");
  const zipped = await Promise.all(entries.map(async (e) => ({ path: `${top}/${e.path}`, ...(e.kind === "file" && { blob: await backend.blob(e.path), modified: e.modified ? new Date(e.modified) : undefined }) })));
  projectWork.value = { what: `Zipping ${project.name}`, done: 0, of: files.reduce((n, f) => n + (f.size ?? 0), 0) };
  try {
    const blob = await zipOf([{ path: `${top}/` }, ...zipped], (done, of) => (projectWork.value = { what: `Zipping ${project.name}`, done, of }));
    return { blob, name: `${top}.zip`, files: files.length };
  } finally {
    projectWork.value = null;
  }
}

/** File > Download Project: the zip, saved by the browser. */
export async function downloadProject(): Promise<void> {
  if (!tabProject.value) {
    fileNotice.value = "This tab has no project to download.";
    return;
  }
  try {
    const { blob, name, files } = await projectZip();
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    document.body.append(link);
    link.click();
    link.remove();
    // The download reads the Blob after the click: let it go well after.
    setTimeout(() => URL.revokeObjectURL(url), 120_000);
    fileNotice.value = `${name}: ${files} files, ${sizeText(blob.size)}.`;
  } catch (error) {
    fileNotice.value = `The project wasn't zipped: ${error instanceof Error ? error.message : String(error)}`;
  }
}

actions.register("file.addFiles", () => void pickAndAdd(false));
actions.register("file.addFolder", () => void pickAndAdd(true));
actions.register("file.downloadProject", () => void downloadProject());

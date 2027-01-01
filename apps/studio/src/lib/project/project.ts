// The tab's project, as Max's project folder: File > New Project, Open Project and Close Project, and the page tools
// that do the same by path (script.ts). The local server (projectsPlugin.ts) makes, opens and serves it in development;
// in the published studio the browser holds it (browser.ts: a folder picked, or its private storage). The tab only
// remembers which one it is in: for a reload in sessionStorage, which a reload keeps and another tab doesn't share, and
// with the tab's autosave (keepWithAutosave), so the scene and its project come back together. A folder given to the local program
// (program/program.ts) is opened through it, by the person only: no tool names one.
import { ref, shallowRef, watch } from "vue";

import { fileNotice, keepWithAutosave } from "../files.ts";
import { askProgram, programIn, programSettled } from "../program/program.ts";
import { actions } from "../studio.ts";
import { forgetVolumeHeaders } from "../volumes/fileVolume.ts";
import { browserProjects, isBrowserRoot, makePrivateProject, NeedsPermission, openBrowserProject, pickFolderProject } from "./browser.ts";
import { type Project, projectSettled, tabProject } from "./state.ts";

export { projectReady, tabProject, type Project } from "./state.ts";

const KEY = "3js-studio:project";
/** Which dialog is open: File > New Project or Open Project. */
export const projectDialog = ref<"new" | "open" | null>(null);
/** A picked folder's project the tab was in, waiting for the browser's permission, which only a click can ask for. */
export const projectToReopen = shallowRef<{ root: string; name: string } | null>(null);
/** The local server serves projects (development); else the browser holds them. */
export const serverProjects = import.meta.env.DEV;

type Made = { project: Project; made?: string[]; kept?: string[] };
async function post(route: "make" | "open", body: object, ask: (path: string, init: RequestInit) => Promise<Response> = fetch): Promise<Made> {
  const answer = await ask(`/@project/${route}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const reply = (await answer.json().catch(() => null)) as (Partial<Made> & { error?: string }) | null;
  if (!answer.ok || !reply?.project) throw new Error(reply?.error ?? `It answered ${answer.status}.`);
  return reply as Made;
}

/** How a tab remembers its project: its root, and by whom, where that is the local program. */
const PROGRAM = "program:";
const keyOf = (project: Project) => (project.backend === "program" ? PROGRAM + project.root : project.root);
async function throughProgram(route: "make" | "open", root: string): Promise<Made> {
  const reply = await post(route, { root }, askProgram);
  return { ...reply, project: { ...reply.project, backend: "program" } };
}

function enter(project: Project | null): void {
  const was = tabProject.value?.root ?? null;
  tabProject.value = project;
  projectToReopen.value = null;
  try {
    if (project) sessionStorage.setItem(KEY, keyOf(project));
    else sessionStorage.removeItem(KEY);
  } catch {
    // No session storage: the autosave still keeps it.
  }
  // A project path now names another file: volumes read again.
  if (was !== (project?.root ?? null)) forgetVolumeHeaders();
}

const said = (project: Project) => (project.backend === "private" ? "in this browser's storage" : project.backend === "folder" ? "in the folder chosen" : `at ${project.root}`);

/**
 * Makes a project and puts this tab in it: at a folder's full path through the local server; in the published studio a
 * project in the browser's private storage, named by the path's last folder (a folder on this computer is the person's
 * to pick: newProjectInFolder).
 */
export async function makeProject(root: string, name?: string): Promise<{ project: Project; made: string[]; kept: string[] }> {
  const reply = serverProjects ? await post("make", { root, ...(name && { name }) }) : await makePrivateProject(name?.trim() || root.replaceAll("\\", "/").replace(/\/+$/, "").split("/").pop() || root);
  enter(reply.project);
  fileNotice.value = `Project ${reply.project.name} made ${said(reply.project)}.`;
  return { project: reply.project, made: reply.made ?? [], kept: reply.kept ?? [] };
}

/**
 * Puts this tab in a project: through the local server, the folder at a full path (the one holding its project.json); in
 * the published studio one the browser holds, by its root or name. `ask` (a click) lets the browser ask for permission
 * to a picked folder again.
 */
export async function openProject(root: string, ask = false): Promise<Project> {
  const project = serverProjects && !isBrowserRoot(root) ? (await post("open", { root })).project : await openBrowserProject(root, ask);
  enter(project);
  fileNotice.value = project.backend ? `Project ${project.name} open ${said(project)}.` : `Project ${project.name} open: ${project.root}.`;
  return project;
}

/** A folder the person gave the local program: opened, or made a project first (`make`). */
export async function openInProgram(root: string, make: boolean): Promise<Project> {
  const { project } = await throughProgram(make ? "make" : "open", root);
  enter(project);
  fileNotice.value = `Project ${project.name} ${make ? "made" : "open"} through the local program: ${project.root}.`;
  return project;
}

/** The folders the person gave the local program, for New and Open Project to offer; none where it isn't there. */
export async function programFolders(): Promise<{ root: string; name: string; there: boolean }[]> {
  if (!programIn.value) return [];
  const answer = await askProgram("/@project/roots").catch(() => null);
  return answer?.ok ? ((await answer.json()) as { roots: { root: string; name: string; there: boolean }[] }).roots : [];
}

/** Chrome and Edge: the person picks a folder, and the project is made there (`make`) or opened from it. Null when cancelled. */
export async function projectInFolder(make: boolean, name?: string): Promise<Project | null> {
  const reply = await pickFolderProject(make, name);
  if (!reply) return null;
  enter(reply.project);
  fileNotice.value = make ? `Project ${reply.project.name} made in the folder chosen${reply.kept.length ? ` (kept as they were: ${reply.kept.join(", ")})` : ""}.` : `Project ${reply.project.name} open.`;
  return reply.project;
}

/** The waiting project opened, the browser asking for permission (from a click). */
export async function reopenProject(): Promise<void> {
  const waiting = projectToReopen.value;
  if (!waiting) return;
  try {
    if (waiting.root.startsWith(PROGRAM)) await openInProgram(waiting.root.slice(PROGRAM.length), false);
    else await openProject(waiting.root, true);
  } catch (error) {
    fileNotice.value = `${waiting.name} couldn't be opened again: ${error instanceof Error ? error.message : String(error)}`;
  }
}

/** This tab leaves its project; the scene stays as it is, its project paths unread until a project is open again. */
export function closeProject(): void {
  const was = tabProject.value;
  enter(null);
  if (was) fileNotice.value = `Project ${was.name} closed.`;
}

/** The projects this machine (the local server) or this browser has made or opened, newest first, for Open Project to offer. */
export async function knownProjects(): Promise<{ root: string; name: string; there: boolean; backend?: "folder" | "private" }[]> {
  if (!serverProjects) return browserProjects().catch(() => []);
  const answer = await fetch("/@project/roots").catch(() => null);
  return answer?.ok ? ((await answer.json()) as { roots: { root: string; name: string; there: boolean }[] }).roots : [];
}

/** Opens the project a reload or the autosave names; a picked folder waiting for permission is offered to reopen. */
async function reenter(root: string): Promise<void> {
  if (root.startsWith(PROGRAM)) {
    const at = root.slice(PROGRAM.length);
    await programSettled();
    if (programIn.value) return enter((await throughProgram("open", at)).project);
    projectToReopen.value = { root, name: at.split("/").pop() || at };
    fileNotice.value = `This tab's project, ${at}, is opened through the local program, which isn't there: it opens once the program is.`;
    return;
  }
  try {
    if (serverProjects && !isBrowserRoot(root)) enter((await post("open", { root })).project);
    else enter(await openBrowserProject(root));
  } catch (error) {
    if (error instanceof NeedsPermission) {
      projectToReopen.value = { root: error.root, name: error.projectName };
      fileNotice.value = error.message;
      return;
    }
    throw error;
  }
}

// The local program is there again: the project that waited for it.
watch(programIn, (is) => is && projectToReopen.value?.root.startsWith(PROGRAM) && void reopenProject());

const here = () => (tabProject.value ? keyOf(tabProject.value) : null);
keepWithAutosave("project", {
  get: () => here() ?? projectToReopen.value?.root ?? null,
  // The project the scene was autosaved in, unless this tab is in it already (its sessionStorage brought it back).
  restore: (root) => {
    if (typeof root === "string" && root !== here() && root !== projectToReopen.value?.root)
      void reenter(root).catch((error: unknown) => (fileNotice.value = `The scene's project couldn't be opened again: ${error instanceof Error ? error.message : String(error)}`));
  },
});

// After a reload: the project this tab was in.
void (async () => {
  let root: string | null = null;
  try {
    root = sessionStorage.getItem(KEY);
  } catch {
    // No session storage.
  }
  try {
    if (root && (serverProjects || isBrowserRoot(root) || root.startsWith(PROGRAM))) await reenter(root);
  } catch (error) {
    enter(null);
    fileNotice.value = `This tab's project, ${root}, couldn't be opened again: ${error instanceof Error ? error.message : String(error)}`;
  } finally {
    projectSettled();
  }
})();

actions.register("file.newProject", () => (projectDialog.value = "new"));
actions.register("file.openProject", () => (projectDialog.value = "open"));
actions.register("file.closeProject", () => closeProject());

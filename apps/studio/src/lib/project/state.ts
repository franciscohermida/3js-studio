// The tab's project: which one this tab works in, if any. A project belongs to a tab, not to the server: each request
// names it by its root, so two tabs work in two projects at once. Kept apart from project.ts so the resolver and what
// reads files can know it without importing the menus and dialogs.
import { shallowRef } from "vue";

export interface Project {
  /**
   * The project's folder, its full path with forward slashes; for one the browser holds (browser.ts) its key there:
   * `folder:<id>` for a folder the person picked, `private:<name>` for one in the browser's private storage.
   */
  root: string;
  name: string;
  format: string;
  version: number;
  /** Each set place's folder in the project: scenes, assets, renders, exports. */
  places: Record<string, string>;
  /** The same places as full paths (under the root's key, for a project the browser holds). */
  folders: Record<string, string>;
  /** Who holds it: the browser (a folder picked, or its private storage) or the local program (program/program.ts); absent for the local server. */
  backend?: "folder" | "private" | "program";
}

export const tabProject = shallowRef<Project | null>(null);

let markReady: () => void = () => {};
/** Settled once the tab knows its project after a load (the one it was in, read back, or none). */
export const projectReady = new Promise<void>((resolve) => (markReady = resolve));
export const projectSettled = () => markReady();

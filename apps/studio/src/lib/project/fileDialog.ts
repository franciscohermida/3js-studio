// The studio's file dialog (FileDialog.vue draws it), for every file field and for a project's folder. A file field's
// opens on the tab's project, in the folder of the field's file or the field's own place (a volume's assets/), and
// answers the chosen file as a scene names it: a path in the project, `####` for a sequence's frame, or a full path
// outside it. New and Open Project's open on this computer's folders and answer a folder's full path. An agent sets a
// field or opens a project by path instead (the page tools set_file, project_new, project_open), with no dialog.
import { shallowRef } from "vue";

import { insideProject, referenceOf } from "./references.ts";
import type { FileKind } from "./sequences.ts";
import { tabProject } from "./state.ts";

export interface BrowseOptions {
  /** The dialog's title: what is being chosen. */
  title: string;
  /** The kind the field takes, the dialog's Files of Type. */
  kind: FileKind | null;
  /** The field's file now, whose folder the dialog opens in. */
  current?: string;
}

export interface BrowseRequest extends BrowseOptions {
  /** A file in the project, or a folder anywhere on this computer (a project's). */
  mode: "file" | "folder";
  /** The folder it opens in: a path in the project ("" for its root); for a folder, a full path ("" for where to start). */
  start: string;
  /** Choosing a folder for a new project: a name typed may be a folder that isn't there yet. */
  makes?: boolean;
  done: (path: string | null) => void;
}

/** The dialog open now, if one is. */
export const browsing = shallowRef<BrowseRequest | null>(null);

/** Where a kind of file goes in a project, which its dialog opens on when the field has none yet. */
const PLACE_OF: Record<FileKind, string> = { volumes: "assets/volumes/", images: "assets/", scenes: "scenes/" };

/** Opens the file dialog; answers the file chosen as a scene names it, or null when it is cancelled. */
export function browseFile(options: BrowseOptions): Promise<string | null> {
  const project = tabProject.value;
  const ref = options.current ? referenceOf(options.current) : null;
  const inProject = ref?.kind === "project" ? ref.path : ref?.kind === "outside" && project ? insideProject(ref.path, project.root) : null;
  const start = inProject ? inProject.slice(0, inProject.lastIndexOf("/") + 1) : options.kind ? PLACE_OF[options.kind] : "";
  return open({ ...options, mode: "file", start });
}

/**
 * Opens the dialog on this computer's folders, to choose a project's: opens in `current`'s folder (a full path) or at where
 * to start; folders holding a project.json are marked. `makes` (New Project) lets a name typed be a folder to make.
 * Answers the folder's full path, or null when it is cancelled.
 */
export function browseFolder(options: { title: string; current?: string; makes?: boolean }): Promise<string | null> {
  return open({ title: options.title, kind: null, current: options.current, mode: "folder", start: options.current?.trim() ?? "", makes: options.makes });
}

function open(fields: Omit<BrowseRequest, "done">): Promise<string | null> {
  browsing.value?.done(null);
  return new Promise((resolve) => {
    const request: BrowseRequest = {
      ...fields,
      done: (path) => {
        if (browsing.value === request) browsing.value = null;
        resolve(path);
      },
    };
    browsing.value = request;
  });
}

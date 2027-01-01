<script setup lang="ts">
// The studio's file dialog (lib/project/fileDialog.ts), as Max's Open and Browse dialogs lay theirs out: places down the
// left, the folder's contents, a name and the kind below.
// - A file field's: the project's places and folders, files with size and date, File Name and Files of Type. Numbered
//   files show as one sequence (steam.####.vdb, its frames) unless Sequence is off, as Max's image dialogs do. A full path
//   typed in File Name chooses a file outside the project, marked as such. Where the browser holds the project (the
//   published studio), a page can't read a path: Add Files and Add Folder copy what the person picks into the folder shown.
// - A project's folder (New and Open Project's Browse): this computer's folders by name, from home and the drives, those
//   holding a project.json marked; no files. A name typed is a folder in the one shown, or a full path.
import { ArrowUp, File as FileIcon, Film, Folder, FolderOpen, FolderRoot, HardDrive, House } from "@lucide/vue";
import { computed, nextTick, ref, watch } from "vue";

import { browsing } from "../lib/project/fileDialog.ts";
import { knownProjects } from "../lib/project/project.ts";
import { insideProject, isFullPath } from "../lib/project/references.ts";
import { whereProjectIs } from "../lib/project/browser.ts";
import { addFiles, pickFiles } from "../lib/project/projectFiles.ts";
import { type FolderEntry, inBrowser, listFolders, listProject } from "../lib/project/resolver.ts";
import { type DialogItem, dialogItems, FILE_KINDS, type FileKind, framesText, sizeText } from "../lib/project/sequences.ts";
import { tabProject } from "../lib/project/state.ts";
import { Button } from "./ui/button/index.ts";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog/index.ts";

const dir = ref("");
const items = ref<DialogItem[]>([]);
const problem = ref("");
const loading = ref(false);
const selected = ref<string | null>(null);
const name = ref("");
const kind = ref<FileKind | "all">("all");
const sequences = ref(true);
const nameField = ref<HTMLInputElement | null>(null);

const project = computed(() => tabProject.value);
const folderMode = computed(() => browsing.value?.mode === "folder");

// ── A file in the project.
const places = computed(() => Object.entries(project.value?.places ?? {}).map(([key, folder]) => ({ key, label: key[0]!.toUpperCase() + key.slice(1), path: `${folder.replace(/\/+$/, "")}/` })));
const crumbs = computed(() => {
  const steps = dir.value.split("/").filter(Boolean);
  return [{ label: project.value?.name ?? "Project", path: "" }, ...steps.map((s, k) => ({ label: s, path: `${steps.slice(0, k + 1).join("/")}/` }))];
});

async function go(to: string) {
  if (!project.value) return;
  dir.value = to;
  loading.value = true;
  problem.value = "";
  try {
    const entries = await listProject(to);
    if (dir.value !== to) return;
    items.value = dialogItems(entries, kind.value === "all" ? null : kind.value, sequences.value);
  } catch (error) {
    items.value = [];
    problem.value = error instanceof Error ? error.message : String(error);
    // A field's folder that isn't there yet (assets/volumes/ in a new project): its nearest place instead.
    if (to && /isn't a folder/.test(problem.value)) {
      const up = to.replace(/[^/]+\/$/, "");
      if (up !== to) return go(up);
    }
  } finally {
    if (dir.value === to) loading.value = false;
  }
}

// ── A folder on this computer.
/** The folder shown, a full path; null for where to start (home and the drives). */
const at = ref<string | null>(null);
const atParent = ref<string | null>(null);
const atProject = ref(false);
const folders = ref<FolderEntry[]>([]);
const startPlaces = ref<FolderEntry[]>([]);
const projectsHere = ref<{ root: string; name: string }[]>([]);
const atCrumbs = computed(() => {
  const path = at.value;
  if (!path) return [];
  // The steps of a full path: its drive (or `/`), then each folder.
  const drive = /^[A-Za-z]:/.exec(path)?.[0];
  const rest = (drive ? path.slice(2) : path).split("/").filter(Boolean);
  const first = drive ? { label: drive, path: `${drive}/` } : { label: "/", path: "/" };
  return [first, ...rest.map((s, k) => ({ label: s, path: `${first.path}${rest.slice(0, k + 1).join("/")}` }))];
});
const joinPath = (base: string, leaf: string) => `${base.replace(/\/+$/, "")}/${leaf}`;

async function goFolder(to: string | null, typedLeaf = "") {
  loading.value = true;
  problem.value = "";
  selected.value = null;
  try {
    const answer = await listFolders(to ?? undefined);
    at.value = answer.path;
    atParent.value = answer.parent;
    atProject.value = answer.project;
    folders.value = answer.folders;
    if (!answer.path) startPlaces.value = answer.folders;
  } catch (error) {
    // A folder not there yet (New Project's, typed): its nearest folder that is, the rest kept as the name to make.
    const message = error instanceof Error ? error.message : String(error);
    const up = to?.replace(/\/+$/, "").replace(/\/[^/]+$/, "");
    if (to && /no folder/.test(message) && up && up !== to) {
      const leaf = to.replace(/\/+$/, "").slice(up.length + 1);
      return goFolder(up.includes("/") ? up : `${up}/`, typedLeaf ? `${leaf}/${typedLeaf}` : leaf);
    }
    problem.value = message;
    folders.value = [];
  } finally {
    loading.value = false;
  }
  if (typedLeaf && browsing.value?.makes) name.value = typedLeaf;
}

/** The folder Folder names: a full path, a folder in the one shown, or with nothing typed the one shown or picked. */
const chosenFolder = computed(() => {
  const typed = name.value.trim().replaceAll("\\", "/").replace(/\/+$/, "");
  const path = typed ? (isFullPath(typed) ? typed : at.value ? joinPath(at.value, typed) : null) : (selected.value ?? at.value);
  if (!path) return null;
  const listed = folders.value.find((f) => f.path.toLowerCase() === path.toLowerCase());
  const project = listed ? listed.project : path === at.value ? atProject.value : null;
  return { path, listed: !!listed || path === at.value, project };
});
const folderNote = computed(() => {
  const c = chosenFolder.value;
  if (!c) return null;
  if (browsing.value?.makes) {
    if (c.project) return { text: `${c.path} is a project already: open it with Open Project.`, tone: "danger" };
    return { text: c.listed ? `The project goes in ${c.path}: nothing there is written over.` : `${c.path} is made for the project.`, tone: "muted" };
  }
  if (c.project) return { text: `A project: ${c.path}`, tone: "muted" };
  // Only browsing past a folder with no project.json: a hint; picked or typed: why it can't be opened.
  if (c.project === false) return selected.value || name.value.trim() ? { text: `${c.path} holds no project.json: choose a folder marked Project.`, tone: "danger" } : { text: "Choose a folder marked Project, or go into a folder.", tone: "faint" };
  return { text: c.path, tone: "faint" };
});

// ── Both.
/** The dialog itself has the focus until its folder is read and the name field takes it: left behind, Escape closed the window that asked. */
function takeFocus(event: Event) {
  event.preventDefault();
  (event.target as HTMLElement).focus();
}
watch(browsing, async (request) => {
  if (!request) return;
  kind.value = request.kind ?? "all";
  sequences.value = true;
  selected.value = null;
  items.value = [];
  folders.value = [];
  problem.value = "";
  if (request.mode === "folder") {
    name.value = "";
    if (!startPlaces.value.length) void listFolders().then((a) => (startPlaces.value = a.folders)).catch(() => {});
    projectsHere.value = request.makes ? [] : (await knownProjects()).filter((p) => p.there);
    await goFolder(request.start || null);
  } else {
    name.value = request.current ?? "";
    if (project.value) await go(request.start);
  }
  await nextTick();
  nameField.value?.select();
});
watch([kind, sequences], () => {
  if (browsing.value && !folderMode.value && project.value) void go(dir.value);
});

/** What File Name names, as the scene will: a path in the project, or a full path (one inside the project made its path there). */
const chosen = computed(() => {
  const typed = name.value.trim().replaceAll("\\", "/");
  if (!typed) return null;
  if (isFullPath(typed)) {
    const inside = project.value && insideProject(typed, project.value.root);
    return inside ? { path: inside, outside: false } : { path: typed, outside: true };
  }
  // A bare name is in the folder shown; one with a folder in it is from the project's root.
  return { path: typed.includes("/") ? typed.replace(/^(\.\/)+/, "") : `${dir.value}${typed}`, outside: false };
});

function pick(item: DialogItem) {
  selected.value = item.path;
  if (item.kind !== "folder") name.value = item.path;
}
function open(item: DialogItem) {
  if (item.kind === "folder") {
    selected.value = null;
    return void go(item.path);
  }
  name.value = item.path;
  choose();
}
function pickFolder(f: FolderEntry) {
  selected.value = f.path;
  name.value = "";
}
function openFolder(f: FolderEntry) {
  // Open Project takes a project's folder at a double click; anything else is gone into, as Max's dialog does.
  if (f.project && !browsing.value?.makes) return browsing.value?.done(f.path);
  name.value = "";
  void goFolder(f.path);
}
async function chooseFolder(request: NonNullable<typeof browsing.value>) {
  const c = chosenFolder.value;
  if (!c) return;
  // A folder typed: gone into when it is there (a project's opened at once by Open); New makes one that isn't.
  if (name.value.trim()) {
    const there = await listFolders(c.path).catch((error: unknown) => (error instanceof Error ? error.message : String(error)));
    if (browsing.value !== request) return;
    if (typeof there !== "string") {
      if (there.project && !request.makes) return request.done(there.path ?? c.path);
      name.value = "";
      return void goFolder(there.path);
    }
    if (!request.makes || !/no folder/.test(there)) return void (problem.value = there);
    return request.done(c.path);
  }
  if (request.makes ? c.project : c.project === false) return;
  request.done(c.path);
}
function choose() {
  if (!browsing.value) return;
  if (folderMode.value) return void chooseFolder(browsing.value);
  const c = chosen.value;
  if (!c) return;
  // A folder typed: go into it, as Max's dialog does.
  const folder = !c.outside && items.value.find((i) => i.kind === "folder" && (i.path === c.path || i.path === `${c.path}/`));
  if (folder) {
    name.value = "";
    return void go(folder.path);
  }
  browsing.value.done(c.path);
}
function cancel() {
  browsing.value?.done(null);
}

/** The published studio: files or a folder the person picks, copied into the folder shown, then listed. */
const adding = ref(false);
async function addHere(folder: boolean) {
  const files = await pickFiles(folder);
  if (!files.length) return;
  adding.value = true;
  problem.value = "";
  try {
    const written = await addFiles(files, dir.value);
    await go(dir.value);
    // One file added: chosen; a folder's: its folder shown.
    if (written.length === 1) name.value = written[0]!;
    else if (folder && written[0]) await go(written[0].slice(0, written[0].lastIndexOf("/") + 1));
  } catch (error) {
    problem.value = error instanceof Error ? error.message : String(error);
  } finally {
    adding.value = false;
  }
}

const modifiedText = (iso: string) => (iso ? new Date(iso).toLocaleString(undefined, { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "");
const up = computed(() => (dir.value ? dir.value.replace(/[^/]+\/$/, "") : null));
const description = computed(() => {
  if (folderMode.value) return browsing.value?.makes ? "A folder on this computer for the project: choose one, or type a new folder's name to make it in the folder shown." : "A project's folder on this computer: folders marked Project hold a project.json.";
  if (project.value && inBrowser(project.value)) return `In the project ${project.value.name}, in ${whereProjectIs(project.value)}: Add Files copies a file from elsewhere into the folder shown.`;
  return project.value ? `In the project ${project.value.name}: ${project.value.root}` : "This tab has no project (File > New Project or Open Project): type a file's full path below.";
});
const okLabel = computed(() => (folderMode.value ? (browsing.value?.makes ? "Choose" : "Open") : "Open"));
const okDisabled = computed(() => {
  if (!folderMode.value) return !chosen.value || (!project.value && !chosen.value.outside);
  const c = chosenFolder.value;
  return !c || (browsing.value?.makes ? !!c.project : c.project === false && !name.value.trim());
});
</script>

<template>
  <Dialog :open="!!browsing" @update:open="(o) => !o && cancel()">
    <DialogContent class="grid max-h-[calc(100vh-4rem)] w-[min(820px,calc(100vw-2rem))] max-w-none grid-rows-[auto_auto_minmax(0,1fr)_auto] gap-2 border-rule bg-panel p-3 text-[12px] sm:max-w-none" :show-close-button="false" @open-auto-focus="takeFocus">
      <DialogHeader class="gap-0.5">
        <DialogTitle class="text-[13px]">{{ browsing?.title ?? "Choose a File" }}</DialogTitle>
        <DialogDescription class="text-[12px] text-muted">{{ description }}</DialogDescription>
      </DialogHeader>

      <!-- Look In: the folder shown, as steps back to its root. -->
      <div v-if="folderMode || project" class="flex min-w-0 items-center gap-1">
        <span class="mr-1 shrink-0 text-muted">Look in</span>
        <nav class="flex min-h-7 min-w-0 flex-1 items-center gap-0.5 overflow-hidden rounded-[3px] border border-rule bg-sunken px-1.5 py-1" aria-label="Folder">
          <template v-if="folderMode">
            <button type="button" class="shrink-0 rounded-[2px] px-1 text-muted hover:bg-hover" @click="goFolder(null)">This computer</button>
            <template v-for="(c, k) in atCrumbs" :key="c.path">
              <span class="text-faint">/</span>
              <button
                type="button"
                class="truncate rounded-[2px] px-1 hover:bg-hover"
                :class="[k === atCrumbs.length - 1 ? 'text-ink' : 'text-muted', (k === 0 || k === atCrumbs.length - 1) && 'shrink-0', 'min-w-8']"
                :title="c.path"
                @click="goFolder(c.path)"
              >
                {{ c.label }}
              </button>
            </template>
          </template>
          <template v-for="(c, k) in crumbs" v-else :key="c.path">
            <span v-if="k" class="text-faint">/</span>
            <button type="button" class="truncate rounded-[2px] px-1 hover:bg-hover" :class="k === crumbs.length - 1 ? 'text-ink' : 'text-muted'" @click="go(c.path)">{{ c.label }}</button>
          </template>
        </nav>
        <button
          v-if="folderMode"
          type="button"
          class="grid size-7 shrink-0 place-items-center rounded-[3px] border border-rule bg-raised hover:bg-hover disabled:opacity-40"
          title="Up one folder"
          aria-label="Up one folder"
          :disabled="at === null"
          @click="goFolder(atParent)"
        >
          <ArrowUp class="size-3.5" aria-hidden="true" />
        </button>
        <button v-else type="button" class="grid size-7 shrink-0 place-items-center rounded-[3px] border border-rule bg-raised hover:bg-hover disabled:opacity-40" title="Up one folder" aria-label="Up one folder" :disabled="up === null" @click="up !== null && go(up)">
          <ArrowUp class="size-3.5" aria-hidden="true" />
        </button>
      </div>

      <!-- A project's folder: home and the drives, and for Open the projects this computer knows. -->
      <div v-if="folderMode" class="grid min-h-0 grid-cols-[11rem_minmax(0,1fr)] gap-2">
        <nav class="grid min-h-0 content-start gap-px overflow-y-auto rounded-[3px] border border-rule bg-sunken p-1" aria-label="Places">
          <button
            v-for="p in startPlaces"
            :key="p.path"
            type="button"
            class="flex h-7 items-center gap-2 rounded-[2px] px-2 text-left hover:bg-hover"
            :class="at === p.path && 'bg-raised'"
            :title="p.path"
            @click="goFolder(p.path)"
          >
            <House v-if="p.name === 'Home'" class="size-3.5 shrink-0 text-muted" aria-hidden="true" />
            <HardDrive v-else class="size-3.5 shrink-0 text-muted" aria-hidden="true" />
            <span class="truncate">{{ p.name }}</span>
          </button>
          <template v-if="projectsHere.length">
            <p class="mt-2 px-2 pb-1 text-faint">Projects</p>
            <button v-for="p in projectsHere" :key="p.root" type="button" class="flex h-7 items-center gap-2 rounded-[2px] px-2 text-left hover:bg-hover" :title="p.root" @click="browsing?.done(p.root)">
              <FolderRoot class="size-3.5 shrink-0 text-sodium/80" aria-hidden="true" />
              <span class="truncate">{{ p.name }}</span>
            </button>
          </template>
        </nav>

        <div class="flex min-h-[18rem] min-w-0 flex-col overflow-hidden rounded-[3px] border border-rule bg-sunken">
          <div class="grid shrink-0 grid-cols-[minmax(0,1fr)_6rem] gap-2 border-b border-rule px-2 py-1 text-faint"><span>Name</span><span>Kind</span></div>
          <ul class="min-h-0 flex-1 overflow-y-auto py-0.5" role="listbox" :aria-label="`In ${at ?? 'this computer'}`">
            <li
              v-for="f in folders"
              :key="f.path"
              role="option"
              :aria-selected="selected === f.path"
              class="grid cursor-default grid-cols-[minmax(0,1fr)_6rem] items-center gap-2 px-2 py-1 select-none"
              :class="selected === f.path ? 'bg-sodium/20' : 'hover:bg-hover'"
              :title="f.path"
              @click="pickFolder(f)"
              @dblclick="openFolder(f)"
            >
              <span class="flex min-w-0 items-center gap-2">
                <FolderRoot v-if="f.project" class="size-3.5 shrink-0 text-sodium" aria-hidden="true" />
                <HardDrive v-else-if="at === null && f.name !== 'Home'" class="size-3.5 shrink-0 text-muted" aria-hidden="true" />
                <Folder v-else class="size-3.5 shrink-0 text-sodium/60" aria-hidden="true" />
                <span class="truncate">{{ f.name }}</span>
              </span>
              <span class="truncate" :class="f.project ? 'text-sodium' : 'text-faint'">{{ f.project ? "Project" : at === null ? (f.name === "Home" ? "Home" : "Drive") : "Folder" }}</span>
            </li>
            <li v-if="!folders.length && !loading" class="px-2 py-3 text-faint">{{ problem || "No folders here." }}</li>
          </ul>
        </div>
      </div>

      <!-- A file: the project's places and the folder's contents. -->
      <div v-else-if="project" class="grid min-h-0 grid-cols-[9rem_minmax(0,1fr)] gap-2">
        <nav class="grid content-start gap-px rounded-[3px] border border-rule bg-sunken p-1" aria-label="Places">
          <button type="button" class="flex h-7 items-center gap-2 rounded-[2px] px-2 text-left hover:bg-hover" :class="dir === '' && 'bg-raised'" @click="go('')">
            <House class="size-3.5 shrink-0 text-muted" aria-hidden="true" /><span class="truncate">{{ project.name }}</span>
          </button>
          <button v-for="p in places" :key="p.key" type="button" class="flex h-7 items-center gap-2 rounded-[2px] px-2 text-left hover:bg-hover" :class="dir.startsWith(p.path) && 'bg-raised'" :title="p.path" @click="go(p.path)">
            <FolderOpen class="size-3.5 shrink-0 text-muted" aria-hidden="true" /><span class="truncate">{{ p.label }}</span>
          </button>
        </nav>

        <div class="flex min-h-[18rem] min-w-0 flex-col overflow-hidden rounded-[3px] border border-rule bg-sunken">
          <div class="grid shrink-0 grid-cols-[minmax(0,1fr)_9rem_5rem_9rem] gap-2 border-b border-rule px-2 py-1 text-faint">
            <span>Name</span><span>Frames</span><span class="text-right">Size</span><span>Modified</span>
          </div>
          <ul class="min-h-0 flex-1 overflow-y-auto py-0.5" role="listbox" :aria-label="`In ${crumbs.at(-1)?.label}`">
            <li
              v-for="item in items"
              :key="item.path"
              role="option"
              :aria-selected="selected === item.path"
              class="grid cursor-default grid-cols-[minmax(0,1fr)_9rem_5rem_9rem] items-center gap-2 px-2 py-1 select-none"
              :class="selected === item.path ? 'bg-sodium/20' : 'hover:bg-hover'"
              :title="item.path"
              @click="pick(item)"
              @dblclick="open(item)"
            >
              <span class="flex min-w-0 items-center gap-2">
                <Folder v-if="item.kind === 'folder'" class="size-3.5 shrink-0 text-sodium/80" aria-hidden="true" />
                <Film v-else-if="item.kind === 'sequence'" class="size-3.5 shrink-0 text-muted" aria-hidden="true" />
                <FileIcon v-else class="size-3.5 shrink-0 text-muted" aria-hidden="true" />
                <span class="truncate">{{ item.name }}</span>
              </span>
              <span class="truncate text-muted">{{ item.kind === "sequence" ? framesText(item) : "" }}</span>
              <span class="text-right text-muted tabular-nums">{{ item.kind === "folder" ? "" : sizeText(item.size) }}</span>
              <span class="truncate text-muted">{{ item.kind === "folder" ? "" : modifiedText(item.modified) }}</span>
            </li>
            <li v-if="!items.length && !loading" class="px-2 py-3 text-faint">
              {{ problem || (kind === "all" ? "This folder is empty." : `No ${FILE_KINDS[kind].many} here.`) }}
            </li>
          </ul>
        </div>
      </div>

      <form class="grid gap-1.5" @submit.prevent="choose">
        <label class="grid grid-cols-[6.5rem_minmax(0,1fr)] items-center gap-2">
          <span class="text-muted">{{ folderMode ? (browsing?.makes ? "New folder" : "Folder") : "File name" }}</span>
          <input
            ref="nameField"
            v-model="name"
            class="h-7 min-w-0 rounded-[3px] border border-rule bg-sunken px-2 text-ink outline-none focus:border-sodium/70"
            spellcheck="false"
            :placeholder="folderMode ? (browsing?.makes ? 'A name, to make it in the folder shown (or a full path)' : 'A folder here, or a full path') : project ? 'A file here, a path in the project, or a full path' : 'A file\'s full path'"
          />
        </label>
        <p v-if="folderMode && problem && folders.length" class="ml-[7rem] break-all text-danger">{{ problem }}</p>
        <p v-if="folderMode && folderNote" class="ml-[7rem] break-all" :class="{ faint: 'text-faint', muted: 'text-muted', danger: 'text-danger' }[folderNote.tone]">{{ folderNote.text }}</p>
        <p v-else-if="!folderMode && chosen" class="ml-[7rem] break-all" :class="chosen.outside ? 'text-sodium' : 'text-faint'">
          {{
            chosen.outside
              ? project && inBrowser(project)
                ? `Outside the project: ${chosen.path}. A page can't read a full path: Add Files copies the file into the project.`
                : `Outside the project: ${chosen.path}. A full path doesn't move with the project.`
              : project
                ? `In the project: ${chosen.path}`
                : `${chosen.path} is a path in a project, and this tab has none: type a full path.`
          }}
        </p>
        <div v-if="!folderMode && project && inBrowser(project)" class="ml-[7rem] flex items-center gap-2">
          <Button type="button" variant="outline" size="sm" :disabled="adding" @click="addHere(false)">Add Files…</Button>
          <Button type="button" variant="outline" size="sm" :disabled="adding" @click="addHere(true)">Add Folder…</Button>
          <span class="truncate text-faint">{{ adding ? "Copying into the project…" : `Copies what you pick into ${dir || "the project's root"}` }}</span>
        </div>
        <div class="grid items-center gap-2" :class="folderMode ? 'grid-cols-[minmax(0,1fr)_auto_auto]' : 'grid-cols-[6.5rem_minmax(0,1fr)_auto_auto_auto]'">
          <template v-if="!folderMode">
            <span class="text-muted">Files of type</span>
            <select v-model="kind" class="h-7 min-w-0 rounded-[3px] border border-rule bg-sunken px-1.5 hover:bg-hover" aria-label="Files of type">
              <option v-if="browsing?.kind" :value="browsing.kind">{{ FILE_KINDS[browsing.kind].label }}</option>
              <option value="all">All files (*.*)</option>
            </select>
            <label class="flex items-center gap-1.5 px-1" title="Numbered files shown as one sequence, #### for the frame; off, each frame's file on its own">
              <input v-model="sequences" type="checkbox" class="size-3.5 accent-sodium" />
              <span>Sequence</span>
            </label>
          </template>
          <span v-else />
          <Button type="button" variant="outline" size="sm" @click="cancel">Cancel</Button>
          <Button type="submit" size="sm" :disabled="okDisabled">{{ okLabel }}</Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>
</template>

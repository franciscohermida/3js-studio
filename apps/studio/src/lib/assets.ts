// A host app's assets (docs/hosts.md, "Assets"): props and the like kept as 3js Studio scene documents in the app's
// repository, a folder each and a file per version (`crate/v2.scene.json`), which the app cooks with packages/cook.
// Opened in place of the scene and saved back whole; "Save as New Version" writes the next version beside it and leaves
// the one opened as it was. Which version the app draws is the app's to say.
import type { SceneDocument } from "@3js-studio/scene";
import { shallowRef } from "vue";

import { keepWithAutosave } from "./files.ts";
import { placedScenes } from "./generatorTypes.ts";

import { editor, fileName } from "./studio.ts";

/** The asset open now: its host and its file inside the host's assets folder. */
export const openAsset = shallowRef<{ host: string; file: string } | null>(null);

const url = (host: string, file = "") => `/@hosts/${encodeURIComponent(host)}/assets${file ? `/${file.split("/").map(encodeURIComponent).join("/")}` : ""}`;

export async function listAssets(host: string): Promise<string[]> {
  const got = await fetch(url(host));
  return got.ok ? ((await got.json()) as string[]) : [];
}

// The scene open is a host's file: one that places it (or itself) is refused, not drawn a level deep.
placedScenes.self = () => openAsset.value?.file ?? null;
placedScenes.host = () => openAsset.value?.host ?? null;

/** While an asset opens, its own load doesn't close it. */
let opening = false;

export async function openAssetFile(host: string, file: string): Promise<void> {
  const got = await fetch(url(host, file));
  if (!got.ok) throw new Error(`${file}: ${await got.text()}`);
  const doc = (await got.json()) as SceneDocument;
  const { carryNotes, openDocument, framed } = await import("./files.ts");
  // Reopening the asset this tab holds (a builder rebuilding): notes made since its last save come along.
  const same = openAsset.value?.host === host && openAsset.value.file === file;
  const before = same ? structuredClone(editor.model.doc) : null;
  opening = true;
  try {
    await openDocument(file.split("/").at(-1)!.replace(/\.scene\.json$/, ""), doc);
  } finally {
    opening = false;
  }
  if (before) carryNotes(before);
  openAsset.value = { host, file };
  void import("./generators.ts").then((g) => g.showAssetReference(host, file));
  editor.selection.clear();
  // Framed once a builder's parts are drawn (openDocument's framing): returns framed, as agents look right after.
  await framed();
}

async function put(host: string, file: string, onlyNew: boolean): Promise<{ path: string; at: string }> {
  const res = await fetch(url(host, file), { method: "PUT", headers: { "content-type": "application/json", ...(onlyNew ? { "if-none-match": "*" } : {}) }, body: JSON.stringify(editor.model.doc) });
  if (!res.ok) throw new Error(`${file} wasn't saved: ${await res.text()}`);
  return (await res.json()) as { path: string; at: string };
}

/** Writes the scene back into the asset's file. */
export async function saveAsset(): Promise<string> {
  const open = openAsset.value;
  if (!open) throw new Error("No asset is open.");
  const written = await put(open.host, open.file, false);
  return `Saved ${written.path} at ${written.at}.`;
}

/**
 * Writes the scene as a host's asset file, which then is the one open (an agent building a place from
 * nothing). An existing file is refused unless `replace`.
 */
export async function saveAssetAs(host: string, file: string, replace = false): Promise<string> {
  const written = await put(host, file, !replace);
  openScript.value = null;
  openAsset.value = { host, file };
  fileName.value = file.split("/").at(-1)!.replace(/\.scene\.json$/, "");
  // Now the open asset: its host's reference, materials and preparation apply to it as on an open.
  void import("./generators.ts").then(({ showAssetReference }) => showAssetReference(host, file));
  return `Saved ${written.path} at ${written.at}.`;
}

/**
 * The file of the version after the newest beside this one, scripts counted: `crate/v2.scene.json` → `crate/v3.scene.json`,
 * and after `crate/v5.script.ts`, `crate/v6.scene.json`.
 */
export function nextVersion(file: string, siblings: string[]): string {
  const folder = file.includes("/") ? file.slice(0, file.lastIndexOf("/") + 1) : "";
  const numbers = siblings.flatMap((f) => {
    const m = f.startsWith(folder) ? /^v(\d+)\.(?:scene\.json|script\.ts)$/.exec(f.slice(folder.length)) : null;
    return m ? [Number(m[1])] : [];
  });
  return `${folder}v${Math.max(0, ...numbers) + 1}.scene.json`;
}

/** Writes the scene as the asset's next version, and goes on with that one open; the version opened stays as it was. */
export async function saveAssetAsNewVersion(): Promise<string> {
  const open = openAsset.value ?? openScript.value;
  if (!open) throw new Error("No asset is open.");
  const file = nextVersion(open.file, await listAssets(open.host));
  const written = await put(open.host, file, true);
  openScript.value = null;
  openAsset.value = { host: open.host, file };
  fileName.value = file.split("/").at(-1)!.replace(/\.scene\.json$/, "");
  return `Saved as a new version: ${written.path} at ${written.at}.`;
}

// ── A scripted asset ─────────────────────────────────────────────────────────────────────────────────────────
// A script beside the versions (`crate/v5.script.ts`, docs/scripting.md, "Scenes from scripts") builds the asset when the
// app cooks it, from a placement's values. Opened here, it runs on the values set in the Set Pieces window and the scene
// it makes is shown in place of this one; it runs again when a value changes or the file is saved. The script itself is
// edited in the code editor; Save as New Version writes the scene it made as the next version, a document like any other.

/** One of a script's values, as its `values` export ranges it: `{ variant: { min: 0, max: 7 } }`. */
export interface ScriptValue {
  name: string;
  label: string;
  min?: number;
  max?: number;
  integer: boolean;
}

/** The script open now: its host, its file, the values it ran with and how they range. */
export const openScript = shallowRef<{ host: string; file: string; values: Record<string, number>; ranges: ScriptValue[] } | null>(null);
/** Why the open script didn't run the last time, or "". */
export const scriptProblem = shallowRef("");

/** The values a script ranges, from its `values` export: each a whole number when its bounds are (unless it says). */
function rangesOf(spec: unknown): ScriptValue[] {
  if (!spec || typeof spec !== "object") return [];
  return Object.entries(spec as Record<string, Record<string, unknown> | undefined>).map(([name, r]) => {
    const min = typeof r?.min === "number" ? r.min : undefined;
    const max = typeof r?.max === "number" ? r.max : undefined;
    const integer = typeof r?.integer === "boolean" ? r.integer : (min === undefined || Number.isInteger(min)) && (max === undefined || Number.isInteger(max));
    return { name, label: typeof r?.label === "string" ? r.label : name, min, max, integer };
  });
}

/** Imports a script fresh and runs it on these values (each held in its range); the scene it makes. */
async function runScript(host: string, file: string, values: Record<string, number>) {
  const { hosts } = await import("virtual:studio-hosts");
  const h = hosts.find((x) => x.name === host);
  if (!h) throw new Error(`No host ${host}.`);
  const mod = (await h.script(file, savesOf(host, file))) as { default?: unknown; script?: unknown; values?: unknown };
  const script = mod.default ?? mod.script;
  if (typeof script !== "function") throw new Error(`${file} exports no script (a default export, or \`script\`).`);
  const ranges = rangesOf(mod.values);
  const held = { ...values };
  for (const r of ranges) held[r.name] = Math.min(r.max ?? Infinity, Math.max(r.min ?? -Infinity, values[r.name] ?? Math.max(r.min ?? 0, 0)));
  const { sceneFromScript } = await import("@3js-studio/script");
  return { doc: sceneFromScript(script as never, held), ranges, values: held };
}

/** Opens a scripted asset: runs it (again, on new values, when it is the one open) and shows the scene it makes. */
export async function openScriptFile(host: string, file: string, values: Record<string, number> = {}): Promise<void> {
  let ran: Awaited<ReturnType<typeof runScript>>;
  try {
    ran = await runScript(host, file, values);
    scriptProblem.value = "";
  } catch (error) {
    scriptProblem.value = `${file} didn't run: ${error instanceof Error ? error.message : String(error)}`;
    throw error;
  }
  const { openDocument, framed } = await import("./files.ts");
  // Run again: the views stay where they were.
  const again = openScript.value?.host === host && openScript.value.file === file;
  opening = true;
  try {
    // Run again, the scene's notes stay, marks and all: they are often what the script is being changed for. A script's
    // own scene has none. A mark linked to an object the run made again stays where it stood, unlinked (the run's
    // objects are new ones).
    const before = editor.model.doc;
    const notes = again ? before.notes : undefined;
    let doc = ran.doc;
    if (notes && Object.keys(notes).length) {
      const { nodeWorld } = await import("@3js-studio/cook");
      const THREE = await import("three");
      const marks = Object.values(before.nodes).filter((n) => n.note);
      const nodes = { ...ran.doc.nodes };
      const objects = { ...ran.doc.objects };
      for (const n of marks) {
        const linked = n.parent && !before.nodes[n.parent]?.note;
        const p = new THREE.Vector3(), q = new THREE.Quaternion(), sc = new THREE.Vector3();
        if (linked) nodeWorld(before, n.id).decompose(p, q, sc);
        nodes[n.id] = linked ? { ...structuredClone(n), parent: null, transform: { position: p.toArray(), rotation: q.toArray() as [number, number, number, number], scale: sc.toArray() } } : structuredClone(n);
        if (n.object && before.objects[n.object]) objects[n.object] = structuredClone(before.objects[n.object]!);
      }
      const layers = before.layers.notes ? { ...ran.doc.layers, notes: structuredClone(before.layers.notes) } : ran.doc.layers;
      doc = { ...ran.doc, nodes, objects, layers, notes: structuredClone(notes) };
    }
    await openDocument(file.split("/").at(-1)!.replace(/\.script\.ts$/, ""), doc, { keepViews: again });
  } finally {
    opening = false;
  }
  openAsset.value = null;
  openScript.value = { host, file, values: ran.values, ranges: ran.ranges };
  editor.selection.clear();
  if (again) editor.viewports.value?.requestRender();
  else await framed();
}

/** Sets one of the open script's values and runs it again. */
/** A run under way, and the values wanted after it: dragging a value runs the script once at a time, last values last. */
let scriptRun: Promise<void> | null = null;
let wanted: Record<string, number> | null = null;

/** Sets one of the open script's values and runs it again. */
export async function setScriptValue(name: string, value: number): Promise<void> {
  const open = openScript.value;
  if (!open) return;
  wanted = { ...(wanted ?? open.values), [name]: value };
  openScript.value = { ...open, values: wanted };
  if (scriptRun) return;
  while (wanted && openScript.value) {
    const values = wanted;
    wanted = null;
    const { host, file } = openScript.value;
    scriptRun = openScriptFile(host, file, values).catch(() => undefined);
    await scriptRun;
  }
  scriptRun = null;
}

/**
 * Saves of each script file the dev server reported, by the host and the file's path in the host: a script's import is
 * new after one, else the module imported before is used again.
 */
const scriptSaves = new Map<string, number>();
const savesOf = (host: string, file: string) => [...scriptSaves].reduce((n, [key, saves]) => (key.startsWith(`${host}|`) && key.endsWith(`/${file}`) ? n + saves : n), 0);

// A save of the open script runs it again: the dev server tells the page a host's file changed (vite.config.ts).
import.meta.hot?.on("3js-studio:host-changed", ({ host, file }: { host: string; file: string }) => {
  if (file.endsWith(".script.ts")) scriptSaves.set(`${host}|${file}`, (scriptSaves.get(`${host}|${file}`) ?? 0) + 1);
  const open = openScript.value;
  if (open && open.host === host && file.endsWith(`/${open.file}`)) void openScriptFile(open.host, open.file, open.values).catch(() => undefined);
});

// ── Across a reload, and another scene ────────────────────────────────────────────────────────────────────────
// Which asset the scene is goes into the autosave with it (files.ts' keepers), so a reload brings back the two together.
// Opening another scene closes the asset.

keepWithAutosave("script", {
  get: () => openScript.value,
  restore: (value) => {
    const v = value as { host?: unknown; file?: unknown; values?: unknown; ranges?: unknown } | null;
    if (v && typeof v.host === "string" && typeof v.file === "string") openScript.value = { host: v.host, file: v.file, values: (v.values ?? {}) as Record<string, number>, ranges: Array.isArray(v.ranges) ? (v.ranges as ScriptValue[]) : [] };
  },
});

keepWithAutosave("asset", {
  get: () => openAsset.value,
  restore: (value) => {
    const v = value as { host?: unknown; file?: unknown } | null;
    if (v && typeof v.host === "string" && typeof v.file === "string") {
      openAsset.value = { host: v.host, file: v.file };
      void import("./generators.ts").then((g) => g.showAssetReference(v.host as string, v.file as string));
    }
  },
});

// studio.ts has loaded by the time this does (the Set Pieces window imports it, after the editor).
editor.model.onChange((_changes, cause) => {
  if (cause === "load" && !opening) {
    openAsset.value = null;
    openScript.value = null;
  }
});

// ── A link to a host's file ───────────────────────────────────────────────────────────────────────────────────
// A host's own pages write links that open one of its files here (an "Open in 3js Studio" link), in the dev
// server's paths: `#open=<host>/assets/<file>.scene.json` or `#open=<host>/setpieces/<file>.json`. Opened as File › Set
// Pieces and Assets › Open does, after which the link is taken off the address: a reload then brings back the scene as
// edited (autosave), not the file again. A link followed in a tab already open opens it the same way.

/**
 * A model's page: `/@<owner>/<model>` (3js.studio/@boxofapps/boombox-gemini), as Hugging Face names its models: an
 * owner (a person or an org; `@` keeps owners clear of the app's own paths, /s/, /api, /models) and the model's slug.
 * Until there are accounts, the showcase's runs (the modelling benchmark's) are the site's own, their slug the task and
 * who made it (`boombox-gemini`, `bicycle-lean`), opened as their makers left them: a studio arm's scene.json, or the
 * .glb of the one arm (`forma`) that modelled outside the studio. Later, `/@<owner>` is an owner's page and `/models` the catalogue,
 * so people can share their models. Read from the dev server's /showcase/ here, from the public bucket once
 * deployed (server/publicFiles.ts). The Worker serves the app for any path but /api and /agents: no route of its own.
 */
const SHOWCASE_OWNER = "boxofapps";
/** Who made a showcase run, as its slug ends: the bench's arms, then the agents that made the posted models. */
const MAKERS = ["modeller-v2", "modeller", "lean", "full", "forma", "claude", "gemini", "opus"];
function showcaseLink(pathname: string): { model: string; arm: string } | null {
  // A browser may send the `@` escaped (%40).
  const m = /^\/@([\w-]+)\/([\w-]+)\/?$/.exec(pathname.replace(/^\/%40/i, "/@"));
  if (!m || m[1]!.toLowerCase() !== SHOWCASE_OWNER) return null;
  const arm = MAKERS.find((a) => m[2]!.endsWith(`-${a}`));
  return arm ? { model: m[2]!.slice(0, -arm.length - 1), arm } : null;
}
/** A showcase run's page, as links write it. */
export const modelPage = (model: string, arm: string) => `/@${SHOWCASE_OWNER}/${model}-${arm}`;

async function openShowcase({ model, arm }: { model: string; arm: string }): Promise<void> {
  const { openDocument, openFile, framed } = await import("./files.ts");
  const file = arm === "forma" ? `${model}.glb` : "scene.json";
  const key = `showcase/${model}/${arm}/${file}`;
  const published = (await import("../published.json")).default as Record<string, string>;
  const url = import.meta.env.DEV ? `/${key}` : `/api/public/${key}${published[key] ? `?v=${published[key]}` : ""}`;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`it isn't published (${response.status})`);
  const name = `${model} (${arm})`;
  if (arm === "forma") await openFile(`${name}.glb`, new Uint8Array(await response.arrayBuffer()));
  else await openDocument(name, await response.json());
  // After the framing, or it puts the views back over the camera.
  await framed();
  await throughRenderCamera();
}

/**
 * Shows the scene through its render camera, as its maker framed it, when it has one (a model opened from a post): tried until
 * the views are up and the camera drawn, for up to 5 s, rather than once after a fixed wait (a review, 2026-12-09).
 */
async function throughRenderCamera(): Promise<void> {
  const { showRenderCamera } = await import("./cameraViews.ts");
  for (let waited = 0; waited < 5000 && showRenderCamera() === false; waited += 200) await new Promise((r) => setTimeout(r, 200));
}

/** The file a link names, or null. */
export function linkedFile(): { host: string; what: "assets" | "setpieces" | "showcase"; file: string } | null {
  let hash: string;
  try {
    hash = decodeURIComponent(location.hash);
  } catch {
    return null; // A malformed link opens nothing; the last scene comes back as on any start.
  }
  const run = showcaseLink(location.pathname);
  if (run) return { host: "showcase", what: "showcase", file: `${run.model}/${run.arm}` };
  const m = /^#open=([\w-]+)\/(assets|setpieces)\/(.+)$/.exec(hash);
  return m ? { host: m[1]!, what: m[2] as "assets" | "setpieces", file: m[3]! } : null;
}

/** Opens what the link names, once the hosts are loaded; says why in the status bar when it can't. */
export async function openLinked(): Promise<void> {
  const link = linkedFile();
  if (!link) return;
  // Taken off the address once opened, so a reload brings back the scene as edited (autosave), not the file again; a
  // model's page keeps its address until it has opened, so a failed one is retried by a reload.
  if (link.what !== "showcase") history.replaceState(null, "", location.pathname + location.search);
  if (link.what === "showcase") {
    const { fileNotice } = await import("./files.ts");
    const [model, arm] = link.file.split("/") as [string, string];
    try {
      await openShowcase({ model, arm });
      history.replaceState(null, "", "/" + location.search);
      fileNotice.value = `Opened the showcase's ${model}, as the ${arm} run left it.`;
    } catch (error) {
      fileNotice.value = `The showcase's ${link.file} didn't open: ${error instanceof Error ? error.message : String(error)}`;
    }
    return;
  }
  const { hostsReady, openSetPieceFile } = await import("./generators.ts");
  const { fileNotice } = await import("./files.ts");
  await hostsReady;
  try {
    if (link.what === "assets") await openAssetFile(link.host, link.file);
    else await openSetPieceFile(link.host, link.file);
    fileNotice.value = `Opened ${link.file} from ${link.host}.`;
  } catch (error) {
    fileNotice.value = `${link.file} didn't open: ${error instanceof Error ? error.message : String(error)}`;
  }
}

addEventListener("hashchange", () => void openLinked());

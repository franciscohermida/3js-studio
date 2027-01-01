// What the panels say of a scene placed in the open one, and do to it: its name and version rather than its path, its
// controls with those set otherwise than its scene has them, a newer version of it and the step to that one, and the way
// from the open scene to an object inside. The same for a placed scene of the open scene and for one inside another.
import { type Id, INSIDE, interfaceOf, type Params, placedIn, type PrimitiveParameter, valueSaid, type Value } from "@3js-studio/scene";
import { shallowRef } from "vue";

import { listAssets, openAsset } from "./assets.ts";
import { changeInside, closeInside, differencesOf, heldByInput, insideOf, isInside, plainly, revertAll, revertInside, splitInside } from "./inside.ts";
import { allRead, placedHost, whyNotHere } from "./generators.ts";
import { placedScenes, placedVersion } from "./generatorTypes.ts";
import { placedScale, placedSettings, updateBase } from "./stacks.ts";
import { fileName, model, selection } from "./studio.ts";

// ── Its name ──

/** A scene file's name as a person says it, and what its versions share: `desk/v2` and `runs/desk-v2` are both desk, version 2. */
export function sceneName(file: string): { name: string; version?: number; stem?: string } {
  const path = file.replace(/\.scene\.json$/, "");
  const versioned = /^(.*?([^/]+)\/v)(\d+)$/.exec(path) ?? /^((?:.*\/)?([^/]+?)[-_.]v)(\d+)$/.exec(path);
  return versioned ? { name: versioned[2]!, version: Number(versioned[3]), stem: versioned[1] } : { name: path.split("/").at(-1)! };
}
/** The scene file an id places, a node's or one inside; null for neither. */
export function sceneFileOf(id: string): string | null {
  const at = isInside(id) ? insideOf(id) : null;
  return (at ? placedIn(at.doc, at.node) : placedIn(model.doc, model.doc.nodes[id]))?.file ?? null;
}
/** The address that opens a placed scene's file in the studio, for a tab of its own; undefined where the file isn't here. */
export function sceneAddress(file: string): string | undefined {
  const host = placedHost();
  return host && !whyNotHere(file) ? `/#open=${encodeURIComponent(host)}/assets/${file.split("/").map(encodeURIComponent).join("/")}` : undefined;
}

// ── The way to an object inside ──

/** From the open scene to what an object inside is in, outermost first: each with its name, and what goes back to it. */
export function wayTo(id: string): { name: string; back: () => void }[] {
  const [placement, key] = splitInside(id);
  const open = openAsset.value;
  const out = [
    {
      name: (open && sceneName(open.file).name) || fileName.value || "This scene",
      back: () => (closeInside(placement), selection.clear()),
    },
    { name: model.doc.nodes[placement]?.name ?? "", back: () => closeInside(placement) },
  ];
  const ids = key.split(INSIDE);
  for (let k = 1; k < ids.length; k++) {
    const at = placement + INSIDE + ids.slice(0, k).join(INSIDE);
    out.push({ name: insideOf(at)?.exposed.name ?? "", back: () => closeInside(at) });
  }
  return out;
}

// ── Its controls ──

export interface PlacedControl {
  spec: PrimitiveParameter;
  value: Value;
  /** What its scene has it at. */
  was: Value;
  /** Set here, to something else than its scene has. */
  changed: boolean;
  /** Why it can't be set here: a control of the scene it is in sets it. */
  held: string | null;
}
const same = (a: unknown, b: unknown): boolean => (typeof a === "number" && typeof b === "number" ? Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(b)) : typeof a === "string" && typeof b === "string" ? a.toLowerCase() === b.toLowerCase() : JSON.stringify(a) === JSON.stringify(b));

/** The values its own scene gives an id's placed scene, and those given here. */
function valuesOf(id: string): { own: Params | undefined; here: Params | undefined } {
  const at = isInside(id) ? insideOf(id) : null;
  return at ? { own: at.stands.values, here: at.change?.values } : { own: undefined, here: placedIn(model.doc, model.doc.nodes[id])?.values };
}
/** The settings a placed scene can be given, as the panel draws them. */
export function placedControls(id: string): PlacedControl[] {
  const file = sceneFileOf(id);
  const { own, here } = valuesOf(id);
  const was = file ? placedSettings(file, own) : null;
  const now = file ? placedSettings(file, { ...own, ...here }) : null;
  const at = isInside(id) ? insideOf(id) : null;
  return (now?.spec.parameters ?? []).map((spec) => {
    const [value, before] = [now!.params[spec.name] ?? spec.default, was!.params[spec.name] ?? spec.default] as [Value, Value];
    return { spec, value, was: before, changed: !!here && Object.hasOwn(here, spec.name) && !same(value, before), held: at && plainly(heldByInput(at, "values", spec.name)) };
  });
}
/** Sets one, in the units it is shown in. */
export function setPlacedControl(id: string, spec: PrimitiveParameter, value: Value): void {
  if (!isInside(id)) return void updateBase(id, spec.name, value as never);
  const inner = placedScenes.docOf(sceneFileOf(id) ?? "");
  const v = spec.unit === "length" && inner && typeof value === "number" ? value / placedScale(inner) : value;
  changeInside(id, { values: { [spec.name]: v } as Params }, { merge: `inside:${id}/${spec.name}` });
}
/** Puts one back to what its scene has, or takes away one its scene has no more. */
export function revertControl(id: string, key: string, label = key): void {
  if (isInside(id)) return revertInside(...splitInside(id), valueSaid(key));
  const node = model.doc.nodes[id];
  const { [key]: _, ...left } = placedIn(model.doc, node)?.values ?? {};
  model.set(`object:${node!.object}/base/values`, left, { label: `Revert ${label}` });
}
/** The controls set on a placement that its scene has no more: kept, for if they come back. */
export function lostControls(node: Id): { key: string; value: Value }[] {
  const base = placedIn(model.doc, model.doc.nodes[node]);
  const doc = base && placedScenes.docOf(base.file);
  if (!base?.values || !doc) return [];
  const has = new Set([...interfaceOf(doc).inputs.map((i) => i.key), ...(doc.asset?.exposed ?? []).map((e) => e.key)]);
  return Object.entries(base.values).flatMap(([key, value]) => (has.has(key) ? [] : [{ key, value }]));
}
/** Everything said to be changed on a placement back as its scene has it: its objects, and the controls that are gone. One step. */
export function revertPlacement(node: Id): void {
  if (!placedIn(model.doc, model.doc.nodes[node])) return;
  const lost = lostControls(node);
  model.transact("Revert All", () => {
    revertAll(node);
    if (lost.length) model.set(`object:${model.doc.nodes[node]!.object}/base/values`, Object.fromEntries(Object.entries(placedIn(model.doc, model.doc.nodes[node])?.values ?? {}).filter(([k]) => !lost.some((l) => l.key === k))));
  });
}

// ── A newer version ──

/** The scene files of each project folder, as last listed. */
const listed = shallowRef<ReadonlyMap<string, readonly string[]>>(new Map());
let asking = false;
let again = false;
/** Lists the folder the open scene places from again: a version saved since is then known. */
export async function lookForVersions(): Promise<void> {
  const host = placedHost();
  if (!host) return;
  // Asked while a listing is on its way, which may have passed what is new: once more after it.
  if (asking) return void (again = true);
  asking = true;
  try {
    const files = await listAssets(host);
    if (JSON.stringify(files) !== JSON.stringify(listed.value.get(host))) listed.value = new Map(listed.value).set(host, files);
  } catch {
    // The server is away: what was known stays.
  } finally {
    asking = false;
    if (again) {
      again = false;
      void lookForVersions();
    }
  }
}
import.meta.hot?.on("3js-studio:host-changed", ({ file }: { file: string }) => void (file.endsWith(".scene.json") && lookForVersions()));

/** The newest version of a placed scene after the one placed, that isn't the open scene itself. */
export function newerVersion(file: string): { file: string; version: number } | null {
  void placedVersion.value;
  const { stem, version } = sceneName(file);
  if (stem === undefined) return null;
  const newer = (listed.value.get(placedHost() ?? "") ?? []).flatMap((f) => {
    const other = sceneName(f);
    return f.endsWith(".scene.json") && other.stem === stem && other.version! > version! && f !== placedScenes.self() ? [{ file: f, version: other.version! }] : [];
  });
  return newer.sort((a, b) => b.version - a.version)[0] ?? null;
}

/** Once a scene's file and all it places are read, so what they offer can be told; throws, saying why, where it can't be. */
async function arrived(file: string): Promise<void> {
  for (let k = 0; k < 200; k++) {
    const why = whyNotHere(file);
    if (!why && allRead(file)) return;
    if (why && why !== "reading") throw new Error(why);
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("Its scene didn't arrive: nothing was changed.");
}
/**
 * Places another version of a placed scene in its stead: one step, which touches nothing else. What was moved or set here
 * stays as it was, and what the new version has no more is said, and kept for a version that has it. Its instances follow, as they
 * do in anything. Returns what to say.
 */
export async function updatePlaced(node: Id, to: string): Promise<string> {
  const from = sceneFileOf(node);
  await arrived(to);
  const record = model.doc.nodes[node];
  if (!record || !from || sceneFileOf(node) !== from) throw new Error("It was changed meanwhile, so it was left as it is.");
  const { version } = sceneName(to);
  const idle = new Set(differencesOf(node).filter((d) => d.idle).map((d) => d.path));
  const before = new Set(lostControls(node).map((l) => l.key));
  model.set(`object:${record.object}/base/file`, to, { label: `Update ${record.name} to Version ${version}` });
  const lost = [...lostControls(node).flatMap((l) => (before.has(l.key) ? [] : [l.key])), ...differencesOf(node).flatMap((d) => (d.idle && !idle.has(d.path) ? [d.path] : []))];
  const twins = Object.values(model.doc.nodes).filter((n) => n.object === record.object).length - 1;
  return `${record.name}${twins ? ` and its ${twins === 1 ? "instance are" : `${twins} instances are`}` : " is"} version ${version} now.${lost.length ? ` What was changed of ${lost.join(", ")} does nothing in it, and is kept: Changed Here says why.` : ""}`;
}

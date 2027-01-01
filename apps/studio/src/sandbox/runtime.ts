// The in-page sandbox's runtime: what runs an agent's script where it can reach
// nothing of the page. It is bundled into one file (vite.config.ts, `virtual:script-sandbox`) and runs in a Worker made
// inside an iframe with an opaque origin and a policy that allows no network (lib/sandbox.ts): no cookies, no storage,
// no page, no fetch. A script gets the script API over a copy of the scene; every write is recorded and handed back,
// with what only the page can do (select, time, Zoom Extents, unwrap), for the page to apply as one undo step. The page
// checks all of it again (lib/sandbox.ts): this code runs beside the agent's script, which can change anything here.
import { type Path, type SceneDocument, writeHeld } from "@3js-studio/scene";
import { type Editable, ScriptError } from "@3js-studio/script";
import { CheckedStudio, type TypeSpec } from "@3js-studio/script/checked";

/** What the page does after the script's writes: the calls a copy of the scene can't carry out. */
type After = { op: "select" | "time" | "zoomExtents" | "unwrap" | "bakeLight" | "bakeMaterial" | "bake" | "createShape" | "attach"; args: unknown[] };

interface Run {
  id: number;
  code: string;
  doc: SceneDocument;
  types: TypeSpec[];
  defaultMaterial: string;
  time: number;
}

class SandboxStudio extends CheckedStudio {
  after: After[] = [];
  #time: number;
  constructor(model: Editable, types: TypeSpec[], defaultMaterial: string, time: number) {
    super(model, types, defaultMaterial);
    this.#time = time;
  }
  /** The page looks at the document once the script's writes are in it (runScriptSandboxed). */
  protected override get checkedAtEnd(): boolean {
    return true;
  }
  /** Selects objects by name or id, once the script's changes are in. */
  select(...names: string[]): void {
    for (const n of names) this.need(n);
    this.after.push({ op: "select", args: names });
  }
  get selection(): never {
    throw new ScriptError("The selection isn't readable from a sandboxed script: name the objects instead.");
  }
  get time(): number {
    return this.#time;
  }
  set time(frame: number) {
    this.#time = frame;
    this.after.push({ op: "time", args: [frame] });
  }
  /** Menu actions are the person's: a sandboxed script runs none (the page wouldn't take one back anyway). */
  action(id: string): never {
    throw new ScriptError(`Menu actions (${id}) aren't run for a sandboxed script: build with studio calls, and studio.zoomExtents() to frame.`);
  }
  zoomExtents(nodes?: string[]): void {
    this.after.push({ op: "zoomExtents", args: [nodes ?? null] });
  }
  /** UVs laid out automatically once the object is drawn; its modifier's id isn't known to the script. */
  unwrap(
    which: string | { id: string; name: string } | (string | { id: string; name: string })[],
    options: { mode?: "normal" | "lightmap"; channel?: number; resolution?: number; padding?: number; texelsPerUnit?: number } = {},
  ): null {
    const id = (w: string | { id: string; name: string }) => (typeof w === "string" ? this.need(w) : w).id;
    // A set (an array) is laid out together into one atlas; one object, as before.
    this.after.push({ op: "unwrap", args: [Array.isArray(which) ? which.map(id) : id(which), options] });
    return null;
  }
  /** Max's Attach once the shapes are drawn, after the script (as the page's studio.attach); nothing comes back. */
  attach(target: string | { id: string; name: string }, ...others: (string | { id: string; name: string })[]): null {
    const id = (w: string | { id: string; name: string }) => (typeof w === "string" ? this.need(w) : w).id;
    this.after.push({ op: "attach", args: [id(target), others.map(id)] });
    return null;
  }
  /** Max's Create Shape once the object is drawn, after the script (as the page's studio.createShape); nothing comes back, so give it a `name`. */
  createShape(which: string | { id: string; name: string }, options: Record<string, unknown> = {}): null {
    this.after.push({ op: "createShape", args: [(typeof which === "string" ? this.need(which) : which).id, options] });
    return null;
  }
  /** Light baked once the objects are drawn, after the script (as the page's studio.bakeLight); nothing comes back. */
  bakeLight(which: (string | { id: string; name: string })[], options: Record<string, unknown> = {}): null {
    this.after.push({ op: "bakeLight", args: [which.map((w) => (typeof w === "string" ? this.need(w) : w).id), options] });
    return null;
  }
  /** Materials baked to textures once the objects are drawn, after the script (as the page's studio.bakeMaterial). */
  bakeMaterial(which: (string | { id: string; name: string })[], options: Record<string, unknown> = {}): null {
    // Their answer is the point of them, and a step after the script gives none.
    if (!Array.isArray(which) || options.tile || options.folder) throw new ScriptError("A tile, or images in a folder, need an agent connected to the studio itself (its bake_material tool): studio.bakeMaterial here takes the objects in an array and gives them the new material.");
    this.after.push({ op: "bakeMaterial", args: [which.map((w) => (typeof w === "string" ? this.need(w) : w).id), options] });
    return null;
  }
  /** A bake recipe run once the objects are drawn, after the script (as the page's studio.bake); nothing comes back. */
  bake(which: (string | { id: string; name: string })[], recipe: unknown = "lightmap"): null {
    this.after.push({ op: "bake", args: [which.map((w) => (typeof w === "string" ? this.need(w) : w).id), recipe] });
    return null;
  }
  image(): never {
    throw new ScriptError("studio.image reads an image from the network, which a sandboxed script has none of: use an image already in the scene.");
  }
}

/** A value the page can take back: handles as their names, anything else as JSON allows. */
function plain(value: unknown): unknown {
  try {
    return JSON.parse(JSON.stringify(value ?? null, (_key, v: unknown) => (v && typeof v === "object" && "id" in v && "name" in v && typeof (v as { addModifier?: unknown }).addModifier === "function" ? { object: (v as { name: string }).name } : v)));
  } catch {
    return String(value);
  }
}

const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor as new (...args: string[]) => (studio: unknown) => Promise<unknown>;

self.onmessage = async (event: MessageEvent<Run>) => {
  const run = event.data;
  const writes: { path: Path; value: unknown }[] = [];
  const doc = run.doc;
  const model: Editable = {
    doc,
    set: (path, value) => {
      writeHeld(doc, path, value);
      writes.push({ path, value });
    },
    transact: (_label, body) => body(),
  };
  const studio = new SandboxStudio(model, run.types, run.defaultMaterial, run.time);
  try {
    const value = await new AsyncFunction("studio", run.code)(studio);
    self.postMessage({ id: run.id, ok: true, value: plain(value), writes, after: studio.after });
  } catch (error) {
    self.postMessage({ id: run.id, ok: false, error: error instanceof Error ? error.message : String(error) });
  }
};

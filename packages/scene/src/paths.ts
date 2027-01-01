// Paths name any value in a document: a record (`node:a1`), or a value inside one
// (`node:a1/transform/position/0`, `modifier:m4/params/angle`), or a document field
// (`scene/currentLayer`). Undo records changes by path; animation will key values by path; an
// agent can read and write by path.
//
// A change sets one path from `before` to `after`. Undefined removes: a record leaves its table,
// a key leaves its object. Values are copied on the way in and out, so a document never shares
// structure with what was written into it.
import type { SceneDocument, Value } from "./document.ts";

export type Path = string;

/** Each kind of record, by the name its paths start with, and the document's table that holds it. The one list: sharing reads it too. */
export const RECORD_TABLES = { node: "nodes", object: "objects", modifier: "modifiers", layer: "layers", material: "materials", map: "maps", note: "notes" } as const;
export type RecordKind = keyof typeof RECORD_TABLES;

export interface Change {
  path: Path;
  before: unknown;
  after: unknown;
}

export const recordPath = (kind: RecordKind, id: string): Path => `${kind}:${id}`;

/** Keys a path may never name: they reach the object prototype, not the document. */
const FORBIDDEN = new Set(["__proto__", "prototype", "constructor"]);

function split(doc: SceneDocument, path: Path): { parent: Record<string, unknown> | unknown[]; key: string } {
  const [head, ...keys] = path.split("/");
  if (!head) throw new Error(`Bad path: "${path}"`);
  if (FORBIDDEN.has(head.slice(head.indexOf(":") + 1)) || keys.some((k) => FORBIDDEN.has(k))) throw new Error(`Bad path: "${path}"`);
  let parent: Record<string, unknown> | unknown[];
  let key: string;
  if (head === "scene") {
    parent = doc as unknown as Record<string, unknown>;
    key = keys.shift() ?? "";
    if (!key) throw new Error(`Bad path: "${path}"`);
  } else {
    const colon = head.indexOf(":");
    const kind = head.slice(0, colon) as RecordKind;
    const table = RECORD_TABLES[kind];
    if (colon < 0 || !table) throw new Error(`Bad path: "${path}"`);
    // Materials, maps and notes came later: a document without them gets the table when one is written.
    parent = (doc[table] ??= {}) as Record<string, unknown>;
    key = head.slice(colon + 1);
  }
  for (const next of keys) {
    // Only the document's own keys: never something inherited.
    const child = Object.hasOwn(parent, key) ? (parent as Record<string, unknown>)[key] : undefined;
    if (child === null || typeof child !== "object") throw new Error(`Nothing at "${path}" (stopped at "${key}")`);
    parent = child as Record<string, unknown>;
    key = next;
  }
  return { parent, key };
}

const copy = <T>(value: T): T => (value === undefined ? value : structuredClone(value));

/** The value at a path, copied; undefined when there is none. */
export function read(doc: SceneDocument, path: Path): unknown {
  try {
    const { parent, key } = split(doc, path);
    return copy((parent as Record<string, unknown>)[key]);
  } catch {
    return undefined;
  }
}

/** The value at a path without copying: for reading in place only. */
export function peek(doc: SceneDocument, path: Path): unknown {
  try {
    const { parent, key } = split(doc, path);
    return (parent as Record<string, unknown>)[key];
  } catch {
    return undefined;
  }
}

/** What a placement changed of one object of the scene it places. */
const CHANGED_INSIDE = /^object:([^/]+)\/base\/changes\/[^/]+$/;
/** The placed scene's base such a path is in. Their record is there only while it holds one, so whoever undoes the first takes no one else's away with it. */
function changedInside(doc: SceneDocument, path: Path): { changes?: object } | null {
  const id = CHANGED_INSIDE.exec(path)?.[1];
  const base = id !== undefined && Object.hasOwn(doc.objects, id) ? doc.objects[id]!.base : undefined;
  return base?.kind === "scene" ? base : null;
}

/** Sets a path, or removes it with undefined, and returns the change, ready to undo. */
export function write(doc: SceneDocument, path: Path, value: Value | object | undefined): Change {
  const placed = changedInside(doc, path);
  if (placed && !placed.changes) {
    if (value === undefined) return { path, before: undefined, after: undefined };
    placed.changes = {};
  }
  const { parent, key } = split(doc, path);
  const target = parent as Record<string, unknown>;
  const before = copy(target[key]);
  if (value === undefined) {
    if (Array.isArray(parent)) throw new Error(`Can't remove an array element by path: "${path}"`);
    delete target[key];
    if (placed && !Object.keys(target).length) delete placed.changes;
  } else target[key] = copy(value);
  return { path, before, after: copy(value) };
}

/** Applies a change forward (`after`) or back (`before`). */
export function apply(doc: SceneDocument, change: Change, direction: "forward" | "back"): void {
  write(doc, change.path, (direction === "forward" ? change.after : change.before) as Value | undefined);
}

/** The record a path is in: its kind and id, or null for a document field. */
export function recordOf(path: Path): { kind: RecordKind; id: string } | null {
  const head = path.split("/", 1)[0] ?? "";
  const colon = head.indexOf(":");
  if (colon < 0) return null;
  const kind = head.slice(0, colon) as RecordKind;
  return kind in RECORD_TABLES ? { kind, id: head.slice(colon + 1) } : null;
}

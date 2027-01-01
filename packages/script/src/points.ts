// Points by name for a script or an agent: what an object stands on, a cable's two ends and what it passes by, and what each
// says of itself. The rules are the scene's (follows.ts, cables.ts).
import { cableEnds, cableParams, cableSays, followSays, type Id, INSIDE, isCableNode, laidOf, liesOn, pointMatrix, type SceneDocument, type SceneOf, stuckAt, type Value, viasOf } from "@3js-studio/scene";

/** Where a name is looked for: "Plug", "Lamp/Socket". */
export interface PointAsked {
  node(name: string): { id: Id } | null;
  /** An object that a placed scene exposes, by the names to it; throws, saying what there is, where there is none. */
  inside(names: string): { placement: Id; key: string };
}

/** The id of the point a name means. Throws where nothing answers to it. */
export function pointNamed(doc: SceneDocument, sceneOf: SceneOf, asked: PointAsked, which: unknown, refuse: (says: string) => Error): string {
  if (typeof which !== "string" || !which) throw refuse(`A point is an object's name, "Lamp/Socket" for one a placed scene exposes, or a handle; not ${JSON.stringify(which)}.`);
  const node = asked.node(which);
  if (node) return node.id;
  if (which.includes(INSIDE) && pointMatrix(doc, sceneOf, which) !== "gone") return which;
  if (!which.includes("/")) throw refuse(`No object is named ${which}. A point a placed scene hands out goes by both names, "Lamp/Socket".`);
  const at = asked.inside(which);
  return `${at.placement}${INSIDE}${at.key}`;
}

/** A cable's settings as given: its points by name, and `length` or `slack` choosing which it goes by. */
export function cableGiven(given: Record<string, unknown>, name: (which: unknown) => string, refuse: (says: string) => Error): Record<string, unknown> {
  const out = { ...given };
  for (const end of ["from", "to"]) if (out[end] !== undefined) out[end] = out[end] === null || out[end] === "" ? "" : name(out[end]);
  if (out.by === undefined && (out.length ?? out.slack) !== undefined) out.by = out.length !== undefined ? "length" : "slack";
  if (out.laid !== undefined) throw refuse("A cable's line is worked out, not given: change its ends, what it passes by or its settings.");
  if (out.via !== undefined) {
    if (out.via !== null && !Array.isArray(out.via)) throw refuse('What a cable passes by is a list, in order: ["Hook", { point: "Clip", held: true }].');
    out.via = ((out.via ?? []) as unknown[]).map((v) => {
      const by = v && typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype ? (v as { point?: unknown; held?: unknown }) : { point: v };
      return { point: name(by.point), ...(by.held === true && { held: true }) };
    });
  }
  return out;
}

/** What a cable says of itself: its points by name, how it lies and what is wrong; null for what isn't one. */
export function cableRead(doc: SceneDocument, sceneOf: SceneOf, id: Id): { from: string; to: string; passesBy?: string[]; long?: number; shortest?: number; liesOn?: string[]; taut?: true; stuck?: { at: number[]; by: string }[]; says: string } | null {
  if (!isCableNode(doc, doc.nodes[id])) return null;
  const params = cableParams(doc, id), laid = laidOf(params), { from, to, via } = cableEnds(doc, sceneOf, id), { wrong, says } = cableSays(doc, sceneOf, id);
  const held = viasOf(params);
  const round = (v: number) => Math.round(v * 1e4) / 1e4;
  return {
    from,
    to,
    ...(via.length && { passesBy: via.map((n, k) => (held[k]!.held ? `${n} (held)` : n)) }),
    ...(laid && { long: round(laid.length), shortest: round(laid.shortest), liesOn: liesOn(doc, laid), ...(laid.taut && { taut: true as const }), ...(laid.stuck?.length && { stuck: laid.stuck.map((s) => ({ at: stuckAt(doc, id, s.at).map(round), by: s.by })) }) }),
    says: [...wrong, ...says].join("; "),
  };
}
/** A cable's settings without its line, hundreds of numbers nobody types. */
export const withoutLine = (params: Record<string, Value>): Record<string, Value> => Object.fromEntries(Object.entries(params).filter(([name]) => name !== "laid"));

/** What an object stands on; null for one that stands by itself. */
export const standsOnRead = (doc: SceneDocument, sceneOf: SceneOf, id: Id): { point: string; gone?: true; says: string } | null => {
  const read = followSays(doc, sceneOf, id);
  return read && { point: read.point, ...(read.gone && { gone: true as const }), says: read.says };
};

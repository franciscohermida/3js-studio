// The Cable: a shape whose line is worked out rather than drawn. Its settings are its two ends (points, follows.ts), what it
// passes by, how long, thick and stiff it is; its line is kept beside them once it has settled, so that opening a scene, a
// render or a game draws it from there and works nothing out. What laid it is in cable/ and knows no scenes; here a scene's
// cable becomes that ask, and the answer what the scene keeps. No three.js.
import { type Id, isShown, metresPerUnit, type Params, type SceneDocument, type SceneNode, type SplineData, type Value, type Vec3 } from "./document.ts";
import { INSIDE, type SceneOf } from "./exposed.ts";
import { type Matrix, matrixBack, matrixPoint, matrixTimes, matrixTurn, pointMatrix, pointName, worldMatrix } from "./follows.ts";
import { Body, type CableAsk, type CableEnd, type Laid, layCable, Solids, type Surface, tubeOf } from "./cable/index.ts";
import type { PrimitiveSpec } from "./primitives.ts";
import type { Path } from "./paths.ts";

export const CABLE = "cable";

export const cableSpec: PrimitiveSpec = {
  type: CABLE,
  label: "Cable",
  steps: ["line"],
  parameters: [
    { name: "from", label: "From", kind: "point", default: "", hint: "The point one end leaves from, along the point's Z: a Point helper, a socket a placed scene hands out, or any object's pivot" },
    { name: "to", label: "To", kind: "point", default: "", hint: "The point the other end leaves from, along the point's Z" },
    { name: "by", label: "Length By", kind: "choice", choices: ["slack", "length"], default: "slack", hint: "Slack: so much longer than the shortest way between its ends. Length: as long as it says" },
    { name: "slack", label: "Slack %", kind: "number", default: 20, min: 0, max: 1000, hint: "How much longer it is than the shortest way between its ends" },
    { name: "length", label: "Length", kind: "number", unit: "length", default: 0, min: 0, hint: "End to end. Shorter than the shortest way, it is drawn taut and said" },
    { name: "thickness", label: "Thickness", kind: "number", unit: "length", default: 0.25, min: 0.02 },
    { name: "stiffness", label: "Stiffness", kind: "number", default: 0.5, min: 0, max: 1, hint: "0 falls as a chain does; 1 is a stiff mains lead" },
    { name: "drop", label: "Drop", kind: "integer", default: 0, min: 0, max: 9999, hint: "Another way it might have fallen" },
    { name: "hold", label: "Plugs Hold", kind: "number", unit: "length", default: 0.8, min: 0, hint: "How far its plugs keep it straight, a metre at most" },
    { name: "sides", label: "Sides", kind: "integer", default: 8, min: 3, max: 64 },
  ],
};

/** A place a cable passes by, between its ends; `held`, it is carried there, as by a clip or a hook. */
export interface CableVia {
  point: string;
  held?: boolean;
}

/** Something a cable lies on, and where it stood when it did. */
export interface CableRest {
  /** Its node. */
  node: Id;
  name: string;
  /** Four corners of what it measures, in the cable's own space: when they are elsewhere, the cable settles again. */
  at: number[];
}

/** What a cable keeps once it has settled, in its object's own space (Max's, Z up) and the scene's unit. */
export interface CableLaid {
  /** Its points, x y z each. */
  line: number[];
  length: number;
  /** The shortest way between its ends that has room for it. */
  shortest: number;
  /** How far each end is held straight. */
  holds: [number, number];
  /** Too short for its ends, and drawn straight. */
  taut?: boolean;
  on: CableRest[];
  /** Where it couldn't be laid, and what is in its way there. */
  stuck?: { at: Vec3; by: string }[];
  /** Its ends and what it passes by as they were, each a place and a direction. */
  ends: number[];
  /** The settings it was laid with. */
  by: string;
}

export const isCable = (base: { kind: string; type?: unknown } | undefined): boolean => base?.kind === "shape" && base.type === CABLE;
export const isCableNode = (doc: SceneDocument, node: SceneNode | undefined): boolean => !!node?.object && isCable(doc.objects[node.object]?.base);
/** The scene's cables in their order: each lies on those before it. */
export const cablesOf = (doc: SceneDocument): SceneNode[] => {
  const seen = new Set<Id>();
  // An Instance shows the same line somewhere else: the first of them is the one that is laid.
  return Object.values(doc.nodes).filter((n) => isCableNode(doc, n) && !seen.has(n.object!) && !!seen.add(n.object!));
};
export const cableParams = (doc: SceneDocument, id: Id): Params => (doc.objects[doc.nodes[id]?.object ?? ""]?.base as { params?: Params } | undefined)?.params ?? {};

const numbers = (v: unknown, n?: number): v is number[] => Array.isArray(v) && (n === undefined || v.length === n) && v.every((c) => Number.isFinite(c));
/** What a cable keeps, when it is whole. */
export function laidOf(params: Params): CableLaid | null {
  const l = params.laid as unknown as CableLaid | undefined;
  return l && typeof l === "object" && numbers(l.line) && l.line.length >= 6 && l.line.length % 3 === 0 ? l : null;
}
export const viasOf = (params: Params): CableVia[] => (Array.isArray(params.via) ? (params.via as unknown as CableVia[]).filter((v) => typeof v?.point === "string") : []);

/** As many things as a cable's line has points: it can lie on no more. */
const MOST = 1000;
/** Why a cable's settings aren't whole, for the document's check. */
export function cableProblem(params: Record<string, unknown>): string | null {
  const short = (v: unknown, most = 500) => typeof v === "string" && v.length <= most;
  for (const name of ["from", "to"]) if (params[name] !== undefined && !short(params[name])) return `${name} isn't a point`;
  if (params.via !== undefined && !(Array.isArray(params.via) && params.via.length <= 32 && params.via.every((v) => v && typeof v === "object" && short(v.point) && (v.held === undefined || typeof v.held === "boolean")))) return "what it passes by isn't a list of points";
  if (params.laid === undefined || params.laid === null) return null;
  const l = params.laid as CableLaid;
  if (typeof l !== "object" || Array.isArray(l) || !numbers(l.line) || l.line.length < 6 || l.line.length % 3 || l.line.length > 3000) return "its line is malformed";
  if (!Number.isFinite(l.length) || !Number.isFinite(l.shortest) || !numbers(l.holds, 2) || !numbers(l.ends) || l.ends.length > 34 * 6 || !short(l.by, 2000)) return "how it lies is malformed";
  if (!Array.isArray(l.on) || l.on.length > MOST || l.on.some((r) => !r || typeof r !== "object" || !short(r.node) || !short(r.name) || !numbers(r.at, 12))) return "what it lies on is malformed";
  if (l.stuck !== undefined && !(Array.isArray(l.stuck) && l.stuck.length <= 64 && l.stuck.every((s) => s && typeof s === "object" && numbers(s.at, 3) && short(s.by)))) return "where it couldn't be laid is malformed";
  return null;
}

/** A cable's shape: its line, drawn as thick as it is. Empty until it has settled. */
export function cableShape(params: Record<string, unknown>): SplineData {
  const laid = laidOf(params as Params);
  const sides = Math.max(3, Math.min(64, Math.round(Number(params.sides) || 8)));
  const thickness = Math.max(0, Number(params.thickness) || 0);
  if (!laid) return { splines: [] };
  const knots = Array.from({ length: laid.line.length / 3 }, (_, i) => ({ kind: "corner" as const, point: laid.line.slice(i * 3, i * 3 + 3) as Vec3 }));
  return { splines: [{ closed: false, knots }], ...(thickness > 0 && { render: { thickness, sides, angle: 0 } }) } as SplineData;
}

/** From a cable's own space (Max's axes, the scene's unit) to the world in metres. */
export function cableSpace(doc: SceneDocument, id: Id): Matrix {
  const node = doc.nodes[id]!, k = metresPerUnit(doc);
  let m = matrixTimes(worldMatrix(doc, id), [1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1]);
  if (node.objectOffset) {
    const { position, rotation, scale } = node.objectOffset;
    m = matrixTimes(m, offsetMatrix(position, rotation, scale));
  }
  return m.map((v, i) => (i % 4 < 3 ? v * k : v));
}
/** Half a cable's thickness as it is drawn, in metres: a cable made larger, or linked under something that is, is that much thicker. */
export function cableRadius(doc: SceneDocument, id: Id, space: ArrayLike<number> = cableSpace(doc, id)): number {
  const size = Math.max(...[0, 4, 8].map((c) => Math.sqrt(space[c]! ** 2 + space[c + 1]! ** 2 + space[c + 2]! ** 2)));
  const { thickness } = cableParams(doc, id);
  return ((Number.isFinite(thickness) ? (thickness as number) : 0.006 / metresPerUnit(doc)) * size) / 2;
}
const offsetMatrix = (position: Vec3, [x, y, z, w]: readonly number[], [a, b, c]: Vec3): Matrix => [(1 - 2 * (y! * y! + z! * z!)) * a, 2 * (x! * y! + w! * z!) * a, 2 * (x! * z! - w! * y!) * a, 0, 2 * (x! * y! - w! * z!) * b, (1 - 2 * (x! * x! + z! * z!)) * b, 2 * (y! * z! + w! * x!) * b, 0, 2 * (x! * z! + w! * y!) * c, 2 * (y! * z! - w! * x!) * c, (1 - 2 * (x! * x! + y! * y!)) * c, 0, ...position, 1];

/** A cable's ends and what it passes by, as they are now: what it would be laid by, in metres; and what is wrong with them. */
export interface CableNow {
  ask: CableAsk;
  /** An end or a place it passes by with nothing there, by name and why: it stays where it was, if it was ever anywhere. */
  gone: { which: string; point: string }[];
  /** A scene one of them is in hasn't come yet. */
  waiting: boolean;
  /** The line's space to the world, in metres. */
  space: Matrix;
  /** Its ends as `CableLaid.ends` keeps them. */
  ends: number[];
  by: string;
}

/** What of a cable's settings its line hangs on. */
const settingsOf = (params: Params): string => JSON.stringify([params.by === "length" ? ["length", params.length] : ["slack", params.slack], params.thickness, params.stiffness, params.drop, params.hold, viasOf(params).map((v) => !!v.held)]);

export function cableNow(doc: SceneDocument, sceneOf: SceneOf | undefined, id: Id): CableNow | null {
  const params = cableParams(doc, id), k = metresPerUnit(doc);
  const space = cableSpace(doc, id), back = matrixBack(space);
  if (!back) return null;
  const was = laidOf(params);
  const vias = viasOf(params);
  const gone: CableNow["gone"] = [];
  let waiting = false, missing = false;
  const ends: number[] = [];
  const place = (point: string, which: string, slot: number): { at: Vec3; out: Vec3 } => {
    const m = point ? pointMatrix(doc, sceneOf, point) : "gone";
    let at: Vec3 | null = null, out: Vec3 = [0, 1, 0];
    if (typeof m !== "string") {
      at = [m[12]! * k, m[13]! * k, m[14]! * k];
      // A point's Z (Max's) is the node's own Y in the world's axes.
      const [x, y, z, w] = matrixTurn(m);
      out = [2 * (x * y - w * z), 1 - 2 * (x * x + z * z), 2 * (y * z + w * x)];
    } else {
      if (m === "waiting") waiting = true;
      else gone.push({ which, point });
      // Where it was, for one that has gone since.
      const e = was?.ends.slice(slot * 6, slot * 6 + 6);
      if (e?.length === 6) {
        at = matrixPoint(space, e);
        const tip = matrixPoint(space, [e[0]! + e[3]!, e[1]! + e[4]!, e[2]! + e[5]!]);
        out = tip.map((v, c) => v - at![c]!) as Vec3;
      } else missing = true;
    }
    at ??= [0, 0, 0];
    const own = matrixPoint(back, at), tip = matrixPoint(back, at.map((v, c) => v + out[c]!));
    const d = tip.map((v, c) => v - own[c]!), long = Math.sqrt(d.reduce((s, v) => s + v * v, 0)) || 1;
    ends.push(...own, ...d.map((v) => v / long));
    return { at, out };
  };
  const from: CableEnd = place(String(params.from ?? ""), "From", 0), to: CableEnd = place(String(params.to ?? ""), "To", 1);
  const via = vias.map((v, i) => ({ at: place(v.point, `Passes By ${i + 1}`, i + 2).at, ...(v.held && { held: true }) }));
  if (missing) return waiting ? { ask: { from, to, radius: 0 }, gone, waiting, space, ends, by: "" } : null;
  const number = (name: string, otherwise: number) => (Number.isFinite(params[name]) ? (params[name] as number) : otherwise);
  const ask: CableAsk = {
    from,
    to,
    via,
    ...(params.by === "length" ? { length: number("length", 0) * k } : { slack: number("slack", 20) / 100 }),
    radius: Math.max(0.0002, cableRadius(doc, id, space)),
    stiffness: number("stiffness", 0.5),
    hold: number("hold", 0.02 / k) * k,
    drop: number("drop", 0),
  };
  return { ask, gone, waiting, space, ends, by: settingsOf(params) };
}

/** Four corners of what some surfaces measure, brought into a cable's space: enough to know whether they moved, turned or grew. */
export function restMark(bodies: readonly Body[], back: ArrayLike<number>): number[] {
  const sum = Array.from({ length: 12 }, () => 0);
  for (const b of bodies) for (let c = 0; c < 4; c++) matrixPoint(back, b.marks.subarray(c * 3, c * 3 + 3) as unknown as number[]).forEach((v, i) => (sum[c * 3 + i]! += v / bodies.length));
  return sum;
}

/** Whether a cable has to settle again, and why; null when it lies as it would. `restAt`: where something it lies on stands now (null when that isn't known, or it isn't there). */
export function cableStale(doc: SceneDocument, now: CableNow, id: Id, restAt?: (node: Id, back: Matrix) => number[] | null | "gone"): string | null {
  const laid = laidOf(cableParams(doc, id));
  if (!laid) return "it was never laid";
  if (laid.by !== now.by) return "a setting changed";
  const k = metresPerUnit(doc);
  // A tenth of a millimetre, or as much of a turn as moves its plug's far end by that.
  const far = 1e-4 / k;
  if (laid.ends.length !== now.ends.length || now.ends.some((v, i) => Math.abs(v - laid.ends[i]!) > (i % 6 < 3 ? far : 5e-3))) return "an end moved";
  if (!restAt) return null;
  const back = matrixBack(now.space)!;
  for (const rest of laid.on) {
    const at = restAt(rest.node, back);
    if (at === "gone") return `${rest.name}, which it lay on, has gone`;
    if (at?.some((v, i) => Math.abs(v - rest.at[i]!) > far * 3)) return `${rest.name}, which it lies on, moved`;
  }
  return null;
}

const rounded = (v: number, k: number): number => {
  const step = k >= 1 ? 1e5 * k : 1e4;
  return Math.round(v * step) / step || 0;
};

/** How a line in the world, in metres, is kept: in the cable's own space, to a hundredth of a millimetre. */
export function lineKept(line: ArrayLike<number>, space: ArrayLike<number>, k: number): number[] {
  const back = matrixBack(space)!, out: number[] = [];
  for (let i = 0; i + 2 < line.length; i += 3) for (const v of matrixPoint(back, [line[i]!, line[i + 1]!, line[i + 2]!])) out.push(rounded(v, k));
  return out;
}
/** A kept line in the world, in metres. */
export function lineInWorld(line: readonly number[], space: ArrayLike<number>): Float64Array {
  const out = new Float64Array(line.length);
  for (let i = 0; i < line.length; i += 3) out.set(matrixPoint(space, [line[i]!, line[i + 1]!, line[i + 2]!]), i);
  return out;
}

/** A name as a cable keeps it, to say it by when the thing has gone. */
const called = (name: string): string => name.slice(0, 200);
/** What a scene keeps of a cable that was laid. `bodies`: what it was laid among, each under its node; `k`: metres to its unit; `name`: what a node is called. */
export function laidKept(now: CableNow, laid: Laid, bodies: readonly Body[], k: number, name: (id: Id) => string): CableLaid {
  const back = matrixBack(now.space)!;
  const short = (v: number) => rounded(v / k, k);
  return {
    line: lineKept(laid.line, now.space, k),
    length: short(laid.length),
    shortest: short(laid.shortest),
    holds: [short(laid.holds[0]), short(laid.holds[1])],
    ...(laid.taut && { taut: true }),
    on: laid.on.slice(0, MOST).map((id) => ({ node: id, name: called(name(id)), at: restMark(bodies.filter((b) => b.id === id), back).map((v) => rounded(v, k)) })),
    ...(laid.stuck.length && { stuck: laid.stuck.slice(0, 8).map((s) => ({ at: matrixPoint(back, s.at).map((v) => rounded(v, k)) as Vec3, by: s.id ? called(name(s.id)) : "" })) }),
    ends: now.ends.map((v, i) => (i % 6 < 3 ? rounded(v, k) : Math.round(v * 1e5) / 1e5 || 0)),
    by: now.by,
  };
}

/** A cable as something others lie on. */
export function cableBody(doc: SceneDocument, id: Id): Surface | null {
  const laid = laidOf(cableParams(doc, id)), space = cableSpace(doc, id);
  const radius = cableRadius(doc, id, space);
  return laid && radius > 0 ? tubeOf(id, lineInWorld(laid.line, space), radius) : null;
}

/** Lays one cable among bodies (each under its node's id), and answers what the scene is to keep; null while it can't be known where its ends are. */
export function laidAmong(doc: SceneDocument, sceneOf: SceneOf | undefined, id: Id, bodies: readonly Body[]): CableLaid | null {
  const now = cableNow(doc, sceneOf, id);
  if (!now || now.waiting) return null;
  return laidKept(now, layCable(now.ask, new Solids(bodies, reachOf(now.ask))), bodies, metresPerUnit(doc), (n) => doc.nodes[n]?.name ?? n);
}

/** The box a cable can come to: nothing outside it can be touched. `room`: so much more all round, for one whose ends are on their way. */
export function reachOf(ask: CableAsk, room = 0): { min: number[]; max: number[] } {
  const stops = [ask.from.at, ...(ask.via ?? []).map((v) => v.at), ask.to.at];
  let straight = 0;
  for (let i = 1; i < stops.length; i++) straight += Math.sqrt(stops[i]!.reduce((s: number, v, c) => s + (v - stops[i - 1]![c]!) ** 2, 0));
  // Out and back by half of what it has over the straight way; a slack one's shortest way may itself go round something.
  const by = Math.max(0.3, ask.length !== undefined ? (ask.length - straight) / 2 + 0.1 : 0.6 + straight * (0.6 + (ask.slack ?? 0))) + room;
  return { min: [0, 1, 2].map((c) => Math.min(...stops.map((s) => s[c]!)) - by), max: [0, 1, 2].map((c) => Math.max(...stops.map((s) => s[c]!)) + by) };
}

/** Whether one box holds another. */
export const holdsReach = (box: { min: readonly number[]; max: readonly number[] }, it: { min: readonly number[]; max: readonly number[] }): boolean => [0, 1, 2].every((c) => box.min[c]! <= it.min[c]! && box.max[c]! >= it.max[c]!);

export const laidPath = (doc: SceneDocument, id: Id): Path => `object:${doc.nodes[id]!.object}/base/params/laid`;

const said = (doc: SceneDocument, v: number): string => {
  const m = v * metresPerUnit(doc);
  return m < 1 ? `${Math.round(m * 1000) / 10} cm` : `${Math.round(m * 1000) / 1000} m`;
};
/** Where it couldn't be laid, in the scene: Max's axes, the scene's unit. */
export const stuckAt = (doc: SceneDocument, id: Id, at: Vec3): Vec3 => {
  const [x, y, z] = matrixPoint(cableSpace(doc, id), at), k = metresPerUnit(doc);
  return [x / k, -z / k, y / k];
};
/** What a cable lies on, by name: not what is only in its way. */
export function liesOn(doc: SceneDocument, laid: CableLaid): string[] {
  const inTheWay = new Set(laid.stuck?.map((s) => s.by));
  return laid.on.filter((r) => !r.node.includes(INSIDE) && !inTheWay.has(r.name)).map((r) => doc.nodes[r.node]?.name ?? r.name);
}
/** What to say of how a cable lies: to a person in its panel, to an agent. The first is what is wrong, when something is. */
export function cableSays(doc: SceneDocument, sceneOf: SceneOf | undefined, id: Id): { wrong: string[]; says: string[] } {
  const params = cableParams(doc, id), laid = laidOf(params);
  const wrong: string[] = [];
  const missing = (["from", "to"] as const).filter((e) => !params[e]);
  if (missing.length) wrong.push(`it has no point for ${missing.map((e) => (e === "from" ? "From" : "To")).join(" and ")}`);
  const now = cableNow(doc, sceneOf, id);
  for (const g of now?.gone ?? []) if (g.point) wrong.push(`${g.which}: the point has gone${laid ? ", and it stays where it was" : ""}`);
  if (!now && !missing.length) for (const e of ["from", "to"] as const) if (pointMatrix(doc, sceneOf, String(params[e])) === "gone") wrong.push(`${e === "from" ? "From" : "To"}: the point has gone`);
  if (!laid) return { wrong, says: wrong.length ? [] : ["it hasn't settled yet"] };
  if (laid.taut) wrong.push(`too short: it is taut at ${said(doc, laid.length)}, the shortest way between its ends${params.by === "length" ? `, and has ${said(doc, Number(params.length))}` : ""}`);
  for (const s of laid.stuck ?? []) wrong.push(`it couldn't be laid clear of ${s.by || "what is in its way"} at ${stuckAt(doc, id, s.at).map((v) => Math.round(v * 1000) / 1000).join(", ")}`);
  const lies = liesOn(doc, laid);
  const says = [`${said(doc, laid.length)} long, ${said(doc, laid.shortest)} the shortest way`, ...(lies.length ? [`lies on ${lies.join(", ")}`] : laid.stuck?.length ? [] : ["hangs free"])];
  return { wrong, says };
}

/** A cable's points as names, for a list or an agent. */
export const cableEnds = (doc: SceneDocument, sceneOf: SceneOf | undefined, id: Id): { from: string; to: string; via: string[] } => {
  const params = cableParams(doc, id);
  const name = (p: Value | undefined) => (typeof p === "string" && p ? pointName(doc, sceneOf, p) : "");
  return { from: name(params.from), to: name(params.to), via: viasOf(params).map((v) => name(v.point)) };
};

/** A cable's settings with the ids of its points changed, as a merge, a copy or a scene made of some objects has to. */
export function withPoints(params: Params, to: (id: Id) => Id): Params {
  const moved = (point: string) => {
    const [first, ...rest] = point.split(INSIDE);
    return [to(first!), ...rest].join(INSIDE);
  };
  const laid = params.laid as unknown as CableLaid | undefined;
  return {
    ...params,
    ...(typeof params.from === "string" && params.from && { from: moved(params.from) }),
    ...(typeof params.to === "string" && params.to && { to: moved(params.to) }),
    ...(Array.isArray(params.via) && { via: viasOf(params).map((v) => ({ ...v, point: moved(v.point) })) as unknown as Value }),
    ...(laid && { laid: { ...laid, on: laid.on.map((r) => ({ ...r, node: to(r.node) })) } as unknown as Value }),
  };
}

/** A cable's lengths in another unit: its line and what it was laid by with them. */
export function rescaledLaid(params: Params, k: number): void {
  const laid = laidOf(params);
  if (!laid) return;
  const all = (v: number[]) => v.map((n) => n * k);
  // `by` holds the settings as they were: read again from the scaled ones, which were the same if it was up to date.
  params.laid = { ...laid, line: all(laid.line), length: laid.length * k, shortest: laid.shortest * k, holds: all(laid.holds), on: laid.on.map((r) => ({ ...r, at: all(r.at) })), ...(laid.stuck && { stuck: laid.stuck.map((s) => ({ ...s, at: all(s.at) })) }), ends: laid.ends.map((v, i) => (i % 6 < 3 ? v * k : v)) } as unknown as Value;
}
export const settingsMark = settingsOf;

/** The nodes a cable can lie on: whatever is shown and has a surface, and the cables before it, which it lies over. What it lies on already carries it hidden too: put out of the way to work behind it, a desk drops nothing. */
export function layAmong(doc: SceneDocument, id: Id): { solids: Id[]; cables: Id[] } {
  const carries = new Set(laidOf(cableParams(doc, id))?.on.map((r) => r.node));
  const all = cablesOf(doc).map((n) => n.id);
  const before = all.slice(0, Math.max(0, all.indexOf(id)));
  const solids = Object.values(doc.nodes).filter((n) => n.id !== id && isSolid(doc, n) && (isShown(doc, n) || carries.has(n.id)));
  return { solids: solids.map((n) => n.id), cables: before.filter((c) => isShown(doc, doc.nodes[c]!) || carries.has(c)) };
}
/** Whether a node has a surface that cables lie on, shown or not; other cables apart. */
export function isSolid(doc: SceneDocument, n: SceneNode | undefined): boolean {
  const base = n?.object ? doc.objects[n.object]?.base : undefined;
  return !!base && !n!.note && !["light", "camera", "helper"].includes(base.kind) && !isCable(base) && n!.render?.renderable !== false;
}

/** A node's surfaces as bodies: `parts` by their own numbers, each with its matrix to the world in metres; `space`, the node's object space there. All tell where the whole of it stands. */
export function nodeBodies(node: Id, parts: readonly Omit<Surface, "id" | "marks">[], space: ArrayLike<number>): Body[] {
  const back = matrixBack(space);
  const [min, max] = [[Infinity, Infinity, Infinity], [-Infinity, -Infinity, -Infinity]];
  for (const { positions, matrix } of parts) {
    const m = back && matrix ? matrixTimes(back, matrix) : (back ?? matrix ?? null);
    for (let i = 0; i + 2 < positions.length; i += 3) {
      const x = positions[i]!, y = positions[i + 1]!, z = positions[i + 2]!;
      for (let c = 0; c < 3; c++) {
        const v = m ? m[c]! * x + m[c + 4]! * y + m[c + 8]! * z + m[c + 12]! : positions[i + c]!;
        if (v < min[c]!) min[c] = v;
        if (v > max[c]!) max[c] = v;
      }
    }
  }
  if (!(max[0]! >= min[0]!)) return [];
  const marks = [min, [max[0]!, min[1]!, min[2]!], [min[0]!, max[1]!, min[2]!], [min[0]!, min[1]!, max[2]!]].flatMap((p) => (back ? matrixPoint(space, p) : (p as Vec3)));
  return parts.map((p) => new Body({ ...p, id: node, marks }));
}

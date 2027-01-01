// Lays the open scene's cables off the page's thread (scene's cable/), among the surfaces the page sends it. One whose end is
// being moved is taken up where it lies and goes on from there, a frame's steps at a time, until it is let go and settles.
import { Body, type CableLaid, type CableNow, type Id, laidKept, layCable, lineInWorld, LiveCable, matrixBack, nodeBodies, ownPlugs, reachOf, restMark, Solids, tubeOf } from "@3js-studio/scene";

import type { Among, CableAnswer, CableAskMessage, LayAsk, SentBody } from "./cableMessage.ts";

const geometries = new Map<string, { positions: ArrayLike<number>; index: ArrayLike<number> | null }>();
/** Bodies by what they are and where they stand, for the next cable that asks for the same: the last ones asked for are kept. */
const kept = new Map<string, Body[]>();
const KEPT = 400;

const partsOf = ({ parts }: SentBody) => parts.flatMap(({ geometry, matrix }) => (geometries.has(geometry) ? [{ ...geometries.get(geometry)!, matrix }] : []));
/** A node's bodies, each read where it stands: one that was moved there gives other last digits, and the same scene is to give the same line. */
function bodiesOf(sent: SentBody): Body[] {
  const key = JSON.stringify(sent);
  const had = kept.get(key);
  if (had) kept.delete(key);
  const bodies = had ?? nodeBodies(sent.node, partsOf(sent), sent.space);
  kept.set(key, bodies);
  if (kept.size > KEPT) kept.delete(kept.keys().next().value!);
  return bodies;
}
const allOf = ({ bodies, cables }: Among): Body[] => [...bodies.flatMap(bodiesOf), ...cables.map((c) => new Body(tubeOf(c.node, c.line, c.radius)))];

/** Whether a cable lies as it would: what it lies on is where it was, and nothing else has come into it. */
function lies({ now, among, k }: LayAsk, laid: CableLaid, bodies: readonly Body[]): boolean {
  const back = matrixBack(now.space)!;
  for (const rest of laid.on) {
    const own = bodies.filter((b) => b.id === rest.node);
    if (!own.length || restMark(own, back).some((v, i) => Math.abs(v - rest.at[i]!) > 3e-4 / k)) return false;
  }
  // It couldn't be laid clear of something, which may be what moved.
  if (laid.stuck?.length) return false;
  const { ask } = now, r = ask.radius;
  const on = new Set(laid.on.map((rest) => rest.node));
  const others = new Solids(bodies.filter((b) => !on.has(b.id)), reachOf(ask));
  others.leaveOut(ownPlugs(others, [ask.from, ask.to], Math.max(...laid.holds) * k, r));
  const line = lineInWorld(laid.line, now.space);
  // What its plugs hold is in its sockets.
  const [lead, tail] = [laid.holds[0] * k + 0.01, (laid.length - laid.holds[1]) * k - 0.01];
  let run = 0;
  for (let i = 3; i < line.length; i += 3) {
    const d = [0, 1, 2].map((c) => line[i + c]! - line[i - 3 + c]!);
    const long = Math.hypot(...d), n = Math.max(1, Math.ceil(long / Math.max(r, 0.002)));
    for (let s = 0; s < n; s++) {
      const at = run + (long * s) / n;
      if (at > lead && at < tail && others.distance(line[i - 3]! + (d[0]! * s) / n, line[i - 2]! + (d[1]! * s) / n, line[i - 1]! + (d[2]! * s) / n, r) < r * 0.95) return false;
    }
    run += long;
  }
  return true;
}

/** A cable being moved. */
interface Taken extends LayAsk {
  live: LiveCable;
  moving: Id[];
  /** The bodies that move, in the order the solver lists them. */
  loose: Id[];
  line: Float64Array;
  /** How long a step of it takes, in milliseconds. */
  step: number;
}
const taken = new Map<Id, Taken>();

const settled = (ask: LayAsk, now: CableNow) => {
  const bodies = allOf(ask.among);
  return laidKept(now, layCable(now.ask, new Solids(bodies, reachOf(now.ask))), bodies, ask.k, (n) => ask.names[n] ?? n);
};

const post = (answer: CableAnswer, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(answer, transfer);

function run(ask: CableAskMessage): void {
  if (ask.kind === "geometry") return void geometries.set(ask.id, ask);
  if (ask.kind === "forget") {
    for (const id of ask.ids) geometries.delete(id);
    for (const key of [...kept.keys()]) if (ask.ids.some((id) => key.includes(id))) kept.delete(key);
    return;
  }
  if (ask.kind === "drop") return void taken.delete(ask.cable);
  const { turn, cable } = ask;
  if (ask.kind === "lay") {
    taken.delete(cable);
    if (ask.unless && lies(ask, ask.unless, allOf(ask.among))) return post({ kind: "same", turn, cable });
    const laid = settled(ask, ask.now);
    return post(ask.unless && JSON.stringify(laid) === JSON.stringify(ask.unless) ? { kind: "same", turn, cable } : { kind: "laid", turn, cable, laid });
  }
  if (ask.kind === "take") {
    const moving = new Set(ask.moving);
    // What moves is its own, to move; the rest is shared with the cables that lie still.
    const bodies = [...ask.among.bodies.flatMap((b) => (moving.has(b.node) ? nodeBodies(b.node, partsOf(b), b.space) : bodiesOf(b))), ...ask.among.cables.map((c) => new Body(tubeOf(c.node, c.line, c.radius)))];
    const solids = new Solids(bodies, ask.among.reach, (id) => moving.has(id));
    const live = new LiveCable(ask.now.ask, ask.laid, solids);
    taken.set(cable, { ...ask, live, moving: ask.moving, loose: solids.loose().map((b) => b.id), line: ask.laid.line, step: 1 });
    return;
  }
  const it = taken.get(cable);
  if (!it) return post({ kind: "failed", turn, cable, error: "" });
  if (ask.kind === "follow") {
    const matrices = new Map(ask.moves.map((m) => [m.node, m.parts.map((p) => p.matrix)]));
    const next = new Map<Id, number>();
    const moves = it.loose.map((id) => {
      const k = next.get(id) ?? 0;
      next.set(id, k + 1);
      return matrices.get(id)?.[k] ?? null;
    });
    for (const m of ask.moves) {
      const at = it.among.bodies.findIndex((b) => b.node === m.node);
      if (at >= 0) it.among.bodies[at] = m;
    }
    const { from, to } = ask.now.ask;
    // As many steps as a frame has time for.
    const steps = Math.max(5, Math.min(20, Math.round(9 / it.step)));
    const started = performance.now();
    const line = it.live.follow(from, to, steps, moves, ask.calm);
    it.step += ((performance.now() - started) / steps - it.step) * 0.3;
    let moved = line.length === it.line.length ? 0 : Infinity;
    for (let i = 0; i < line.length && moved < Infinity; i++) moved = Math.max(moved, Math.abs(line[i]! - it.line[i]!));
    it.line = line.slice();
    it.now = ask.now;
    return post({ kind: "line", turn, cable, line, moved, ends: ask.now.ends }, [line.buffer as ArrayBuffer]);
  }
  taken.delete(cable);
  const laid = it.live.settle();
  const bodies = allOf(it.among);
  // Pulled through something, or past its length: laid anew.
  post({ kind: "laid", turn, cable, laid: laid ? laidKept(ask.now, laid, bodies, it.k, (n) => it.names[n] ?? n) : settled(it, ask.now) });
}

self.onmessage = (e: MessageEvent<CableAskMessage>) => {
  try {
    run(e.data);
  } catch (error) {
    console.error("A cable couldn't be laid:", error);
    if ("turn" in e.data) post({ kind: "failed", turn: e.data.turn, cable: e.data.cable, error: error instanceof Error ? error.message : String(error) });
  }
};

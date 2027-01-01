// Lays a cable: two ends and a length in, the line it comes to rest in out. The shortest clear way between the ends is found
// first, the cable is put along it and let out to its real length while it falls, sways and lies down. The same ask over the
// same solids gives the same line, to the last digit. Metres, y up; no three.js, no DOM.

import { Chain, type End, type Step } from "./chain.ts";
import { far, Room, route } from "./route.ts";
import { crosses, facing, nearest, nearRoom, onTriangle, Solids } from "./solids.ts";

type P = readonly number[];

export interface CableEnd {
  at: P;
  /** The way the cable leaves here; an end without one is free to turn. */
  out?: P | null;
}
export interface CableAsk {
  from: CableEnd;
  to: CableEnd;
  /** The places it passes by on its way, in order; `held` for one that carries it, as a clip or a hook does. */
  via?: readonly { at: P; held?: boolean }[];
  /** Its length, end to end; or how much more than the shortest way it has, as a share of that. */
  length?: number;
  slack?: number;
  /** Half its thickness. */
  radius: number;
  /** From 0, a chain, to 1, a stiff mains lead. */
  stiffness?: number;
  /** How far its plugs hold it straight. */
  hold?: number;
  /** Another way it might have fallen. */
  drop?: number;
}
export interface Laid {
  /** Its points, x y z each, both ends included. */
  line: Float64Array;
  /** How long it is, and the shortest way between its ends with room for its thickness. */
  length: number;
  shortest: number;
  /** How far each end is held straight by its plug. */
  holds: [number, number];
  /** Too short for its ends: drawn straight along the shortest way. */
  taut: boolean;
  /** The surfaces it touches, by their ids. */
  on: string[];
  /** Where it couldn't be laid: what is in its way there, and where. */
  stuck: { at: [number, number, number]; id: string | null }[];
}

const GRIP = 0.5;
/** What is taken where an ask leaves it out. */
const HOLD = 0.02, SLACK = 0.15, STIFFNESS = 0.5;
/** No plug holds more than this straight, whatever is asked: the longest stretch that is looked along for room. */
const HOLD_MOST = 1;
/** The most a plug or its sleeve measures. */
const PLUG = 0.12;
const cbrt = (v: number): number => {
  if (!(v > 0)) return 0;
  let x = v > 1 ? v : 1;
  for (let i = 0; i < 60; i++) x -= (x * x * x - v) / (3 * x * x);
  return x;
};
/** The length a cable carries its own weight straight, by its stiffness: about 6 cm for the lead of a lamp, and more for a thicker one, as stiffness grows faster with thickness than weight does. */
export const stiffLength = (stiffness: number, radius: number): number => 0.12 * Math.min(1, Math.max(0, stiffness)) * cbrt((radius * radius) / 9e-6);

const unit = (v: P | null | undefined): P | null => {
  if (!v) return null;
  const l = far([0, 0, 0], v);
  return l > 1e-9 ? [v[0]! / l, v[1]! / l, v[2]! / l] : null;
};
const along = (p: P, d: P | null, by: number): P => (d ? [p[0]! + d[0]! * by, p[1]! + d[1]! * by, p[2]! + d[2]! * by] : p);

/** The points a cable is worked out at: close enough for its bends, and no more than can be worked out in time. */
export const spacing = (radius: number, length: number): number => Math.max(0.0075, radius * 2.4, length / 480);

/** The plugs and sleeves an end leaves from: small things the held stretch is in or touches, which the cable never lies on. */
export function ownPlugs(solids: Solids, ends: readonly CableEnd[], hold: number, r: number): number[] {
  const near = nearRoom(), out = new Set<number>();
  solids.leaveOut([]);
  for (const { at, out: way } of ends) {
    const q = along(at, unit(way), hold), reach = r * 2;
    solids.near(Math.min(at[0]!, q[0]!) - reach, Math.min(at[1]!, q[1]!) - reach, Math.min(at[2]!, q[2]!) - reach, Math.max(at[0]!, q[0]!) + reach, Math.max(at[1]!, q[1]!) + reach, Math.max(at[2]!, q[2]!) + reach, near);
    for (let t = 0; t < near.count; t++) if (solids.bodies[near.of[t]!]!.size < PLUG) out.add(near.of[t]!);
  }
  return [...out];
}

/** Where an end's plug lets go: as far as it holds, and on until there is room for the cable, for a plug or a socket's rim deeper than that. */
function leaves(room: Room, end: CableEnd, hold: number, r: number): { end: End; hold: number; clear: number } {
  const out = unit(end.out);
  if (!out) return { end: { at: end.at, out }, hold: 0, clear: room.clear(end.at[0]!, end.at[1]!, end.at[2]!, r * 1.5) };
  const near = nearRoom();
  /** Whether the held stretch goes into something: a surface met from its front. Out of the socket it starts in, it may. */
  const through = (p: P, q: P): boolean => {
    room.solids.near(Math.min(p[0]!, q[0]!), Math.min(p[1]!, q[1]!), Math.min(p[2]!, q[2]!), Math.max(p[0]!, q[0]!), Math.max(p[1]!, q[1]!), Math.max(p[2]!, q[2]!), near);
    for (let t = 0; t < near.count; t++) if (crosses(p[0]!, p[1]!, p[2]!, q[0]!, q[1]!, q[2]!, near.at, t * 9) && facing(near.at, t * 9, out) < 0) return true;
    return false;
  };
  let best = { end: { at: along(end.at, out, hold), out }, hold, clear: -1 };
  // As far as it holds; past that, for a socket deeper than its plug; or less, where there is a wall right behind.
  const tries: number[] = [];
  for (let more = 0; more <= 0.06; more += 0.0025) tries.push(hold + more);
  for (let less = hold - 0.0025; less > 0.0024; less -= 0.0025) tries.push(less);
  let blocked = false;
  for (const by of tries) {
    if (by > hold && blocked) continue;
    const at = along(end.at, out, by);
    if (through(along(end.at, out, Math.min(by, r)), at)) {
      if (by >= hold) blocked = true;
      continue;
    }
    const clear = room.clear(at[0]!, at[1]!, at[2]!, r * 1.5);
    if (clear > best.clear + 1e-9) best = { end: { at, out }, hold: by, clear };
    if (clear >= r) return best;
  }
  return best;
}

/** What a cable is laid by: its ends past their plugs, the way between them, and what stands against it. */
interface Plan {
  room: Room;
  /** A hair more than its radius, so that it lies on things rather than in them once its line is rounded and drawn. */
  r: number;
  /** The room it is laid with: less than its thickness where an end has no more. */
  thin: number;
  from: { end: End; hold: number };
  to: { end: End; hold: number };
  way: P[];
  pins: P[];
  /** Nothing leads from one end to the other. */
  blocked: boolean;
  stuck: Laid["stuck"];
}

const spot = (p: P): [number, number, number] => [p[0]!, p[1]!, p[2]!];

function plan(ask: CableAsk, solids: Solids): Plan {
  const r = ask.radius + 0.0002;
  const room = new Room(solids);
  const hold = Math.min(HOLD_MOST, Math.max(0, ask.hold ?? HOLD));
  solids.leaveOut(ownPlugs(solids, [ask.from, ask.to], hold, r));
  const a = leaves(room, ask.from, hold, r), b = leaves(room, ask.to, hold, r);
  const stuck: Laid["stuck"] = [];
  const nameAt = (p: P, q: P, upTo: number): string | null => {
    const { surface } = room.along(p[0]!, p[1]!, p[2]!, q[0]!, q[1]!, q[2]!, upTo);
    return surface < 0 ? null : solids.name(surface);
  };
  // An end with no room for the cable, even past its plug, is laid as thin as the room it has, and told.
  let thin = r;
  for (const end of [a, b])
    if (end.clear < r) {
      stuck.push({ at: spot(end.end.at), id: nameAt(end.end.at, end.end.at, r * 1.5) });
      thin = Math.min(thin, Math.max(r * 0.1, end.clear * 0.98));
    }
  const stops = [a.end.at, ...(ask.via ?? []).map((v) => v.at), b.end.at];
  const straight = stops.slice(1).reduce((sum, p, i) => sum + far(stops[i]!, p), 0);
  const limit = Math.max(straight * 3, straight + 2.5, ask.length ?? 0);
  const way: P[] = [stops[0]!];
  let blocked = false;
  for (let i = 1; i < stops.length; i++) {
    const found = route(room, stops[i - 1]!, stops[i]!, thin, limit);
    if (found.way) way.push(...found.way.slice(1));
    else {
      blocked = true;
      stuck.push({ at: spot(found.nearest), id: nameAt(found.nearest, stops[i]!, r) });
      way.push(stops[i]!);
    }
  }
  return { room, r, thin, from: a, to: b, way, pins: stops.slice(1, -1).filter((_, i) => ask.via![i]!.held), blocked, stuck };
}

/** A chain along the way, pulled tight round what it passes: that is its shortest way. */
function tight(plan: Plan, ask: CableAsk): Chain {
  const { way, blocked, room, thin, from, to, pins } = plan;
  const plugs = from.hold + to.hold;
  // As many points as its real length asks for: along the shortest way they stand closer than they will.
  const long = way.slice(1).reduce((sum, p, i) => sum + far(way[i]!, p), 0);
  const wanted = ask.length ?? long * (1 + (ask.slack ?? SLACK)) + plugs;
  // With no way through, it hangs as if nothing were there: seen, and said, rather than missing.
  const chain = new Chain(blocked ? new Solids([]) : room.solids, thin, from.end, to.end, way, (spacing(ask.radius, wanted) * 4 * long) / Math.max(long, wanted - plugs, 1e-6), ask.drop ?? 0, pins);
  chain.self = false;
  if (way.length > 2) {
    let before = chain.length;
    for (let i = 0; i < 240; i++) {
      chain.step({ fall: 0, keep: 0.5, stiff: 0, grip: 0, length: chain.length * 0.985 });
      if (i <= 20 || i % 10) continue;
      const now = chain.length;
      if (before - now < before * 2e-4) break;
      before = now;
    }
    chain.still();
  }
  return chain;
}

export function layCable(ask: CableAsk, solids: Solids): Laid {
  const p = plan(ask, solids);
  const plugs = p.from.hold + p.to.hold;
  const chain = tight(p, ask);
  const shortest = chain.length;
  const asked = ask.length === undefined ? shortest * (1 + Math.max(0, ask.slack ?? SLACK)) : ask.length - plugs;
  // No slack at all is as long as its way, and nothing is wrong with that.
  const taut = ask.length !== undefined && asked < shortest * 1.0005;
  const length = Math.max(asked, shortest * 1.0005);
  const step: Step = { fall: 0.0004, keep: 0.9, stiff: stiffLength(ask.stiffness ?? STIFFNESS, ask.radius), grip: GRIP, length };
  settle(chain, shortest, step);
  return laid(chain, ask, p, { length: length + plugs, shortest: shortest + plugs, taut });
}

/** What came of it: its line, what it lies on, and where it went wrong. */
function laid(chain: Chain, ask: CableAsk, { room, r, blocked, stuck, from, to }: Omit<Plan, "way" | "pins" | "thin">, lengths: Pick<Laid, "length" | "shortest" | "taut">): Laid {
  const line = fewer(whole(chain, ask), 0.0001);
  const wrong = [...stuck, ...inside(line, room, r, from.hold, to.hold)];
  // What is in its way counts with what it lies on: moved off, the cable is to be laid again.
  const touched = blocked ? [] : [...chain.touched].map((i) => chain.solids.name(i));
  const on = [...new Set([...touched, ...wrong.flatMap((s) => (s.id ? [s.id] : []))])].sort();
  return { line, ...lengths, holds: [from.hold, to.hold], on, stuck: wrong };
}

/** A cable whose ends move: the same chain, taken on from where it lies by as many steps as there is time for. */
export class LiveCable {
  readonly #ask: CableAsk;
  readonly #chain: Chain;
  readonly #room: Room;
  readonly #holds: readonly [number, number];
  readonly #length: number;
  readonly #step: Step;

  /** `line`, `length` and `holds` as it was laid; `ask` with its ends where they were then. `solids` may hold things that move with the ends. */
  constructor(ask: CableAsk, { line, length, holds }: Pick<Laid, "line" | "length" | "holds">, solids: Solids) {
    this.#ask = { ...ask };
    this.#room = new Room(solids);
    this.#holds = holds;
    const r = ask.radius + 0.0002;
    solids.leaveOut(ownPlugs(solids, [ask.from, ask.to], Math.max(HOLD, ...holds), r));
    const points = without(line, holds);
    this.#length = length - holds[0] - holds[1];
    const [from, to] = this.#ends(ask.from, ask.to);
    points[0] = from.at;
    points[points.length - 1] = to.at;
    const pins = (ask.via ?? []).filter((v) => v.held).map((v) => points.reduce((best, p) => (far(p, v.at) < far(best, v.at) ? p : best)));
    this.#chain = new Chain(solids, r, from, to, points, spacing(ask.radius, length), ask.drop ?? 0, pins);
    this.#chain.self = this.#length > this.#chain.length * 0.5 && this.#length > far(from.at, to.at) * 1.05;
    this.#step = { fall: 0.0006, keep: 0.9, stiff: stiffLength(ask.stiffness ?? STIFFNESS, ask.radius), grip: GRIP, length: this.#length };
    this.#chain.prime(this.#step, 30);
  }
  #ends(from: CableEnd, to: CableEnd): [End, End] {
    const end = (e: CableEnd, hold: number): End => {
      const out = unit(e.out);
      return { at: along(e.at, out, hold), out };
    };
    return [end(from, this.#holds[0]), end(to, this.#holds[1])];
  }

  /** Takes the ends, and the things that move, to where they are now, over so many steps; answers the line. `moves`: where each thing that moves stands, by its place in the solids' list of them. `calm`, from 0 to 1, takes the swing out of one that was let go. */
  follow(from: CableEnd, to: CableEnd, steps: number, moves: readonly (ArrayLike<number> | null)[] = [], calm = 0): Float64Array {
    const chain = this.#chain;
    const [a, b] = this.#ends(from, to);
    const [a0, b0] = [chain.from, chain.to];
    const bodies = chain.solids.loose();
    const were = bodies.map((body) => Array.from(body.matrix));
    const moving = moves.some((m, i) => m && were[i] && Array.from(m).some((v, k) => v !== were[i]![k]));
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      chain.from = i === steps ? a : between(a0, a, t);
      chain.to = i === steps ? b : between(b0, b, t);
      if (moving) {
        moves.forEach((m, k) => m && bodies[k]?.move(i === steps ? m : were[k]!.map((v, c) => v + (m[c]! - v) * t)));
        chain.look();
      }
      const least = far(chain.from.at, chain.to.at) * 1.0005;
      chain.step({ ...this.#step, ...(calm > 0 && { fall: 0.0004, keep: this.#step.keep * (1 - calm) }), length: Math.max(this.#length, least) });
    }
    if (moving) for (const body of bodies) body.rest();
    this.#ask.from = from;
    this.#ask.to = to;
    return whole(chain, this.#ask);
  }

  /** Lets it come to rest where it is, and answers as `layCable` does; null when it was pulled through something or has no length left, and has to be laid anew. */
  settle(): Laid | null {
    const chain = this.#chain;
    rest(chain, { ...this.#step, fall: 0.0004 }, 500, 1.5e-5);
    if (chain.length > this.#length * 1.003 || chain.crossed()) return null;
    const r = this.#ask.radius + 0.0002;
    const p = plan(this.#ask, chain.solids);
    if (p.blocked || p.stuck.length) return null;
    const plugs = this.#holds[0] + this.#holds[1];
    const shortest = Math.min(tight(p, this.#ask).length + p.from.hold + p.to.hold, this.#length + plugs);
    return laid(chain, this.#ask, { room: this.#room, r, blocked: false, stuck: [], from: { end: chain.from, hold: this.#holds[0] }, to: { end: chain.to, hold: this.#holds[1] } }, { length: this.#length + plugs, shortest, taut: false });
  }
}

/**
 * A line with its ends brought to where they are now, the rest of it hardly moved: a frame's worth of catching up, for one worked
 * out from where they were a moment ago. It knows of nothing it lies on.
 */
export function leanTo(line: ArrayLike<number>, from: P, to: P): Float64Array {
  const out = Float64Array.from(line as ArrayLike<number>);
  const n = out.length / 3;
  for (const [at, first] of [[from, true], [to, false]] as const) {
    const o = first ? 0 : (n - 1) * 3;
    const d = [at[0]! - out[o]!, at[1]! - out[o + 1]!, at[2]! - out[o + 2]!];
    const by = far([0, 0, 0], d);
    if (by < 1e-7) continue;
    const reach = Math.max(0.1, by * 4);
    let run = 0;
    for (let i = 0; i < n; i++) {
      const k = (first ? i : n - 1 - i) * 3, before = (first ? i - 1 : n - i) * 3;
      if (i) run += far([line[k]!, line[k + 1]!, line[k + 2]!], [line[before]!, line[before + 1]!, line[before + 2]!]);
      if (run >= reach) break;
      const w = (1 - run / reach) * (1 - run / reach);
      for (let c = 0; c < 3; c++) out[k + c]! += d[c]! * w;
    }
  }
  return out;
}

const between = (a: End, b: End, t: number): End => ({
  at: [0, 1, 2].map((c) => a.at[c]! + (b.at[c]! - a.at[c]!) * t),
  out: a.out && b.out ? (unit([0, 1, 2].map((c) => a.out![c]! + (b.out![c]! - a.out![c]!) * t)) ?? b.out) : b.out,
});

/** A saved line's points between its plugs: the held stretches, however many points they kept, are given back by their length. */
function without(line: ArrayLike<number>, holds: readonly [number, number]): P[] {
  const points: P[] = [];
  for (let i = 0; i + 2 < line.length; i += 3) points.push([line[i]!, line[i + 1]!, line[i + 2]!]);
  const cut = (list: P[], hold: number): P[] => {
    let left = hold;
    for (let i = 1; i < list.length; i++) {
      const d = far(list[i - 1]!, list[i]!);
      if (d > left + 1e-9) return [left > 1e-9 ? along(list[i - 1]!, unit([0, 1, 2].map((c) => list[i]![c]! - list[i - 1]![c]!)), left) : list[i - 1]!, ...list.slice(i)];
      left -= d;
    }
    return list.slice(-2);
  };
  return cut(cut(points, holds[0]).reverse(), holds[1]).reverse();
}

/** Lets the chain out from its shortest to its length while it falls, then lets it come to rest, at a coarse spacing first and twice finer after. */
function settle(chain: Chain, from: number, step: Step): void {
  const slack = step.length - from;
  chain.self = slack > chain.r * 12;
  const out = slack > 1e-6 ? Math.min(260, 60 + Math.ceil(slack / 0.002)) : 0;
  for (let i = 0; i < out; i++) chain.step({ fall: 0.001, keep: 0.92, stiff: Math.max(step.stiff, 0.05), grip: 0.12, sway: 0.0006, length: from + (slack * (i + 1)) / out });
  // Hanging free it swings longer, with nothing to rub it still, and each step of it is worked out sooner.
  const most = (lying: number, free: number) => (chain.touched.size ? lying : free);
  rest(chain, { ...step, fall: 0.001, keep: 0.92 }, most(240, 400), 6e-5);
  chain.finer();
  rest(chain, { ...step, fall: 0.0006 }, most(200, 300), 4e-5);
  chain.finer();
  rest(chain, step, most(160, 260), 1.5e-5);
}

/** Steps until nothing moves more than `least`, or for so many steps. */
function rest(chain: Chain, step: Step, most: number, least: number): void {
  let calm = 0;
  for (let i = 0; i < most; i++) {
    // The last of its swing is taken out little by little, so that it comes to rest rather than nearly.
    chain.step({ ...step, keep: step.keep * (1 - (0.5 * i * i) / (most * most)) });
    calm = chain.moved < least ? calm + 1 : 0;
    if (calm > 8) return;
  }
}

/** The line with the ends its plugs hold. */
function whole(chain: Chain, ask: CableAsk): Float64Array {
  const line = chain.line();
  const lead = far(ask.from.at, line) > 1e-9, tail = far(ask.to.at, line.subarray(line.length - 3)) > 1e-9;
  const out = new Float64Array(line.length + (lead ? 3 : 0) + (tail ? 3 : 0));
  if (lead) out.set(ask.from.at);
  out.set(line, lead ? 3 : 0);
  if (tail) out.set(ask.to.at, out.length - 3);
  return out;
}

/** The line with only the points it needs: none left out is farther from it than the tolerance (Douglas and Peucker's way). */
function fewer(line: Float64Array, tolerance: number): Float64Array {
  const n = line.length / 3;
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const parts: [number, number][] = [[0, n - 1]];
  while (parts.length) {
    const [a, b] = parts.pop()!;
    let worst = tolerance * tolerance, at = -1;
    for (let i = a + 1; i < b; i++) {
      onTriangle(line[i * 3]!, line[i * 3 + 1]!, line[i * 3 + 2]!, [...line.subarray(a * 3, a * 3 + 3), ...line.subarray(b * 3, b * 3 + 3), ...line.subarray(b * 3, b * 3 + 3)], 0);
      const x = line[i * 3]! - nearest.x, y = line[i * 3 + 1]! - nearest.y, z = line[i * 3 + 2]! - nearest.z;
      const d = x * x + y * y + z * z;
      if (d > worst) {
        worst = d;
        at = i;
      }
    }
    if (at < 0) continue;
    keep[at] = 1;
    parts.push([a, at], [at, b]);
  }
  return line.filter((_, i) => keep[Math.floor(i / 3)]);
}

/** The worst place of each run that ended up nearer to something than the cable is thick, outside what its plugs hold. */
function inside(line: Float64Array, room: Room, r: number, lead: number, tail: number): Laid["stuck"] {
  const out: Laid["stuck"] = [];
  let worst = Infinity, at: P | null = null, name: string | null = null;
  const end = () => {
    if (at) out.push({ at: spot(at), id: name });
    worst = Infinity;
    at = null;
  };
  const points = without(line, [lead, tail]);
  for (let i = 1; i < points.length; i++) {
    const p = points[i - 1]!, q = points[i]!;
    const { distance, surface } = room.along(p[0]!, p[1]!, p[2]!, q[0]!, q[1]!, q[2]!, r * 0.8);
    if (surface < 0) end();
    else if (distance < worst) {
      worst = distance;
      at = [0, 1, 2].map((c) => (p[c]! + q[c]!) / 2);
      name = room.solids.name(surface);
    }
  }
  end();
  return out;
}

// Inverse kinematics: the angles, and the lengths of parts that slide, that bring the end of a chain of joints to a point, and, if asked, facing a way. A plain
// function on numbers, so a game, the studio's views and an agent's tool share it: no three.js, no document needed.
//
// It looks for the pose that leaves the end nearest to the point, by Newton's steps on the squared distance, held within the
// limits, starting from the pose the chain is in: the answer is the nearest pose in the way it already bends, so a target
// drawn along a path never makes an arm flip over. Among poses as near, the one closest to `rest` is taken, which says which
// way an elbow bends when an arm comes back from being straight. The same input always gives the same answer.
//
// Lengths are the caller's and axes are the document's (Y up), whatever frame the first link stands in.
import type { Id, Quat, SceneDocument, Vec3 } from "./document.ts";
import { interfaceOf, pathsOf } from "./interface.ts";
import { angleAt, axisToWorld, drivenHinge, isLimited, jointInput, jointPath, jointValue, type TurnTable, turnTable, valueAt } from "./joints.ts";

/** Where something's own X, Y and Z point. */
export type Axes = [Vec3, Vec3, Vec3];
const OWN: Axes = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];

/** One link: where it stands in the one before it, and how it turns or slides there. */
export interface IkLink {
  position: Vec3;
  /** Its rotation with its joint at 0°, a quaternion; with one that slides, as it is, and `position` is where it stands at 0. */
  rotation: Quat;
  scale?: Vec3;
  /** The joint that turns it, by its place in the chain's `joints`, about `axis`, one long, in the link's own axes. */
  joint?: number;
  axis?: Vec3;
  /** It slides along `axis`, which is then in the axes of the link before it, as far as the joint's value. */
  slides?: boolean;
  /** Where the joint's value isn't the angle, or the length, itself: values with their angles, along straight lines between them. */
  table?: TurnTable;
}
/** What there is to turn or slide: an angle in degrees, a length, or an input's value where the links it turns say so by tables. It may turn several links, as parallel bars do. */
export interface IkJoint {
  key: string;
  from: number;
  to: number;
}
export interface IkChain {
  links: IkLink[];
  joints: IkJoint[];
}
export interface IkAsk {
  /** Where the end should come. */
  target: Vec3;
  /** The end: a point in the last link's own space; its pivot unless given. */
  end?: Vec3;
  /** The way the end should face, and which way of the last link's own that is (its Y unless given). It gives way to reaching the point. */
  direction?: Vec3;
  facing?: Vec3;
  /** How the end should stand turned, in place of one way to face: where the last link's own three axes should point, each one long. With `facing`, that way of its own comes first, and the turn about it after. */
  turned?: Axes;
  /** Only the turn counts, wherever that takes the end; `target` is then not looked at. */
  aimOnly?: boolean;
  /** The pose the chain is in, by joint key: where it starts from. Zero, or the nearest limit, for one left out. */
  pose?: Record<string, number>;
  /** The pose to stay close to where there is a choice: the one it is in, unless given (in a drag, the one the drag began in). */
  rest?: Record<string, number>;
  /** The most any link turns in this answer, in degrees: a drag's, called again until it is there. The answer then says `settled: false`. What only slides goes all the way. */
  most?: number;
  /** Tries other poses too when this one's way of bending doesn't reach: for one answer by itself, not in a drag, which would jump. */
  search?: boolean;
  /** How near counts as reached; a ten-thousandth of the chain's length unless given. */
  tolerance?: number;
}
export interface IkAnswer {
  /** Every joint's value, within its limits. */
  values: Record<string, number>;
  /** Where the end is then, and how far that is from the target. */
  end: Vec3;
  distance: number;
  reached: boolean;
  /** How far the end is from facing the way asked, or, with no way to face, from standing turned so, in degrees. */
  off?: number;
  /** The joints standing at one of their limits; one that can't turn at all isn't among them. */
  atLimit: string[];
  /** Whether it is where it was going: false when `most` cut it short. */
  settled: boolean;
}

const RAD = Math.PI / 180;
/**
 * The weights of facing and of staying close to `rest`, beside the distance as a share of the chain's length. `rest` pulls
 * harder first, which finds the way there in a few steps, then so little that it holds the end off by next to nothing.
 */
const FACING = 0.01;
/** Of a turn asked for with a way to face, how much the turn counts beside the way, both squared. */
const ABOUT = 1e-3;
const RESTING = [1e-2, 3e-4];
/** The most a joint turns in one step of the search, in radians: further, a step can land in another way of bending. */
const STEP = 0.35;

// The arithmetic is written out in place: a drag asks for a pose every frame, and arrays made on the way were most of its time.

/** v turned by a quaternion, in place; by its reverse with `back` -1. */
function turn(q: readonly number[], v: number[], back = 1): void {
  const x = v[0]!, y = v[1]!, z = v[2]!;
  const a = q[0]! * back, b = q[1]! * back, c = q[2]! * back, w = q[3]!;
  const tx = 2 * (b * z - c * y), ty = 2 * (c * x - a * z), tz = 2 * (a * y - b * x);
  v[0] = x + w * tx + b * tz - c * ty;
  v[1] = y + w * ty + c * tx - a * tz;
  v[2] = z + w * tz + a * ty - b * tx;
}
/** v times a scale, and v plus an offset, in place. */
function scaled(v: number[], s: readonly number[] | undefined): void {
  if (!s) return;
  v[0]! *= s[0]!;
  v[1]! *= s[1]!;
  v[2]! *= s[2]!;
}
function moved(v: number[], by: readonly number[]): void {
  v[0]! += by[0]!;
  v[1]! += by[1]!;
  v[2]! += by[2]!;
}
/** v plus so many times a vector, in place. */
function along(v: number[], by: readonly number[], times: number): void {
  v[0]! += by[0]! * times;
  v[1]! += by[1]! * times;
  v[2]! += by[2]! * times;
}
const dot = (a: readonly number[], b: readonly number[]) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
/** a · (b × c) */
const triple = (a: readonly number[], b: readonly number[], c: readonly number[]) => a[0]! * (b[1]! * c[2]! - b[2]! * c[1]!) + a[1]! * (b[2]! * c[0]! - b[0]! * c[2]!) + a[2]! * (b[0]! * c[1]! - b[1]! * c[0]!);

/** The chain at a pose: each link's turn, how far it has slid, and how fast it goes with its joint's value, in radians or lengths a unit. */
function posed(chain: IkChain, x: readonly number[]) {
  const turns: (Quat | null)[] = [];
  const slid: number[] = [];
  const rates: number[] = [];
  for (const l of chain.links) {
    if (l.joint === undefined || !l.axis) {
      turns.push(null);
      slid.push(0);
      rates.push(0);
      continue;
    }
    const v = x[l.joint]!;
    const degrees = l.table ? angleAt(l.table, v) : v;
    const rate = l.table ? rateAt(l.table, v) : 1;
    slid.push(l.slides ? degrees : 0);
    rates.push(l.slides ? rate : rate * RAD);
    if (l.slides) {
      turns.push(null);
      continue;
    }
    const s = Math.sin((degrees * RAD) / 2);
    turns.push([l.axis[0] * s, l.axis[1] * s, l.axis[2] * s, Math.cos((degrees * RAD) / 2)]);
  }
  return { turns, slid, rates };
}
function rateAt({ at, angle }: TurnTable, v: number): number {
  let k = 1;
  while (k < at.length - 1 && v >= at[k]!) k++;
  return at.length > 1 ? (angle[k]! - angle[k - 1]!) / (at[k]! - at[k - 1]!) : 0;
}
/** A point (or, without the links' places, a direction) of the last link's, in the frame the first stands in. */
function out(chain: IkChain, { turns, slid }: ReturnType<typeof posed>, v: readonly number[], placed: boolean): number[] {
  const p = [v[0]!, v[1]!, v[2]!];
  for (let k = chain.links.length - 1; k >= 0; k--) {
    const l = chain.links[k]!;
    scaled(p, l.scale);
    if (turns[k]) turn(turns[k]!, p);
    turn(l.rotation, p);
    if (placed) {
      moved(p, l.position);
      if (slid[k]) along(p, l.axis!, slid[k]!);
    }
  }
  return p;
}

/**
 * Adds to a gradient and a matrix of second derivatives what half the squared length of `error` (the vector's place, less
 * where it should be) has of them, times `weight`. Exact, so the search settles in a few steps, bent past straight too.
 */
function derive(chain: IkChain, { turns, slid, rates }: ReturnType<typeof posed>, unit: readonly number[], v: readonly number[], placed: boolean, error: readonly number[], weight: number, g: number[], H: number[][]): void {
  const { links } = chain;
  const n = links.length;
  // The error as each link's joint sees it, in its axes before it turns; one that slides, in those of the link before it.
  const seen: number[][] = [];
  const r = [error[0]!, error[1]!, error[2]!];
  for (let k = 0; k < n; k++) {
    const l = links[k]!;
    if (l.slides) seen.push([r[0]!, r[1]!, r[2]!]);
    turn(l.rotation, r, -1);
    if (!l.slides) seen.push([r[0]!, r[1]!, r[2]!]);
    if (turns[k]) turn(turns[k]!, r, -1);
    scaled(r, l.scale);
  }
  const p = [v[0]!, v[1]!, v[2]!];
  /** How the vector goes with each turning link, in the first one's frame, from the last back. */
  const firsts: number[][] = [];
  const by: number[] = [];
  /** Counts what link `k`'s joint does to the vector: `d`, how it goes with it in the space of the link before. */
  const counts = (k: number, d: number[], rate: number) => {
    const j = links[k]!.joint!;
    for (let i = k - 1; i >= 0; i--) {
      const before = links[i]!;
      scaled(d, before.scale);
      if (turns[i]) {
        turn(turns[i]!, d);
        const h = weight * rate * rates[i]! * unit[before.joint!]! * triple(seen[i]!, before.axis!, d);
        H[before.joint!]![j]! += h;
        H[j]![before.joint!]! += h;
      }
      turn(before.rotation, d);
    }
    for (let i = 0; i < by.length; i++) {
      const other = links[by[i]!]!.joint!;
      const h = weight * rate * rates[by[i]!]! * unit[other]! * dot(d, firsts[i]!);
      H[other]![j]! += h;
      H[j]![other]! += h;
    }
    H[j]![j]! += weight * rate * rate * dot(d, d);
    firsts.push(d);
    by.push(k);
  };
  for (let k = n - 1; k >= 0; k--) {
    const l = links[k]!;
    scaled(p, l.scale);
    if (turns[k]) {
      turn(turns[k]!, p);
      const j = l.joint!;
      const rate = rates[k]! * unit[j]!;
      if (rate) {
        const a = l.axis!;
        // How the vector goes with this link's turn, and how that goes with it and with every link before it.
        const d = [a[1] * p[2]! - a[2] * p[1]!, a[2] * p[0]! - a[0] * p[2]!, a[0] * p[1]! - a[1] * p[0]!];
        g[j]! += weight * rate * dot(seen[k]!, d);
        H[j]![j]! += weight * rate * rate * triple(seen[k]!, a, d);
        turn(l.rotation, d);
        counts(k, d, rate);
      }
    } else if (l.slides && placed) {
      // Where the end is goes with it, and the ways it faces don't.
      const rate = rates[k]! * unit[l.joint!]!;
      if (rate) {
        g[l.joint!]! += weight * rate * dot(seen[k]!, l.axis!);
        counts(k, [...l.axis!], rate);
      }
    }
    turn(l.rotation, p);
    if (placed) {
      moved(p, l.position);
      if (slid[k]) along(p, l.axis!, slid[k]!);
    }
  }
}

/** Solves (H + more) s = -g for the free ones, by Cholesky; null where that isn't positive: the way down isn't a bowl there. */
function step(H: number[][], g: number[], free: number[], more: number): number[] | null {
  const n = free.length;
  const L: number[][] = [];
  for (let i = 0; i < n; i++) {
    L.push([]);
    for (let j = 0; j <= i; j++) {
      let v = H[free[i]!]![free[j]!]! + (i === j ? more : 0);
      for (let k = 0; k < j; k++) v -= L[i]![k]! * L[j]![k]!;
      if (i === j) {
        if (!(v > 1e-14)) return null;
        L[i]!.push(Math.sqrt(v));
      } else L[i]!.push(v / L[j]![j]!);
    }
  }
  const s = free.map((k) => -g[k]!);
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < i; k++) s[i]! -= L[i]![k]! * s[k]!;
    s[i]! /= L[i]![i]!;
  }
  for (let i = n - 1; i >= 0; i--) {
    for (let k = i + 1; k < n; k++) s[i]! -= L[k]![i]! * s[k]!;
    s[i]! /= L[i]![i]!;
  }
  return s;
}

/** Halton's points: a spread of poses to try that is the same every time. */
function spread(index: number, base: number): number {
  let [f, out] = [1, 0];
  for (let i = index; i > 0; i = Math.floor(i / base)) out += (f /= base) * (i % base);
  return out;
}
const PRIMES = [2, 3, 5, 7, 11, 13, 17, 19, 23, 29];
const TRIES = 40;

/** The values of a chain's joints that bring its end nearest to a point (see the top of the file). */
export function solveIk(chain: IkChain, ask: IkAsk): IkAnswer {
  const { links, joints } = chain;
  const end = ask.end ?? [0, 0, 0];
  const n = joints.length;
  const held = (k: number, v: number) => Math.min(joints[k]!.to, Math.max(joints[k]!.from, v));
  const now = joints.map((j, k) => held(k, ask.pose?.[j.key] ?? 0));
  const rest = joints.map((j, k) => held(k, ask.rest?.[j.key] ?? now[k]!));
  // The chain's length from its first joint on, in the lengths of the frame it stands in.
  let length = 0;
  {
    const scale = [1, 1, 1];
    let turning = false;
    for (const l of links) {
      if (turning) length += Math.hypot(...l.position.map((v, i) => v * scale[i]!));
      turning ||= l.joint !== undefined;
      // What slides reaches as far as its limits.
      const j = l.slides ? joints[l.joint!]! : null;
      if (j && Number.isFinite(j.to - j.from)) length += Math.max(...[j.from, j.to].map((v) => Math.abs(l.table ? angleAt(l.table, v) : v))) * Math.cbrt(Math.abs(scale[0]! * scale[1]! * scale[2]!));
      if (l.scale) for (let i = 0; i < 3; i++) scale[i]! *= Math.cbrt(Math.abs(l.scale[0] * l.scale[1] * l.scale[2]));
    }
    length = length + Math.hypot(...end.map((v, i) => v * scale[i]!)) || (ask.aimOnly ? 0 : Math.hypot(...out(chain, posed(chain, now), end, true).map((v, i) => v - ask.target[i]!))) || 1;
  }
  // Every joint counted in radians its fastest link turns, whatever its value is in; the whole length slid counts as one.
  const fastest = (l: IkLink) => (l.table ? Math.max(...l.table.at.slice(1).map((at, i) => Math.abs((l.table!.angle[i + 1]! - l.table!.angle[i]!) / (at - l.table!.at[i]!)))) : 1) * (l.slides ? 1 / length : RAD);
  const unit = joints.map((_, k) => 1 / Math.max(1e-9 * RAD, ...links.map((l) => (l.joint === k ? fastest(l) : 0))));
  const swings = joints.map((_, k) => links.some((l) => l.joint === k && !l.slides));
  const tolerance = ask.tolerance ?? 1e-4 * length;
  const far = ask.aimOnly ? 0 : 1 / (length * length);
  // Each way to face: one of the last link's own, and where it should point. A whole turn is all three of its axes.
  const facing = ask.aimOnly ? 1 : FACING * FACING;
  const faces: { own: number[]; to: number[]; weight: number }[] = [];
  if (ask.turned) {
    const { turned, facing: way } = ask;
    if (way) faces.push({ own: [...way], to: [0, 1, 2].map((k) => way.reduce((sum, v, i) => sum + v * turned[i]![k]!, 0) / Math.hypot(...way)), weight: facing });
    turned.forEach((to, i) => faces.push({ own: [...OWN[i]!], to: [...to], weight: way ? facing * ABOUT : facing }));
  } else if (ask.direction) faces.push({ own: [...(ask.facing ?? [0, 1, 0])], to: ask.direction.map((v) => v / (Math.hypot(...ask.direction!) || 1)), weight: facing });
  for (const { own } of faces) {
    const size = Math.hypot(...out(chain, posed(chain, now), own, false)) || 1;
    for (let i = 0; i < 3; i++) own[i]! /= size;
  }

  const errors = (at: ReturnType<typeof posed>) => {
    const p = out(chain, at, end, true);
    for (let i = 0; i < 3; i++) p[i]! -= ask.target[i]!;
    const f = faces.map(({ own, to }) => {
      const v = out(chain, at, own, false);
      for (let i = 0; i < 3; i++) v[i]! -= to[i]!;
      return v;
    });
    return { p, f };
  };
  let resting = RESTING[0]!;
  const costOf = (x: number[], { p, f }: ReturnType<typeof errors>) => {
    let c = dot(p, p) * far;
    for (let i = 0; i < f.length; i++) c += faces[i]!.weight * dot(f[i]!, f[i]!);
    for (let k = 0; k < n; k++) c += (resting * (x[k]! - rest[k]!)) ** 2 / unit[k]! ** 2;
    return c / 2;
  };

  const settle = (from: number[], pulls: readonly number[]) => {
    let x = from;
    for (resting of pulls) x = bottom(x);
    return { x, distance: Math.hypot(...errors(posed(chain, x)).p) };
  };
  /** Down from a pose to the bottom of the bowl it is in. */
  const bottom = (from: number[]) => {
    let x = [...from];
    let at = posed(chain, x);
    let e = errors(at);
    let cost = costOf(x, e);
    let more = 1e-9;
    let nudged = false;
    for (let round = 0; round < 60; round++) {
      const g = new Array<number>(n).fill(0);
      const H = g.map(() => new Array<number>(n).fill(0));
      if (far) derive(chain, at, unit, end, true, e.p, far, g, H);
      e.f.forEach((v, i) => derive(chain, at, unit, faces[i]!.own, false, v, faces[i]!.weight, g, H));
      for (let k = 0; k < n; k++) {
        g[k]! += (resting * resting * (x[k]! - rest[k]!)) / unit[k]!;
        H[k]![k]! += resting * resting;
      }
      // One at a limit that would go on past it stays there; the others are free.
      const free = joints.flatMap((j, k) => (j.from === j.to || (x[k]! <= j.from && g[k]! > 0) || (x[k]! >= j.to && g[k]! < 0) ? [] : [k]));
      if (!free.length) break;
      let went = false;
      let small = false;
      while (more < 1e6) {
        const s = step(H, g, free, more);
        const most = s ? Math.max(...s.map(Math.abs)) : 0;
        if (!s) {
          more = Math.max(1e-7, more * 8);
          continue;
        }
        if (most < 1e-10) {
          small = true;
          break;
        }
        // A line is as straight far off: only what turns goes by short steps.
        const cut = Math.min(1, STEP / Math.max(1e-12, ...s.map((v, i) => (swings[free[i]!] ? Math.abs(v) : 0))));
        const next = [...x];
        free.forEach((k, i) => (next[k] = held(k, x[k]! + s[i]! * cut * unit[k]!)));
        const there = posed(chain, next);
        const left = errors(there);
        const c = costOf(next, left);
        if (c < cost) {
          const gained = cost - c;
          [x, at, e, cost, went] = [next, there, left, c, true];
          // As fast as it went as far as it was meant to: the damping would hold back what only `rest` pulls on.
          more = cut === 1 ? more * 1e-3 : more / 8;
          small = gained <= 1e-6 * cost + 1e-17 || most < 1e-7;
          break;
        }
        // No nearer, and hardly a step: this is the bottom, as near as numbers go.
        if (most < 1e-8) {
          small = true;
          break;
        }
        more = Math.max(1e-7, more * 8);
      }
      if (went && !small) continue;
      // Still, but on a ridge: an arm straight at its point, or folded onto it. Off it by a hair, towards the middle of its limits.
      if (nudged || step(H, g, free, 0)) break;
      nudged = true;
      more = 1e-9;
      const off = [...x];
      free.forEach((k, i) => {
        const { from, to } = joints[k]!;
        const middle = Number.isFinite(from + to) ? (from + to) / 2 : Infinity;
        off[k] = held(k, x[k]! + ((x[k]! <= middle ? 1 : -1) * 0.01 * unit[k]!) / (i + 1));
      });
      x = off;
      at = posed(chain, x);
      e = errors(at);
      cost = costOf(x, e);
    }
    return x;
  };

  let best = settle(now, RESTING);
  if (ask.search && best.distance > tolerance) {
    const change = (x: number[]) => x.reduce((sum, v, k) => sum + ((v - now[k]!) / unit[k]!) ** 2, 0);
    for (let i = 1; i <= TRIES; i++) {
      const tried = settle(
        joints.map((j, k) => {
          const [from, to] = Number.isFinite(j.to - j.from) ? [j.from, j.to] : [now[k]! - 180 * RAD * unit[k]!, now[k]! + 180 * RAD * unit[k]!];
          return from + (to - from) * spread(i, PRIMES[k % PRIMES.length]!);
        }),
        RESTING.slice(-1),
      );
      // The nearest; among those as near, the one that turns the least from here.
      const nearer = Math.max(tried.distance, tolerance) - Math.max(best.distance, tolerance);
      if (nearer < -1e-3 * tolerance || (nearer <= 1e-3 * tolerance && change(tried.x) < change(best.x) - 1e-9)) best = tried;
    }
  }
  let { x } = best;
  let settled = true;
  if (ask.most !== undefined) {
    const turned = Math.max(0, ...x.map((v, k) => (swings[k] ? Math.abs(v - now[k]!) / unit[k]! / RAD : 0)));
    if (turned > ask.most) {
      x = x.map((v, k) => now[k]! + ((v - now[k]!) * ask.most!) / turned);
      settled = false;
    }
  }
  const at = posed(chain, x);
  const stands = out(chain, at, end, true) as Vec3;
  const distance = Math.hypot(...stands.map((v, i) => v - ask.target[i]!));
  // Turned by an angle, the squares of how far its three axes are off add up to 4 (1 - its cosine).
  const off = ask.turned && !ask.facing ? 1 - errors(at).f.reduce((sum, v) => sum + dot(v, v), 0) / 4 : faces.length ? dot(out(chain, at, faces[0]!.own, false), faces[0]!.to) : null;
  return {
    values: Object.fromEntries(joints.map((j, k) => [j.key, x[k]!])),
    end: stands,
    distance,
    reached: distance <= tolerance,
    ...(off !== null && { off: Math.acos(Math.min(1, Math.max(-1, off))) / RAD }),
    atLimit: joints.flatMap((j, k) => (j.to > j.from && (x[k]! - j.from < 1e-6 * unit[k]! || j.to - x[k]! < 1e-6 * unit[k]!) ? [j.key] : [])),
    settled,
  };
}

// ── A document's chain ───────────────────────────────────────────────────────────────────────────────────────────────

export interface NodeChain extends IkChain {
  /** Every joint's value as the document stands: the pose to solve from. */
  pose: Record<string, number>;
  /** What each joint's value is written to: a published input, by its key, or a jointed node's angle or slide. */
  sets: Record<string, { input: string } | { node: Id }>;
  /** The node of each link. */
  nodes: Id[];
}
export const isInput = (to: { input: string } | { node: Id }): to is { input: string } => "input" in to;

/**
 * The chain of joints that carries a node, from the top of its hierarchy down to it, in the scene's own space: every link a
 * published input turns, or that has a joint, which one that slides needs. An input is one joint however many links it moves.
 * What an input moves or scales besides stays where it is. `values`: where the inputs are; one left out is where the part it turns
 * stands. `inputsOnly`: a placed scene's, which nothing but its inputs moves: one left out is at its default, and a joint it doesn't publish stays as it is.
 * `placed`: one whose inputs have the first say, so a joint that one sets some other way than by its angle (a choice, a clip) stays as that has it.
 * `after`: the pose a drag was in, in which a part without limits may have gone round: read back, it stands less than a turn away.
 */
export function ikChain(doc: SceneDocument, node: Id, { values = {}, inputsOnly = false, placed = false, after = {} }: { values?: Record<string, unknown>; inputsOnly?: boolean; placed?: boolean; after?: Record<string, number> } = {}): NodeChain {
  const path: Id[] = [];
  for (let id: Id | null = node; id && doc.nodes[id] && path.length < 1000; id = doc.nodes[id]!.parent) path.unshift(id);
  const chain: NodeChain = { links: [], joints: [], pose: {}, sets: {}, nodes: path };
  const { inputs } = interfaceOf(doc);
  const jointAt = (key: string, from: number, to: number, value: number, set: NodeChain["sets"][string]) => {
    const known = chain.joints.findIndex((j) => j.key === key);
    if (known >= 0) return known;
    chain.joints.push({ key, from, to });
    chain.pose[key] = Math.min(to, Math.max(from, value));
    chain.sets[key] = set;
    return chain.joints.length - 1;
  };
  for (const id of path) {
    const { transform: t, joint: own } = doc.nodes[id]!;
    const link: IkLink = { position: t.position, rotation: t.rotation, ...(t.scale.some((v) => v !== 1) && { scale: t.scale }) };
    chain.links.push(link);
    const input = own && jointInput(doc, id);
    const table = input && turnTable(input, jointPath(id, own!), own!);
    const driven = own ? null : drivenHinge(doc, id);
    const by = input && table ? { input, joint: own!, table } : driven;
    if (by) {
      const { table, joint } = by;
      const given = values[by.input.key];
      const value = typeof given === "number" ? given : inputsOnly ? (by.input.default as number) : valueAt(table, jointValue(joint, t));
      // Between the input's own ends, its stops' and the joint's limits.
      const limits = isLimited(joint) ? [valueAt(table, joint.from), valueAt(table, joint.to)] : [table.at[0]!, table.at.at(-1)!];
      const from = Math.max(by.input.min ?? -Infinity, table.at[0]!, Math.min(...limits));
      const to = Math.min(by.input.max ?? Infinity, table.at.at(-1)!, Math.max(...limits));
      link.joint = jointAt(by.input.key, ...(from <= to ? ([from, to] as const) : ([value, value] as const)), value, { input: by.input.key });
      link.table = by.table;
    } else if (own && !inputsOnly && !(placed && inputs.some((i) => pathsOf(doc, i).includes(jointPath(id, own))))) {
      const key = `node:${id}`, angle = jointValue(own, t);
      if (own.kind === "slide") link.joint = jointAt(key, own.from ?? -Infinity, own.to ?? Infinity, angle, { node: id });
      else link.joint = isLimited(own) ? jointAt(key, own.from, own.to, angle, { node: id }) : jointAt(key, -Infinity, Infinity, angle + 360 * Math.round(((after[key] ?? angle) - angle) / 360), { node: id });
    }
    if (link.joint !== undefined) {
      const { joint } = by ?? { joint: own! };
      if (joint.kind === "slide") [link.position, link.slides] = [joint.zero, true];
      else link.rotation = joint.zero;
      link.axis = axisToWorld(joint.axis);
    }
  }
  return chain;
}

/** Where a chain's last link stands at a pose, and where its axes point; with `own`, one standing there in its place, under the link before it. */
export function ikPlace(chain: IkChain, pose: Record<string, number>, own?: { position: Vec3; rotation: Quat }): { at: Vec3; axes: Axes } {
  const last = chain.links.at(-1)!;
  const of = own ? { ...chain, links: [...chain.links.slice(0, -1), { position: own.position, rotation: own.rotation, ...(last.scale && { scale: last.scale }) }] } : chain;
  const at = posed(of, of.joints.map((j) => pose[j.key] ?? 0));
  const axes = OWN.map((axis) => {
    const v = out(of, at, axis, false);
    const size = Math.hypot(...v) || 1;
    return v.map((x) => x / size);
  });
  return { at: out(of, at, [0, 0, 0], true) as Vec3, axes: axes as Axes };
}

/** Where a node, or a point of its own space, is in the scene, at a pose of its chain. */
export function ikPoint(chain: IkChain, pose: Record<string, number>, point: Vec3 = [0, 0, 0]): Vec3 {
  return out(chain, posed(chain, chain.joints.map((j) => pose[j.key] ?? 0)), point, true) as Vec3;
}

/**
 * The point of a pointer's ray to bring a chain's end to where nothing but parts that slide carry it: the nearest to the ray of
 * the line, or the plane, they take it along, so a drawer keeps under the pointer however it is looked at. Null where a part
 * turns, where they go every way, and where the ray runs too nearly along them to say: a plane facing the viewer serves then.
 * The ray and the answer are in the chain's own lengths and axes; `end` is a point of the last link's.
 */
export function underRay(chain: IkChain, pose: Record<string, number>, ray: { origin: Vec3; direction: Vec3 }, end: Vec3 = [0, 0, 0]): Vec3 | null {
  const free = chain.joints.flatMap((j, k) => (j.to > j.from ? [k] : []));
  if (!free.length || chain.links.some((l) => l.joint !== undefined && !l.slides && free.includes(l.joint))) return null;
  const held = ikPoint(chain, pose, end);
  const unit = (v: Vec3): Vec3 | null => {
    const size = Math.hypot(...v);
    return size > 1e-12 ? (v.map((x) => x / size) as Vec3) : null;
  };
  const minus = (a: readonly number[], b: readonly number[], by = 1): Vec3 => a.map((v, i) => v - by * b[i]!) as Vec3;
  const ways: Vec3[] = [];
  for (const k of free) {
    const { key, from, to } = chain.joints[k]!;
    // Straight, so any step says the way: one between its ends, past which an input's values go nowhere.
    const at = pose[key] ?? 0;
    const by = Math.min(1, (to - from) / 2);
    let way = unit(minus(ikPoint(chain, { ...pose, [key]: at + by > to ? at - by : at + by }, end), held));
    for (const known of ways) way = way && minus(way, known, dot(way, known));
    way = way && Math.hypot(...way) > 1e-6 ? unit(way) : null;
    if (way) ways.push(way);
  }
  const d = unit(ray.direction);
  const [a, b] = ways;
  if (!d || !a || ways.length > 2) return null;
  const from = minus(held, ray.origin);
  const LEAST = 0.03;
  if (b) {
    const n: Vec3 = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    const across = dot(n, d);
    return across * across > LEAST ? minus(ray.origin, d, -dot(n, from) / across) : null;
  }
  const along = dot(a, d);
  const apart = 1 - along * along;
  return apart > LEAST ? minus(held, a, -(along * dot(d, from) - dot(a, from)) / apart) : null;
}

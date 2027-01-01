// The shortest way a cable can take between two places without passing through anything: found over a lattice that is only
// looked at where the search goes, then pulled straight between the corners it has to turn. No three.js, no DOM.

import { nearRoom, stretchToTriangle, type Solids } from "./solids.ts";

type P = readonly number[];

/** Asks one thing of the solids: is there room for a cable this thick. */
export class Room {
  readonly solids: Solids;
  readonly #near = nearRoom();
  constructor(solids: Solids) {
    this.solids = solids;
  }

  /** How far the nearest thing is from a point, up to a distance worth knowing. */
  clear(x: number, y: number, z: number, upTo: number): number {
    return this.solids.distance(x, y, z, upTo);
  }

  /** The surface nearest to a stretch and how near, up to a distance worth knowing; its index is −1 when there is none so near. */
  along(px: number, py: number, pz: number, qx: number, qy: number, qz: number, upTo: number): { distance: number; surface: number } {
    const near = this.#near;
    this.solids.near(Math.min(px, qx) - upTo, Math.min(py, qy) - upTo, Math.min(pz, qz) - upTo, Math.max(px, qx) + upTo, Math.max(py, qy) + upTo, Math.max(pz, qz) + upTo, near);
    let least = upTo * upTo, surface = -1;
    for (let t = 0; t < near.count; t++) {
      const d = stretchToTriangle(px, py, pz, qx, qy, qz, near.at, t * 9);
      if (d < least) {
        least = d;
        surface = near.of[t]!;
      }
    }
    return { distance: Math.sqrt(least), surface };
  }

  /** Whether a cable of this radius fits along the whole stretch: gone along in hops as long as there is room round, and looked at closely where there is little. */
  passes(p: P, q: P, r: number): boolean {
    const length = far(p, q);
    const near = this.#near;
    let t = 0;
    while (t < length) {
      const k = t / length;
      const x = p[0]! + (q[0]! - p[0]!) * k, y = p[1]! + (q[1]! - p[1]!) * k, z = p[2]! + (q[2]! - p[2]!) * k;
      const free = this.solids.distance(x, y, z, Math.min(length - t, 0.1) + r) - r;
      if (free < 0) return false;
      if (free > 0.004) {
        t += free;
        continue;
      }
      const e = Math.min(1, (t + 0.012) / length);
      const u = p[0]! + (q[0]! - p[0]!) * e, v = p[1]! + (q[1]! - p[1]!) * e, w = p[2]! + (q[2]! - p[2]!) * e;
      this.solids.near(Math.min(x, u) - r, Math.min(y, v) - r, Math.min(z, w) - r, Math.max(x, u) + r, Math.max(y, v) + r, Math.max(z, w) + r, near);
      for (let i = 0; i < near.count; i++) if (stretchToTriangle(x, y, z, u, v, w, near.at, i * 9) < r * r) return false;
      t += 0.012;
    }
    return this.solids.distance(q[0]!, q[1]!, q[2]!, r) >= r;
  }
}

export const far = (p: ArrayLike<number>, q: ArrayLike<number>): number => {
  const x = q[0]! - p[0]!, y = q[1]! - p[1]!, z = q[2]! - p[2]!;
  return Math.sqrt(x * x + y * y + z * z);
};

const FINE = 0.0075;
/** How many of the fine cells a step in the open crosses. */
const STRIDE = 4;
const HALF = 512;
/** How much it would rather go towards the end than look for a way a little shorter. */
const GREED = 1.5;

/** The way from one place to another with room for the radius all along it, its corners in order; or null, with how near it came. `limit`: the longest worth finding. */
export function route(room: Room, from: P, to: P, r: number, limit: number): { way: P[] } | { way: null; nearest: P } {
  if (room.passes(from, to, r)) return { way: [from, to] };
  // Most ways are open enough for steps of 3 cm, with small ones only by the ends.
  const open = search(room, from, to, r, limit, false, 40_000);
  if (open.way) return { way: straighten(room, open.way, r) };
  // An end shut in is found out from its own side, in a moment, before the whole room is gone through from the other.
  const shut = search(room, to, from, r, limit, true, 12_000);
  if (shut.way) return { way: straighten(room, shut.way.reverse(), r) };
  if (shut.done) return { way: null, nearest: shut.nearest };
  // Behind furniture it takes small steps everywhere.
  const close = search(room, from, to, r, limit, true, 50_000);
  return close.way ? { way: straighten(room, close.way, r) } : { way: null, nearest: close.nearest };
}

function search(room: Room, from: P, to: P, r: number, limit: number, everywhere: boolean, most: number): { way: P[] | null; nearest: P; done: boolean } {
  const key = (i: number, j: number, k: number) => ((i + HALF) * 1024 + (j + HALF)) * 1024 + (k + HALF);
  const index = new Map<number, number>();
  const at: number[] = [], cost: number[] = [], back: number[] = [], open: number[] = [], done: boolean[] = [];
  const slot: { node: number; rank: number; order: number }[] = [];
  let made = 0;
  const push = (node: number, value: number) => {
    const item = { node, rank: value, order: made++ };
    let i = slot.push(item) - 1;
    while (i) {
      const up = (i - 1) >> 1;
      if (slot[up]!.rank < item.rank || (slot[up]!.rank === item.rank && slot[up]!.order < item.order)) break;
      slot[i] = slot[up]!;
      i = up;
    }
    slot[i] = item;
  };
  const pop = () => {
    const first = slot[0]!, last = slot.pop()!;
    if (slot.length) {
      let i = 0;
      for (;;) {
        let c = i * 2 + 1;
        if (c >= slot.length) break;
        if (c + 1 < slot.length && (slot[c + 1]!.rank < slot[c]!.rank || (slot[c + 1]!.rank === slot[c]!.rank && slot[c + 1]!.order < slot[c]!.order))) c++;
        if (last.rank < slot[c]!.rank || (last.rank === slot[c]!.rank && last.order < slot[c]!.order)) break;
        slot[i] = slot[c]!;
        i = c;
      }
      slot[i] = last;
    }
    return first;
  };
  const place = (n: number): P => [from[0]! + at[n * 3]! * FINE, from[1]! + at[n * 3 + 1]! * FINE, from[2]! + at[n * 3 + 2]! * FINE];
  const wide = STRIDE * FINE * 1.2 + r;
  const node = (i: number, j: number, k: number): number => {
    const id = key(i, j, k);
    let n = index.get(id);
    if (n === undefined) {
      n = cost.length;
      index.set(id, n);
      at.push(i, j, k);
      cost.push(Infinity);
      back.push(-1);
      done.push(false);
      open.push(room.clear(from[0]! + i * FINE, from[1]! + j * FINE, from[2]! + k * FINE, wide) - r);
    }
    return n;
  };
  const start = node(0, 0, 0);
  cost[start] = 0;
  push(start, far(from, to));
  let best = Infinity, end = -1, nearest = from, least = Infinity;
  while (slot.length && cost.length < most) {
    const { node: n, rank: f } = pop();
    if (f >= best) break;
    if (done[n]) continue;
    done[n] = true;
    const p = place(n), left = far(p, to);
    if (left < least) {
      least = left;
      nearest = p;
    }
    const g = cost[n]!;
    if (left < 2.6 * STRIDE * FINE && g + left < best && room.passes(p, to, r)) {
      best = g + left;
      end = n;
    }
    const c = open[n]!;
    const by = everywhere ? c < STRIDE * FINE * 0.9 : Math.min(left, far(p, from)) < 0.045;
    for (const stride of by ? [1, STRIDE] : [STRIDE]) {
      const [i, j, k] = [Math.round(at[n * 3]! / stride) * stride, Math.round(at[n * 3 + 1]! / stride) * stride, Math.round(at[n * 3 + 2]! / stride) * stride];
      for (let di = -1; di <= 1; di++)
        for (let dj = -1; dj <= 1; dj++)
          for (let dk = -1; dk <= 1; dk++) {
            const ni = i + di * stride, nj = j + dj * stride, nk = k + dk * stride;
            if (Math.abs(ni) >= HALF || Math.abs(nj) >= HALF || Math.abs(nk) >= HALF) continue;
            const m = node(ni, nj, nk);
            if (m === n || done[m] || open[m]! < 0) continue;
            const x = (ni - at[n * 3]!) * FINE, y = (nj - at[n * 3 + 1]!) * FINE, z = (nk - at[n * 3 + 2]!) * FINE;
            const step = Math.sqrt(x * x + y * y + z * z), total = g + step;
            if (total >= cost[m]! - 1e-9) continue;
            const q = place(m), ahead = far(q, to);
            if (total + ahead > limit) continue;
            if (c + open[m]! < step && !room.passes(p, q, r)) continue;
            cost[m] = total;
            back[m] = n;
            push(m, total + ahead * GREED);
          }
    }
  }
  if (end < 0) return { way: null, nearest, done: !slot.length };
  const way: P[] = [to];
  for (let n = end; n >= 0; n = back[n]!) way.push(place(n));
  return { way: way.reverse(), nearest, done: true };
}

/** The corners a way really has to turn: from each, on to the farthest that can be reached straight. */
function straighten(room: Room, way: readonly P[], r: number): P[] {
  let line = [...way];
  for (let pass = 0; pass < 3; pass++) {
    const out = [line[0]!];
    let i = 0;
    while (i < line.length - 1) {
      let j = i + 1;
      // Twice as far each time, then back by halves: a way of a hundred corners asks ten times, not a hundred.
      let hop = 1;
      while (j + hop < line.length && room.passes(line[i]!, line[j + hop]!, r)) {
        j += hop;
        hop *= 2;
      }
      for (; hop >= 1; hop >>= 1) if (j + hop < line.length && room.passes(line[i]!, line[j + hop]!, r)) j += hop;
      out.push(line[j]!);
      i = j;
    }
    if (pass === 2) return out;
    // Cut again between the middles, which finds the corners the lattice had no point on.
    line = [out[0]!];
    for (let k = 1; k < out.length; k++) {
      const pieces = Math.min(8, Math.max(1, Math.ceil(far(out[k - 1]!, out[k]!) / 0.03)));
      for (let s = 1; s <= pieces; s++) line.push(s === pieces ? out[k]! : [0, 1, 2].map((a) => out[k - 1]![a]! + ((out[k]![a]! - out[k - 1]![a]!) * s) / pieces));
    }
  }
  return line;
}

// A scene's inputs, states and events as they run: values eased from where they are to where a state wants them. No
// three.js and no document here, only what the scene publishes and a function that applies an input's value, so it runs
// anywhere (a server that keeps a door's state, a check in Node).
//
// A part's state is where it is going: a lid asked to open is `open` at once, and `moving` until it gets there. So an
// event halfway is an event in that state, and the way back starts from wherever the lid is, at the speed it has.
//
// A hand on an input is told too: a lid pulled all the way open is `open`, with no event sent, and one let go halfway is
// in no state (`at` is null) while `state` keeps the last it was in, which is what the next event goes by.
import { type Ease, initialValues, type InputValue, type InputValues, inputValue, isIn, mixHex, moveBetween, moveFor, partOf, type SceneInput, type SceneInterface, type SceneMove, type ScenePart, stateBy, stateIn, wants } from "@3js-studio/scene";

/** The slopes a move leaves and arrives with, over its whole way. */
const SLOPES: Record<Ease, [number, number]> = { smooth: [0, 0], linear: [1, 1], in: [0, 2], out: [2, 0] };

/** A value's way from `from` to `to` as a cubic: its slopes at both ends, and what it is at `x` (0 to 1). */
const along = (from: number, to: number, m0: number, m1: number, x: number) => {
  const [x2, x3] = [x * x, x * x * x];
  return (2 * x3 - 3 * x2 + 1) * from + (x3 - 2 * x2 + x) * m0 + (3 * x2 - 2 * x3) * to + (x3 - x2) * m1;
};
const slopeAlong = (from: number, to: number, m0: number, m1: number, x: number) => (6 * x * x - 6 * x) * (from - to) + (3 * x * x - 4 * x + 1) * m0 + (3 * x * x - 2 * x) * m1;

/** How far apart two values of an input are: a colour by the channel that has furthest to go. */
const apart = (a: number | string, b: number | string): number =>
  typeof a === "number" ? Math.abs(a - (b as number)) : Math.max(...[1, 3, 5].map((k) => Math.abs(Number.parseInt(a.slice(k, k + 2), 16) - Number.parseInt((b as string).slice(k, k + 2), 16))));

interface Way {
  input: SceneInput;
  from: number | string;
  to: number | string;
  m0: number;
  m1: number;
}
interface Going {
  part: ScenePart;
  to: string;
  seconds: number;
  time: number;
  ways: Way[];
}

export interface ControlEvents {
  /** A part has left for a state; `on` the event that asked, none for a move it makes by itself, a state set directly or one its inputs were set to by hand. */
  state: { part: string; from: string; to: string; on?: string };
  /** It has got there: not told of a move a hand has spoiled, which leaves the part between two states. */
  arrived: { part: string; state: string };
  /** An input's value has changed, each frame of a move included. */
  input: { key: string; value: InputValue };
}
type Listeners = { [K in keyof ControlEvents]: Set<(event: ControlEvents[K]) => void> };

export class Controls {
  /** Each input's value now. Setting one applies it at once, and takes it out of a move that was easing it. */
  readonly inputs: InputValues = {};
  /** Each part's state: where it is, or is going, or was last when its inputs were left between two (`at` says that). Setting one puts it there at once, with no move. */
  readonly state: Record<string, string> = {};
  readonly #of: SceneInterface;
  readonly #apply: (input: SceneInput, value: InputValue) => void;
  readonly #values: InputValues;
  readonly #states: Record<string, string> = {};
  readonly #going = new Map<string, Going>();
  /** Parts whose state, reached, goes on by itself at the next update. */
  readonly #onward = new Set<string>();
  readonly #heard: Listeners = { state: new Set(), arrived: new Set(), input: new Set() };

  /** `from`: the inputs' values to start at where they aren't the scene's own first ones (a saved game, a scene already posed); each part is in the state they say. */
  constructor(of: SceneInterface, apply: (input: SceneInput, value: InputValue) => void, from: InputValues = {}) {
    this.#of = of;
    this.#apply = apply;
    this.#values = this.#first(from);
    for (const input of of.inputs) {
      if (input.type === "trigger") continue;
      Object.defineProperty(this.inputs, input.key, { enumerable: true, get: () => this.#values[input.key], set: (value: unknown) => this.#byHand(input, value) });
    }
    for (const part of of.parts ?? []) {
      const there = this.#begins(part, from);
      this.#states[part.key] = there ?? part.start;
      Object.defineProperty(this.state, part.key, { enumerable: true, get: () => this.#states[part.key], set: (name: string) => this.#put(part, name) });
      if (there) this.#reached(part);
    }
    // A name the scene doesn't publish is an error where it is written, not a property nobody reads.
    Object.preventExtensions(this.inputs);
    Object.preventExtensions(this.state);
  }

  /** The values it starts at, from those given. */
  #first(from: InputValues): InputValues {
    const values = initialValues(this.#of);
    for (const input of this.#of.inputs) values[input.key] = inputValue(input, from[input.key]) ?? values[input.key]!;
    return values;
  }
  /** The state a part starts in, by the values it starts at; null between two. */
  #begins(part: ScenePart, from: InputValues): string | null {
    return Object.keys(from).length ? this.#stands(part) : part.start;
  }

  /** All of it as it would start from these values, wherever it is: what was on its way is dropped, and each part is in the state they say. */
  reset(from: InputValues = {}): void {
    this.#going.clear();
    this.#onward.clear();
    const first = this.#first(from);
    for (const input of this.#of.inputs) if (input.type !== "trigger") this.#set(input, first[input.key]!);
    const was = { ...this.#states };
    for (const key of Object.keys(was)) delete this.#states[key];
    const parts = this.#of.parts ?? [];
    const there = parts.map((part) => this.#begins(part, from));
    parts.forEach((part, k) => {
      this.#states[part.key] = there[k] ?? part.start;
      if (there[k]) this.#reached(part);
    });
    for (const { key } of parts) {
      const to = this.#states[key]!;
      if (to === was[key]) continue;
      this.#tell("state", { part: key, from: was[key]!, to });
      if (this.at(key) === to) this.#tell("arrived", { part: key, state: to });
    }
  }

  /** Whether an event would move anything now. */
  can(event: string): boolean {
    this.#trigger(event);
    return (this.#of.parts ?? []).some((p) => this.#moveOn(p, event));
  }

  /** The state a part stands in by what its inputs are now, whoever set them; null between two: on its way, or left there by hand. */
  at(part: string): string | null {
    const of = partOf(this.#of, part);
    if (!of) throw new Error(`The scene has no part "${part}": it has ${(this.#of.parts ?? []).map((p) => p.key).join(", ") || "none"}.`);
    return this.#stands(of);
  }

  /** Sends an event to every part. Returns whether it moved one: an event that means nothing in the states they are in does nothing. */
  send(event: string): boolean {
    this.#trigger(event);
    let took = false;
    for (const part of this.#of.parts ?? []) {
      const move = this.#moveOn(part, event);
      if (move) this.#leave(part, move);
      took ||= !!move;
    }
    return took;
  }

  /** Whether a part is on its way, or any is; a state that goes on by itself, reached, is on its way already. */
  moving(part?: string): boolean {
    return part === undefined ? this.#going.size + this.#onward.size > 0 : this.#going.has(part) || this.#onward.has(part);
  }

  on<K extends keyof ControlEvents>(kind: K, listener: (event: ControlEvents[K]) => void): () => void {
    this.#heard[kind].add(listener);
    return () => void this.#heard[kind].delete(listener);
  }

  /** Moves everything on by `dt` seconds. Costs nothing while nothing moves. */
  update(dt: number): void {
    // Before the moves: a state reached in this update goes on in the next, so states that lead to each other can't spin.
    for (const key of [...this.#onward]) {
      this.#onward.delete(key);
      const part = partOf(this.#of, key)!;
      const move = moveFor(part, this.#states[key]!);
      if (move) this.#leave(part, move);
    }
    for (const going of [...this.#going.values()]) {
      going.time += dt;
      const x = going.seconds > 0 ? Math.min(going.time / going.seconds, 1) : 1;
      for (const w of going.ways) {
        // A listener sent it somewhere else.
        if (this.#going.get(going.part.key) !== going) break;
        const mix = (from: number, to: number) => (x === 1 ? to : along(from, to, w.m0, w.m1, x));
        this.#set(w.input, typeof w.from === "number" ? mix(w.from, w.to as number) : x === 1 ? w.to : mixHex(w.from, w.to as string, mix(0, 1)));
      }
      if (x === 1 && this.#going.get(going.part.key) === going) {
        this.#going.delete(going.part.key);
        if (this.#stands(going.part) !== going.to) continue;
        this.#reached(going.part);
        this.#tell("arrived", { part: going.part.key, state: going.to });
      }
    }
  }

  /** The state it was sent to for as long as its values are that one's, whatever others they are too. */
  #stands(part: ScenePart): string | null {
    const last = this.#states[part.key];
    const state = last === undefined ? undefined : stateIn(part, last);
    return state && isIn(this.#of, state, this.#values) ? last! : stateBy(this.#of, part, this.#values);
  }

  /** The move an event takes a part on now: from its state, or from between two where a hand left it. */
  #moveOn(part: ScenePart, event: string): SceneMove | null {
    const state = this.#states[part.key]!;
    return this.#going.has(part.key) || this.#stands(part) ? moveFor(part, state, event) : moveBetween(part, event, state);
  }

  #trigger(event: string) {
    if (!this.#of.inputs.some((i) => i.key === event && i.type === "trigger")) throw new Error(`The scene takes no event "${event}": it takes ${this.#of.inputs.flatMap((i) => (i.type === "trigger" ? [i.key] : [])).join(", ") || "none"}.`);
  }

  #tell<K extends keyof ControlEvents>(kind: K, event: ControlEvents[K]) {
    for (const listener of this.#heard[kind]) listener(event);
  }

  #reached(part: ScenePart) {
    if (moveFor(part, this.#states[part.key]!)) this.#onward.add(part.key);
  }

  #set(input: SceneInput, raw: InputValue) {
    const value = inputValue(input, raw)!;
    if (this.#values[input.key] === value) return;
    this.#values[input.key] = value;
    this.#apply(input, value);
    if (this.#heard.input.size) this.#tell("input", { key: input.key, value });
  }

  #byHand(input: SceneInput, raw: unknown) {
    const value = inputValue(input, raw);
    if (value === undefined) throw new Error(`${input.key} takes ${wants(input)}, not ${JSON.stringify(raw)}.`);
    const part = (this.#of.parts ?? []).find((p) => p.states.some((s) => Object.hasOwn(s.values, input.key)));
    if (part) this.#release(input, part);
    this.#set(input, value);
    if (part && !this.#going.has(part.key)) this.#settle(part);
  }

  /** Takes an input out of the move that eases it. A move with nothing left to ease is over, and arrives nowhere: the part is where the hand has it. */
  #release(input: SceneInput, part: ScenePart) {
    const going = this.#going.get(part.key);
    if (!going) return;
    going.ways = going.ways.filter((w) => w.input !== input);
    if (!going.ways.length) this.#going.delete(part.key);
  }

  /** The state a hand has brought a part to, told as one reached. It goes on from there by no move of its own: the hand still has it. */
  #settle(part: ScenePart) {
    const from = this.#states[part.key]!;
    const to = stateBy(this.#of, part, this.#values, from);
    if (to !== from) this.#onward.delete(part.key);
    if (!to || to === from) return;
    this.#states[part.key] = to;
    this.#tell("state", { part: part.key, from, to });
    this.#tell("arrived", { part: part.key, state: to });
  }

  #put(part: ScenePart, name: string) {
    const state = stateIn(part, name);
    if (!state) throw new Error(`${part.key} has no state "${name}": it has ${part.states.map((s) => s.name).join(", ")}.`);
    const from = this.#states[part.key]!;
    this.#going.delete(part.key);
    this.#states[part.key] = name;
    this.#onward.delete(part.key);
    for (const [key, value] of Object.entries(state.values)) this.#set(this.#input(key), value);
    this.#reached(part);
    if (from !== name) this.#tell("state", { part: part.key, from, to: name });
    this.#tell("arrived", { part: part.key, state: name });
  }

  #input = (key: string) => this.#of.inputs.find((i) => i.key === key)!;

  /** How fast an input is moving now, in its own units a second. */
  #speed(input: SceneInput, part: ScenePart): number {
    const going = this.#going.get(part.key);
    const w = going?.ways.find((way) => way.input === input);
    if (!going || !w || typeof w.from !== "number" || !(going.seconds > 0)) return 0;
    return slopeAlong(w.from, w.to as number, w.m0, w.m1, Math.min(going.time / going.seconds, 1)) / going.seconds;
  }

  /**
   * A speed a move starts with, in its own time, held to what its way can take: turned back from a fast move into a slow
   * one, a lid would first fly past the end it was going to. It never leaves its range, nor passes where it is going.
   */
  #held(input: SceneInput, now: number, to: number, speed: number): number {
    const way = Math.abs(to - now);
    if (speed > 0 === to > now) return Math.sign(speed) * Math.min(Math.abs(speed), 3 * way);
    // The furthest a cubic goes the wrong way is 4/27 of the slope it starts with.
    const room = speed > 0 ? (input.max ?? Infinity) - now : now - (input.min ?? -Infinity);
    return Math.sign(speed) * Math.min(Math.abs(speed), 1.5 * way, (27 / 4) * room);
  }

  #leave(part: ScenePart, move: SceneMove) {
    const from = this.#states[part.key]!;
    const values = stateIn(part, move.to)!.values;
    // The whole of its way: between two states the move's own, whichever of them the part was last in. A move from any
    // state, back to the one it was last in, is measured from the furthest.
    const left = move.from ?? from;
    const starts = left === move.to ? part.states : [stateIn(part, left)!];
    // Partway already, it takes that much less time: the longest of its inputs' ways, against the whole of it.
    let share = -1;
    for (const [key, to] of Object.entries(values)) {
      const { type } = this.#input(key);
      if (type !== "number" && type !== "color") continue;
      const whole = Math.max(...starts.map((s) => apart(to as number, (s.values[key] ?? to) as number)));
      if (whole > 0) share = Math.max(share, Math.min(1, apart(to as number, this.#values[key] as number) / whole));
    }
    const seconds = (move.seconds ?? 0) * (share < 0 ? 1 : share);
    const ease = move.ease ?? "smooth";
    const ways: Way[] = [];
    const atOnce: [SceneInput, InputValue][] = [];
    for (const [key, to] of Object.entries(values)) {
      const input = this.#input(key);
      const now = this.#values[key]!;
      if (now === to) continue;
      if (seconds > 0 && typeof now === "number" && typeof to === "number") {
        const [leaves, arrives] = SLOPES[ease];
        // One already moving starts at the speed it has, so what turns back slows, stops and returns.
        const speed = this.#speed(input, part) * seconds;
        ways.push({ input, from: now, to, m0: speed ? this.#held(input, now, to, speed) : leaves * (to - now), m1: arrives * (to - now) });
      } else if (seconds > 0 && input.type === "color") ways.push({ input, from: now as string, to: to as string, m0: SLOPES[ease][0], m1: SLOPES[ease][1] });
      // A switch or a choice has no way between: it changes as the move starts.
      else atOnce.push([input, to]);
    }
    this.#states[part.key] = move.to;
    this.#onward.delete(part.key);
    this.#going.set(part.key, { part, to: move.to, seconds, time: 0, ways });
    for (const [input, value] of atOnce) this.#set(input, value);
    this.#tell("state", { part: part.key, from, to: move.to, ...(move.on !== undefined && { on: move.on }) });
  }
}

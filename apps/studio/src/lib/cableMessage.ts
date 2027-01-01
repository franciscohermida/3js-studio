// What the page and the worker that lays its cables (cable.worker.ts) tell each other.
import type { CableLaid, CableNow, Id } from "@3js-studio/scene";

/** A node's surfaces where they stand, in metres: each a geometry the worker was sent, and its matrix. */
export interface SentBody {
  node: Id;
  parts: { geometry: string; matrix: number[] }[];
  /** The node's object space in the world, in metres: what its measure is taken in. */
  space: number[];
}
/** What a cable is laid among. */
export interface Among {
  bodies: SentBody[];
  /** The cables before it, as they lie: their lines in the world, in metres. */
  cables: { node: Id; line: Float64Array; radius: number }[];
  /** The box they were read in. */
  reach: { min: number[]; max: number[] };
}
export interface LayAsk {
  cable: Id;
  now: CableNow;
  among: Among;
  /** Metres to the scene's unit. */
  k: number;
  names: Record<Id, string>;
}
export type CableAskMessage =
  /** Geometry it doesn't have yet, kept until it is told to let go of it. */
  | { kind: "geometry"; id: string; positions: Float32Array | Float64Array; index: Uint16Array | Uint32Array | null }
  | { kind: "forget"; ids: string[] }
  /** Lays a cable. `unless`: as it lies now; with nothing it lies on moved and nothing new in it, it is left. */
  | ({ kind: "lay"; turn: number; unless?: CableLaid } & LayAsk)
  /** Takes a cable up where it lies, to follow its ends and what of `among` moves. `from`: as it was laid, its line in the world. */
  | ({ kind: "take"; turn: number; laid: { line: Float64Array; length: number; holds: [number, number] }; moving: Id[] } & LayAsk)
  /** Its ends, and what moves, where they are now. */
  | { kind: "follow"; turn: number; cable: Id; now: CableNow; moves: Among["bodies"]; calm: number }
  /** Lets it come to rest where it is. */
  | { kind: "settle"; turn: number; cable: Id; now: CableNow }
  | { kind: "drop"; cable: Id };
export type CableAnswer = { turn: number; cable: Id } & (
  | { kind: "laid"; laid: CableLaid | null }
  /** It lies as it would: nothing to write. */
  | { kind: "same" }
  /** Its line in the world as it is on its way, and how far its farthest point went since the last. */
  | { kind: "line"; line: Float64Array; moved: number; ends: number[] }
  | { kind: "failed"; error: string }
);

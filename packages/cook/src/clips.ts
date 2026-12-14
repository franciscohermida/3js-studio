// A scene's animation for an app: each named range of the timeline (`animation.clips`) as a three.js AnimationClip
// moving the cooked meshes, the keyed numbers beside it as curves to sample, and the named times inside it as events.
//
// The cooker bakes each node's place into its geometry, so a clip moves a node by its change from the place it was
// cooked in: the app holds each node's meshes in an object named by the node's id (inside its piece's object, for a
// piece's meshes) at rest, and plays the clip on the objects. A node linked under a moving one moves with it, so it
// has a track too. Places are sampled a frame at a time: Max's smooth and custom tangents, and the out-of-range types,
// come across as they play in the studio, which three's own interpolation can't say.
import { animationOf, type AnimTrack, type Id, metresPerUnit, sampleTrack, type SceneDocument, type SceneNode, type Transform } from "@3js-studio/scene";
import * as THREE from "three";

import { nodeWorld } from "./space.ts";

/** A number (or numbers) keyed in the scene that isn't a node's place: an app's own (`extensions/game/glow`), a setting. */
export interface CookedParam {
  /** The document path it animates: `node:<id>/extensions/game/glow`. */
  path: string;
  /** The node it is on, when it is on one. */
  node?: Id;
  /** For a node's extension, its name under `extensions`: "game/glow". */
  name?: string;
  /** Its value at a time in seconds from the clip's start. */
  sample(time: number): number | number[] | undefined;
}

export interface CookedClip {
  name: string;
  /** Frames of the scene's timeline, and its frames a second. */
  start: number;
  end: number;
  fps: number;
  /** Whether the app plays it round (three's LoopRepeat), as the clip says. */
  loop: boolean;
  /**
   * Tracks named `<name>.position`, `.quaternion` and `.scale` (`clipNodeName(node id)`), in metres: each moving node's change from where it was
   * cooked, about the space its meshes are in (the asset's, or its piece's).
   */
  clip: THREE.AnimationClip;
  /** The other keyed values, to apply as the app's own (its shaders' uniforms). */
  params: CookedParam[];
  /** The named times within the clip (Max's Time Tags), in seconds from its start: the app's events. */
  events: { name: string; time: number }[];
}

const PLACE = /^node:([^/]+)\/transform\/(position|rotation|scale)$/;

/** The clips of a document's named ranges, for the nodes whose meshes were cooked (`piece` the piece they are in). */
export function cookClips(doc: SceneDocument, cooked: readonly { node: Id; piece: Id | null }[]): CookedClip[] {
  const animation = doc.animation;
  if (!animation?.clips?.length) return [];
  const { fps } = animationOf(doc);
  const tracks = Object.values(animation.tracks);
  const places = new Map<Id, Partial<Record<"position" | "rotation" | "scale", AnimTrack>>>();
  const others: AnimTrack[] = [];
  for (const track of tracks) {
    const m = PLACE.exec(track.path);
    if (m) places.set(m[1]!, { ...places.get(m[1]!), [m[2]!]: track });
    else others.push(track);
  }
  // A node moves when it or a node it is linked under has its place keyed.
  const moves = (id: Id): boolean => {
    for (let n: SceneNode | undefined = doc.nodes[id]; n; n = n.parent ? doc.nodes[n.parent] : undefined) if (places.has(n.id)) return true;
    return false;
  };
  const moving = [...new Map(cooked.filter((c) => moves(c.node)).map((c) => [c.node, c])).values()];
  const k = doc.units ? metresPerUnit(doc) : 1;
  const toMetres = new THREE.Matrix4().makeScale(k, k, k);
  const fromMetres = new THREE.Matrix4().makeScale(1 / k, 1 / k, 1 / k);
  const rest = new Map(moving.map((c) => [c.node, nodeWorld(doc, c.node).invert()]));
  const pivots = new Map<Id, { at: THREE.Matrix4; back: THREE.Matrix4 }>();
  for (const c of moving) if (c.piece && !pivots.has(c.piece)) pivots.set(c.piece, { at: nodeWorld(doc, c.piece), back: nodeWorld(doc, c.piece).invert() });

  /** Each node's place in the world at a frame, its keyed values sampled. */
  const worldAt = (frame: number) => {
    const memo = new Map<Id, THREE.Matrix4>();
    const world = (id: Id): THREE.Matrix4 => {
      const known = memo.get(id);
      if (known) return known;
      const node = doc.nodes[id]!;
      const own = places.get(id);
      const t: Transform = { ...node.transform };
      if (own?.position) t.position = (sampleTrack(own.position, frame) as Transform["position"]) ?? t.position;
      if (own?.rotation) t.rotation = (sampleTrack(own.rotation, frame) as Transform["rotation"]) ?? t.rotation;
      if (own?.scale) t.scale = (sampleTrack(own.scale, frame) as Transform["scale"]) ?? t.scale;
      const m = new THREE.Matrix4().compose(new THREE.Vector3(...t.position), new THREE.Quaternion(...t.rotation), new THREE.Vector3(...t.scale));
      if (node.parent && doc.nodes[node.parent]) m.premultiply(world(node.parent));
      memo.set(id, m);
      return m;
    };
    return world;
  };

  return animation.clips.map((range) => {
    const frames: number[] = [];
    for (let f = range.start; f <= range.end; f++) frames.push(f);
    const times = frames.map((f) => (f - range.start) / fps);
    const out: THREE.KeyframeTrack[] = [];
    const samples = moving.map(() => ({ p: [] as number[], q: [] as number[], s: [] as number[], still: true }));
    const [p, q, s] = [new THREE.Vector3(), new THREE.Quaternion(), new THREE.Vector3()];
    for (const frame of frames) {
      const world = worldAt(frame);
      moving.forEach((c, i) => {
        // Its change from where it was cooked, about the asset's space or its piece's, in metres.
        const change = world(c.node).clone().multiply(rest.get(c.node)!);
        const pivot = c.piece ? pivots.get(c.piece) : undefined;
        if (pivot) change.premultiply(pivot.back).multiply(pivot.at);
        change.premultiply(toMetres).multiply(fromMetres);
        change.decompose(p, q, s);
        const out = samples[i]!;
        // The shorter way round from the last turn, so the track doesn't spin through the long one.
        const n = out.q.length;
        if (n && q.x * out.q[n - 4]! + q.y * out.q[n - 3]! + q.z * out.q[n - 2]! + q.w * out.q[n - 1]! < 0) q.set(-q.x, -q.y, -q.z, -q.w);
        out.p.push(p.x, p.y, p.z);
        out.q.push(q.x, q.y, q.z, q.w);
        out.s.push(s.x, s.y, s.z);
        if (p.lengthSq() > 1e-12 || Math.abs(Math.abs(q.w) - 1) > 1e-9 || Math.abs(s.x - 1) + Math.abs(s.y - 1) + Math.abs(s.z - 1) > 1e-9) out.still = false;
      });
    }
    moving.forEach((c, i) => {
      const got = samples[i]!;
      // A node standing where it was cooked through the whole range still gets its tracks if anything above it is keyed
      // in the range: a clip played after another puts it back.
      if (got.still && ![...places].some(([id, own]) => isAbove(doc, id, c.node) && keyedWithin(own, range.start, range.end))) return;
      const name = clipNodeName(c.node);
      out.push(new THREE.VectorKeyframeTrack(`${name}.position`, times, got.p), new THREE.QuaternionKeyframeTrack(`${name}.quaternion`, times, got.q), new THREE.VectorKeyframeTrack(`${name}.scale`, times, got.s));
    });
    const params: CookedParam[] = others.map((track) => {
      const on = /^node:([^/]+)\//.exec(track.path)?.[1];
      const name = /^node:[^/]+\/extensions\/(.+)$/.exec(track.path)?.[1];
      return { path: track.path, ...(on ? { node: on } : {}), ...(name ? { name } : {}), sample: (time: number) => sampleTrack(track, range.start + time * fps) };
    });
    const events = (animation.tags ?? []).filter((t) => t.t >= range.start && t.t <= range.end).map((t) => ({ name: t.name, time: (t.t - range.start) / fps }));
    return { name: range.name, start: range.start, end: range.end, fps, loop: range.loop === true, clip: new THREE.AnimationClip(range.name, (range.end - range.start) / fps, out), params, events };
  });
}

/**
 * The name a clip's tracks give a node's object, and the app gives the object it holds the node's meshes in: its id as
 * three's bindings read a name (`PropertyBinding.sanitizeNodeName`). An id from an imported .max file (`max:12`)
 * has a colon, which a binding reads as a path (a review, 2026-12-07).
 */
export function clipNodeName(id: Id): string {
  return THREE.PropertyBinding.sanitizeNodeName(id);
}

/** Whether `above` is `node` or a node it is linked under. */
function isAbove(doc: SceneDocument, above: Id, node: Id): boolean {
  for (let n: SceneNode | undefined = doc.nodes[node]; n; n = n.parent ? doc.nodes[n.parent] : undefined) if (n.id === above) return true;
  return false;
}

/** Whether any of a node's place tracks has a key within a range. */
function keyedWithin(own: Partial<Record<string, AnimTrack>>, start: number, end: number): boolean {
  return Object.values(own).some((t) => t?.keys.some((key) => key.t >= start && key.t <= end));
}

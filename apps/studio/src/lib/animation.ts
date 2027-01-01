// Time, as Max's time slider gives it. The keys live in the document (`scene/animation`), so they undo, save and
// share as any edit; the current time doesn't, so each person in a shared scene scrubs by themselves. Moving to a
// time writes the animated values into the document as "animate" changes: drawn, but neither undone nor sent.
//
// Auto Key: while it's on, editing a keyable value keys it at the current time, in the same undo step, and a value
// keyed for the first time also gets a key at the start of the segment holding what it was, as Max does.
import { type AnimClip, animationOf, editProblem, limitProblems, type Animation, type TimeTag, type AnimTrack, isKeyable, isKeyableValue, newAnimation, type Change, type Path, peek, playedAt, trackBelongsTo, trackId, trackPath, type Value, withKey, withKeys } from "@3js-studio/scene";
import { computed, ref, watch } from "vue";
import { modifierParameters } from "@open-formats/three-modifiers";

import { actions, docVersion, model, selected, viewports } from "./studio.ts";
import { sceneTime, settingsFor } from "@3js-studio/materials";
import { setVolumeFrame } from "./volumes/fileVolume.ts";

export const currentTime = ref(0);
export const playing = ref(false);
export const autoKey = ref(false);
/** The active time segment and rate, read again as the document changes. */
export const timeRange = computed(() => {
  void docVersion.value;
  const a = animationOf(model.doc);
  return { start: a.start, end: a.end, fps: a.fps };
});
/** The timeline's named ranges (an app's states) and named times (Max's Time Tags), read again as the document changes. */
export const timeClips = computed<AnimClip[]>(() => {
  void docVersion.value;
  return animationOf(model.doc).clips ?? [];
});
// A volume from a file sequence draws the file of the frame shown (volumes/fileVolume.ts).
watch(currentTime, (t) => setVolumeFrame(t));
// Code maps read the scene's time in seconds (@3js-studio/materials sceneTime): a frame of the timeline, so playing,
// scrubbing and a rendered sequence animate them alike. A microtask later: this module and studio.ts import each other,
// and the watch reads the document (docVersion) as it starts, which isn't there yet while the modules load.
queueMicrotask(() =>
  watch(
    () => currentTime.value / Math.max(1, timeRange.value.fps),
    (seconds) => {
      sceneTime.value = seconds;
      viewports.value?.requestRender();
    },
    { immediate: true },
  ),
);
export const timeTags = computed<TimeTag[]>(() => {
  void docVersion.value;
  return animationOf(model.doc).tags ?? [];
});

/**
 * The named ranges or the named times replaced whole: one undo step; an empty list leaves the document none. A list
 * the document's check refuses (two of a name, a name too long, a time out of range) is not written: its problem is
 * returned. The editor's own edits aren't checked as they are made, and a saved scene that fails the check won't open.
 */
export function setTimeNames(which: "clips" | "tags", list: AnimClip[] | TimeTag[], label: string): string | null {
  const problem = editProblem({ ...model.doc, animation: { ...(model.doc.animation ?? newAnimation()), [which]: list.length ? list : undefined } }, limitProblems(model.doc));
  if (problem) return problem;
  model.transact(label, () => {
    if (!model.doc.animation) model.set("scene/animation", newAnimation());
    model.set(`scene/animation/${which}`, (list.length ? list : undefined) as never);
  });
  return null;
}

export const hasAnimation = computed(() => {
  void docVersion.value;
  return Object.keys(animationOf(model.doc).tracks).length > 0;
});

/** The values animated at this time that differ from what the document holds, written as the time's own. */
export function evaluate(): void {
  const tracks = Object.values(animationOf(model.doc).tracks);
  if (!tracks.length) return;
  const writes: { path: Path; value: Value }[] = [];
  for (const track of tracks) {
    const value = playedAt(model.doc, track, currentTime.value);
    if (value === undefined) continue;
    const held = peek(model.doc, track.path);
    // Only what it can stand in for: a track's value has the shape of what it animates.
    // A setting held only as its default (a script's modifier that names none) takes the value too.
    const unsetSetting = held === undefined && /\/params\/[^/]+$/.test(track.path);
    if (typeof value === "number" ? typeof held !== "number" && !unsetSetting : !Array.isArray(held) || held.length !== value.length) continue;
    const same = Array.isArray(value) ? Array.isArray(held) && value.every((v, k) => v === held[k]) : value === held;
    if (!same) writes.push({ path: track.path, value });
  }
  if (writes.length) model.applyAnimated(writes);
}

export function goToTime(t: number): void {
  // From the document itself: within a script's undo step, the computed hasn't heard of its edits yet.
  const { start, end } = animationOf(model.doc);
  currentTime.value = Math.round(Math.min(end, Math.max(start, t)));
  evaluate();
}

/** Any frame, in the segment or not: Render Setup's Range can lie outside it. */
export function showFrame(t: number): void {
  currentTime.value = Math.round(t);
  evaluate();
}

let lastFrame = 0;
let frameRequest = 0;
function tick(now: number) {
  if (!playing.value) return;
  frameRequest = requestAnimationFrame(tick);
  const { start, end, fps } = timeRange.value;
  const frames = Math.floor(((now - lastFrame) * fps) / 1000);
  if (frames < 1) return;
  lastFrame += (frames * 1000) / fps;
  const span = end - start + 1;
  currentTime.value = start + ((currentTime.value - start + frames) % span);
  evaluate();
}

export function togglePlay(): void {
  playing.value = !playing.value;
  cancelAnimationFrame(frameRequest);
  if (playing.value) {
    lastFrame = performance.now();
    frameRequest = requestAnimationFrame(tick);
  }
}

const anim = () => (model.doc.animation ?? newAnimation()) as Animation;

/** What to write for a key on a path: the track. A scene with no animation block needs one first (`blockIfNone`). */
const blockIfNone = (): { path: Path; value: Value | object }[] => (model.doc.animation ? [] : [{ path: "scene/animation", value: newAnimation() }]);
function keyWrites(path: Path, value: number | number[], before: unknown): { path: Path; value: Value | object }[] {
  const out: { path: Path; value: Value | object }[] = [];
  const a = anim();
  const id = trackId(path);
  let track: AnimTrack = a.tracks[id] ?? { path, keys: [] };
  // First key on this value, not at the start: what it was stays at the start, as Max's Auto Key does.
  if (!track.keys.length && currentTime.value !== a.start && (typeof before === "number" || Array.isArray(before))) track = withKey(track, a.start, before as number | number[]);
  out.push({ path: trackPath(id), value: withKey(track, currentTime.value, value) });
  return out;
}

const differs = (a: unknown, b: unknown) => JSON.stringify(a) !== JSON.stringify(b);

/** The default of a modifier's, material's or map's setting a record doesn't hold, where it is a number. */
function settingDefault(path: Path): number | undefined {
  const [, table, id, name] = /^(modifier|material|map):([^/]+)\/params\/([^/]+)$/.exec(path) ?? [];
  if (!table || !id || !name) return undefined;
  const record = (table === "material" ? model.doc.materials : model.doc.maps)?.[id];
  const d =
    table === "modifier"
      ? modifierParameters[model.doc.modifiers[id]?.type as keyof typeof modifierParameters]?.parameters.find((p) => p.name === name)?.default
      : record && settingsFor(record).find((s) => s.name === name)?.default;
  return typeof d === "number" ? d : undefined;
}

/** Every keyable value of a node that a Set Key takes: its place, at this time. */
function placePaths(id: string): Path[] {
  return ["position", "rotation", "scale"].map((part) => `node:${id}/transform/${part}`);
}

/** Set Key: keys what's selected where it stands, and every animated value of it too. */
export function setKeyNow(): void {
  const ids = selected.value;
  if (!ids.length) return;
  model.transact("Set Key", () => {
    for (const id of ids) {
      const paths = new Set(placePaths(id));
      for (const track of Object.values(anim().tracks)) if (trackBelongsTo(model.doc, track, id)) paths.add(track.path);
      for (const path of paths) {
        const value = peek(model.doc, path);
        if (!isKeyableValue(path, value)) continue;
        for (const w of [...blockIfNone(), ...keyWrites(path, structuredClone(value), value)]) model.set(w.path, w.value);
      }
    }
  });
}

/** The tracks of what's selected. */
function selectedTracks(): AnimTrack[] {
  const ids = selected.value;
  return Object.values(anim().tracks).filter((t) => ids.some((id) => trackBelongsTo(model.doc, t, id)));
}

/** The frames holding a key of what's selected: the track bar's ticks. */
export const selectedKeys = computed<number[]>(() => {
  void docVersion.value;
  const frames = new Set<number>();
  for (const track of selectedTracks()) for (const key of track.keys) frames.add(key.t);
  return [...frames].sort((a, b) => a - b);
});

/** A key being dragged on the track bar: the tracks as the drag found them, so passing over a key doesn't take it. */
let keyDrag: { from: number; tracks: AnimTrack[] } | null = null;
export function startKeyDrag(from: number): void {
  keyDrag = { from, tracks: structuredClone(selectedTracks()) };
}
export function endKeyDrag(): void {
  keyDrag = null;
}

/** Moves the keys of what's selected from one frame to another, replacing any there. While dragging, from the drag's start. */
export function moveKeys(from: number, to: number): void {
  const tracks = keyDrag ? keyDrag.tracks : selectedTracks();
  if (keyDrag) from = keyDrag.from;
  model.transact("Move Keys", () => {
    for (const track of tracks) {
      const key = track.keys.find((k) => k.t === from);
      if (!key) continue;
      const keys = from === to ? track.keys : track.keys.filter((k) => k.t !== from && k.t !== to);
      if (from === to) {
        model.set(trackPath(trackId(track.path)), withKeys(track, structuredClone(keys)));
        continue;
      }
      keys.push({ ...key, t: to });
      keys.sort((a, b) => a.t - b.t);
      model.set(trackPath(trackId(track.path)), withKeys(track, keys));
    }
  }, { merge: "move-keys" });
  evaluate();
}

/** Deletes the keys of what's selected at a frame; a track left with none goes too. */
export function deleteKeys(frame: number): void {
  model.transact("Delete Keys", () => {
    for (const track of selectedTracks()) {
      if (!track.keys.some((k) => k.t === frame)) continue;
      const keys = track.keys.filter((k) => k.t !== frame);
      model.set(trackPath(trackId(track.path)), keys.length ? withKeys(track, keys) : undefined);
    }
  });
  evaluate();
}

/** The next or previous key of what's selected, for Max's Key Mode; or the next frame. */
export function stepKey(direction: 1 | -1): void {
  const t = currentTime.value;
  const keys = selectedKeys.value;
  const next = direction > 0 ? keys.find((k) => k > t) : keys.findLast((k) => k < t);
  if (next !== undefined) goToTime(next);
}

/** Time Configuration: the segment and rate. */
export function setTimeRange(range: { start?: number; end?: number; fps?: number }): void {
  model.transact("Time Configuration", () => {
    if (!model.doc.animation) model.set("scene/animation", newAnimation());
    for (const [name, value] of Object.entries(range)) if (value !== undefined) model.set(`scene/animation/${name}`, value);
  });
  goToTime(currentTime.value);
}

export function registerAnimationActions(): void {
  // Auto Key follows edits from inside SceneModel, so a key lands in the undo step of the edit that made it.
  model.companions.push((change: Change) => {
    // Making something isn't animating it, as in Max: what this step brought into being keys nothing.
    if (!autoKey.value || model.isNew(change.path)) return [];
    const pieces: { path: Path; before: unknown; after: unknown }[] = [];
    const whole = /^node:[^/]+\/transform$/.test(change.path);
    if (whole) {
      const b = change.before as Record<string, unknown> | undefined;
      const a = change.after as Record<string, unknown> | undefined;
      for (const part of ["position", "rotation", "scale"]) if (b && a && differs(b[part], a[part])) pieces.push({ path: `${change.path}/${part}`, before: b[part], after: a[part] });
    } else if (/^(modifier:[^/]+|object:[^/]+\/base|material:[^/]+|map:[^/]+)\/params$/.test(change.path)) {
      // A panel writes a modifier's settings whole: each number that changed is keyed on its own.
      const b = (change.before ?? {}) as Record<string, unknown>;
      const a = (change.after ?? {}) as Record<string, unknown>;
      for (const [name, value] of Object.entries(a)) {
        const path = `${change.path}/${name}`;
        // A setting the record didn't hold was at its default: the start key keeps that.
        if (typeof value === "number" && differs(b[name], value) && isKeyable(path) && isKeyableValue(path, value)) pieces.push({ path, before: b[name] ?? settingDefault(path), after: value });
      }
    // Only values a key can hold: an Edit Poly's steps or an Unwrap's layout are settings, not something to animate.
    } else if (isKeyable(change.path) && isKeyableValue(change.path, change.after)) pieces.push(change);
    // One block before them all: a position and a turn in one edit are two tracks, and each is written after it.
    return pieces.length ? [...blockIfNone(), ...pieces.flatMap((p) => keyWrites(p.path, p.after as number | number[], p.before))] : [];
  });

  // Undo, a shared scene's edits, keys made here (by a script, a tool, Set Key) and a new document can change what's at this time.
  model.onChange((changes, cause) => {
    if (cause === "undo" || cause === "redo" || cause === "remote" || (cause === "edit" && changes.some((c) => c.path.startsWith("scene/animation")))) queueMicrotask(evaluate);
    if (cause === "load") {
      playing.value = false;
      currentTime.value = animationOf(model.doc).start;
      queueMicrotask(evaluate);
    }
  });

  // The time stays inside a segment that was shortened elsewhere.
  watch(timeRange, ({ start, end }) => {
    if (currentTime.value < start || currentTime.value > end) currentTime.value = Math.min(end, Math.max(start, currentTime.value));
  });

  actions.register("anim.play", togglePlay);
  actions.register("anim.autoKey", () => (autoKey.value = !autoKey.value));
  actions.register("anim.setKey", setKeyNow);
  actions.register("anim.nextFrame", () => goToTime(currentTime.value + 1));
  actions.register("anim.previousFrame", () => goToTime(currentTime.value - 1));
  actions.register("anim.start", () => goToTime(timeRange.value.start));
  actions.register("anim.end", () => goToTime(timeRange.value.end));
  actions.register("anim.nextKey", () => stepKey(1));
  actions.register("anim.previousKey", () => stepKey(-1));
}

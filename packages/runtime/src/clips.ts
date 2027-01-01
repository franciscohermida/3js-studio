// A scene's clips as they play: each from its start, at the scene's own frames a second, once or round. No three.js here,
// only the keys and a function that writes a path, so a game's copy and the studio's own drawing play them alike.
import { clipTracks, type Path, playedAt, type SceneDocument, type Value } from "@3js-studio/scene";

interface Playing {
  time: number;
  loop: boolean;
}

export class Clips {
  readonly #playing = new Map<string, Playing>();
  /** Clips that have moved something since the last `forget`. */
  readonly #played = new Set<string>();

  constructor(
    readonly doc: SceneDocument,
    readonly write: (path: Path, value: Value) => void,
    /** A clip played to its end. */
    readonly ended: (clip: string) => void = () => {},
  ) {}

  /** Plays a clip from its start, once, or round if the clip says so. */
  play(clip: string, loop?: boolean): void {
    const clips = this.doc.animation?.clips ?? [];
    const found = clips.find((c) => c.name === clip);
    if (!found) throw new Error(`The scene has no clip "${clip}": it has ${clips.map((c) => c.name).join(", ") || "none"}.`);
    this.#played.add(clip);
    this.#playing.set(clip, { time: 0, loop: loop ?? found.loop ?? false });
  }
  /** Stops one where it is, or all of them. */
  stop(clip?: string): void {
    if (clip === undefined) this.#playing.clear();
    else this.#playing.delete(clip);
  }
  /** Stops them all, and says every path they have moved so far. */
  forget(): Path[] {
    this.stop();
    const paths = [...this.#played].flatMap((clip) => clipTracks(this.doc, clip)?.tracks.map((t) => t.path) ?? []);
    this.#played.clear();
    return [...new Set(paths)];
  }
  /** Whether a clip plays, or any does. */
  playing(clip?: string): boolean {
    return clip === undefined ? this.#playing.size > 0 : this.#playing.has(clip);
  }

  update(dt: number): void {
    const fps = this.doc.animation?.fps ?? 30;
    for (const [clip, playing] of [...this.#playing]) {
      const { start, end, tracks } = clipTracks(this.doc, clip)!;
      const length = end - start;
      playing.time += dt * fps;
      const over = playing.time >= length && (!playing.loop || !length);
      const frame = start + (over ? length : playing.time % length);
      for (const t of tracks) {
        const v = playedAt(this.doc, t, frame);
        if (v !== undefined) this.write(t.path, v);
      }
      if (!over) continue;
      this.#playing.delete(clip);
      this.ended(clip);
    }
  }
}

// What stands on a point and the cables between points, while the scene's controls are played over the views: what a control moves
// carries them as an edit does, drawn by the same pose as the rest of what is played, with nothing written.
import { cablesOf, followers, followWrites, type Id, laidPath, type Path, peek, type SceneDocument, subtree, type Value, write } from "@3js-studio/scene";

import { stageCables } from "./cables.ts";
import { placedScenes } from "./generatorTypes.ts";
import type { PlacedPose } from "./playPlaced.ts";
import type { ScenePose } from "./playPose.ts";
import { model } from "./studio.ts";

const sceneOf = (file: string) => placedScenes.docOf(file);

/** What may be carried: the paths a pose has to be ready to draw. */
export const carriedPaths = (doc: SceneDocument): Path[] => [
  ...followers(doc).flatMap((n) => [`node:${n.id}/transform/position`, `node:${n.id}/transform/rotation`]),
  ...cablesOf(doc).map((n) => laidPath(doc, n.id)),
];

export class Carried {
  readonly #changed: () => void;
  /** `pose` draws them; `changed` is told when a cable's line went on by itself. */
  constructor(
    readonly pose: ScenePose,
    changed: () => void,
  ) {
    this.#changed = changed;
  }

  /** The document as it is played, its records copied where something is. */
  #played(more: ReadonlyMap<Path, Value>): { doc: SceneDocument; moved: Set<Id> } {
    const { doc } = model;
    const out: SceneDocument = { ...doc, nodes: { ...doc.nodes }, objects: { ...doc.objects } };
    const own = new Set<string>(), moved = new Set<Id>();
    const put = (path: Path, value: Value) => {
      const [, kind, id] = /^(node|object):([^/]+)\/(?:transform|base\/values|base\/params\/laid)(?:\/|$)/.exec(path) ?? [];
      const table = (kind === "node" ? out.nodes : out.objects) as Record<Id, unknown>;
      if (!id || !table[id]) return;
      if (!own.has(`${kind}:${id}`)) {
        own.add(`${kind}:${id}`);
        table[id] = structuredClone(table[id]);
      }
      if (path.includes("/base/values/")) (table[id] as { base: { values?: object } }).base.values ??= {};
      write(out, path, value);
      if (kind === "node") for (const n of subtree(doc, id)) moved.add(n.id);
      else if (path.includes("/base/values/")) for (const n of Object.values(doc.nodes)) if (n.object === id) moved.add(n.id);
    };
    for (const [path, value] of [...this.pose.values, ...more]) put(path, value);
    for (const w of followWrites(out, sceneOf)) {
      this.pose.set(w.path, w.value as Value);
      put(w.path, w.value as Value);
    }
    return { doc: out, moved };
  }

  /** Brings them to what is played now. `more`: what is played that the pose doesn't hold (a placed scene's own inputs); `placed`: that scene. */
  update(moving: boolean, more: ReadonlyMap<Path, Value> = new Map(), placed: PlacedPose | null = null): void {
    const { doc, moved } = this.#played(more);
    if (!cablesOf(doc).length) return;
    stageCables({
      doc,
      moved,
      moving,
      partsOf: (id) => (placed?.id === id ? placed : this.pose.placed(id))?.parts() ?? null,
      draw: (path, value) => {
        // Only what shows: being told has it worked out again.
        if (JSON.stringify(this.pose.values.get(path) ?? peek(model.doc, path)) === JSON.stringify(value)) return;
        this.pose.set(path, value);
        this.#changed();
      },
    });
  }
  dispose(): void {
    stageCables(null);
  }
}

// The materials and maps of scenes placed together, kept apart. Each is drawn once by its id, whichever scene it came from; two scenes
// that began as copies of one share ids, and once their textures differ (each folder has its own wood.png) one material would be made
// over for the other each time either is drawn, without end. In memory only: a file's ids are never written differently.
import { type Id, type SceneDocument, trackId, wiredId } from "@3js-studio/scene";

type Kind = "material" | "map";

export class Apart {
  /** What each id was first seen as, and what others by that id are called. */
  private seen = new Map<string, Map<string, Id>>();

  private open: () => SceneDocument | null;

  /** `open`: the scene that places them. Its records may be edited at any time, so its ids are its alone. */
  constructor(open: () => SceneDocument | null) {
    this.open = open;
  }

  /** Gives the document's records other ids where one drawn already has the same and isn't the same. */
  keep(doc: SceneDocument): SceneDocument {
    const names: Record<Kind, Map<Id, Id>> = { material: new Map(), map: new Map() };
    const own = this.open();
    const list = (kind: Kind, of: SceneDocument | null) => (kind === "map" ? of?.maps : of?.materials) ?? {};
    for (const kind of ["map", "material"] as const)
      for (const id of Object.keys(list(kind, doc))) {
        const key = `${kind}:${id}`;
        const state = stateOf(doc, id);
        let known = this.seen.get(key);
        if (!known) this.seen.set(key, (known = new Map()));
        let as = known.get(state);
        if (!as) known.set(state, (as = known.size || list(kind, own)[id] ? `${id}~${known.size + 1}` : id));
        if (as !== id) names[kind].set(id, as);
      }
    if (!names.map.size && !names.material.size) return doc;

    const record = (id: Id) => names.material.get(id) ?? names.map.get(id) ?? id;
    const wire = (to: string) => {
      const { id, output } = wiredId(to);
      return output === null ? record(id) : `${record(id)}#${output}`;
    };
    const path = (text: string) => text.replace(/^(material|map):([^/]+)/, (all, kind: Kind, id: Id) => (names[kind].has(id) ? `${kind}:${names[kind].get(id)}` : all));
    // Inputs, drivers and tracks say what they set by its path, wherever in the document they are
    const walk = (v: unknown): unknown => {
      if (typeof v === "string") return path(v);
      if (Array.isArray(v)) return v.map(walk);
      if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [path(k), walk(x)]));
      return v;
    };
    const out = walk(doc) as SceneDocument;
    const renamed = <T extends { id: Id; maps: Record<string, string> }>(kind: Kind, of: Record<Id, T> | undefined) =>
      of && Object.fromEntries(
        Object.entries(of).map(([was, r]) => {
          const id = names[kind].get(was) ?? was;
          return [id, { ...r, id, maps: Object.fromEntries(Object.entries(r.maps).map(([slot, to]) => [slot, to && wire(to)])) }];
        }),
      );
    out.maps = renamed("map", out.maps);
    out.materials = renamed("material", out.materials);
    for (const n of Object.values(out.nodes)) if (n.material) n.material = names.material.get(n.material) ?? n.material;
    if (out.animation) out.animation.tracks = Object.fromEntries(Object.values(out.animation.tracks).map((t) => [trackId(t.path), t]));
    return out;
  }
}

/** A record with all it wires. */
function stateOf(doc: SceneDocument, id: Id, depth = 0): string {
  const record = doc.materials?.[id] ?? doc.maps?.[id];
  if (!record || depth > 16) return id;
  return JSON.stringify([record, Object.values(record.maps).map((to) => to && stateOf(doc, wiredId(to).id, depth + 1))]);
}

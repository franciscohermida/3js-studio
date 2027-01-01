// The generators host apps registered (generators.ts loads them): what the Modify panel and the stack read to show
// a generator's settings, kept apart from the loading so stacks.ts can read it without importing the studio.
import type { PrimitiveParameter, PrimitiveSpec, SceneDocument } from "@3js-studio/scene";
import { ref, shallowRef } from "vue";

/** A host's setting, as its packages declare one (docs/hosts.md). */
export type HostParam =
  | { key: string; label: string; kind: "number"; min: number; max: number; step: number; value: number }
  | { key: string; label: string; kind: "bool"; value: boolean }
  | { key: string; label: string; kind: "choice"; options: readonly string[]; value: string };

/** What a person places and drags to drive a generator, in three.js metres, y up: the cooker's guides. */
export type { Guide as HostGuide, V3 } from "@3js-studio/cook";
import type { Guide as HostGuide } from "@3js-studio/cook";

export interface HostGuideSpec {
  key: string;
  label: string;
  kind: HostGuide["kind"];
  snap: "surface" | "level" | "plane";
}

export interface HostPackage {
  id: string;
  name: string;
  kind: "renderer" | "world-aware" | "world-changing";
  what: string;
  guides: HostGuideSpec[];
  params: HostParam[];
  start: Record<string, HostGuide>;
}

/** A registered generator type: its package, the host it came from, and its settings as the panel draws them. */
export interface GeneratorType {
  host: string;
  pkg: HostPackage;
  spec: PrimitiveSpec;
}

export const generatorTypes = shallowRef(new Map<string, GeneratorType>());
/** Builders the hosts cooked (generator types made into named parts, not in a package list), by type: their host. */
export const builderTypes = shallowRef(new Map<string, string>());

/** The seed, shown beside a package's own settings: changing it gives another of the same. */
const SEED: PrimitiveParameter = { name: "seed", label: "Seed", kind: "integer", default: 1, min: 0, hint: "Another number gives another of the same kind" };

/** A package's settings as a primitive's, so the Modify panel draws them with its own fields. */
export function specOf(pkg: HostPackage): PrimitiveSpec {
  const parameters = pkg.params.map((p): PrimitiveParameter =>
    p.kind === "number"
      ? // A count (whole steps) is spun in whole numbers, as the host reads it.
        { name: p.key, label: p.label, kind: Number.isInteger(p.step) && p.step >= 1 ? "integer" : "number", min: p.min, max: p.max, default: p.value }
      : p.kind === "bool"
        ? { name: p.key, label: p.label, kind: "boolean", default: p.value }
        : { name: p.key, label: p.label, kind: "choice", choices: p.options, default: p.value },
  );
  return { type: pkg.id, label: pkg.name, steps: [], parameters: [SEED, ...parameters] };
}

export const generatorType = (type: string) => generatorTypes.value.get(type);

/**
 * The scenes a scene places, as read from the host's folder (generators.ts sets `docOf`): a document, or null while
 * it is on its way or isn't there. `placedVersion` counts arrivals, so what shows their settings looks again. `from` is the
 * folder the open scene's come from, for what is saved to say: as it says itself, else the one they were found in;
 * undefined while none was found, since a guess written down would hide them for good.
 */
export const placedScenes: { docOf: (file: string) => SceneDocument | null; self: () => string | null; host: () => string | null; from: (doc: SceneDocument) => string | undefined; using: (doc: SceneDocument) => string | undefined } = { docOf: () => null, self: () => null, host: () => null, from: (doc) => doc.placesFrom, using: (doc) => doc.placesFrom };
export const placedVersion = ref(0);

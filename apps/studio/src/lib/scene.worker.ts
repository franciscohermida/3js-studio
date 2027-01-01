// The cooks the page shares out (cookPool.ts): a scene placed in the open one, with the lines the wireframe views draw,
// and a graph that reads the open one or takes seconds. What each made goes back with its arrays given away.
import { evaluateGraph, type GraphContext, graphInstances, graphSays, graphThreeGeometry } from "@3js-studio/cook";
import { useKernels } from "@open-formats/geo";
import { fieldKernels, loadModifiers } from "@open-formats/three-modifiers";
import { cookParts } from "@3js-studio/runtime/parts";
import type { SceneDocument } from "@3js-studio/scene";
import type * as THREE from "three";

import { buffersOf, type CookedGeometry, toCooked } from "./cookMessage.ts";
import type { PoolAnswer, PoolAsk, SceneAnswer, SceneAsk, SentParts } from "./cookPool.ts";
import { graphReport } from "./graphReport.ts";
import { cookPlacement, edgeLines, polygonLines } from "./placement.ts";

/** The engine, and its kernels for the graphs' fields, as the page has them: the same numbers from the same code. */
const ready = loadModifiers().then(() => useKernels(fieldKernels()));
/** The placed scenes' documents, kept as they come. */
const files = new Map<string, SceneDocument | null>();
/** Where a graph's answers go while it waits for them. */
let told: ((answers: SceneAnswer[]) => void) | null = null;

/** Its bounds go with it: the page would work them out, for thousands of meshes, in the first frame that draws them. */
function message(geometry: THREE.BufferGeometry): CookedGeometry {
  geometry.computeBoundingSphere();
  const { center, radius } = geometry.boundingSphere!;
  return { ...toCooked(geometry), sphere: [center.x, center.y, center.z, radius] };
}
/** A mesh as a message, with its lines; its polygons' edges go in its notes, and the page draws them on the vertices it has (`linesThatCame`). */
function drawnOf(geometry: THREE.BufferGeometry): { surface: CookedGeometry; edges: CookedGeometry | null } {
  const lines = polygonLines(geometry) ? null : edgeLines(geometry);
  return { surface: message(geometry), edges: lines && message(lines) };
}
const given = (cooked: (CookedGeometry | null)[]) => [...new Set(cooked.flatMap((c) => (c ? buffersOf({ surface: c }) : [])))];

self.onmessage = async (e: MessageEvent<{ turn: number; ask: PoolAsk }>) => {
  const { turn, ask } = e.data;
  if (ask.kind === "answers") return told?.(ask.answers);
  const post = (answer: PoolAnswer, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage({ turn, answer }, transfer);
  try {
    if (ask.kind !== "graph") for (const [file, doc] of ask.files) files.set(file, doc);
    await ready;
    const host = { guidesOf: () => undefined, cookParts: () => null, sceneOf: (file: string) => files.get(file) ?? null };
    if (ask.kind === "placement") {
      const { meshes, lights, problems } = cookPlacement(ask.doc, ask.id, host, ask.self);
      const out = meshes.map((m) => ({ material: m.material, ...drawnOf(m.geometry), space: m.space?.elements, scene: m.scene, render: m.render }));
      post({ meshes: out, lights, problems }, given(out.flatMap((m) => [m.surface, m.edges])));
    } else if (ask.kind === "parts") {
      const { meshes, lights, problems } = cookParts(files.get(ask.file)!, ask.written, host, { packed: false, within: [ask.file] });
      const parts: SentParts = {
        meshes: [...meshes].map(([node, list]) => [node, list.map((m) => ({ material: m.material, ...drawnOf(m.geometry), at: m.at?.elements }))]),
        lights: [...lights].map(([node, list]) => [node, list.map((l) => ({ ...l, at: l.at.elements }))]),
        problems,
      };
      post({ parts }, given(parts.meshes.flatMap(([, list]) => list.flatMap((m) => [m.surface, m.edges]))));
    } else {
      const known = new Map<string, SceneAnswer>();
      for (;;) {
        // What it asks of the scene is the page's to say. A question not answered yet fails its node, and what waits on
        // it; once told, the graph runs again, its other steps kept from the first time.
        const asks: SceneAsk[] = [];
        const say = (a: SceneAsk): SceneAnswer => {
          const key = JSON.stringify(a);
          if (known.has(key)) return known.get(key)!;
          asks.push(a);
          throw new Error("asked of the scene, not answered yet");
        };
        const contextOf = (of?: string): GraphContext => ({
          lookup: (ref) => ask.merges[ref] ?? null,
          contextFor: (ref) => contextOf(ref),
          world(box) {
            const a = say({ kind: "world", box, of });
            return a && "triangles" in a ? { key: a.key, triangles: () => a.triangles } : null;
          },
          guide(ref) {
            const a = say({ kind: "guide", ref, of });
            return a && "points" in a ? a : null;
          },
          mesh(ref) {
            const a = say({ kind: "mesh", ref, of });
            return a && "triangles" in a ? { key: a.key, triangles: () => a.triangles } : a && "refused" in a ? a : null;
          },
        });
        const result = evaluateGraph(ask.graph, ask.at, undefined, contextOf());
        const made = result.geometry;
        if (asks.length) {
          // Every guide and object at once, then the world one question at a time: after one went unanswered, a World fitted
          // round what waits for it asks about the default box instead: 6 m of the scene, whose every edit would cook the graph again.
          const named = asks.filter((a) => a.kind !== "world");
          const now = named.length ? named : asks.slice(0, 1);
          const answers = await new Promise<SceneAnswer[]>((resolve) => {
            told = resolve;
            post({ asks: now });
          });
          told = null;
          now.forEach((a, k) => known.set(JSON.stringify(a), answers[k] ?? null));
          continue;
        }
        if (ask.reportOnly) return post({ report: structuredClone(graphReport(result, { colour: ask.colour, ranges: true })) });
        const surface = graphThreeGeometry(made, ask.colour, [...ask.attributes, "normal"]);
        // A copy goes: the steps kept here may share their arrays with it.
        const graph = structuredClone({ surface: toCooked(surface), instances: graphInstances(made).map((i) => ({ ...i, geometry: toCooked(i.geometry) })), said: graphSays(result), report: graphReport(result, { colour: ask.colour }) });
        surface.dispose();
        post({ graph }, [...given([graph.surface, ...graph.instances.map((i) => i.geometry)])]);
        return;
      }
    }
  } catch (error) {
    post({ error: error instanceof Error ? error.message : String(error) });
  }
};

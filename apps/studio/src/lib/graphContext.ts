// Graphs that read the scene (World, Guide, Host Generator): what each reads of the studio's scene (`graphContextFor`:
// the world's triangles in reach, a guide's points, a host's generator cooked), keyed by what is drawn so a graph cooks
// again only when what it reads changed; and the readers drawn again a moment after the scene settles
// (`scheduleReaders`). generators.ts calls it when what generators draw changes; graphs are no world to each other.
import * as THREE from "three";
import { type Id, type Value } from "@3js-studio/scene";
import { evaluateGraph, type GraphContext, graphLookupIn, graphReadsScene, objectSpace } from "@3js-studio/cook";
import { geometryFromThree } from "@open-formats/geo";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { generatorTypes, type HostGuide, type HostGuideSpec, type V3 } from "./generatorTypes.ts";
import { type GenInstance, readGuide, worldMeshes, worldQuery, type WorldQuery } from "./core/hosts.ts";
import { editor } from "./studio.ts";
import { loaded } from "./generators.ts";


/** The graph objects that read the scene, with their nodes. */
export function sceneReaders(): { object: Id; nodes: Id[] }[] {
  const doc = editor.model.doc;
  return Object.values(doc.objects)
    .filter((o) => o.base.kind === "graph" && graphReadsScene(o.base.graph))
    .map((o) => ({ object: o.id, nodes: Object.values(doc.nodes).filter((n) => n.object === o.id).map((n) => n.id) }));
}

let readersTimer = 0;
/**
 * A new document: what the readers were last drawn with is forgotten. The same file opened again (after a reload had
 * restored it) cooked its graphs against a world not yet drawn, and when the world came the key matched the one kept
 * from before, so they were never drawn again: a room's cables stayed empty (2026-12-11).
 */
export function forgetReaders(): void {
  readerKeys.clear();
}
/** What each reader's result was keyed by when last drawn: a pass that finds the same key draws nothing again. */
const readerKeys = new Map<Id, string>();
/** A moment after the scene settles, the readers whose result changed (a guide moved, the world changed) are drawn again. */
export function scheduleReaders() {
  clearTimeout(readersTimer);
  readersTimer = window.setTimeout(() => {
    for (const r of sceneReaders()) {
      const base = editor.model.doc.objects[r.object]?.base;
      if (base?.kind !== "graph") continue;
      const result = evaluateGraph(base.graph, base.graph.output, undefined, graphContextFor(r.object));
      if (readerKeys.get(r.object) === result.key) continue;
      readerKeys.set(r.object, result.key);
      editor.sceneView.refresh(r.object);
    }
  }, 180);
}

const roundTo = (c: number) => Math.round(c * 1e5) / 1e5 + 0;
/** A short hash of a long key (FNV-1a, two lanes). */
function fnv32(text: string): string {
  let a = 0x811c9dc5, b = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x5bd1e995);
  }
  return (a >>> 0).toString(36) + (b >>> 0).toString(36) + text.length.toString(36);
}

/**
 * What a graph object reads of the scene, in its own space (Max's, Z up): the world around it (every mesh drawn but its
 * own), the Points and Lines it names, and the hosts' generators cooked against that world. sceneView hands it to the
 * graph each time it cooks; each answer's key holds the world's version and where the object stands.
 */
/** A batch's instances as a key (how many, and a hash of where each stands: a batch moves them in place). */
function instancesKey(m: THREE.Mesh): string {
  const batch = m as unknown as THREE.InstancedMesh;
  if (!batch.isInstancedMesh) return "";
  const a = batch.instanceMatrix.array;
  let h = 2166136261;
  for (let i = 0; i < batch.count * 16; i++) h = Math.imul(h ^ Math.round(a[i]! * 1e4), 16777619);
  return `${batch.count}/${(h >>> 0).toString(36)}`;
}

export function graphContextFor(object: Id): GraphContext {
  const doc = editor.model.doc;
  const node = Object.values(doc.nodes).find((n) => n.object === object);
  const toWorld = node ? objectSpace(doc, node.id) : new THREE.Matrix4();
  const toObject = toWorld.clone().invert();
  const place = toWorld.elements.map(roundTo).join(",");
  let world: WorldQuery | null = null;
  let meshes: THREE.Mesh[] | null = null;
  // Graphs that read the scene are no world to each other (nor to themselves), as generators are only what the
  // world-changing ones built: two in one room would each cook again for the other's new drawing, without end.
  const readers = new Set(sceneReaders().flatMap((r) => r.nodes));
  // What generators and builders drew is world too (a host's room): every owner is let in, the readers taken out.
  const meshesOf = () => (meshes ??= worldMeshes(editor.sceneView.root, new Set(Object.keys(doc.nodes))).filter((m) => !readers.has(m.userData.studioId as Id) && !readers.has(m.userData.generatedBy as Id)));
  const worldOf = () => (world ??= worldQuery(meshesOf()));
  /**
   * What is drawn in reach (every mesh when no box is given), as a key: each mesh's geometry and where it stands. The
   * document's version alone missed what is drawn after it (a reload cooks the graphs before the rest is drawn).
   */
  const worldKey = (reach?: THREE.Box3) => {
    const box = new THREE.Box3();
    return meshesOf()
      .filter((m) => {
        if (!reach) return true;
        // A batch's bounds are where its instances stand, not one copy's.
        const batch = m as unknown as THREE.InstancedMesh;
        if (batch.isInstancedMesh) batch.computeBoundingBox();
        else m.geometry.boundingBox ?? m.geometry.computeBoundingBox();
        return box.copy(batch.isInstancedMesh ? batch.boundingBox! : m.geometry.boundingBox!).applyMatrix4(m.matrixWorld).intersectsBox(reach);
      })
      .map((m) => `${m.geometry.uuid}:${instancesKey(m)}:${m.matrixWorld.elements.map(roundTo).join(",")}`)
      .join("|");
  };
  const v = new THREE.Vector3();
  const intoObject = (p: V3): V3 => v.set(p[0], p[1], p[2]).applyMatrix4(toObject).toArray() as V3;
  const guideOf = (ref: string): HostGuide | null => {
    const n = doc.nodes[ref] ?? Object.values(doc.nodes).find((x) => x.name === ref);
    const o = n?.object ? doc.objects[n.object] : undefined;
    if (!n || !o) return null;
    const kind = o.base.kind === "helper" ? "point" : o.base.kind === "spline" || o.base.kind === "shape" ? "line" : null;
    return kind ? readGuide({ key: "", label: "", kind } as HostGuideSpec, o, editor.sceneView.groupOf(n.id)) : null;
  };
  return {
    lookup: graphLookupIn(doc),
    contextFor: (ref) => {
      const n = doc.nodes[ref] ?? Object.values(doc.nodes).find((x) => x.name === ref);
      return n?.object && doc.objects[n.object]?.base.kind === "graph" ? graphContextFor(n.object) : undefined;
    },
    world: (box) => ({
      key: `${fnv32(worldKey(new THREE.Box3(new THREE.Vector3(...box.min), new THREE.Vector3(...box.max)).applyMatrix4(toWorld)))}|${place}`,
      triangles: () => {
        const reach = new THREE.Box3(new THREE.Vector3(...box.min), new THREE.Vector3(...box.max)).applyMatrix4(toWorld);
        const tris = worldOf().triangles?.({ min: reach.min.toArray() as V3, max: reach.max.toArray() as V3 }) ?? new Float32Array();
        const out = new Float32Array(tris.length);
        for (let k = 0; k < tris.length; k += 3) out.set(intoObject([tris[k]!, tris[k + 1]!, tris[k + 2]!]), k);
        return out;
      },
    }),
    guide: (ref) => {
      const g = guideOf(ref);
      if (!g) return null;
      const points = (g.kind === "point" ? [g.at] : g.kind === "line" ? g.points : g.kind === "spline" ? g.knots.map((k) => k.point) : g.kind === "rect" ? [g.a, g.b] : [g.min, g.max]).map(intoObject);
      const closed = g.kind === "spline" && !!g.closed;
      return { points, closed, key: JSON.stringify(points.map((p) => p.map(roundTo))) + closed };
    },
    host: (pkg, seed, settings, guides) => {
      const found = [...generatorTypes.value].find(([key, t]) => key === pkg || t.pkg.id === pkg);
      const hostOf = found ? loaded.get(found[1].host) : undefined;
      if (!found || !hostOf) return null;
      const [type, t] = found;
      // Named guides are read from the scene. A graph naming none gets the package's sample (its start); one naming some
      // gets only those: a sample guide filled in beside them stood elsewhere (a growth graph's sample patch, by the origin,
      // stretched what it reads from a room 12 m away to there).
      const read: Record<string, HostGuide> = {};
      const named = Object.values(guides).some((r) => !!r);
      for (const spec of t.pkg.guides) {
        const ref = guides[spec.key];
        const n = ref ? (doc.nodes[ref] ?? Object.values(doc.nodes).find((x) => x.name === ref)) : undefined;
        const o = n?.object ? doc.objects[n.object] : undefined;
        const g = (n && readGuide(spec, o, editor.sceneView.groupOf(n.id))) ?? (named ? undefined : t.pkg.start[spec.key]);
        if (g) read[spec.key] = g;
      }
      const params = { ...Object.fromEntries(t.pkg.params.map((p) => [p.key, p.value as Value])), ...settings };
      const instance: GenInstance = { id: node?.name ?? "graph", package: type, seed, params, guides: read };
      const reads = t.pkg.kind !== "renderer";
      return {
        key: `${JSON.stringify(instance)}|${reads ? fnv32(worldKey()) : ""}|${place}`,
        cook: () => {
          const cooked = hostOf.module.cookInstance(instance, reads ? worldOf() : undefined);
          if (!cooked) throw new Error(`${t.pkg.name} made nothing`);
          const { still, swaying } = hostOf.module.meshOf(cooked);
          const parts = [still, swaying].filter((g): g is THREE.BufferGeometry => !!g?.getAttribute("position"));
          const plain = parts.map((g) => {
            const p = new THREE.BufferGeometry().setAttribute("position", g.getAttribute("position").clone());
            if (g.index) p.setIndex(g.index.clone());
            else p.setIndex([...Array(g.getAttribute("position").count).keys()]);
            return p;
          });
          const whole = plain.length > 1 ? mergeGeometries(plain) : plain[0];
          if (!whole) throw new Error(`${t.pkg.name} made nothing`);
          // Its parts stand in the world: into this object's space.
          whole.applyMatrix4(toObject);
          const g = geometryFromThree(whole as never);
          whole.dispose();
          return g;
        },
      };
    },
  };
}

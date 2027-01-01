// A placed scene as its played controls have it: a live copy of it by the runtime, as a game would hold one, drawn in the
// placement's place while the views draw (playControls.ts). It is another copy of the asset the placement is drawn from (generators.ts), so its geometry
// is there already. The copy hangs from the placement's node for a draw and is taken away after it, and the placement's lights are as the copy has them for
// that draw, so everything that reads the scene between two draws finds the placement as its values have it.
import { loadModifiers } from "@3js-studio/cook";
import type { Asset, AssetCopy } from "@3js-studio/runtime";
import { type Id, type InputValue, inputOf, inputValue, metresPerUnit, type RenderFlags, type SceneDocument, type Value } from "@3js-studio/scene";
import { LAYER } from "@3js-studio/viewport";
import * as THREE from "three";

import { placementParts } from "./generators.ts";
import { intoObject, lightsOf, linesOf, partsOf } from "./livePlacement.ts";
import type { PlacedLights } from "./placedLights.ts";
import { uncompiled } from "./playPose.ts";
import { giveTangents } from "./sceneView.ts";
import { compiledForViews, model, sceneView } from "./studio.ts";

/** Why a placement can't be played where it stands, or null. */
export function unplayablePlacement(id: Id): string | null {
  const object = model.doc.objects[model.doc.nodes[id]?.object ?? ""];
  if (object?.base.kind !== "scene") return "That object places no scene.";
  return object.modifiers.some((m) => model.doc.modifiers[m]?.enabled !== false) ? "It has modifiers of its own, which bend the scene it places as one piece: open that scene to play it." : null;
}

export class PlacedPose {
  readonly asset: Asset;
  readonly copy: AssetCopy;
  /** The document it was made from: read again from its file, it is another. */
  readonly doc: SceneDocument;
  readonly #stand = new THREE.Group();
  readonly #wire: THREE.LineBasicMaterial;
  readonly #lights: PlacedLights | undefined;
  #back: (() => void) | null = null;
  #cooked = { at: 0, took: 0 };

  /** A placement's live copy, at its own inputs' values; null while its scenes are being read. Holds the page while it cooks. */
  static of(id: Id): PlacedPose | null {
    const parts = placementParts(id);
    return parts && new PlacedPose(id, parts);
  }
  static ready = loadModifiers;

  private constructor(
    readonly id: Id,
    parts: NonNullable<ReturnType<typeof placementParts>>,
  ) {
    this.doc = parts.doc;
    this.asset = parts.asset;
    this.#lights = parts.lights;
    // Its materials are the ones the placement wears now, so what they are drawn with is there.
    this.asset.pool.askMaterials();
    this.copy = this.asset.copy({ values: parts.values, changes: parts.changes, within: parts.within });
    this.#wire = new THREE.LineBasicMaterial({ color: model.doc.nodes[id]?.wireColor ?? "#8fb3d9" });
    this.#stand.add(this.copy.object);
    this.#stand.matrixAutoUpdate = false;
    // In the node's drawing as the cooker stands a placed scene (cook's `#placedScene`): the scene's own axes, from metres.
    this.#stand.matrix.copy(intoObject(metresPerUnit(model.doc)));
    // What the placement's own drawing says of itself: `drawnFor` and what goes by it find the copy in its place.
    this.#stand.userData = { generated: true, studioId: id };
    this.rest();
    this.cook(true);
    this.#dress();
  }

  /** As the placement has it: every input at the value it gives, each part in the state that says, and what a clip or a click inside has moved back in its place. */
  rest(): void {
    const base = model.doc.objects[model.doc.nodes[this.id]?.object ?? ""]?.base;
    this.copy.change(base?.kind === "scene" ? base.changes : undefined);
    this.copy.reset(base?.kind === "scene" ? (base.values as Record<string, Value>) : undefined);
  }
  set(key: string, value: Value): void {
    const input = inputOf(this.asset.interface, key);
    const v = input && inputValue(input, value);
    if (v !== undefined) this.copy.inputs[key] = v as InputValue;
  }

  /** Whether its node still places the document this was made of. */
  get stands(): boolean {
    return !unplayablePlacement(this.id) && placementParts(this.id)?.doc === this.doc;
  }

  /** Whether an input that changes geometry waits for a cook. */
  get waits(): boolean {
    return this.copy.needsCook;
  }
  cook(now: boolean): void {
    if (!this.copy.needsCook) return;
    const started = performance.now();
    if (!now && started - this.#cooked.at < 3 * this.#cooked.took) return;
    this.copy.cook();
    this.#dress();
    this.#cooked = { at: performance.now(), took: performance.now() - started };
  }

  /** Its surfaces where they stand in the scene, as played. */
  parts(): { geometry: THREE.BufferGeometry; matrix: THREE.Matrix4 }[] {
    const space = this.#stand.parent ? null : sceneView.spaceOf(this.id);
    if (space) this.#stand.updateMatrixWorld(true);
    return this.#meshes().filter((m) => m.geometry.getAttribute("position")?.count).map((m) => ({ geometry: m.geometry, matrix: space ? space.matrixWorld.clone().multiply(m.matrixWorld) : m.matrixWorld.clone() }));
  }
  #meshes(): THREE.Mesh[] {
    const out: THREE.Mesh[] = [];
    this.copy.object.traverse((o) => void ((o as THREE.Mesh).isMesh && out.push(o as THREE.Mesh)));
    return out;
  }
  /** What the studio's drawing of a placement has and a game's hasn't: the layer it shows on, whose it is, and the lines a wireframe view draws. */
  #dress(): void {
    let flags: Map<THREE.Object3D, RenderFlags | undefined> | undefined;
    for (const mesh of this.#meshes()) {
      if (mesh.userData.dressed === mesh.geometry.uuid) continue;
      flags ??= new Map(partsOf(this.copy).map((part) => [part.from, part.render]));
      mesh.userData.placedRender = flags.get(mesh);
      mesh.userData.dressed = mesh.geometry.uuid;
      mesh.userData.studioId = mesh.userData.generatedBy = this.id;
      mesh.layers.set(LAYER.content);
      giveTangents(mesh, mesh.material);
      for (const o of [...mesh.children])
        if (o.userData.edges) o.removeFromParent();
      const edges = linesOf(mesh.geometry);
      if (!edges) continue;
      const lines = new THREE.LineSegments(edges, this.#wire);
      lines.layers.set(LAYER.edges);
      lines.userData = { studioId: this.id, edges: true };
      mesh.add(lines);
    }
  }

  /** Has what it draws compiled beside the views: a material shared with the placement is drawn on other geometry here, and one an input changes is a copy. */
  async prepare(): Promise<void> {
    this.begin();
    const all: (THREE.Mesh | THREE.LineSegments)[] = [];
    this.#stand.traverse((o) => void (((o as THREE.Mesh).isMesh || (o as THREE.LineSegments).isLineSegments) && all.push(o as THREE.Mesh)));
    this.end();
    const group = uncompiled(all);
    if (group) await compiledForViews(group);
  }

  begin(): void {
    if (this.#back) this.end();
    const space = sceneView.spaceOf(this.id);
    if (!space) return;
    // Swapped in the list itself: adding and removing would change the order the rest is found in.
    const at = space.children.findIndex((o) => o.userData.generated);
    const own = space.children[at];
    if (own) {
      space.children[at] = this.#stand;
      own.parent = null;
    } else space.children.push(this.#stand);
    this.#stand.parent = space;
    this.#stand.matrixWorldNeedsUpdate = true;
    space.updateWorldMatrix(true, false);
    this.#stand.updateMatrixWorld(true);
    const exposure = 2 ** (typeof model.doc.viewExposure === "number" ? model.doc.viewExposure : 0);
    const metres = metresPerUnit(model.doc);
    const lit = this.#lights?.pose(lightsOf(this.id, this.copy, metres), metres, exposure);
    this.#back = () => {
      lit?.();
      const k = space.children.indexOf(this.#stand);
      if (k >= 0) space.children.splice(k, 1, ...(own ? [own] : []));
      if (own) own.parent = space;
      this.#stand.parent = null;
    };
  }
  end(): void {
    this.#back?.();
    this.#back = null;
  }

  dispose(): void {
    this.end();
    this.#wire.dispose();
    this.copy.dispose();
  }
}

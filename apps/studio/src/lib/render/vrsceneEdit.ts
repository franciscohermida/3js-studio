// The scene sent to a boa-ray renderer on the page: whole at first, then only what changed. Plugins keep their names from
// one writing of the scene to the next (vrscene.ts), so an edit is the plugins whose values differ, the names gone, and
// the files it hasn't had. A heavy mesh goes as a .vrmesh beside the text, its numbers as they are: in the text each
// byte is two letters, to write, hold and read.
import type { BoaRayFile } from "@boxofapps/ray-wasm";
import { sameMesh, writeVrmesh } from "@3js-studio/renderers/vrmesh";
import { VOLUME_FILE, type Vrscene, type VrPlugin, vrsceneText } from "./vrscene.ts";

/** Numbers in a mesh's positions past which it goes as a file. */
const HEAVY = 3000;

export interface SceneEdit {
  plugins: string;
  removed: string[];
  files: BoaRayFile[];
}

const meshFile = (p: VrPlugin): BoaRayFile => ({ name: `${p.name}.vrmesh`, bytes: writeVrmesh(p.mesh!) });
const byFile = (p: VrPlugin): VrPlugin => ({ type: "GeomMeshFile", name: p.name, params: { file: `"${p.name}.vrmesh"` } });

const same = (a: VrPlugin, b: VrPlugin): boolean => {
  if (a.type !== b.type || !a.mesh !== !b.mesh || (a.mesh && !sameMesh(a.mesh, b.mesh!))) return false;
  const keys = Object.keys(a.params);
  return keys.length === Object.keys(b.params).length && keys.every((k) => a.params[k] === b.params[k]);
};

export class SceneSender {
  #has = new Map<string, VrPlugin>();
  #files = new Set<string>();
  /** Meshes sent as files: one stays so when it changes, and no longer counts as a mesh in the text. */
  #asFiles = new Set<string>();

  /** Whether the renderer has a file of that name already (a volume's frame, read only when it hasn't). */
  has(name: string): boolean {
    return this.#files.has(name);
  }

  /** The whole scene, for a new renderer. */
  whole(scene: Vrscene): { text: string; files: BoaRayFile[] } {
    this.#has = new Map(scene.plugins.map((p) => [p.name, p]));
    this.#asFiles = new Set(scene.plugins.filter((p) => p.mesh && p.mesh.positions.length > HEAVY).map((p) => p.name));
    this.#files = new Set(scene.files.map((f) => f.name));
    const heavy = scene.plugins.filter((p) => this.#asFiles.has(p.name));
    return { text: vrsceneText(scene.plugins.map((p) => (this.#asFiles.has(p.name) ? byFile(p) : p))), files: [...scene.files, ...heavy.map(meshFile)] };
  }

  /**
   * What differs from what the renderer has. `accepted` once it took it: a refused edit leaves the renderer its old scene,
   * and the next edit is told from that one.
   */
  edit(scene: Vrscene): { edit: SceneEdit; accepted: () => void } {
    const next = new Map(scene.plugins.map((p) => [p.name, p]));
    const asFiles = new Set(this.#asFiles);
    const plugins: VrPlugin[] = [];
    const files = scene.files.filter((f) => !this.#files.has(f.name));
    for (const p of scene.plugins) {
      const had = this.#has.get(p.name);
      if (had && same(had, p)) continue;
      // A mesh that changes once may change again: its numbers go as a file from now on.
      if (p.mesh && (had || p.mesh.positions.length > HEAVY)) {
        files.push(meshFile(p));
        if (!asFiles.has(p.name)) plugins.push(byFile(p));
        asFiles.add(p.name);
      } else plugins.push(p);
    }
    const removed = [...this.#has.keys()].filter((name) => !next.has(name));
    for (const name of removed) asFiles.delete(name);
    return {
      edit: { plugins: vrsceneText(plugins), removed, files },
      accepted: () => {
        this.#has = next;
        this.#asFiles = asFiles;
        for (const f of scene.files) this.#files.add(f.name);
        // boa-ray lets go of a file its scene no longer names: a volume's frame left behind is sent again if it comes back.
        const volumes = new Set((scene.volumes ?? []).map((v) => v.name));
        for (const name of this.#files) if (name.startsWith(VOLUME_FILE) && !volumes.has(name)) this.#files.delete(name);
      },
    };
  }
}

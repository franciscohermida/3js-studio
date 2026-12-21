// Water's page tools: make a Water Surface or set its settings, and cook a frame (what a person does in Create and Modify, and
// what the views do as the time slider moves). Footsteps are the core's (`footsteps`); AGENTS.md says how an agent uses them all.
import { DEFAULT_LAYER, type Id, type MaterialRecord, newId, type Params, type SceneNode, type SceneObject, type Value } from "@3js-studio/scene";
import type { ToolDef } from "@3js-studio/script";
import * as THREE from "three";

import { goToTime } from "../../../apps/studio/src/lib/animation.ts";
import { nextName } from "../../../apps/studio/src/lib/names.ts";
import { pluginWorkDone } from "../../../apps/studio/src/lib/settled.ts";
import { updateBase } from "../../../apps/studio/src/lib/stacks.ts";
import { model } from "../../../apps/studio/src/lib/studio.ts";
import { FILM } from "../water/params.ts";
import { cookAll, cookStates, type MeshState, surfaces } from "./cook.ts";
import { paramsOf, SETTINGS, settingsOf, SPEC, TYPE } from "./surface.ts";

function surface(ref: unknown): { id: Id; params: Params } {
  const name = String(ref ?? "");
  const node = model.doc.nodes[name] ?? Object.values(model.doc.nodes).find((n) => n.name === name) ?? (!name && surfaces().length === 1 ? model.doc.nodes[surfaces()[0]!] : undefined);
  const base = node?.object ? model.doc.objects[node.object]?.base : undefined;
  if (!node) throw new Error(`There is no object ${name || "(none named, and the scene has no single Water Surface)"}.`);
  if (base?.kind !== "helper" || base.type !== TYPE) throw new Error(`${node.name} isn't a Water Surface.`);
  return { id: node.id, params: base.params as Params };
}

const meshOf = (m: MeshState | undefined) =>
  m && { frame: m.frame, camera: m.camera, vertices: m.vertices, triangles: m.triangles, ...(m.times && { ms: Object.fromEntries(Object.entries(m.times).map(([k, v]) => [k, Math.round(v * 10) / 10])) }) };

/** A surface as an agent reads it: its settings, its steps' fine grid, and its last cooks (the views', the last render's). */
function described(id: Id) {
  const { params } = surface(id);
  const w = paramsOf(params);
  const state = cookStates.get(id);
  return {
    object: model.doc.nodes[id]!.name,
    settings: settingsOf(params),
    fineGrid: { size: [w.domain[1], w.domain[3]], cells: [Math.round(w.domain[1] / w.cell), Math.round(w.domain[3] / w.cell)] },
    ...(state && {
      cook: {
        frame: state.frame,
        footsteps: state.steps,
        ...(state.door && { draughtDoor: state.door }),
        ...(state.views && { views: meshOf(state.views) }),
        ...(state.render && { lastRender: meshOf(state.render) }),
        ...(state.problem && { problem: state.problem }),
      },
    }),
  };
}

const OBJECT = { type: "string", description: "The Water Surface's name or id (left out: the scene's only one)." };
const NAMES = SPEC.parameters.map((p) => p.name).join(", ");

export const TOOLS: ToolDef[] = [
  {
    name: "water_surface",
    description: `Makes a Water Surface (create: true, named \`name\`, at \`position\` [x, y, z] in Max's axes and the scene's units, turned \`rotation\` degrees about Z) with the default water and its material, or changes one's settings (\`object\`, \`settings\` by name). Its space is its own: metres, Max's axes, the water at Z 0, without an edge: every footstep in the scene (the \`footsteps\` tool) rings it at the frame it lands, its waves worked out on grids that follow the camera. \`camera\`: the camera its meshes are made for, by name ("" for Render Setup's, and a render's the camera it renders through). \`door\`: the door whose opening drives the draught (\`draught_gain\` above 0), by name ("" for none). Settings (each says what it does in Modify): ${NAMES}. Rows settings (breath_rise, mesh_path, mesh_cell) take JSON arrays, "" for the default. One undo step. Answers its settings, its fine grid, and its last cooks.`,
    inputSchema: {
      type: "object",
      properties: {
        object: OBJECT,
        create: { type: "boolean" },
        name: { type: "string" },
        position: { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3 },
        rotation: { type: "number" },
        camera: { type: "string" },
        door: { type: "string" },
        settings: { type: "object" },
      },
    },
    writes: true,
    run: (_s, a) => {
      let id = "";
      model.transact(a.create ? "Create Water Surface" : "Modify Water Surface", () => {
        if (a.create) {
          const m = FILM.material;
          const materialId = newId();
          model.set(`material:${materialId}`, { id: materialId, name: nextName("Water"), type: "openPBR", params: { base_color: m.base_color, base_weight: m.base_weight, specular_roughness: m.specular_roughness, specular_ior: m.specular_ior }, maps: {} } as unknown as MaterialRecord);
          const object: SceneObject = { id: newId(), base: { kind: "helper", type: TYPE, params: Object.fromEntries(SPEC.parameters.map((p) => [p.name, p.default])) }, modifiers: [] };
          const p = Array.isArray(a.position) ? (a.position as number[]) : [0, 0, 0];
          const turn = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), THREE.MathUtils.degToRad(Number(a.rotation ?? 0)));
          const node: SceneNode = {
            id: newId(),
            name: typeof a.name === "string" && a.name.trim() ? a.name.trim() : nextName("Water Surface"),
            parent: null,
            object: object.id,
            layer: model.doc.layers[model.doc.currentLayer] ? model.doc.currentLayer : DEFAULT_LAYER,
            wireColor: "#3d6e9e",
            material: materialId,
            transform: { position: [p[0] ?? 0, p[2] ?? 0, -(p[1] ?? 0)], rotation: turn.toArray() as [number, number, number, number], scale: [1, 1, 1] },
          };
          model.set(`object:${object.id}`, object);
          model.set(`node:${node.id}`, node);
          id = node.id;
        } else id = surface(a.object).id;
        for (const [arg, setting, what] of [
          ["camera", "camera", "camera"],
          ["door", "draught_door", "object"],
        ] as const)
          if (typeof a[arg] === "string") {
            const name = a[arg] as string;
            const node = name ? (model.doc.nodes[name] ?? Object.values(model.doc.nodes).find((n) => n.name === name)) : null;
            if (name && !node) throw new Error(`There is no ${what} ${name}.`);
            updateBase(id, setting, node ? { node: node.id } : "");
          }
        for (const [name, value] of Object.entries((a.settings ?? {}) as Record<string, Value>)) {
          const s = SETTINGS.find((q) => q.name === name);
          if (!s || name === "camera" || name === "draught_door") throw new Error(`A Water Surface has no setting ${name}: ${NAMES}.`);
          const fine = s.kind === "text" ? value === "" || Array.isArray(value) : typeof value === "number" && Number.isFinite(value);
          if (!fine) throw new Error(`${name} takes ${s.kind === "text" ? "a JSON array, or \"\" for the default" : "a number"}.`);
          updateBase(id, name, value);
        }
      });
      return described(id);
    },
  },
  {
    name: "water_cook",
    description:
      "Cooks Water Surfaces for a frame (`frame`: the time slider goes there; left out, the frame shown) and answers each one's cooks: the footsteps pressing it; the views' mesh (made for its camera at View Spacing, drawn on the GPU where it is made) and the last render's (made when a render starts, for the camera rendered), each with its camera, vertices, triangles and what it took (ms: layout, processor, gpu, finish, total). The views and renders cook by themselves as the frame changes; this says what they made. Then go_to_frame and frame_window with renderer boa-ray render it.",
    inputSchema: { type: "object", properties: { object: OBJECT, frame: { type: "number" } } },
    writes: false,
    run: async (_s, a) => {
      if (typeof a.frame === "number") goToTime(a.frame);
      // At most 15 s: the bridge gives a call 20.
      const late = new Promise<"late">((r) => setTimeout(() => r("late"), 15_000));
      const done = await Promise.race([pluginWorkDone().then(() => cookAll()), late]);
      if (done === "late") throw new Error("The cook didn't end within 15 s: water_cook again says where it is.");
      const ids = a.object ? [surface(a.object).id] : surfaces();
      return { frame: a.frame, surfaces: ids.map(described) };
    },
  },
];

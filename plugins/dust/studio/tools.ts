// Dust's page tools: make a Dust object or set its settings, and say what the motes
// came to at a frame (what a person does in Create and Modify, and what the views do as the time slider moves). AGENTS.md says
// how an agent uses them.
import { DEFAULT_LAYER, type Id, newId, type Params, type SceneNode, type SceneObject, type Value } from "@3js-studio/scene";
import type { ToolDef } from "@3js-studio/script";
import * as THREE from "three";

import { goToTime } from "../../../apps/studio/src/lib/animation.ts";
import { nextName } from "../../../apps/studio/src/lib/names.ts";
import { pluginWorkDone } from "../../../apps/studio/src/lib/settled.ts";
import { updateBase } from "../../../apps/studio/src/lib/stacks.ts";
import { model } from "../../../apps/studio/src/lib/studio.ts";
import { stepOf } from "../dust/motes.ts";
import { cookAll, cookStates, dustObjects, madeOf } from "./cook.ts";
import { SETTINGS, SPEC, TYPE, valuesOf } from "./object.ts";

function dustObject(ref: unknown): { id: Id; params: Params } {
  const name = String(ref ?? "");
  const node = model.doc.nodes[name] ?? Object.values(model.doc.nodes).find((n) => n.name === name) ?? (!name && dustObjects().length === 1 ? model.doc.nodes[dustObjects()[0]!] : undefined);
  const base = node?.object ? model.doc.objects[node.object]?.base : undefined;
  if (!node) throw new Error(`There is no object ${name || "(none named, and the scene has no single Dust object)"}.`);
  if (base?.kind !== "helper" || base.type !== TYPE) throw new Error(`${node.name} isn't a Dust object.`);
  return { id: node.id, params: base.params as Params };
}

/** An object as an agent reads it: its settings and what its motes came to at the frame last built. */
function described(id: Id) {
  const { params } = dustObject(id);
  const state = cookStates.get(id);
  return {
    object: model.doc.nodes[id]!.name,
    settings: valuesOf(params),
    ...(state && {
      motes: {
        frame: state.frame,
        camera: state.camera,
        ...(state.motes !== undefined && { count: state.motes, spheres: state.spheres, flakes: state.flakes, fibres: state.fibres, triangles: state.triangles }),
        ...(state.ms && { ms: state.ms }),
        ...(state.problem && { problem: state.problem }),
      },
    }),
  };
}

const OBJECT = { type: "string", description: "The Dust object's name or id (left out: the scene's only one)." };
const NAMES = SPEC.parameters.map((p) => p.name).join(", ");

export const TOOLS: ToolDef[] = [
  {
    name: "dust",
    description: `Makes a Dust object (create: true, named \`name\`, at \`position\` [x, y, z] in Max's axes and the scene's units, turned \`rotation\` degrees about Z) or changes one's settings (\`object\`, \`settings\` by name). Its motes are real geometry the views draw and boa-ray traces: lit by the scene's lamps, shadowed by it, blurred by the camera's own lens. Its space is its own: millimetres for its settings, Max's axes. \`camera\`: the camera whose view Fill View fills and whose lens the large near ones hang before, by name ("" for Render Setup's). Settings (each says what it does in Modify; plugins/dust/README.md lists them): ${NAMES}; lens_connect (on by default) asks boa-ray to join motes straight to the lens where the camera alone finds them least, so the dust converges sooner for the time; fill is "box" (its own box, box_width × box_length × box_height mm round its pivot) or "view" (the camera's view from view_from to view_to mm). One undo step. Answers its settings and what its motes came to.`,
    inputSchema: {
      type: "object",
      properties: {
        object: OBJECT,
        create: { type: "boolean" },
        name: { type: "string" },
        position: { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3 },
        rotation: { type: "number" },
        camera: { type: "string" },
        settings: { type: "object" },
      },
    },
    writes: true,
    run: (_s, a) => {
      let id = "";
      model.transact(a.create ? "Create Dust" : "Modify Dust", () => {
        if (a.create) {
          const object: SceneObject = { id: newId(), base: { kind: "helper", type: TYPE, params: Object.fromEntries(SPEC.parameters.map((p) => [p.name, p.default])) }, modifiers: [] };
          const p = Array.isArray(a.position) ? (a.position as number[]) : [0, 0, 0];
          const turn = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), THREE.MathUtils.degToRad(Number(a.rotation ?? 0)));
          const node: SceneNode = {
            id: newId(),
            name: typeof a.name === "string" && a.name.trim() ? a.name.trim() : nextName("Dust"),
            parent: null,
            object: object.id,
            layer: model.doc.layers[model.doc.currentLayer] ? model.doc.currentLayer : DEFAULT_LAYER,
            wireColor: "#d6cdb8",
            transform: { position: [p[0] ?? 0, p[2] ?? 0, -(p[1] ?? 0)], rotation: turn.toArray() as [number, number, number, number], scale: [1, 1, 1] },
          };
          model.set(`object:${object.id}`, object);
          model.set(`node:${node.id}`, node);
          id = node.id;
        } else id = dustObject(a.object).id;
        if (typeof a.camera === "string") {
          const camera = a.camera ? (model.doc.nodes[a.camera] ?? Object.values(model.doc.nodes).find((n) => n.name === a.camera)) : null;
          if (a.camera && !camera) throw new Error(`There is no camera ${a.camera}.`);
          updateBase(id, "camera", camera ? { node: camera.id } : "");
        }
        for (const [name, value] of Object.entries((a.settings ?? {}) as Record<string, Value>)) {
          const s = SETTINGS.find((q) => q.name === name);
          if (!s || name === "camera") throw new Error(`A Dust object has no setting ${name}: ${NAMES}.`);
          const fine = s.kind === "choice" ? s.choices?.includes(String(value)) : s.kind === "boolean" ? typeof value === "boolean" : typeof value === "number" && Number.isFinite(value);
          if (!fine) throw new Error(`${name} takes ${s.kind === "choice" ? s.choices!.join(" or ") : s.kind === "boolean" ? "true or false" : "a number"}.`);
          updateBase(id, name, value);
        }
      });
      return described(id);
    },
  },
  {
    name: "dust_motes",
    description:
      "Builds Dust objects' motes for a frame (`frame`: the time slider goes there; left out, the frame shown) and answers each one's: how many, of each kind (spheres, flakes, fibres), the mesh's triangles, how long it took (ms: making the motes, walking them to the frame, building the mesh), and with `list` the first that many motes (place in its space, mm; width; kind). The views and renders build them by themselves as the frame changes; this says what they made. Then frame_window with renderer boa-ray renders them.",
    inputSchema: { type: "object", properties: { object: OBJECT, frame: { type: "number" }, list: { type: "number" } } },
    writes: false,
    run: async (_s, a) => {
      if (typeof a.frame === "number") goToTime(a.frame);
      await pluginWorkDone();
      await cookAll();
      const ids = a.object ? [dustObject(a.object).id] : dustObjects();
      return {
        frame: a.frame,
        objects: ids.map((id) => {
          const out: Record<string, unknown> = described(id);
          const h = madeOf(id);
          const list = typeof a.list === "number" ? Math.max(0, Math.min(200, Math.floor(a.list))) : 0;
          if (h && list) {
            const frame = cookStates.get(id)?.frame ?? 0;
            const P = h.walk.at(stepOf(Math.max(0, frame - h.s.start)));
            const m = h.made.motes;
            out.list = Array.from({ length: Math.min(list, m.n) }, (_, i) => ({
              at: [P[i * 3]!, P[i * 3 + 1]!, P[i * 3 + 2]!].map((v) => Math.round(v * 1000) / 1000),
              width: Math.round(m.size[i]! * 10000) / 10000,
              kind: m.fibre[i] ? "fibre" : m.flake[i] ? "flake" : m.level[i] ? "by the lens" : "mote",
            }));
          }
          return out;
        }),
      };
    },
  },
];

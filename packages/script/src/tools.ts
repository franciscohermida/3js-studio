// The scripting API as typed tools: what MCP and WebMCP list. Each takes JSON and returns JSON, working on the document
// only, so it runs the same in the page and in a shared scene's Durable Object; the page adds tools of its own that need
// a browser (selection, views, rendering).
import { editProblem, limitProblems } from "@3js-studio/scene";
import { type ModifierSpec, modifierParameters } from "@open-formats/three-modifiers/parameters";

import { MODELLING_GUIDE, modifierCatalogue, REFERENCE_CALLS, SCRIPT_REFERENCE, SCRIPT_TOPICS } from "./catalogue.ts";
import { type Editable, nearestName, withObjectSwitches, withSwitches, objectParameters, objectTypes, ScriptError, Studio } from "./index.ts";

type Schema = Record<string, unknown>;

export interface ToolDef {
  name: string;
  description: string;
  inputSchema: Schema;
  /** Whether it changes the scene: a client may ask before running one. */
  writes: boolean;
  run(studio: Studio, args: Record<string, unknown>): unknown;
}

const vec3 = (description: string): Schema => ({ type: "array", items: { type: "number" }, minItems: 3, maxItems: 3, description });
const POS = vec3("Position [x, y, z], 3ds Max's axes: Z is up.");
const ROT = vec3("Euler angles in degrees [x, y, z].");
const SCALE = vec3("Scale [x, y, z], 1 for none.");
const object = (properties: Schema, required: string[] = []): Schema => ({ type: "object", properties, required });
const NODE: Schema = { type: "string", description: "The object's name or id." };

/** The object a tool names: a node, or one that a placed scene exposes. */
const part = (s: Studio, name: unknown) => s.node(String(name)) ?? (String(name).includes("/") ? s.inside(String(name)) : s.need(String(name)));

export const TOOLS: ToolDef[] = [
  {
    name: "list_scene",
    description: "Everything in the scene: objects with place, parameters, modifiers and material; layers; materials; animation. A placed scene lists what it `exposes`: objects inside it that you can move from here, each by the names to it (\"Desk/Lamp\"), with what it is. `ikHandle` on an object says that it moves an arm, and which parts turn: put it somewhere with transform_object's `worldPos`.",
    inputSchema: object({}),
    writes: false,
    run: (s) => s.summary(),
  },
  {
    name: "get_object",
    description: "One object in detail; or one that a placed scene exposes, by the names to it (\"Desk/Lamp\").",
    inputSchema: object({ node: NODE }, ["node"]),
    writes: false,
    run: (s, a) => part(s, a.node).summary(),
  },
  {
    name: "list_object_types",
    description: "The types create_object takes, or with `type` that type's parameters: names, labels, units, ranges and defaults.",
    inputSchema: object({ type: { type: "string" } }),
    writes: false,
    run: (_s, a) => (a.type ? objectParameters(String(a.type)) : objectTypes()),
  },
  {
    name: "script_reference",
    description: "The script API in brief, for run_script, with how a 3ds Max modeller builds; or a topic: \"objects\" (every type studio.create takes), \"modifiers\" (every modifier by purpose), one object or modifier type (its settings), or one call by its name (\"line\", \"text\", \"graph\", \"unwrap\", \"bake\", \"clone\": what it takes).",
    inputSchema: object({ topic: { type: "string" } }),
    writes: false,
    run: (_s, a) => {
      const topic = typeof a.topic === "string" ? a.topic.trim() : "";
      if (!topic) return { api: SCRIPT_REFERENCE, guide: MODELLING_GUIDE };
      // By its name in any case, as the panel labels it ("Unwrap UVW") or as a script calls it ("studio.text").
      const plain = (name: string) => name.toLowerCase().replace(/^(studio|handle|node)\./, "").replace(/[^a-z0-9]/g, "");
      const asked = plain(topic);
      const modifiers = modifierParameters as Record<string, ModifierSpec>;
      const objects = objectTypes();
      if (asked === "objects") return objects;
      if (asked === "modifiers") return modifierCatalogue();
      const names = [...new Set([...Object.keys(modifiers), ...objects, ...Object.keys(SCRIPT_TOPICS), ...REFERENCE_CALLS.keys()])];
      const name = names.find((n) => plain(n) === asked) ?? Object.keys(modifiers).find((m) => plain(modifiers[m]!.label) === asked);
      if (name) {
        // A call that is a modifier's name too (material, boolean) answers with both.
        const said = REFERENCE_CALLS.get(name);
        const about = SCRIPT_TOPICS[name] ?? (said && { call: name, said });
        if (Object.hasOwn(modifiers, name)) return { ...about, ...modifierCatalogue(name) };
        if (objects.includes(name)) return SCRIPT_TOPICS[name] ? { ...about, parameters: objectParameters(name) } : objectParameters(name);
        return about;
      }
      const near = asked ? [...new Set([nearestName(asked, names), ...names.filter((n) => plain(n).includes(asked) || (asked.length > 3 && plain(n).startsWith(asked.slice(0, 3))))])].filter((n) => n !== null).slice(0, 5) : [];
      throw new ScriptError(`There is no topic ${topic}.${near.length ? ` The nearest: ${near.map((n) => `"${n}"`).join(", ")}.` : ""} Topics: none (the API in brief), "objects", "modifiers", a call (${Object.keys(SCRIPT_TOPICS).map((t) => `"${t}"`).join(", ")}, or another the brief names), or a type: an object (${objects.join(", ")}) or a modifier (script_reference "modifiers" lists them).`);
    },
  },
  {
    name: "list_modifier_types",
    description:
      "Every modifier add_modifier takes, grouped by what it is for (combine and cut, mesh from shapes, thickness and edges, repeat, deform, picking parts, surface), with a guide to building as a 3ds Max modeller does: parametric first, Booleans for holes and cuts, Editable Poly when the topology is the design. With `type`, that modifier's settings: names, labels, kinds, units, ranges, defaults. Read it before modelling.",
    inputSchema: object({ type: { type: "string" } }),
    writes: false,
    run: (_s, a) => modifierCatalogue(a.type ? String(a.type) : undefined),
  },
  {
    name: "boolean",
    description:
      "A Boolean of an object with others, as 3ds Max's Boolean modifier: union, subtract, intersect, split, merge, attach or insert. The operands stay objects of the scene, hidden as picking them does, so they can still be moved, resized or animated (a hole follows its cutter). Goes into the object's topmost Boolean, or adds one. Returns the modifier's id. An operand that did nothing useful (a cut that misses the part, an added piece that touches nothing, an intersection that leaves nothing) is named in the object's notes in the studio's geometry report: a note, not a fault.",
    inputSchema: object({ node: NODE, operation: { type: "string", enum: ["union", "subtract", "intersect", "split", "merge", "attach", "insert"] }, operands: { type: "array", items: { type: "string" }, minItems: 1, description: "The other objects, by name or id." } }, ["node", "operation", "operands"]),
    writes: true,
    run: (s, a) => ({ id: s.need(String(a.node)).boolean(String(a.operation), ...(a.operands as string[])) }),
  },
  {
    name: "create_object",
    description: "Makes a primitive, shape, light or camera. `params` are the type's parameters; a shape is lines until a modifier such as extrude makes it a mesh. Sizes are in scene units.",
    inputSchema: object({ type: { type: "string" }, name: { type: "string" }, pos: POS, rotation: ROT, scale: SCALE, wirecolor: { type: "string", description: "#rrggbb" }, params: { type: "object" } }, ["type"]),
    writes: true,
    run: (s, a) => {
      const { params, switched } = withObjectSwitches(String(a.type), (a.params as Record<string, unknown>) ?? {});
      const made = s.create(String(a.type), { ...params, ...(a.name ? { name: String(a.name) } : {}), ...(a.pos ? { pos: a.pos as never } : {}), ...(a.rotation ? { rotation: a.rotation as never } : {}), ...(a.scale ? { scale: a.scale as never } : {}), ...(a.wirecolor ? { wirecolor: String(a.wirecolor) } : {}) });
      return { ...made.summary(), ...(switched.length && { turnedOn: switched }) };
    },
  },
  {
    name: "create_line",
    description: "Makes a Line through points, relative to `pos`. A point is [x, y, z], or { point, in, out } with Bezier handles.",
    inputSchema: object({ points: { type: "array", minItems: 2 }, closed: { type: "boolean" }, name: { type: "string" }, pos: POS }, ["points"]),
    writes: true,
    run: (s, a) => s.line(a.points as never, { closed: !!a.closed, ...(a.name ? { name: String(a.name) } : {}), ...(a.pos ? { pos: a.pos as never } : {}) }).summary(),
  },
  {
    name: "transform_object",
    description: "Places an object: any of pos, rotation and scale; `move` adds an offset to where it stands. Also one that a placed scene exposes, by the names to it (\"Desk/Lamp\"): its place is under its parent in that scene, in this scene's units; it is kept on that placement, and the placed file stays as it is. pos and rotation are in its parent's frame; `worldPos` and `worldRotation` are where it stands in the scene, whatever it is linked to. An IK handle (`ikHandle` in list_scene) brings its arm along when moved, each joint within its limits, and turns the head alone when rotated: read `worldPos` in the answer, which stops short where the arm can't reach.",
    inputSchema: object({ node: NODE, pos: POS, move: vec3("An offset to move it by."), rotation: ROT, scale: SCALE, worldPos: vec3("Where it should stand in the scene."), worldRotation: vec3("How it should be turned in the scene, Euler degrees.") }, ["node"]),
    writes: true,
    run: (s, a) =>
      s.step("Transform", () => {
        const n = part(s, a.node);
        if (a.pos) n.pos = a.pos as never;
        if (a.move) n.move(a.move as never);
        if (a.rotation) n.rotation = a.rotation as never;
        if (a.scale) n.scale = a.scale as never;
        if (a.worldPos) n.worldPos = a.worldPos as never;
        if (a.worldRotation) n.worldRotation = a.worldRotation as never;
        return n.summary();
      }),
  },
  {
    name: "ik_handle",
    description: "Makes a handle to move an arm by: `node` is the part at its end (a lamp's head, a hand), or a part with a joint of its own (a drawer), whose joints up the chain it finds (the `joint` tool gives a part one). It is a helper linked under the part, exposed so that a scene placing this one can move it too. From then on transform_object moves it: `worldPos` brings the arm along, keeping the way the end points, and `worldRotation` turns the head alone. `joints`: how many it turns, counted from it (all, unless given); `at`: a point of the part to stand at, in its own frame (the wrist, unless given); `name`. `here: true` makes `node` itself the handle and adds no object (a lamp's own light); `remove: true` makes it one no longer.",
    inputSchema: object({ node: NODE, name: { type: "string" }, joints: { type: "number" }, at: vec3("A point of the part, in its own frame."), here: { type: "boolean" }, remove: { type: "boolean" } }, ["node"]),
    writes: true,
    run: (s, a) => {
      const n = s.need(String(a.node));
      const joints = typeof a.joints === "number" ? { joints: a.joints } : {};
      if (a.remove === true) n.handle = null;
      else if (a.here === true || n.handle) n.handle = { ...joints };
      else return n.createHandle({ ...joints, ...(typeof a.name === "string" && { name: a.name }), ...(Array.isArray(a.at) && { at: a.at as never }) }).summary();
      return n.summary();
    },
  },
  {
    name: "placed_object",
    description: "Changes an object that a placed scene exposes, from this scene: `object` the names to it (\"Desk/Lamp\", \"Desk/Lamp/Bulb\"), as list_scene has them under `exposes`. `hidden` hides or shows it; `values` sets inputs of its own where it is a placed scene; `revert` puts it back as its own scene has it (true for all of it, or one thing its `changed` names: \"position\", \"hidden\", an input). transform_object moves it. Kept on this placement alone; what an input of the placed scene sets is refused, naming the input (set that with drive).",
    inputSchema: object({ object: { type: "string" }, hidden: { type: "boolean" }, values: { type: "object" }, revert: { type: ["boolean", "string"] } }, ["object"]),
    writes: true,
    run: (s, a) =>
      s.step("Placed Object", () => {
        const o = s.inside(String(a.object));
        if (a.revert) o.revert(typeof a.revert === "string" ? a.revert : undefined);
        if (typeof a.hidden === "boolean") o.hidden = a.hidden;
        if (a.values) o.values = a.values as Record<string, unknown>;
        return o.summary();
      }),
  },
  {
    name: "expose_object",
    description: "Exposes an object of this scene to whoever places it, who can then move, turn, scale or hide it there (and set its inputs, where it is a placed scene): a lamp on a desk, a drawer, a light, a point where a cable ends. `name`: what it goes by there (its own name unless given), `kind`: what sort of thing it is, in your own words, `doc`: one sentence on what it is and what moving it means. `remove: true` takes it off the list. What isn't exposed moves only with the whole.",
    inputSchema: object({ node: NODE, name: { type: "string" }, kind: { type: "string" }, doc: { type: "string" }, remove: { type: "boolean" } }, ["node"]),
    writes: true,
    run: (s, a) => {
      const n = s.need(String(a.node));
      if (a.remove === true) n.unexpose();
      else n.expose({ ...(typeof a.name === "string" && { name: a.name }), ...(typeof a.kind === "string" && { kind: a.kind }), ...(typeof a.doc === "string" && { doc: a.doc }) });
      return { node: n.name, exposed: n.exposed };
    },
  },
  {
    name: "set_parameters",
    description: "Changes parameters of an object's base (a box's height, a light's multiplier).",
    inputSchema: object({ node: NODE, params: { type: "object" } }, ["node", "params"]),
    writes: true,
    run: (s, a) =>
      s.step("Modify", () => {
        const n = s.need(String(a.node));
        const { type, params: now } = n.summary();
        const { params, switched } = withObjectSwitches(String(type), a.params as Record<string, unknown>, now);
        n.params = params;
        return { ...n.summary(), ...(switched.length && { turnedOn: switched }) };
      }),
  },
  {
    name: "add_modifier",
    description: "Adds a modifier on top of an object's stack, as 3ds Max names them in lower case: bend, twist, taper, extrude, lathe, bevel, sweep, shell, symmetry, turbosmooth, chamfer, array, … (all of them, by what each is for: list_modifier_types). Settings left out take 3ds Max's defaults; a setting goes by its name or its panel label, and one the modifier lacks is refused with the list it has. A Boolean's operands: the boolean tool.",
    inputSchema: object({ node: NODE, type: { type: "string" }, params: { type: "object" } }, ["node", "type"]),
    writes: true,
    run: (s, a) => {
      const { params, switched } = withSwitches(String(a.type), (a.params as Record<string, unknown>) ?? {});
      return { id: s.need(String(a.node)).addModifier(String(a.type), params), ...(switched.length && { turnedOn: switched }) };
    },
  },
  {
    name: "set_modifier",
    description: "Changes a modifier's settings, by its id or its type (the topmost of that type), or turns it off and on.",
    inputSchema: object({ node: NODE, modifier: { type: "string" }, params: { type: "object" }, enabled: { type: "boolean", description: "false turns it off, as the light bulb in the stack: the object is as if it weren't there, its settings kept. true turns it on again." } }, ["node", "modifier"]),
    writes: true,
    run: (s, a) => {
      const n = s.need(String(a.node));
      const m = n.modifiers.find((x) => x.id === a.modifier) ?? n.modifiers.filter((x) => x.type === a.modifier).at(-1);
      if (a.params === undefined && a.enabled === undefined) throw new ScriptError("set_modifier takes params, enabled or both.");
      const { params, switched } = withSwitches(m?.type ?? String(a.modifier), (a.params as Record<string, unknown>) ?? {}, m?.params);
      if (a.params !== undefined) n.modify(String(a.modifier), params);
      if (a.enabled !== undefined) n.enableModifier(String(a.modifier), a.enabled as boolean);
      return { ...n.summary(), ...(switched.length && { turnedOn: switched }) };
    },
  },
  {
    name: "remove_modifier",
    description: "Takes a modifier off an object's stack, by its id or its type.",
    inputSchema: object({ node: NODE, modifier: { type: "string" } }, ["node", "modifier"]),
    writes: true,
    run: (s, a) => s.need(String(a.node)).deleteModifier(String(a.modifier)),
  },
  {
    name: "create_cable",
    description: "Makes a Cable: a lead, a cord or a hose between two points, which finds its way and lies on what is there (a desk, the floor, a book, another cable) or hangs free, and never goes through anything. `from` and `to` are where its ends leave from, each along its point's Z: a Point helper, a point or part that a placed scene exposes (\"Lamp/Lead\", \"Video Plug/Lead\"), or any object's pivot. `length` in scene units, or `slack` in percent over the shortest way (20 unless given); too short, it is drawn taut and said. `passesBy` names points it goes by, in order, `held: true` where a clip or a hook carries it. `thickness` across, `stiffness` 0 (a chain) to 1 (a mains lead), `hold` how far its plugs keep it straight, `drop` another way it might have fallen (0, 1, 2 …). It settles by itself and again whenever an end or something it lies on moves; the answer's `cables` says how it lies, what it lies on, where it is taut and where it couldn't be laid. set_parameters changes it.",
    inputSchema: object({ from: { type: "string" }, to: { type: "string" }, name: { type: "string" }, length: { type: "number" }, slack: { type: "number" }, thickness: { type: "number" }, stiffness: { type: "number", minimum: 0, maximum: 1 }, drop: { type: "integer", minimum: 0 }, hold: { type: "number" }, passesBy: { type: "array", items: { anyOf: [{ type: "string" }, object({ point: { type: "string" }, held: { type: "boolean" } }, ["point"])] } } }, ["from", "to"]),
    writes: true,
    run: (s, a) => {
      const { passesBy, name, ...settings } = a;
      if (settings.length !== undefined && settings.slack !== undefined) throw new ScriptError("A cable goes by its length or by its slack: give one.");
      const made = s.create("cable", { ...settings, ...(passesBy !== undefined && { via: passesBy }), ...(name !== undefined && { name: String(name) }) });
      return { id: made.id, name: made.name };
    },
  },
  {
    name: "stand_on",
    description: "Stands an object on a point, which it then follows wherever it goes, turned as it is: a cup on a tray, a plug in a socket. `point` is any object, or a point or part that a placed scene exposes (\"Tray/Rim\", \"Monitor/Video socket\"); null lets it go, where it is. `keep: true` leaves it where it is now and has it go with the point from there. Moved afterwards, it keeps its new distance. Where its point has gone it stays where it was, and list_scene says so under `standsOn`. Two that would follow each other are refused.",
    inputSchema: object({ node: NODE, point: { type: ["string", "null"] }, keep: { type: "boolean" } }, ["node", "point"]),
    writes: true,
    run: (s, a) => s.need(String(a.node)).standOn(a.point === null ? null : String(a.point), { keep: a.keep === true }).summary(),
  },
  {
    name: "aim_at",
    description: "Keeps an object (a camera, a light) aiming at another, as 3ds Max's target objects do; `target` null lets it go.",
    inputSchema: object({ node: NODE, target: { type: ["string", "null"], description: "The object's name or id." } }, ["node", "target"]),
    writes: true,
    run: (s, a) => s.set(`node:${s.need(String(a.node)).id}/lookAt`, a.target === null ? undefined : s.need(String(a.target)).id),
  },
  {
    name: "clone_object",
    description: "Clones an object `count` times, as Edit > Clone: a copy, an instance (shares the original's parameters and modifiers, so changing one changes all) or a reference. Each clone stands `move` further on than the last (an array), or at `pos`, or one at each of `positions` (a ring, a scatter: one call for any arrangement). Returns the clones' ids and names.",
    inputSchema: object({ node: NODE, mode: { type: "string", enum: ["copy", "instance", "reference"] }, count: { type: "number", minimum: 1, maximum: 1000 }, move: vec3("The offset from one clone to the next."), pos: POS, positions: { type: "array", items: { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3 }, maxItems: 1000, description: "A clone at each, Max's axes; count follows." }, name: { type: "string", description: "The first clone's name; the rest take the next free names." } }, ["node"]),
    writes: true,
    run: (s, a) =>
      s.step("Clone", () => {
        const n = s.need(String(a.node));
        // One clone at each of `positions` (in testing, 2026-12-07, a radial set took one call per copy).
        if (Array.isArray(a.positions)) {
          const at = a.positions as [number, number, number][];
          if (!at.length || at.length > 1000 || !at.every((p) => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite))) throw new ScriptError("positions is a list of 1 to 1000 points [x, y, z].");
          return at.map((pos, k) => {
            const c = n.clone({ mode: (a.mode as never) ?? "copy", pos, ...(k === 0 && a.name ? { name: String(a.name) } : {}) });
            return { id: c.id, name: c.name };
          });
        }
        const count = Math.round(Number(a.count ?? 1));
        if (!Number.isFinite(count) || count < 1 || count > 1000) throw new ScriptError("count is a number from 1 to 1000.");
        if (a.pos && count > 1) throw new ScriptError("pos places one clone; for several, give move, the step from one to the next.");
        const by = (a.move as [number, number, number] | undefined) ?? [0, 0, 0];
        return Array.from({ length: count }, (_, k) => {
          const c = n.clone({ mode: (a.mode as never) ?? "copy", ...(a.pos && count === 1 ? { pos: a.pos as never } : { move: by.map((v) => v * (k + 1)) as never }), ...(k === 0 && a.name ? { name: String(a.name) } : {}) });
          return { id: c.id, name: c.name };
        });
      }),
  },
  {
    name: "delete_objects",
    description: "Deletes objects.",
    inputSchema: object({ nodes: { type: "array", items: { type: "string" } } }, ["nodes"]),
    writes: true,
    run: (s, a) =>
      s.step("Delete", () => {
        // Each resolved first: a camera takes its target with it, a group its members.
        const ids = (a.nodes as string[]).map((n) => s.need(n).id);
        for (const id of ids) s.node(id)?.delete();
      }),
  },
  {
    name: "create_material",
    description:
      'Makes a material, by default type "physical" (Physical Material: baseColor and emitColor as "#rrggbb", baseWeight, metalness and roughness from 0 to 1, ior, transparency for glass, emission, bump, cutout), and assigns it to `nodes` if given. `maps` feeds settings from texture maps, by setting name: { baseColor: { type: "noise", params: { color1, color2, size, levels, phase, uTiling, vTiling } } }; types are noise, gradient (color1-3, center, gradientType "Linear" or "Radial"), checker (color1, color2) and bitmap (asset, an image\'s content hash); or the name of a map made before. A Multi/Sub-Object (type "multi", params { count }) takes materials there, by name: { slot1: "Steel", slot2: "Glass" }, one for each material ID.',
    inputSchema: object({ type: { type: "string" }, name: { type: "string" }, params: { type: "object" }, maps: { type: "object" }, nodes: { type: "array", items: { type: "string" } } }),
    writes: true,
    run: (s, a) =>
      s.step("Create Material", () => {
        const maps = Object.fromEntries(
          Object.entries((a.maps as Record<string, unknown>) ?? {}).map(([setting, m]) => {
            if (typeof m === "string") return [setting, m];
            if (typeof m !== "object" || m === null) throw new ScriptError(`maps.${setting} is a map's name, or { type, params }.`);
            return [setting, s.map(String((m as { type?: unknown }).type), { params: ((m as { params?: unknown }).params as Record<string, unknown>) ?? {} })];
          }),
        );
        const id = s.material(a.type ? String(a.type) : "physical", { ...(a.name ? { name: String(a.name) } : {}), ...(a.params ? { params: a.params as Record<string, unknown> } : {}), maps });
        for (const n of (a.nodes as string[] | undefined) ?? []) s.need(n).material = id;
        return { id };
      }),
  },
  {
    name: "set_map_slot",
    description:
      'Wires a map into an object\'s map slot, as a material\'s maps are wired: a Fog Volume\'s `densityMap` (V-Ray\'s Density texture: the density multiplied by the map at each point). `map` is a map made before (its name or id), a new one as { type, params } (boa-ray and the views read Max\'s Noise, Smoke and Cellular through space, coords "World XYZ" or "Object XYZ": { type: "noise", params: { coords: "World XYZ", noiseType: "Fractal", size, low, high, levels, phase, offsetX, offsetY, offsetZ, color1, color2 } }, { type: "smoke", params: { coords, size, phase, iterations, exponent, color1, color2 } }, { type: "cellular", params: { coords, type: "Circular" or "Chips", fractal, iterations, roughness, size, spread, low, mid, high, cellColor, divColor1, divColor2 } }; and its Gradient and Gradient Ramp planar, coords "Planar from World XYZ" or "Planar from Object XYZ", one repeat each 1/uTiling scene units: { type: "gradient", params: { coords, color1, color2, color3, center, gradientType, uOffset, vOffset, uTiling, vTiling } }, { type: "gradientRamp", params: { coords, gradientType: "Linear" (or "4 Corner", "Box", "Diagonal", "Pong", "Radial", "Spiral", "Sweep", "Tartan"), interpolation, flags: 2 to 7, flag1Pos: 0 to 100, flag1Color, … } }; a map wired into a colour (make it with run_script\'s studio.map(type, { params, maps: { color2: other } })) is read the same way, any tree of these; anything else renders as even fog, said in the render\'s warnings. Key a map\'s offsets with set_key on its path `map:<id>/params/offsetX` or with run_script for drifting fog), or null for none (even fog). One undo step. Answers the map\'s id and settings, which set_map or studio.setMap change.',
    inputSchema: object({ node: NODE, slot: { type: "string", description: "The slot (densityMap by default)." }, map: { description: "A map's name or id, { type, params } for a new one, or null." } }, ["node", "map"]),
    writes: true,
    run: (s, a) =>
      s.step("Set Map Slot", () => {
        const n = s.need(String(a.node));
        n.param(typeof a.slot === "string" && a.slot ? a.slot : "densityMap", a.map ?? null);
        const id = n.params[typeof a.slot === "string" && a.slot ? a.slot : "densityMap"];
        const map = typeof id === "string" && id ? s.maps().find((m) => m.id === id) : undefined;
        return { node: n.name, map: map ?? null };
      }),
  },
  {
    name: "assign_material",
    description: "Assigns a material to objects by its id or name; null clears it.",
    inputSchema: object({ nodes: { type: "array", items: { type: "string" } }, material: { type: ["string", "null"] } }, ["nodes", "material"]),
    writes: true,
    run: (s, a) => s.step("Assign Material", () => (a.nodes as string[]).forEach((n) => (s.need(n).material = a.material as string | null))),
  },
  {
    name: "set_key",
    description:
      "Keys an object at a frame: pos, rotation and scale, base parameters in `params`, modifier settings in `modifiers` by the modifier's id or type ({ twist: { angle: 180 } }), a graph object's own settings in `settings` ({ grown: 0.2 }), and numbers an app keeps on the node in `extensions` ({ \"game/glow\": 1 }: Max's custom attributes, made on the first key). A value's first key away from the segment's start also keeps what it was at the start.",
    inputSchema: object({ node: NODE, frame: { type: "number" }, pos: POS, rotation: ROT, scale: SCALE, params: { type: "object" }, modifiers: { type: "object" }, settings: { type: "object" }, extensions: { type: "object" } }, ["node", "frame"]),
    writes: true,
    run: (s, a) => s.need(String(a.node)).key(Number(a.frame), a as never).summary(),
  },
  {
    name: "set_time_range",
    description:
      "Time Configuration: the active time segment and frames a second; `clips`, named ranges an app plays as states ([{ name, start, end, loop }], the cooker hands each out as an AnimationClip), and `tags`, named frames (Max's Time Tags: [{ name, t }]) an app takes as events within a clip. Each list is replaced whole; [] clears it.",
    inputSchema: object({
      start: { type: "number" },
      end: { type: "number" },
      fps: { type: "number" },
      clips: { type: "array", items: object({ name: { type: "string" }, start: { type: "number" }, end: { type: "number" }, loop: { type: "boolean" } }, ["name", "start", "end"]) },
      tags: { type: "array", items: object({ name: { type: "string" }, t: { type: "number" } }, ["name", "t"]) },
    }),
    writes: true,
    run: (s, a) => s.timeRange(a as never),
  },
  {
    name: "set_render_settings",
    description:
      'Render Setup: width and height in pixels, passes, maxDepth (bounces), what to render (time "single", "segment" for the active time segment, or "range" with rangeStart, rangeEnd and every), camera, View to Render (a camera\'s name; null for the active view), and V-Ray\'s GI caustics: reflectCaustics (light off mirrors and water) and refractCaustics (light through glass), both on by default as in 3ds Max. Returns the settings.',
    inputSchema: object({ width: { type: "number" }, height: { type: "number" }, passes: { type: "number" }, maxDepth: { type: "number" }, time: { type: "string", enum: ["single", "segment", "range"] }, rangeStart: { type: "number" }, rangeEnd: { type: "number" }, every: { type: "number" }, camera: { type: ["string", "null"] }, reflectCaustics: { type: "boolean" }, refractCaustics: { type: "boolean" } }),
    writes: true,
    run: (s, a) => {
      const known = ["width", "height", "passes", "maxDepth", "time", "rangeStart", "rangeEnd", "every", "camera", "reflectCaustics", "refractCaustics"];
      return s.renderSettings(Object.fromEntries(Object.entries(a).filter(([k]) => known.includes(k))) as never);
    },
  },
  {
    name: "read_path",
    description: 'Reads any value in the scene document by path: "node:<id>/transform", "object:<id>/base/params/radius", "modifier:<id>/params", "scene/animation".',
    inputSchema: object({ path: { type: "string" } }, ["path"]),
    writes: false,
    run: (s, a) => s.get(String(a.path)) ?? null,
  },
  {
    name: "write_path",
    description: "Writes any value in the scene document by path, for what no other tool reaches. A tool call that would break the document is refused and taken back. Positions here are the document's, Y up.",
    inputSchema: object({ path: { type: "string" }, value: {} }, ["path"]),
    writes: true,
    run: (s, a) => s.set(String(a.path), a.value),
  },
];

export const toolByName = (name: string): ToolDef | undefined => TOOLS.find((t) => t.name === name);

/** Runs a tool on an editor; its one undo step is named for it. */
export function runTool(tool: ToolDef, model: Editable, args: Record<string, unknown>): unknown {
  const studio = new Studio(model);
  let out: unknown;
  const past = tool.writes ? limitProblems(model.doc) : new Map<string, number>();
  model.transact(tool.name.replaceAll("_", " "), () => {
    out = tool.run(studio, args);
    // Taken back whole if it would leave the document broken, here as in a shared scene.
    const problem = tool.writes ? editProblem(model.doc, past) : null;
    if (problem) throw new ScriptError(`That would break the scene: ${problem}.`);
  });
  return out ?? { ok: true };
}

// What an agent can build with, in one place: every modifier by what it is for, and how a 3ds Max modeller reaches for
// them. Agents that see only a few modifier names go straight to Editable Poly and cut by hand what a Boolean, a Shell
// or a Chamfer does in one live step; this is the list and the habit they lack. `list_modifier_types` returns it.
import { BUILT_IN_RECIPES } from "@3js-studio/scene";
import { type ModifierSpec, modifierParameters } from "@open-formats/three-modifiers/parameters";

/** Each modifier, by group, with what it is for: Max's own sense of it, in a line. */
export const MODIFIER_GROUPS: Record<string, Record<string, string>> = {
  "Combine and cut": {
    boolean: "Union, subtract, intersect, split, merge, attach or insert other objects; they stay live objects (hidden), so a hole or a cut can be moved, resized or animated later. selectSeam: true passes the seam (the edges where the operands meet) up as an edge selection, as Max's Boolean does: a Chamfer above with no edges of its own then chamfers the cut's edges alone, which holds where Chamfer by angle on a Boolean's result does not (Smart Bevel above does the same and narrows itself where a face hasn't room: prefer it over a union's seams); clean: true joins each face's pieces back after the cut (off by default). Operands with the `boolean` tool. A result that can't be right (empty though they overlap, not closed) is retried with the cutter nudged and otherwise refused with why; faces exactly in one plane, or a cutting plane grazing a near-flat region, are where it fails: move one part off by a little (0.1 mm to a few mm).",
  },
  "Mesh from shapes (a shape is lines until one of these)": {
    extrude: "A shape pushed out to a height: walls from a plan, a logo, a gasket.",
    lathe: "A profile turned about an axis: a vase, a bottle, a wheel, a column. A profile that touches the axis wants Weld Core on (off by default, as in Max), or it leaves empty triangles there.",
    bevel: "Extrude in up to three levels, each with an outline: lettering and plaques with bevelled edges. A height or an outline given to level 2 or 3 turns that level on (useLevel2, useLevel3: off by default, as in Max).",
    loft: "On the path: other shapes carried along it at levels (Get Shape: `shapes: [{ at: percent, shape }]`), blended from one to the next, with Scale, Twist, Teeter and Bevel curves along it (`settings` in its entry): a bottle from a circle into a square, a tapering horn, a twisted column, a moulding round a frame. Max's Loft, as a modifier on its path. Between levels the skin is a smooth curve through every level that never overshoots (equal shapes give a straight skin); Linear Interpolation blends straight from level to level. Its steps multiply: a path you sampled into many points wants Path Steps 0, a straight-sided shape Optimize Shapes.",
    sweep: "A built-in section (angle, bar, channel, pipe, tube, half round, wide flange…) carried along the shape: mouldings, rails, pipes, trim. Size the section with sectionSize, its own settings in the scene's unit ({ section: \"bar\", sectionSize: { length: 0.02, width: 0.03 } }; a cylinder { radius }, a pipe { radius, thickness }): left out, it starts at Max's default size (a Bar 6 inches across) in the scene's unit.",
    renderablespline: "The shape itself as a round tube: wires, thin rods, bars (a loose lead is studio.cable). Its thickness is the tube's diameter. studio.tubeAlong makes one along points in a call.",
  },
  "Shape edits": {
    editspline: "Edits a shape's vertices and segments as steps. From a script use handle.splineEdit(op, options), one step each: fillet or chamfer corners (radius: true makes amount a true tangent arc's radius), weld, fuse, collapse, break, setType, divide, refine, outline, a Boolean of two closed splines (union, subtract, intersect), close, open, reverse, delete.",
    splinechamfer: "Rounds or cuts a shape's corners.",
    normalizespline: "Re-spaces a shape's points evenly.",
    splinemirror: "Mirrors a shape, copying or flipping it.",
  },
  "Thickness, edges and smoothing": {
    shell: "Thickness for a surface: a plane to a panel, an open box to a tray.",
    smartbevel: "Max 2027's Smart Bevel: rounds or bevels edges and narrows itself where a face hasn't room, so it doesn't fold. Use it in place of Chamfer over a union's or a cut's seams and on joined bodies, where a Chamfer folds (a TV housing, a monitor's chin, a sink basin, a toilet lid: all clean). width is from the sharp edge to the flat cut (a Chamfer's amount × 0.707 gives the same cut on a square edge); segments; depth 0 flat, 0.5 round, 1 square, below 0 concave; edges by angle (enableMinAngle, minAngle) or the selection passed up: above a Boolean with selectSeam: true and no angle, the seam alone. useSafeWidthLimit (on) narrows it where it must; set false to have the width exactly. Its three-way corners are the Chamfer's patch for now, not Max's spherical one.",
    chamfer: "Bevels or rounds edges (all, by angle, or the edges selected below it): the soft edge real objects have. A new one starts with Min Angle on at 35° (only edges sharper than that: a round object's facets are left alone) and Limit Effect on (the amount held back where chamfers would cross); Min Angle and Max Angle pick edges whether Limit Effect is on or off, as in Max 2027, so useMinAngle: false chamfers them all. Its round, at depth 0.5 with segments, is Max's curve (a Bézier pulled to the corner), flatter than a circle of the same amount. On round things (a cylinder, a lathed part, a rounded rectangle) an object-level Chamfer reaches every facet edge too, and an amount above half the narrowest facet folds the surface inside out, as in Max: set a Min Angle above the faceting (30° on an 18-sided cylinder chamfers only the rims), pick the edges, or keep the amount small; the geometry report's notes say when it folds. Set ID (setMaterial, materialId from 1) puts the faces it makes on their own material ID, for worn or painted edges in a Multi/Sub-Object (Extrude below it already gives caps 1 and 2, sides 3).",
    turbosmooth: "Subdivides and rounds the whole mesh (cage modelling).",
    meshsmooth: "Max's older subdivision, with its own options.",
    smooth: "Smoothing groups by angle (faceted or soft shading), no geometry change.",
    normal: "Flips or unifies faces' directions.",
    capholes: "Closes open borders with faces.",
    vertexweld: "Welds vertices closer than a threshold.",
    deletemesh: "Deletes the faces selected below it, or the whole mesh.",
  },
  "Repeat and mirror": {
    symmetry: "Mirrors half of the mesh and welds the seam: model one side.",
    mirror: "Flips the object about an axis, optionally keeping a copy.",
    array: "Copies the mesh in a grid, radially or along a spline, by count and spacing. Count X is 5 unless set, as in Max: a row along Y alone needs countX: 1 too (a vent cutter given only countY was 65 boxes, not 13).",
  },
  "Deform (the topology stays)": {
    bend: "Bends about an axis by an angle.",
    twist: "Twists about an axis.",
    taper: "Narrows or widens toward one end, with an optional curve.",
    stretch: "Stretches along an axis, squeezing the others.",
    spherify: "Pulls the mesh toward a sphere.",
    noise: "Random displacement, optionally animated: rough ground, rock, water.",
    wave: "Parallel waves across the mesh.",
    ripple: "Rings spreading from a centre.",
    push: "Moves vertices along their normals: inflate or deflate.",
    relax: "Evens out vertex spacing, softening.",
    ffd: "A lattice of control points that bends the mesh smoothly. Its points are in lattice units, 0 to 1 across its box; `extent`, the box, is in the object's own frame, from its pivot (not the world's, nor from the bounding box's corner): left out, it fits the mesh as it reaches the FFD. A taper on a part whose pivot is at its base runs from z 0 up.",
    xform: "A move, turn and scale of the mesh (or of the selection below it) inside the stack.",
    pathdeform: "Bends the mesh along a picked spline.",
    conform: "Wraps the mesh onto target objects, as a projection.",
  },
  "Picking parts for the modifiers above": {
    polyselect: "Selects vertices, edges or faces so the modifiers above act on those alone.",
    editpoly: "Topology by hand: extrude, inset, bevel, cut, bridge, connect, weld… one step each, as poly_edit and poly_select drive it.",
  },
  "Surface": {
    uvwmap: "Mapping coordinates by projection: planar, box, cylindrical, spherical.",
    unwrap: "Mapping coordinates laid out chart by chart: automatically with studio.unwrap, or by hand in the UV Editor.",
    material: "Sets the material ID of the mesh (or the faces selected below it), for multi-materials.",
  },
};

/**
 * The script API in brief, for an agent with run_script and nothing else to read (docs/scripting.md
 * is the whole of it). `script_reference` returns it, with the modelling guide.
 */
export const SCRIPT_REFERENCE = [
  "run_script runs JavaScript with `studio` in hand and returns what it returns; without await it is one undo step, taken back whole if it throws. Max's axes (Z up), the scene's units. A new, empty scene, where you are given one: the new_scene tool or run_action file.new, before a building script (inside one it is refused: it would wipe what the script made); in someone's open or shared scene, build beside what is there.",
  "Frames: an object stands on its pivot at its bottom centre, except a Sphere, GeoSphere and Torus, whose pivot is their centre (a Torus lies in the XY plane); a box's width runs along X, length along Y, height along Z; a cylinder, cone or tube rises along +Z. rotation is Euler degrees [x, y, z]: [0, 90, 0] lays a cylinder along +X, [-90, 0, 0] along +Y. A Line's points and an Editable Poly's vertices are in the object's own frame (its pos the origin), and a Line's Bézier in and out handles are points too, not offsets; a poly's polygons go counter-clockwise seen from outside. A Lathe profile: draw it in the XZ plane at X ≥ 0 and turn it with axis [0, 0, 1]. Loft reads each shape in its own frame: its node's place, turn and scale (a mirror too) are not used.",
  "Make: studio.box({ name, pos, rotation, scale, ...parameters }), .sphere, .cylinder, .tube, .cone, .torus, .plane, .rectangle, .circle, .ngon, .star, .helix, … or studio.create(type, options) (script_reference \"objects\" lists every type, script_reference \"<type>\" its parameters, script_reference \"<call>\" what a call takes, as \"line\", \"unwrap\" or \"bake\"). studio.line(points, { closed }) a Line ([x, y, z] or { point, in, out }); studio.poly(vertices, polygons) an Editable Poly, for a shape better made by hand than by any primitive and modifier: keep it a low-poly cage and let a TurboSmooth above it give the smoothness, so it stays light and its smoothness a setting (every vertex is stored; the modelling guide says why). studio.text({ text, size, alignment }) lettering as a shape (letters, digits and signs; its size the letters' height): Extrude it for raised or filled letters, or subtract it with a Boolean to engrave. studio.tubeAlong(points or a list of paths, { radius, smooth, sides }) tubes along points as one live object (a Line with Renderable Spline): frames, bars, cables, spokes.",
  "A Star's first point is on +X. A light's settings go in studio.create's options themselves (intensity, color), not in params. A clone of a hidden object is hidden too.",
  "Repeats: make one, then handle.clone({ mode: \"instance\", pos, rotation }) for each copy: copies share one geometry (spokes, bolts, rivets, links), which a game draws in one call.",
  "Handles: studio.node(name), studio.need(name), studio.nodes(). A handle has pos, rotation, scale, name, material, parent, hidden, render (Object Properties' rendering flags: renderable, visibleToCamera, visibleToReflections, castShadows, receiveShadows; setting merges, as a studio light's flag or card is `render = { visibleToCamera: false }`), params; move(by), param(name, value), addModifier(type, params) (returns its id), modify(which, params), enableModifier(which, false) (the stack's light bulb: off, the object is as if it weren't there, its settings kept; true turns it on again; turn them off from the top down, by the ids in handle.modifiers, to find the step that broke a mesh), deleteModifier(which), boolean(operation, ...operands) (subtract, union, intersect…; hides the operands; joins the Boolean on top of the stack, or adds one on top when another modifier is above it), clone({ mode: copy | instance | reference, pos | move, rotation, scale, name }), delete(), summary(). pos, rotation and scale are in the parent's frame; worldPos and worldRotation are where it stands in the scene, whatever it is linked to; setting parent keeps the object where it is, as Max's Link does; to build an assembly in place, make each part with { parent } and its pos in the parent's frame. studio.nodes() lists hidden objects too (a Boolean's operands): handle.hidden says which.",
  "Arms: a part with a joint (arm.joint = { axis: \"y\", from: -30, to: 90 }) turns about its pivot alone; one with { kind: \"slide\", axis: \"y\", from: 0, to: 35 } slides along that axis, in the scene's units, and joint.distance says how far (a drawer). part.createHandle({ name, joints }) on the part at the end makes an IK handle, a helper that moves the arm: its worldPos = [x, y, z] brings the arm there, each joint within its limits and the end pointing as it did, worldRotation turns the head alone. handle.handle says which parts turn; object.handle = {} makes any object one.",
  "Clicks: object.click = \"flip\" has a click on it, or on what is linked under it, set off a control the scene publishes: an event (a trigger) sent or a switch (a boolean) turned over, in a game and in Play Controls. object.click = [\"raise\", \"lower\"] for several: of those, the first in the order the scene publishes them that does something then; null for none; read, it is the list.",
  "Scenes in scenes: handle.expose(\"Lamp\") or handle.expose({ name, kind, doc }) lets whoever places this scene move that object there (handle.exposed reads it, handle.unexpose() takes it back). In the scene that places it, studio.inside(\"Desk/Lamp\") (or handle.inside(\"Lamp\"), handle.inside() for all) is the lamp inside: pos, move(by), rotation, worldPos, worldRotation, scale, hidden, values ({ input: value }), changed (what differs from its file), revert(what?), summary(). Kept on that placement; the placed file stays as it is.",
  "Points: handle.standOn(\"Monitor/Video socket\") stands an object on a point, which it then follows, turned as it is: any object, a Point helper, or one that a placed scene exposes ({ keep: true } leaves it where it is and has it go along; null lets it go; handle.standsOn). studio.cable({ from, to, length or slack, thickness }) is a lead between two points that lies on what is there and settles again when they move: script_reference \"cable\".",
  "Modifiers: script_reference \"modifiers\" lists them by purpose, script_reference \"<type>\" one's settings. Settings go by name or panel label; ones naming objects take names. A setting that hangs on a switch (a Bevel's height2 on useLevel2, a Smart Bevel's minAngle on enableMinAngle) turns it on, unless you give the switch in the same call; an object's too (an Ellipse's thickness its outline, a camera's focusDistance its customFocus).",
  "Materials: studio.material(\"openPBR\", { name, params: { base_color: \"#rrggbb\", specular_roughness: 0.4 } }) returns an id for handle.material (OpenPBR is the default; script_reference \"materials\" lists every material and map by what it is for).",
  "Reading and changing materials: studio.materials() lists them (settings, wired maps, usedBy, unused), studio.materialOf(name); studio.setMaterial(name, { setting: value }, { slot: mapName or null }) changes one in place (a colour change needs no new material), studio.setMap likewise; a slot takes a map, but a Multi/Sub-Object's take materials, one for each material ID: studio.material(\"multi\", { params: { count: 2 }, maps: { slot1: \"Steel\", slot2: \"Glass\" } }); studio.set on a slot's path (\"material:<id>/maps/slot1\") takes the id, not the name; studio.deleteMaterial(name), or (\"unused\") for all nothing uses; studio.deleteMap(name) or (\"unused\") the same for maps.",
  "UVs: studio.unwrap(node, { mode: \"normal\" }) lays them out automatically (charts cut, unfolded and packed: an Unwrap UVW on top, as the UV Editor's Unwrap; \"lightmap\" for baking), on an object already drawn; a studio.poly mesh has no UVs until then. studio.unwrap([nodes], { mode: \"lightmap\", channel: 2, resolution: 1024, padding: 4, texelsPerUnit }) lays a set out together into one atlas at one density on map channel 2, beside the texturing UVs on 1: what a lightmap or a bake reads. Then, in a later call, studio.bakeLight([nodes], { size: 1024, samples: 64, light: \"bounce\" }) bakes the light they receive into one lightmap on channel 2 (the bounce off other surfaces; \"all\" bakes the lights' direct light too), drawn in the views and kept with the scene; studio.clearBake([nodes]) takes it off. Bake again after moving lights or objects. studio.uvReport([nodes], { channel: 2 }) checks a bake layout first (each object's density, the page covered, overlapping texels, UVs outside 0 to 1). studio.bakeMaterial([nodes], { size: 1024 }) bakes their materials (procedural graphs included) into base colour, roughness and metalness bitmaps on channel 2 (elements adds \"normal\", \"height\" and \"emission\") and gives them a new material of those: a game or a viewer then needs only images.",
  "Anything else: studio.get(path), studio.set(path, value), studio.step(label, fn), studio.summary().",
  "Each writing call answers with a geometry report for what it touched (size, triangles, closed, volume, problems); strict: true takes back a step that newly leaves an object open or empty. Check with measure (sizes, a section, a gap), mesh_check (what is broken; `quality: true` or `against` an original: how good the mesh is; `parts: true`: faces of two parts in one plane, parts touching nothing; `scene: true`: the whole scene, worst first) and look (`shading: \"surfaces\"`: which exact plane, cylinder, cone, sphere or torus each face lies on).",
].join("\n");

/** How a Max modeller chooses, for an agent about to build something. */
export const MODELLING_GUIDE = [
  "Build as a 3ds Max modeller would: keep the object parametric for as long as the shape allows, so every choice stays editable.",
  "1. Start from the nearest primitive or shape (list_object_types): a tube for a ring, a cylinder for a column, a rounded box is a box with Chamfer.",
  "2. Profiles are shapes: draw the section (a rectangle, a Line) and Extrude, Lathe, Bevel or Sweep it. Lines and arcs together: draw the corners as one Line and round them with splineEdit('fillet', { vertices, amount: r, radius: true }) for exact tangent arcs (a 180° end is two 90° corners filleted at half the width); outlines of several closed shapes become one with splineEdit('boolean', { splines: [a, b], operation }) once they are one shape (studio.attach).",
  "3. Holes, slots, cut-outs and unions are a Boolean of live objects, not faces cut by hand: a window in a wall is the wall with a box subtracted, and the box can still move.",
  "4. Thickness is Shell, soft edges are Chamfer (by angle), one side mirrored is Symmetry, repeats are Array or instanced clones.",
  "5. Bending, tapering, twisting and noise are deform modifiers on top, with their own gizmos.",
  "6. Editable Poly or Edit Poly (poly_select, poly_edit) when the topology itself is the design: an organic form, a specific edge flow, details no modifier makes. Put it above the parametric stack where it can be, so the base stays editable.",
  "Don't collapse, and don't compute meshes yourself: a part you could make from a primitive or a shape and its modifiers stays that way, even where writing its points in a script feels quicker. A rounded panel is a Rectangle with a Corner Radius, Extruded and Chamfered by angle; an arch is a Line, Extruded; a gear is a Star, Extruded. A live part costs a few numbers in the scene file, and its quality is the same: a collapsed one (studio.poly, or a stack collapsed to Editable Poly) stores every vertex (a model of 112 computed parts came to 2.85 MB; one of the same detail kept live, 48 KB) and no longer answers a change of size, roundness or segments. Where a shape is better made by hand, poly-model it as a low-poly cage under a TurboSmooth rather than collapsing a dense result; and when a part needs something no modifier gives, say which in your report: that gap is ours to close.",
  "7. Procedural graphs (studio.graph, create_graph_object, graph_operators) for scattered, grown or rule-made things: rocks, pebbles, moss, networks; and for closed parts melted into one solid, added, cut and crossed in order (land, rock, caves: script_reference \"volumes\").",
  "Bake when what is shown must cost little to draw (a game, a web viewer): studio.bake([nodes], recipe) runs a bake recipe, unwrapping the set together on channel 2 first when it has no UVs there. Built in: \"lightmap\" (bounced light, direct stays live), \"lightmap-all\" (direct light too), both previews of a few seconds: close in a lit room, far too bright in one lit only through an opening; \"lightmap-traced\", path traced by boa-ray, the one to finish with (seconds to minutes; normal maps read under it), \"complete\" (the final lit colour, drawn unlit), \"occlusion\" (a texture), \"occlusion-vertices\" (per vertex, stored with the object for the Baked looks; a material reading the `occlusion` attribute through geompropvalue needs no recipe: the views and the cooker bake it, finer), \"material\" (procedural materials to bitmaps and a new material); a light's bakedLight setting (\"auto\", \"baked\", \"live\") keeps its direct light out of a lightmap or in it, for one that moves or switches; studio.bakeRecipes() lists them with the scene's own, and a recipe can be written out whole ({ id, name, channel: 2, outputs: [{ kind: \"occlusion\", target: \"texture\", size: 512, rays: 24, distance: 0.5 }] }). The page tool look takes bake: \"baked\" | \"bakedLight\" | \"occlusion\" | \"complete\" to see the result. A model that stays in the studio or a renderer needs no bake.",
  "Check with look (a picture), measure (sizes) and mesh_check (holes, flipped faces) before calling it done.",
  "Use whichever of these tools your tools/list has. Where a tool named here is missing, a script does the same: script_reference names each type's settings, and a part's edges are picked by building it as the stack shapes it (Chamfer by angle, Bevel levels).",
].join("\n");

/**
 * Settings a modifier takes beside its spinners, for an agent filling in a call (Loft's shapes
 * and curves were only in its purpose line). The engine's own table lists the spinners alone.
 */
const CURVE = "a curve along the path: [{ at: percent of the path, value, in?: [along %, value], out?: [along %, value] }], or null for none";
export const SETTINGS_BESIDE: Record<string, Record<string, string>> = {
  loft: {
    shapes: "[{ at: percent of the path (0 to 100), shape: a spline or shape, by name }]: Get Shape. Kept by node, so the Loft follows each shape as it is edited.",
    scaleX: `Scale across the shape's X, in percent: ${CURVE}.`,
    scaleY: `Scale across its Y, in percent; left out or null, it follows scaleX (Make Symmetrical; a flat 100 for none): ${CURVE}.`,
    twist: `Twist about the path, in degrees: ${CURVE}.`,
    teeterX: `Teeter (the shape tipped about its X), in degrees: ${CURVE}.`,
    teeterY: `Teeter about its Y, in degrees; left out or null, it follows teeterX (a flat 0 for none): ${CURVE}.`,
    bevel: `Bevel, a length taken in from the shape's outline: ${CURVE}.`,
  },
  boolean: { operands: "[{ id: a node, operation: union | subtract | intersect | … }]: easier through the boolean tool." },
  conform: { targets: "The objects it wraps onto, by name.", before: "Targets taken as they stood before their own stacks." },
};

/**
 * What `script_reference` answers beside the settings: how a call is used, what it takes and its defaults, with an example
 * that runs in an empty scene (a list where each is a script of its own, since the page draws the objects between them).
 * A name that is a type too (text, unwrap) is answered with that type's settings after this.
 */
export const SCRIPT_TOPICS: Record<string, Record<string, unknown>> = {
  text: {
    use: "studio.text({ text, size, alignment, … }): lettering as a shape, its size the letters' height, standing in the object's XY plane. It is lines until a modifier makes it a mesh: Extrude or Bevel it for raised letters, and subtract those with a Boolean to engrave.",
    defaults: "As the settings below; a length left out is Max's default in the scene's unit (size 100 comes to 2.54 in metres), one given is in scene units.",
    example: 'const sign = studio.text({ name: "Sign", text: "OPEN", size: 0.4, alignment: "center", pos: [0, 0, 1], rotation: [90, 0, 0] });\nsign.addModifier("extrude", { amount: 0.05 });',
  },
  line: {
    use: "studio.line(points, { closed, name, pos, … }): a Line, its points in the object's own frame (Max's axes, its pos the origin). A shape is lines until a modifier (Extrude, Lathe, Bevel, Sweep, Renderable Spline) makes it a mesh. It has no parameters: handle.splineEdit fillets, welds, divides or outlines it, script_reference \"editspline\".",
    points: "At least two, each [x, y, z], a corner, or { point, in, out }, its Bézier handles as points too, not offsets from it.",
    closed: "true joins the last point to the first: don't repeat the first. Open when left out.",
    also: "studio.tubeAlong is a Line with Renderable Spline on it, script_reference \"tubeAlong\".",
    example: 'const slab = studio.line([[0, 0, 0], [2, 0, 0], { point: [2, 1, 0], out: [2, 1.5, 0] }, { point: [0, 1, 0], in: [0, 1.5, 0] }], { name: "Slab", closed: true });\nslab.addModifier("extrude", { amount: 0.1 });',
  },
  tubeAlong: {
    use: "studio.tubeAlong(points or a list of paths, { radius, sides, smooth, closed, name, pos, … }): round tubes along points as one live object, a Line with Renderable Spline on it: frames, bars, spokes, laid pipes. A loose lead is studio.cable.",
    paths: "At least two points [x, y, z], or a list of such paths, in the object's own frame.",
    options: { radius: "The tube's, in scene units (0.01).", sides: "Around the tube (12).", smooth: "true passes a curve through the points, spaced evenly again first where they stand unevenly (so inner ones move); straight segments when left out.", closed: "true joins every path's last point to its first. One path of four points or more that ends on its first closes them all: make rings and open paths in calls of their own." },
    example: 'studio.tubeAlong([[0, 0, 0], [0, 0, 1], [0.6, 0, 1.2]], { name: "Lamp Arm", radius: 0.02, smooth: true });',
  },
  cable: {
    use: "studio.cable({ from, to, length or slack, thickness, … }): a lead, a cord or a hose between two points. It finds its way round what stands between them, lies on what is there (a desk, the floor, a book, a cable made before it) or hangs free, and goes through nothing. It settles by itself after the script, off the page's thread, and again when an end or what it lies on moves; its line is kept in the scene.",
    ends: "from and to are points: a Point helper, \"Lamp/Lead\" that a placed scene exposes, or any object's pivot. Each end leaves along its point's Z, straight for as long as the plug holds it (hold). Give a model its points, Point helpers linked to the part they are on and exposed: \"Socket\" (\"Video socket\", \"Power socket\") at the mouth a plug goes into, Z straight out of the device; \"Lead\" where a cable leaves, at the end of a plug's sleeve or of a fixed lead's strain relief, Z the way it goes.",
    options: { length: "End to end, plugs included, in scene units: a real lead's own length. Shorter than the way between its ends it is drawn taut, and said.", slack: "Instead of length: percent over the shortest way (20).", thickness: "Across.", stiffness: "0 falls as a chain, 1 is a stiff mains lead (0.5).", drop: "0, 1, 2 …: another way it might have fallen.", hold: "How far its plugs keep it straight.", via: "What it passes by, in order: [\"Hook\", { point: \"Clip\", held: true }], held where something carries it." },
    after: "handle.cable: { from, to, long, shortest, liesOn, taut, stuck, says }, in the next call, once it has settled. The answer of the call that made it says the same under cables. In the same script: await studio.settleCables().",
    shape: "Drawn as a round tube with UVs, V along it. Another section: a Sweep on it, which takes its line; a braid: PolyWire. Plugs are objects of their own, best a scene each that exposes its \"Lead\": plug.standOn(\"Monitor/Video socket\"), and the cable from \"Video Plug/Lead\". Both then go with the monitor.",
    not: "Pipes laid along walls, bundles and rails: script_reference \"tubeAlong\", or a Line with a Sweep. A wire hung between poles is a cable too, with room round it to fall.",
    example: 'const wall = studio.create("point", { name: "Wall Lead", pos: [1.4, 0.6, 0.3], rotation: [90, 0, 0] });\nstudio.cable({ name: "Lamp Lead", from: "Lamp/Lead", to: wall, length: 1.8, thickness: 0.006 });',
  },
  settleCables: {
    use: "await studio.settleCables(names): waits until the cables have settled and tells how each lies, a list of { name, from, to, long, shortest, liesOn, taut, stuck, says }. A script needs it only to read a cable in the call that made it, or before a picture; cables settle by themselves after the script.",
    names: "A name or a list of names lays those again from the shortest way first, as the panel's Settle Again; with none, it only waits.",
    example: 'const lies = await studio.settleCables();\nreturn lies.filter((c) => c.taut || c.stuck);',
  },
  poly: {
    use: "studio.poly(vertices, polygons, { materials, name, pos, … }): an Editable Poly from points and faces, for a shape better made by hand than by any primitive and modifier. Keep it a low-poly cage and let a TurboSmooth above it give the smoothness. It has no UVs until studio.unwrap or a UVW Map gives it some.",
    vertices: "[x, y, z] each, in the object's own frame.",
    polygons: "Each a list of at least three indices into vertices, counted from 0, counter-clockwise seen from outside.",
    materials: "Each polygon's material ID, counted from 0; one for all when left out.",
    example: 'const roof = studio.poly([[-1, -1, 0], [1, -1, 0], [1, 1, 0], [-1, 1, 0], [0, 0, 1]], [[3, 2, 1, 0], [0, 1, 4], [1, 2, 4], [2, 3, 4], [3, 0, 4]], { name: "Roof" });\nroof.addModifier("turbosmooth", { iterations: 1 });',
  },
  graph: {
    use: "studio.graph({ output, nodes, settings }, { name, pos, … }): a procedural graph object, for what is scattered, grown or made by a rule: rocks, pebbles, moss, a pattern of copies. Its nodes run one into the next, in the object's own frame, and modifiers go on top as on any object. The graph_operators tool lists every operator with its inputs and settings.",
    nodes: 'By names of your own: { op: "type@version" as graph_operators writes it, params: its settings, inputs: the names of the nodes wired into it, in the order of its sockets (null leaves one empty) }. Lengths are in scene units; a setting left out takes its default, a length\'s being in metres, so give lengths in a scene of another unit.',
    output: "The name of the node the object is.",
    settings: 'Numbers of the graph\'s own, { amount: { value: 0.2, min: 0, max: 1 } }: any number setting of a node may be written over them ("=amount * 2"), Attribute Math reads them by name, and they can be keyed or published.',
    reads: "Attribute Math (attributeMath@1) writes one expression a point into an attribute, P the position. World hands the graph the scene's other meshes in a box, Guide a Point or Line by name, Object Merge another graph object, Volume from Objects closed objects as one solid (script_reference \"volumes\").",
    change: "studio.set(`object:${studio.get(`node:${handle.id}/object`)}/base/graph/nodes/<name>/params/<setting>`, value); a whole graph again at …/base/graph.",
    check: "A graph that comes out empty says which node left nothing and why, in the step's report. graph_stats gives each node's points, primitives, time, attributes and problem; show_graph shows a node in place of the output.",
    also: 'The create_graph_object tool makes one from a start ("rock", "pebbles", "moss", "empty") with a working graph to read and change.',
    example: 'studio.graph({\n  output: "push",\n  settings: { rough: { value: 0.2, min: 0, max: 1, step: 0.01 } },\n  nodes: {\n    ball: { op: "sphere@1", params: { radius: 0.6, detail: 4 } },\n    noise: { op: "noise@1", params: { attribute: "noise", size: 0.45, octaves: 4, ridged: true, seed: 3 }, inputs: ["ball"] },\n    push: { op: "displace@1", params: { attribute: "noise", scale: "=rough" }, inputs: ["noise"] },\n  },\n}, { name: "Rock", pos: [0, 0, 0.6] });',
  },
  volumes: {
    use: "Closed objects made one solid by a graph object, for what grew, melted or wore: land, rock, caves, clay. Model the parts, hide them, list them in volumeFromObjects@1 and give the solid its skin with meshFromVolume@1. The parts stay live: move one and the solid follows. For a hole, a slot or anything with crisp edges take a Boolean modifier instead (script_reference \"boolean\"): a volume rounds every edge over about a voxel and keeps no UVs.",
    objects: 'volumeFromObjects@1\'s list, worked through in order: { object: a name or id, op: "Add" | "Cut" | "Cross", soft: a length }. The first is an Add. Cut takes the object out of all before it, Cross keeps only what lies inside it, soft runs the two together over that length (0 or left out: a sharp edge). Hidden objects count.',
    voxel: "The grid's step, in scene units: detail finer than it is lost, half of it takes eight times as long or more. Start at about a tenth of the smallest thing that must show. A softness costs too: each part is measured as far round as those after it are soft, together.",
    closed: "Every part must be closed; one that isn't stops the graph, named, with how many edges are open and where. A shell inside another is a hollow only when its faces are turned inward (a Normal modifier's Flip Normals).",
    inAGraph: 'What a graph makes itself: volumeFromMesh@1 with signed: true makes a closed mesh a volume, combineVolumes@1 adds, cuts or crosses two (operation, softness; one voxel size for both, and a band that reaches past the softness), and volumeFromObjects@1 takes one as its input, there before the first of its list.',
    after: "What the graph does next (a Transform, Copy to Points, Scatter) goes after meshFromVolume@1: a volume can't be moved. Another graph's World doesn't see the solid: bring it in with objectMerge@1.",
    cooks: "Off the page, in a few seconds for a few dozen parts: a step's report and graph_stats wait for it.",
    example: 'for (const part of [\n  studio.box({ name: "Slab", width: 3, length: 3, height: 1 }),\n  studio.sphere({ name: "Boulder", radius: 0.9, pos: [0.8, 0.4, 1] }),\n  studio.box({ name: "Tunnel", width: 0.7, length: 4, height: 1, pos: [-0.5, 0, 0.3] }),\n]) part.hidden = true;\nstudio.graph({\n  output: "skin",\n  nodes: {\n    solid: { op: "volumeFromObjects@1", params: { voxel: 0.05, objects: [{ object: "Slab", op: "Add" }, { object: "Boulder", op: "Add", soft: 0.4 }, { object: "Tunnel", op: "Cut", soft: 0.1 }] } },\n    skin: { op: "meshFromVolume@1", inputs: ["solid"] },\n  },\n}, { name: "Rock" });',
  },
  unwrap: {
    use: "studio.unwrap(node, options) or studio.unwrap([nodes], options): lays UVs out automatically, as the UV Editor's Unwrap: an Unwrap UVW on top of each object's stack, holding the layout. Added by addModifier it lays nothing out. In the page only, on objects already drawn: in a call after the one that built them or changed their modifiers. Several objects share one page at one density. Returns the modifier's id, or a list of them for a list.",
    options: {
      mode: '"normal" (the default) unfolds charts for texturing; "lightmap" keeps them flat and even, for baking.',
      channel: "The map channel, 1 to 99 (1): 2 for a bake, beside the texturing UVs.",
      resolution: "The page's side in pixels, what padding is counted in (1024).",
      padding: "Pixels between charts (4).",
      texelsPerUnit: "Pixels a scene unit for every object to hold (0: as many as fit the page). One object on its own is measured before its scale.",
    },
    also: "studio.uvReport([nodes], { channel }) checks the layout, once it is drawn: in the call after, naming the channel (2 when left out). studio.bake unwraps by itself: the whole set again when any of it has no UVs on the channel.",
    example: ['studio.box({ name: "Crate", width: 1, length: 1, height: 1 });\nstudio.cylinder({ name: "Barrel", radius: 0.4, height: 1, pos: [1.5, 0, 0] });', 'studio.unwrap(["Crate", "Barrel"], { mode: "lightmap", channel: 2 });', 'return studio.uvReport(["Crate", "Barrel"], { channel: 2 });'],
  },
  bake: {
    use: "await studio.bake([nodes], recipe): objects by name or handle, the recipe by id or written out whole ({ id, name, channel, outputs }); \"lightmap\" when left out. They are unwrapped together on the recipe's channel first when any of them has no UVs there. In the page only (a scene with no tab open can't bake), and best in a call after the one that built them, once they are drawn with their materials. studio.bakeRecipes() lists the scene's own recipes with these; studio.clearBake([nodes]) takes the bakes off. Returns { recipe, objects, made, unwrapped, ms }, made what each output made.",
    recipes: BUILT_IN_RECIPES,
    ownRecipe: {
      unwrap: '"missing" (when left out: when any object has no UVs on the channel), "always" or "never".',
      lightmap: 'One lightmap or complete a recipe. bounces (2) and probesPerMetre (2); with engine "traced", noise (0.1, how clean each part is) and passes (4096 at most) in their place.',
      occlusion: 'target "texture" (with a size) or "vertices"; rays 1 to 512, distance in metres.',
      material: "elements some of baseColor, roughness, metalness, emission, normal and height (its black and white in metres in the answer); apply true gives the objects the new material.",
    },
    example: ['studio.box({ name: "Table", width: 2, length: 2, height: 0.1 });\nstudio.sphere({ name: "Ball", radius: 0.3, pos: [0, 0, 0.4] });\nstudio.omniLight({ name: "Lamp", pos: [1, -1, 2] });', 'return await studio.bake(["Table", "Ball"], "lightmap");'],
  },
  bakeLight: {
    use: "await studio.bakeLight([nodes], options): the light the objects receive in one lightmap, a preview of a few seconds; studio.bake's recipes do the same and unwrap first. In the page only, on objects already unwrapped together and drawn: studio.unwrap([nodes], { mode: \"lightmap\", channel: 2 }) in the call before. Returns the lightmap's asset key. Bake again after moving lights or objects; studio.clearBake([nodes]) takes it off.",
    options: {
      size: "The page's side in texels (1024).",
      samples: "1 to 1024 (64).",
      light: '"bounce" (the default): only light off other surfaces, the direct light stays live; "all": the direct light too.',
      bounces: "2.",
      probesPerMetre: "The grid the bounce is gathered from (2).",
      channel: "The map channel of the bake's UVs (2).",
      shadows: "true; false lets light through objects, for a quick look.",
    },
    example: ['studio.box({ name: "Table", width: 2, length: 2, height: 0.1 });\nstudio.sphere({ name: "Ball", radius: 0.3, pos: [0, 0, 0.4] });\nstudio.omniLight({ name: "Lamp", pos: [1, -1, 2] });', 'studio.unwrap(["Table", "Ball"], { mode: "lightmap", channel: 2 });', 'return await studio.bakeLight(["Table", "Ball"], { size: 512, light: "all" });'],
  },
  bakeMaterial: {
    use: "await studio.bakeMaterial([nodes], options): the objects' materials, procedural graphs included, as images on map channel 2, in a new OpenPBR material given to them: a game or a viewer then needs only images. In the page only, on objects already unwrapped together and drawn: studio.unwrap([nodes], { mode: \"lightmap\", channel: 2 }) in the call before. Returns the material's name, or with apply false each image's asset key; with a normal, a height or a tile, { material, images, height: { black, white } in metres, repeats, edges, notes }. With tile, a material's name in place of the objects: a flat square that repeats, no object needed. A normal or a height alone leaves the objects in their own material. The bake_material tool, for an agent connected to the studio itself, does the same and writes files; a script sent through a shared scene gives objects their material and gets no answer back, so no tile.",
    options: {
      size: "Each image's side in texels (1024).",
      elements: 'Some of "baseColor", "roughness", "metalness", "emission", "normal" and "height" (the first three; a tile\'s normal and height too). normal: tangent space, green up, the material\'s normal map and its bump together. height: what its bump slot reads, in 16 bits; left out, and said in notes, where there is no height.',
      range: "The heights drawn black and white, in metres, [-0.2, 0.2]: found from the surface when left out.",
      bits: "The normal map's bits a channel, 8 or 16 (8).",
      channel: "The map channel of the bake's UVs (2; 1 for the objects' own, where they don't overlap).",
      tile: '{ metres, shape, uvs }: the square\'s side in metres; "wall" (X across, Z up, facing -Y; the default) or "floor" (X across, Y up), its lower left corner at the world\'s origin; what its UVs count to across it (1). repeats and edges in the answer say whether it meets itself.',
      apply: "true; false makes the images alone.",
      name: "The new material's (the first object's name and Baked).",
    },
    example: ['studio.box({ name: "Crate", width: 1, length: 1, height: 1 }).material = studio.material("openPBR", { params: { specular_roughness: 0.6 }, maps: { base_color: studio.map("checker") } });', 'studio.unwrap(["Crate"], { mode: "lightmap", channel: 2 });', 'return await studio.bakeMaterial(["Crate"], { size: 512 });'],
  },
  createShape: {
    use: "studio.createShape(node, { modifier, edges, smooth, name }): Max's Create Shape, edges of an object's mesh as a spline object of its own where the object stands (a weld bead's line, a trim). In the page only, on an object already drawn: in a call after the one that built it. Returns the new shape's name.",
    options: {
      modifier: 'The row whose mesh the edges are on: a modifier\'s id or type, or "base"; the top of the stack when left out.',
      edges: "Vertex pairs on that mesh, [[a, b], …]; left out, the edges the row passes up (a Boolean's seam with selectSeam: true).",
      smooth: "true for smooth knots; straight segments when left out.",
      name: "The next free Shape name when left out.",
    },
    example: ['const block = studio.box({ name: "Block", width: 1, length: 1, height: 1 });\nblock.boolean("subtract", studio.cylinder({ name: "Drill", radius: 0.2, height: 2, pos: [0, 0, 0.5] }));\nblock.modify("boolean", { selectSeam: true });', 'return studio.createShape("Block", { name: "Seam" });'],
  },
};

/** The calls the brief and the guide name (`studio.setMaterial`, `clone(`), each with the lines that say how it is used. */
export const REFERENCE_CALLS: ReadonlyMap<string, string[]> = (() => {
  const calls = new Map<string, string[]>();
  for (const line of `${SCRIPT_REFERENCE}\n${MODELLING_GUIDE}`.split("\n"))
    for (const name of new Set([...line.matchAll(/\b(?:studio|handle)\.(\w+)|\b([a-z]\w*)\(/g)].map((m) => m[1] ?? m[2]!))) calls.set(name, [...(calls.get(name) ?? []), line]);
  return calls;
})();

/** Every modifier, grouped with what it is for, and the guide; or one modifier's settings. */
export function modifierCatalogue(type?: string) {
  const specs = modifierParameters as Record<string, ModifierSpec | undefined>;
  if (type) {
    const spec = specs[type];
    if (!spec) return { error: `There is no modifier ${type}.`, modifiers: Object.keys(specs) };
    const purpose = Object.values(MODIFIER_GROUPS).find((g) => type in g)?.[type];
    return { type, label: spec.label, purpose, parameters: spec.parameters, ...(SETTINGS_BESIDE[type] ? { settings: SETTINGS_BESIDE[type] } : {}) };
  }
  const listed = new Set(Object.values(MODIFIER_GROUPS).flatMap((g) => Object.keys(g)));
  const others = Object.keys(specs).filter((t) => !listed.has(t));
  return {
    guide: MODELLING_GUIDE,
    groups: Object.fromEntries(Object.entries(MODIFIER_GROUPS).map(([group, list]) => [group, Object.entries(list).filter(([t]) => specs[t]).map(([t, purpose]) => ({ type: t, label: specs[t]!.label, purpose }))])),
    ...(others.length ? { others: others.map((t) => ({ type: t, label: specs[t]!.label })) } : {}),
  };
}

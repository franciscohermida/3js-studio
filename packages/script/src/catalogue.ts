// What an agent can build with, in one place: every modifier by what it is for, and how a 3ds Max modeller reaches for
// them. Agents that see only a few modifier names go straight to Editable Poly and cut by hand what a Boolean, a Shell
// or a Chamfer does in one live step; this is the list and the habit they lack. `list_modifier_types` returns it.
import { type ModifierSpec, modifierParameters } from "@open-formats/three-modifiers/parameters";

/** Each modifier, by group, with what it is for: Max's own sense of it, in a line. */
export const MODIFIER_GROUPS: Record<string, Record<string, string>> = {
  "Combine and cut": {
    boolean: "Union, subtract, intersect, split, merge, attach or insert other objects; they stay live objects (hidden), so a hole or a cut can be moved, resized or animated later. selectSeam: true passes the seam (the edges where the operands meet) up as an edge selection, as Max's Boolean does: a Chamfer above with no edges of its own then chamfers the cut's edges alone, which holds where Chamfer by angle on a Boolean's result does not (Smart Bevel above does the same and narrows itself where a face hasn't room: prefer it over a union's seams); clean: true joins each face's pieces back after the cut (off by default). Operands with the `boolean` tool. A result that can't be right (empty though they overlap, not closed) is retried with the cutter nudged and otherwise refused with why; faces exactly in one plane, or a cutting plane grazing a near-flat region, are where it fails: move one part off by a little (0.1 mm to a few mm).",
  },
  "Mesh from shapes (a shape is lines until one of these)": {
    extrude: "A shape pushed out to a height: walls from a plan, a logo, a gasket.",
    lathe: "A profile turned about an axis: a vase, a bottle, a wheel, a column. A profile that touches the axis wants Weld Core on (off by default, as in Max), or it leaves empty triangles there.",
    bevel: "Extrude in up to three levels, each with an outline: lettering and plaques with bevelled edges.",
    loft: "On the path: other shapes carried along it at levels (Get Shape: `shapes: [{ at: percent, shape }]`), blended from one to the next, with Scale, Twist, Teeter and Bevel curves along it (`settings` in its entry): a bottle from a circle into a square, a tapering horn, a twisted column, a moulding round a frame. Max's Loft, as a modifier on its path. Between levels the skin is a smooth curve through every level that never overshoots (equal shapes give a straight skin); Linear Interpolation blends straight from level to level. Its steps multiply: a path you sampled into many points wants Path Steps 0, a straight-sided shape Optimize Shapes.",
    sweep: "A built-in section (angle, bar, channel, pipe, tube, half round, wide flange…) carried along the shape: mouldings, rails, pipes, trim. Size the section with sectionSize, its own settings in the scene's unit ({ section: \"bar\", sectionSize: { length: 0.02, width: 0.03 } }; a cylinder { radius }, a pipe { radius, thickness }): left out, it starts at Max's default size (a Bar 6 inches across) in the scene's unit.",
    renderablespline: "The shape itself as a round tube: cables, wires, thin rods. Its thickness is the tube's diameter. studio.tubeAlong makes one along points in a call.",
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
    unwrap: "Mapping coordinates laid out by hand.",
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
  "Make: studio.box({ name, pos, rotation, scale, ...parameters }), .sphere, .cylinder, .tube, .cone, .torus, .plane, .rectangle, .circle, .ngon, .star, .helix, … or studio.create(type, options) (script_reference \"objects\" lists every type, script_reference \"<type>\" its parameters). studio.line(points, { closed }) a Line ([x, y, z] or { point, in, out }); studio.poly(vertices, polygons) an Editable Poly, for a shape better made by hand than by any primitive and modifier: keep it a low-poly cage and let a TurboSmooth above it give the smoothness, so it stays light and its smoothness a setting (every vertex is stored; the modelling guide says why). studio.text({ text, size, alignment }) lettering as a shape (letters, digits and signs; its size the letters' height): Extrude it for raised or filled letters, or subtract it with a Boolean to engrave. studio.tubeAlong(points or a list of paths, { radius, smooth, sides }) tubes along points as one live object (a Line with Renderable Spline): frames, bars, cables, spokes.",
  "A Star's first point is on +X. A light's settings go in studio.create's options themselves (intensity, color), not in params. A clone of a hidden object is hidden too.",
  "Repeats: make one, then handle.clone({ mode: \"instance\", pos, rotation }) for each copy: copies share one geometry (spokes, bolts, rivets, links), which a game draws in one call.",
  "Handles: studio.node(name), studio.need(name), studio.nodes(). A handle has pos, rotation, scale, name, material, parent, hidden, render (Object Properties' rendering flags: renderable, visibleToCamera, visibleToReflections, castShadows, receiveShadows; setting merges, as a studio light's flag or card is `render = { visibleToCamera: false }`), params; move(by), param(name, value), addModifier(type, params) (returns its id), modify(which, params), deleteModifier(which), boolean(operation, ...operands) (subtract, union, intersect…; hides the operands; joins the Boolean on top of the stack, or adds one on top when another modifier is above it), clone({ mode: copy | instance | reference, pos | move, rotation, scale, name }), delete(), summary(). pos, rotation and scale are in the parent's frame; setting parent keeps the object where it is, as Max's Link does; to build an assembly in place, make each part with { parent } and its pos in the parent's frame. studio.nodes() lists hidden objects too (a Boolean's operands): handle.hidden says which.",
  "Modifiers: script_reference \"modifiers\" lists them by purpose, script_reference \"<type>\" one's settings. Settings go by name or panel label; ones naming objects take names.",
  "Materials: studio.material(\"openPBR\", { name, params: { base_color: \"#rrggbb\", specular_roughness: 0.4 } }) returns an id for handle.material (OpenPBR is the default; script_reference \"materials\" lists every material and map by what it is for).",
  "Reading and changing materials: studio.materials() lists them (settings, wired maps, usedBy, unused), studio.materialOf(name); studio.setMaterial(name, { setting: value }, { slot: mapName or null }) changes one in place (a colour change needs no new material), studio.setMap likewise; studio.deleteMaterial(name), or (\"unused\") for all nothing uses; studio.deleteMap(name) or (\"unused\") the same for maps.",
  "UVs: studio.unwrap(node, { mode: \"normal\" }) lays them out automatically (charts cut, unfolded and packed: an Unwrap UVW on top, as the UV Editor's Unwrap; \"lightmap\" for baking), on an object already drawn; a studio.poly mesh has no UVs until then. studio.unwrap([nodes], { mode: \"lightmap\", channel: 2, resolution: 1024, padding: 4, texelsPerUnit }) lays a set out together into one atlas at one density on map channel 2, beside the texturing UVs on 1: what a lightmap or a bake reads. Then, in a later call, studio.bakeLight([nodes], { size: 1024, samples: 64, light: \"bounce\" }) bakes the light they receive into one lightmap on channel 2 (the bounce off other surfaces; \"all\" bakes the lights' direct light too), drawn in the views and kept with the scene; studio.clearBake([nodes]) takes it off. Bake again after moving lights or objects. studio.uvReport([nodes], { channel: 2 }) checks a bake layout first (each object's density, the page covered, overlapping texels, UVs outside 0 to 1). studio.bakeMaterial([nodes], { size: 1024 }) bakes their materials (procedural graphs included) into base colour, roughness and metalness bitmaps on channel 2 and gives them a new material of those: a game or a viewer then needs only images.",
  "Anything else: studio.get(path), studio.set(path, value), studio.step(label, fn), studio.summary().",
  "Each writing call answers with a geometry report for what it touched (size, triangles, closed, volume, problems); strict: true takes back a step that newly leaves an object open or empty. Check with measure (sizes, a section, a gap), mesh_check and look.",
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
  "7. Procedural graphs (create_graph_object, graph_operators) for scattered, grown or rule-made things: rocks, pebbles, moss, networks.",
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

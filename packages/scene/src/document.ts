// The scene document: what a studio scene is, as plain JSON. Design: docs/scene-graph.md.
//
// Everything is a record with an id, kept in a table by kind. A node points at its object instead
// of owning it, so two nodes can show one object (Max's Instance); an object is a base and a list of
// modifier ids, bottom first. Axes are three.js's (Y up), as the viewports draw them.

import type { BakeRecipe } from "./bake.ts";
import type { Animation } from "./animation.ts";
import type { ExposedObject, ObjectChanges } from "./exposed.ts";
import type { SceneInterface } from "./interface.ts";

export type Id = string;
export type Vec3 = [number, number, number];
import type { NodeNote, NoteRecord } from "./notes.ts";
import type { StoredLook } from "./look.ts";
/** x, y, z, w. */
export type Quat = [number, number, number, number];

export interface Transform {
  position: Vec3;
  rotation: Quat;
  scale: Vec3;
}

/** A value a parameter can hold: what JSON can carry. */
export type Value = number | string | boolean | null | Value[] | { [key: string]: Value };
export type Params = Record<string, Value>;

export interface SceneNode {
  id: Id;
  name: string;
  /** The node it is linked to (Max's Select and Link), or null at the top. */
  parent: Id | null;
  transform: Transform;
  /** What it shows; null for a node that only groups others. */
  object: Id | null;
  layer: Id;
  /** Max's wire colour, `#rrggbb`. */
  wireColor: string;
  hidden?: boolean;
  frozen?: boolean;
  /** Its material (Max assigns materials to nodes); none draws it in its wire colour. */
  material?: Id | null;
  /**
   * Where the object sits relative to the node's pivot (Max's object offset), in Max's object
   * space (Z up); none for no offset. Moving the pivot alone (Affect Pivot Only) changes this.
   */
  objectOffset?: Transform;
  /** The node this one keeps aiming at, as Max's target cameras and lights do. */
  lookAt?: Id;
  /** What it turns about or slides along, and how far (joints.ts): nothing turns or moves it another way or past that. */
  joint?: NodeJoint;
  /** Moving or turning it turns the joints that carry it (handles.ts), and so whatever it is linked to. */
  handle?: NodeHandle;
  /** The point it stands on, and goes with (follows.ts): another node, or one a placed scene hands out. */
  follows?: NodeFollows;
  /**
   * A camera's background, as Max's Viewport Background (Alt+B) but kept with the camera, so each of a place's paintings
   * stays with the camera it was painted from: an image (an asset key) drawn behind any view looking through the camera,
   * filling its frame, and the frame takes the image's shape. `opacity` dims it (1 by default); `hidden` keeps it unshown.
   */
  background?: { image: string; opacity?: number; hidden?: boolean };
  /**
   * A group's head: a node with no object whose children are the members. Closed, picking a member
   * picks the group; open, members are picked one by one. A group inside another is a head whose
   * parent is the outer head.
   */
  group?: { open: boolean };
  /** Max's Object Properties > Rendering Control; a flag left out is on, Max's default. */
  render?: Partial<RenderFlags>;
  /** Light baked onto the node's surface: a lightmap on one of its map channels. */
  bake?: NodeBake;
  /** Max's Object Properties > Display Properties; a flag left out is off. */
  display?: Partial<DisplayFlags>;
  /** V-Ray's object properties (the quad menu's V-Ray properties), read by V-Ray and boa-ray; one left out is V-Ray's default. */
  vray?: Partial<VRayObjectProperties>;
  /**
   * In an asset: cooked apart from the rest, it and the nodes under it, and handed back by name with its pivot (a lid,
   * a door that the app moves). What moves it, and when, is the app's.
   */
  piece?: boolean;
  /** Other apps' data on this node, each under the app's name ("game"): kept as it is, never read by the studio. */
  extensions?: Record<string, Value>;
  /** A note's mark (notes.ts): which note, what kind of mark, a pin's text. On the Notes layer. */
  note?: NodeNote;
}

/**
 * A part that turns about one axis at its pivot: a lamp's arm, a door (Max's Rotational Joints, of which it is one axis). Its
 * angle isn't kept: it is read from the node's rotation (`jointValue`).
 */
export interface TurnJoint {
  kind: "turn";
  /** The axis, one long, in the node's own axes at its pivot (Max's, Z up): [0, 1, 0] is its Y. */
  axis: Vec3;
  /** The node's rotation under its parent at 0°. */
  zero: Quat;
  /** How far it turns, in degrees (Max's From and To); both left out, all the way round (Max's Limited, off). */
  from?: number;
  to?: number;
}
/**
 * A part that slides along one line: a drawer, a rail (Max's Sliding Joints, of which it is one axis). How far it stands along
 * it isn't kept: it is read from the node's position (`jointValue`).
 */
export interface SlideJoint {
  kind: "slide";
  /** The way it slides, one long, in the axes of what it is linked to (Max's, Z up): the rail is that one's, and the part may turn on it. */
  axis: Vec3;
  /** The node's position under its parent at 0. */
  zero: Vec3;
  /** How far it slides, in the scene's units; both left out, without end. */
  from?: number;
  to?: number;
}
export type NodeJoint = TurnJoint | SlideJoint;

/**
 * What makes any object an IK handle (a Point helper, a lamp's own light): it pulls the part it is linked to. Where it
 * stands is where the joints put it, so nothing of the pose is kept here. `kind` leaves room for other uses of a handle.
 */
export interface NodeHandle {
  kind: "ik";
  /** How many joints it turns, counted from it up; all that carry it when left out. */
  joints?: number;
}

/** What a node stands on. Its transform says where that is; this, what moves it. */
export interface NodeFollows {
  /** A node's id, or the ids on the way to one inside placed scenes, joined by "|" (`<desk>|<socket>`). */
  point: string;
  /** How far off the point it stands, in the point's own axes (its size left out) and the scene's unit; right on it when left out. */
  offset?: { position: Vec3; rotation: Quat };
}

/**
 * Max's Rendering Control, with the names open-formats' .max reader gives them. A renderer reads
 * them: a node not renderable is left out; the others say which rays see it.
 */
/**
 * What was baked for a node, each image an asset key on the map channel `channel`. Nodes baked
 * together share their images, each on its own charts of the atlas.
 * - `lightMap`: linear irradiance in lux, a half-float EXR, as three's LightMapper makes it and `material.lightMap`
 *   reads it, with how it was made (`light`, `size`, `samples`, `exposure`).
 * - `occlusionMap`: ambient occlusion, a linear PNG (1 open, 0 closed in), as `material.aoMap` reads it.
 * - `completeMap`: the final lit colour, an sRGB PNG, drawn unlit.
 * - `vertexOcclusion`: occlusion one float a vertex of the node as drawn, an asset of float32s, with the vertex count it
 *   was made for (a different count: the shape changed, and it isn't shown).
 */
export interface NodeBake {
  /** Max's map channel the baked images' UVs are on (2 by default: the texturing UVs stay on 1). */
  channel: number;
  /** The recipe that made it (a built-in one's id or the scene's own, `bakeRecipes`). */
  recipe?: string;
  lightMap?: string;
  /** A multiplier on the baked light when drawn (1). */
  intensity?: number;
  /** "bounce": only light that came off other surfaces is baked, direct light stays live; "all": direct light baked too. */
  light?: "bounce" | "all";
  /** The light's mean direction at each texel (a traced bake): three images one above another, for red, green and blue. */
  direction?: string;
  /** The lights whose direct light stayed out of the lightmap, by node: live in the views. Left out, `light` says. */
  live?: string[];
  /** The lightmap's side in texels, and the samples it took. */
  size?: number;
  samples?: number;
  occlusionMap?: string;
  completeMap?: string;
  vertexOcclusion?: { asset: string; count: number };
  /**
   * The scene's view exposure (stops) it was baked at: the lights it gathered were scaled by it, so the views draw it
   * relative to the exposure now, and it follows a later change as the live lights do.
   */
  exposure?: number;
}

export interface RenderFlags {
  renderable: boolean;
  visibleToCamera: boolean;
  /** Visible to reflection and refraction. */
  visibleToReflections: boolean;
  castShadows: boolean;
  receiveShadows: boolean;
}
export const RENDER_DEFAULTS: RenderFlags = { renderable: true, visibleToCamera: true, visibleToReflections: true, castShadows: true, receiveShadows: true };

/** Max's Display Properties: how the views draw a node, never how it renders. */
export interface DisplayFlags {
  /** X-Ray (Alt+X): drawn semi-transparent. */
  seeThrough: boolean;
  /** Drawn as its bounding box. */
  boxMode: boolean;
  /** Faces turned away from the view are not drawn. */
  backfaceCull: boolean;
}
export const DISPLAY_DEFAULTS: DisplayFlags = { seeThrough: false, boxMode: false, backfaceCull: false };

/**
 * V-Ray's object properties, as its exporter writes them: the GI and visibility settings to
 * MtlRenderStats and MtlWrapper, the matte ones to MtlWrapper. Amounts are 0 to 1 (V-Ray's
 * multipliers may go past 1); the colour is `#rrggbb`.
 */
export interface VRayObjectProperties {
  generateGI: number;
  receiveGI: number;
  visibleToGI: boolean;
  visibleToReflections: boolean;
  visibleToRefractions: boolean;
  /** Matte object: seen as the background behind it, keeping what the settings below say. */
  matte: boolean;
  /** How much it shows in the alpha: 1 solid, 0 none, -1 a hole in what is behind. */
  alphaContribution: number;
  /** Matte: shadows cast onto it show. */
  shadows: boolean;
  /** Matte: those shadows go into the alpha too. */
  affectAlpha: boolean;
  shadowColor: string;
  shadowBrightness: number;
  reflectionAmount: number;
  refractionAmount: number;
  giAmount: number;
  noGIOnOtherMattes: boolean;
}
export const VRAY_DEFAULTS: VRayObjectProperties = {
  generateGI: 1,
  receiveGI: 1,
  visibleToGI: true,
  visibleToReflections: true,
  visibleToRefractions: true,
  matte: false,
  alphaContribution: 1,
  shadows: false,
  affectAlpha: false,
  shadowColor: "#000000",
  shadowBrightness: 1,
  reflectionAmount: 1,
  refractionAmount: 1,
  giAmount: 1,
  noGIOnOtherMattes: true,
};

/** A node's render flags with Max's defaults filled in. */
export const renderFlagsOf = (node: SceneNode): RenderFlags => ({ ...RENDER_DEFAULTS, ...node.render });
/** What a renderer goes by for a node: its flags, and not renderable where its layer, or one round that, isn't. */
export function renderedAs(doc: SceneDocument, id: Id): RenderFlags {
  const node = doc.nodes[id];
  if (!node) return RENDER_DEFAULTS;
  const flags = renderFlagsOf(node);
  for (let layer: Layer | undefined = doc.layers[node.layer]; layer && flags.renderable; layer = layer.parent ? doc.layers[layer.parent] : undefined) if (layer.renderable === false) flags.renderable = false;
  return flags;
}
/** A flag for an object in a placed scene is on where it and all that places it have it on. */
export const flagsWithin = (outer: RenderFlags, inner: RenderFlags | undefined): RenderFlags =>
  inner ? { renderable: outer.renderable && inner.renderable, visibleToCamera: outer.visibleToCamera && inner.visibleToCamera, visibleToReflections: outer.visibleToReflections && inner.visibleToReflections, castShadows: outer.castShadows && inner.castShadows, receiveShadows: outer.receiveShadows && inner.receiveShadows } : outer;
/** The flags when any is off, else undefined: what a drawing of a placed scene carries for a mesh. */
export const flagsOff = (flags: RenderFlags): RenderFlags | undefined => (Object.values(flags).every(Boolean) ? undefined : flags);
export const displayFlagsOf = (node: SceneNode): DisplayFlags => ({ ...DISPLAY_DEFAULTS, ...node.display });
export const vrayPropertiesOf = (node: SceneNode): VRayObjectProperties => ({ ...VRAY_DEFAULTS, ...node.vray });

/**
 * What an object starts from, under its modifiers: a parametric primitive; a mesh brought in from
 * a file (`source` names the file within the session, `index` the node in it); or another object's
 * whole result (Max's Reference: what is below the line is the other object, shared; this object's
 * own modifiers are above it); or an Editable Poly, a mesh kept in the document and edited by hand.
 */
export type Base =
  | { kind: "primitive"; type: string; params: Params }
  | { kind: "import"; source: string; index: number }
  | { kind: "reference"; object: Id }
  | { kind: "poly"; mesh: PolyMesh }
  /** A light (`lights.ts`): no geometry, its settings in `params`. */
  | { kind: "light"; type: string; params: Params }
  /** A camera (`cameras.ts`): no geometry, its lens in `params`. */
  | { kind: "camera"; type: string; params: Params }
  /** A helper (`helpers.ts`): a Dummy, a Point, what a camera aims at. Renders as nothing. */
  | { kind: "helper"; type: string; params: Params }
  /** A parametric shape (`shapes.ts`): a Rectangle, a Circle, in `params`. */
  | { kind: "shape"; type: string; params: Params }
  /** An Editable Spline, or a Line as it is drawn (`label`): its splines kept in the document. */
  | { kind: "spline"; shape: SplineData; label?: string }
  /**
   * A host app's procedural generator, hosted as a parametric object (`type`: its package, registered by the app at
   * development time): its seed and settings, and its guides, each another node of the scene (a Point, a Line) by the
   * package's key. What it makes is cooked by the app from these and never kept in the document; a document whose
   * package isn't registered keeps the record and draws nothing. Its modifiers work on what it cooks: a recipe.
   */
  | { kind: "generator"; type: string; seed: number; params: Params; guides: Record<string, Id> }
  /**
   * One of a generator's named outputs (a builder's tagged part: a skip's shell, its decals), linked under the
   * generator: what it cooks for `key`, with this object's own modifiers on it. A generator's parts with no output node
   * of their own stay with the generator.
   */
  | { kind: "output"; key: string }
  /**
   * Another scene placed in this one, an instance of it (as Godot's scenes are, and Max's XRef Scenes): by its file in
   * the host's folder, which is a version (`fridge/v2.scene.json`), with `values` for its exposed settings (each instance
   * its own variant). Drawn and cooked from that file each time, never copied in: a change to the fridge shows in every
   * kitchen that places it. `changes` holds what this placement did to the objects that scene exposes (exposed.ts): moved,
   * hidden, or given other values, here and not in the file.
   */
  | { kind: "scene"; file: string; values?: Params; changes?: ObjectChanges }
  /**
   * A procedural graph (docs/graphs.md): geometry operators wired together, as Houdini's SOPs and Blender's geometry
   * nodes are, cooked by packages/cook from open-formats' geometry core. What it makes is never kept in the document.
   */
  | { kind: "graph"; graph: GraphRecord };

/**
 * A graph's operators by id. Each saves its operator as `type@version` and every one of its settings, never "left out
 * at its default", so a default changed in code can't change an old file; its `inputs` name the nodes wired into it
 * (null an empty socket), so a link is held on the node that takes it, as the Slate editor's are. `output` is the node
 * whose result the object is (Houdini's render flag). `ui` holds where each node sits in the editor; cooking never reads it.
 */
export interface GraphRecord {
  nodes: Record<Id, GraphNode>;
  output: Id | null;
  /**
   * The graph's own settings (Houdini's spare parameters on an asset, Blender's Group Input): numbers by name that any
   * node's number setting may be written over (`"=reach * 1.25"`) and Attribute Math may read. What a graph saved for
   * reuse exposes.
   */
  settings?: Record<string, GraphSetting>;
  ui?: { at?: Record<Id, [number, number]> };
}

export interface GraphSetting {
  value: number;
  /**
   * A colour setting (a palette's entry, "#rrggbb", sRGB): a node names it as "=name" where it takes a colour (Color
   * Ramp's stops). Its `value` is unused, and expressions don't read it.
   */
  color?: string;
  label?: string;
  min?: number;
  max?: number;
  step?: number;
  /** Where it stands in the list (lowest first). */
  order?: number;
}

export interface GraphNode {
  op: string;
  params: Params;
  inputs: (Id | null)[];
  /** Passes its first input through unchanged (Houdini's bypass flag, Blender's mute). */
  bypass?: boolean;
  /** Its name in the editor when renamed; its operator's label when left out. */
  name?: string;
}

/**
 * A shape's splines, in Max's object space (Z up), as @open-formats/three-modifiers' `SplineShape`: every knot
 * keeps both handles as absolute points (worked out from its kind when left out), `line` makes the segment after
 * it straight, `steps` is the points inside a curved segment.
 */
export interface SplineData {
  splines: { closed: boolean; knots: { kind: "smooth" | "corner" | "bezier" | "bezierCorner"; line?: boolean; point: [number, number, number]; in?: [number, number, number]; out?: [number, number, number] }[] }[];
  steps?: number;
  optimize?: boolean;
  render?: { thickness: number; sides: number; angle: number } | null;
}

/**
 * An Editable Poly's mesh, in Max's object space (Z up): polygons of any number of corners, as Max
 * keeps them, with their material IDs, smoothing groups and UVs (map channel 1) when it has them.
 */
export interface PolyMesh {
  /** x, y, z for each vertex. */
  positions: number[];
  /** Each polygon's corners, as vertex indices, counter-clockwise seen from outside. */
  polygons: number[][];
  /** One per polygon, from 0 (Max shows them from 1). */
  materials?: number[];
  /** One bit field per polygon. */
  smoothing?: number[];
  /** UVs: u, v pairs, and for each polygon its corners' indices into them. */
  uv?: { coords: number[]; faces: number[][] };
  /**
   * Max's map channels 2 to 99, each laid out as `uv` is: a lightmap's UVs on 2 beside the texturing ones on 1 (Unwrap
   * UVW and UVW Map write a channel by number; the engine carries every one through the stack and the bytes).
   */
  channels?: { channel: number; coords: number[]; faces: number[][] }[];
  /**
   * The edges in Max's numbering, as vertex pairs end to end (a, b, a, b…): what an edge or border
   * selection's indices name. After an operation Max adds new edges at the end and closes up removed
   * ones rather than numbering again, so the list is kept with the mesh; without it the edges are
   * numbered by walking the polygons, as Max does for a mesh just converted.
   */
  edges?: number[];
  /** The exact surface each polygon lies on, where the engine knows it. Read through `marksOf`, which leaves out marks that no longer fit. */
  surfaces?: SurfaceMarks;
  /** What is picked at each level, and the level it was left at: what the object passes up its stack. */
  selection?: SubObjectSelection;
}

/**
 * Which plane, cylinder, cone, sphere or torus each polygon of a mesh lies on, as open-formats' engine marks them. It
 * changes nothing drawn, and a studio that doesn't know it leaves it where it is: `of` then tells
 * that the mesh has changed under it.
 */
export interface SurfaceMarks {
  /** Each surface: its kind (`SURFACE_KINDS`), then the engine's ten numbers (a point, an axis, a radius, a second size, two tolerances). */
  list: number[][];
  /** For each polygon, the place of its surface in `list`, from 1; 0 for none known. */
  polygons: number[];
  /** `meshSum` of the points and polygons these are true of. */
  of: number;
}

/**
 * Max's sub-object selection as an Editable Poly, an Edit Poly or a Poly Select keeps it: one per kind
 * (Border picks edges, Element polygons), the level the row was left at (null: the object level, and
 * nothing passes up), and the Soft Selection settings. The modifiers above act on what it passes.
 */
export interface SubObjectSelection {
  level: "vertex" | "edge" | "border" | "polygon" | "element" | null;
  vertex?: number[];
  edge?: number[];
  polygon?: number[];
  soft?: { on: boolean; falloff: number; pinch: number; bubble: number; edgeDistance: boolean; edges: number };
}

export interface SceneObject {
  id: Id;
  base: Base;
  /** Modifier ids, bottom of the stack first. */
  modifiers: Id[];
  /**
   * Max's named selection sets at sub-object levels: a name, the stack row they belong to ("base" or
   * a modifier's id), its level, and the parts by index (vertices, edges or polygons).
   */
  selectionSets?: SubObjectSet[];
  /**
   * This object's own context for a modifier it shares with others, by the modifier's id (Max keeps a mod context per
   * object): the frame from this object's space into the one gizmo they share, and its box there, so an instanced Bend
   * over a row of objects bends the row as one. Taken in place of the shared record's `context` when this object's stack
   * runs.
   */
  contexts?: Record<Id, Value>;
  /**
   * For an object from an opened file: its base's name there, what its stack holds that isn't a modifier here
   * (folded into the base, or nothing the engine runs), and the sub-object selection its base passes up.
   */
  imported?: {
    label: string;
    rows: { label: string; note: string | null; inBase: boolean }[];
    selection?: Value;
    /** `stackState` as the file had it: while it still says so, the file's mesh is what the stack makes. */
    state: string;
  };
}

export interface SubObjectSet {
  name: string;
  row: Id | "base";
  level: string;
  indices: number[];
}

export interface ModifierRecord {
  id: Id;
  /** The modifier's kind, as @open-formats/three-modifiers names it ("bend", "turbosmooth"). */
  type: string;
  params: Params;
  enabled: boolean;
  /** Its name in the stack when renamed (Max's Rename); its kind's label when left out. */
  name?: string;
}

export interface Layer {
  id: Id;
  name: string;
  /** Layers nest, as Max's do. */
  parent: Id | null;
  hidden: boolean;
  frozen: boolean;
  renderable: boolean;
}

export interface SceneDocument {
  format: "3js-studio.scene";
  v: 1;
  nodes: Record<Id, SceneNode>;
  objects: Record<Id, SceneObject>;
  modifiers: Record<Id, ModifierRecord>;
  layers: Record<Id, Layer>;
  /** Where new objects go. */
  currentLayer: Id;
  /** Max's named selection sets: a name and its nodes. */
  selectionSets?: { name: string; nodes: Id[] }[];
  /** The scene's materials and the maps they use, as the Material Editor wires them. */
  materials?: Record<Id, MaterialRecord>;
  maps?: Record<Id, MapRecord>;
  /** Keys, by the path of what they animate, and the time segment (`animation.ts`). */
  animation?: Animation;
  /** In a shared scene: the packs on R2, by hash, holding what its objects from files draw with. */
  packs?: string[];
  /** Render Setup's settings, the scene's as in Max; each left out at its default. */
  renderSettings?: RenderSetup;
  /**
   * The scene's finish (look.ts): exposure, tone curve, grade, bloom, grain and vignette, read by the frame window for stills
   * and film and by the real-time post alike. Each layer's settings, any left out at their defaults; none, every layer off.
   */
  look?: StoredLook;
  /**
   * How bright the views draw the scene, in stops (0 left out): Max's Scene Linear Exposure in a view's colour
   * management. A scene lit for a renderer's units (a sun of 85) is far over the views' range; the views take it down
   * without touching a light. Renders keep their own exposure (the frame window's Exposure layer).
   */
  viewExposure?: number;
  /** When the scene is an asset another app places (a prop): what each use of it may set. */
  asset?: AssetSettings;
  /** The Grid helper every view builds on (Max's Activate Grid); left out, the home grid. */
  activeGrid?: Id;
  /** The scene's own bake recipes (bake.ts), beside the built-in ones: duplicated from one and changed. */
  bakeRecipes?: BakeRecipe[];
  /**
   * Notes drawn on the scene for an agent (notes.ts): a layer apart from the objects, never drawn as one, rendered or
   * exported. By id, as the other records, so each edit is one change to undo.
   */
  notes?: Record<Id, NoteRecord>;
  /** Other apps' data on the scene, each under the app's name: kept as it is, never read by the studio. */
  extensions?: Record<string, Value>;
  /**
   * The project folder the scenes it places are read from, by its host's name (`{ kind: "scene", file }` names a file in it). Left out of a
   * scene file that stands in that folder itself, which is then the one meant wherever the folder is copied; and by files saved before this.
   */
  placesFrom?: string;
  /**
   * Max's System Unit: what one unit of the scene is. New scenes are in metres, as three.js, glTF and the apps that host
   * here are; one left out is in inches, Max's default, which every scene saved before this was drawn and lit as.
   * Changing it changes what the numbers mean, not the numbers (as Max's System Unit Setup does).
   */
  units?: LengthUnit;
}

export type LengthUnit = "mm" | "cm" | "m" | "km" | "in" | "ft";
/** Each unit in metres. */
export const METRES_PER: Record<LengthUnit, number> = { mm: 0.001, cm: 0.01, m: 1, km: 1000, in: 0.0254, ft: 0.3048 };
/** The scene's unit: its own, or inches for one saved before scenes said. */
export const unitsOf = (doc: SceneDocument): LengthUnit => doc.units ?? "in";
/** Metres in one unit of the scene. */
export const metresPerUnit = (doc: SceneDocument): number => METRES_PER[unitsOf(doc)];

/**
 * Default settings in the scene's unit: Max's default sizes are in inches, its own default unit (a Point helper 10, a
 * Wave's length 50), so a metre scene would make them metres. Lengths only, a number or an x y z; changed in place.
 */
export function inSceneUnits<P extends Record<string, unknown>>(doc: SceneDocument, parameters: readonly { name: string; unit?: string }[], params: P): P {
  const k = 0.0254 / metresPerUnit(doc);
  if (k === 1) return params;
  const out = params as Record<string, unknown>;
  for (const p of parameters) {
    if (p.unit !== "length") continue;
    const v = out[p.name];
    if (typeof v === "number") out[p.name] = v * k;
    else if (Array.isArray(v) && v.every((c) => typeof c === "number")) out[p.name] = v.map((c) => c * k);
  }
  return params;
}

/**
 * An asset's settings for whoever places it, as Max's Container exposes parameters: each a value inside the document
 * (`path`, as the model writes it: `object:<id>/base/seed`) that a use of the asset sets, and nothing else of it. A key
 * may stand more than once: one setting written to several places (a variant seeding a builder and its dent). Who sets
 * each (a placement, the app's simulation) is the app's to say.
 */
export interface AssetSettings {
  exposed: { key: string; label?: string; path: string }[];
  /** What it publishes to a person, an agent and a game: inputs, parts with states, and the events that move them (interface.ts). */
  interface?: SceneInterface;
  /** The objects it hands to whoever places it, each by a name: theirs to move, turn, hide and set (exposed.ts). */
  objects?: ExposedObject[];
}

/** Max's Render Setup: what to render, at what size and how far. */
export interface RenderSetup {
  width: number;
  height: number;
  /** Passes (samples per pixel) a production render stops at. */
  passes: number;
  /** Bounces, where the renderer takes a number for them. */
  maxDepth: number;
  time: "single" | "segment" | "range";
  rangeStart: number;
  rangeEnd: number;
  every: number;
  /** View to Render: a camera node, rendered whichever view is active; left out, the active view. */
  camera?: string;
  /**
   * V-Ray's Reflective GI caustics (SettingsGI `reflect_caustics`): light that reaches a surface off a mirror or water
   * after a diffuse bounce. On, as V-Ray for 3ds Max starts (the App SDK plugin's own default is off, which is why Max's
   * exports always write it). Off for a small lamp off rippling water, which a path tracer finds only as specks.
   */
  reflectCaustics: boolean;
  /** V-Ray's Refractive GI caustics (SettingsGI `refract_caustics`): light through glass, a sky through a window. On, as V-Ray for 3ds Max starts. */
  refractCaustics: boolean;
}
export const RENDER_SETUP_DEFAULTS: RenderSetup = { width: 800, height: 600, passes: 256, maxDepth: 8, time: "single", rangeStart: 0, rangeEnd: 100, every: 1, reflectCaustics: true, refractCaustics: true };

/**
 * A material: its kind ("physical", Max's Physical Material) and settings; a setting that takes a
 * map holds the map's id in `maps`, by the setting's name ("baseColor" → maps.baseColor).
 */
export interface MaterialRecord {
  id: Id;
  name: string;
  type: string;
  params: Params;
  maps: Record<string, Id>;
  /**
   * From an opened file: what it was read as. While the record still says so, a file's object keeps the loader's own
   * material, which holds what a record can't (every OpenPBR input); once edited, the record draws.
   */
  file?: { state: string };
}

/**
 * A map (Max's texture maps): its kind ("bitmap", "checker") and settings. A bitmap names its image
 * by `params.asset`, the content hash its bytes are kept under, outside the document.
 */
/**
 * A wire in a record's `maps`: a map's id, or `<id>#<output>` for one of a node's several outputs (MaterialX's
 * separate3 gives `outx`, `outy`, `outz`); the plain id is the node's only output.
 */
export function wiredId(wire: string): { id: Id; output: string | null } {
  const hash = wire.indexOf("#");
  return hash < 0 ? { id: wire, output: null } : { id: wire.slice(0, hash), output: wire.slice(hash + 1) };
}

export interface MapRecord {
  id: Id;
  name: string;
  type: string;
  params: Params;
  /** Maps feeding this one's settings, as for a material. */
  maps: Record<string, Id>;
}

/** An object's stack as a short string, whatever its records are called: to tell whether it has changed. */
export function stackState(doc: SceneDocument, object: SceneObject): string {
  const text = JSON.stringify(object.modifiers.map((id) => {
    const m = doc.modifiers[id];
    return m ? [m.type, m.params, m.enabled] : null;
  }));
  let hash = 0x811c9dc5;
  for (let k = 0; k < text.length; k++) hash = Math.imul(hash ^ text.charCodeAt(k), 0x01000193);
  return `${text.length}:${(hash >>> 0).toString(36)}`;
}

/** Max's default layer, which every scene has and which can't be deleted. */
export const DEFAULT_LAYER = "0";

export function emptyDocument(): SceneDocument {
  return {
    format: "3js-studio.scene",
    v: 1,
    nodes: {},
    objects: {},
    modifiers: {},
    layers: { [DEFAULT_LAYER]: { id: DEFAULT_LAYER, name: "0 (default)", parent: null, hidden: false, frozen: false, renderable: true } },
    currentLayer: DEFAULT_LAYER,
    materials: {},
    maps: {},
    units: "m",
  };
}

export const identityTransform = (): Transform => ({ position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] });

/** A short id that won't repeat in a session or collide across sessions. */
export function newId(): Id {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
}

/** The files of the scenes it places, each once. */
export const placedFilesOf = (doc: SceneDocument): string[] => [...new Set(Object.values(doc.objects).flatMap((o) => (o.base.kind === "scene" ? [o.base.file] : [])))];

/** A document as it is written into a folder of scenes: that folder isn't named, being where the file stands; another its placed scenes come from is. */
export function asKeptIn(doc: SceneDocument, folder: string, from: string | undefined = doc.placesFrom): SceneDocument {
  const { placesFrom: _, ...rest } = doc;
  return from && from !== folder && placedFilesOf(doc).length ? { ...rest, placesFrom: from } : rest;
}

/** The nodes showing an object: more than one means instances. */
export function nodesShowing(doc: SceneDocument, object: Id): SceneNode[] {
  return Object.values(doc.nodes).filter((n) => n.object === object);
}

/** The objects whose stacks hold a modifier. */
export function objectsWith(doc: SceneDocument, modifier: Id): SceneObject[] {
  return Object.values(doc.objects).filter((o) => o.modifiers.includes(modifier));
}

/** A layer and the layers it sits in, innermost first. */
function layerChain(doc: SceneDocument, id: Id): Layer[] {
  const out: Layer[] = [];
  for (let layer: Layer | undefined = doc.layers[id]; layer && out.length < 64; layer = layer.parent ? doc.layers[layer.parent] : undefined) out.push(layer);
  return out;
}

/** Whether a node's layer, or a layer it sits in, is hidden. */
export const layerHidden = (doc: SceneDocument, node: SceneNode) => layerChain(doc, node.layer).some((l) => l.hidden);
/** Whether a node's layer, or a layer it sits in, is frozen. */
export const layerFrozen = (doc: SceneDocument, node: SceneNode) => layerChain(doc, node.layer).some((l) => l.frozen);

/** Whether a node is frozen, by itself or by its layers (Max greys it and won't pick it). */
export const isFrozen = (doc: SceneDocument, node: SceneNode) => !!node.frozen || layerFrozen(doc, node);

/** Whether a node can be picked: neither it nor its layers are hidden or frozen. */
export function isPickable(doc: SceneDocument, node: SceneNode): boolean {
  return isShown(doc, node) && !isFrozen(doc, node);
}

/** Whether a node is drawn: neither it nor its layers are hidden. */
export function isShown(doc: SceneDocument, node: SceneNode): boolean {
  return !node.hidden && !layerHidden(doc, node);
}

/** A node's children. */
export const childrenOf = (doc: SceneDocument, id: Id | null): SceneNode[] => Object.values(doc.nodes).filter((n) => n.parent === id);

/** A node and everything under it, itself first and each before its own children. */
export function subtree(doc: SceneDocument, id: Id): SceneNode[] {
  const root = doc.nodes[id];
  if (!root) return [];
  // Read once: asked for each node's children in turn, a scene of a few hundred took a millisecond a call.
  const under = new Map<Id, SceneNode[]>();
  for (const n of Object.values(doc.nodes)) if (n.parent) under.get(n.parent)?.push(n) ?? under.set(n.parent, [n]);
  const out: SceneNode[] = [];
  const visit = (n: SceneNode) => {
    out.push(n);
    for (const c of under.get(n.id) ?? []) visit(c);
  };
  visit(root);
  return out;
}

/**
 * What a click on a node picks, as Max does with groups: the outermost closed group the node is
 * in, or the node itself. An open group lets its members be picked one by one.
 */
export function pickTarget(doc: SceneDocument, id: Id): Id {
  // A note's mark is itself, whatever group the object it was drawn on is in.
  if (doc.nodes[id]?.note) return id;
  let target = id;
  for (let n: SceneNode | undefined = doc.nodes[doc.nodes[id]?.parent ?? ""]; n; n = n.parent ? doc.nodes[n.parent] : undefined) if (n.group && !n.group.open) target = n.id;
  return target;
}

/** The object whose import or primitive a Reference chain ends in. */
export function baseObjectOf(doc: SceneDocument, object: Id): SceneObject | undefined {
  let o = doc.objects[object];
  for (let k = 0; o?.base.kind === "reference" && k < 64; k++) o = doc.objects[o.base.object];
  return o;
}

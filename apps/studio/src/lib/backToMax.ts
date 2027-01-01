// Back to Max: the scene as a MAXScript that rebuilds it with live objects and modifiers, run with File > Run Script
// or by dropping it on a viewport. Never a `.max`: its format is undocumented and a wrong write corrupts someone's
// work. What Max has no way to take (an Edit Poly's recorded steps, a Boolean's operands) is left out and said so in the
// Listener as the script runs. Materials and maps go across as Max's own classes, by the names the document already uses.
import { fromBytes } from "@3js-studio/poly";
import { baseObjectOf, cableShape, isCable, wiredId, type LengthUnit, type MapRecord, type MaterialRecord, RENDER_SETUP_DEFAULTS, type SceneDocument, type SceneNode, type SceneObject, playedAt, trackId, unitsOf } from "@3js-studio/scene";

/** The scene's unit as Max's System Unit names it. */
const MAX_UNIT: Record<LengthUnit, string> = { mm: "#millimeters", cm: "#centimeters", m: "#meters", km: "#kilometers", in: "#inches", ft: "#feet" };
import { modifierParameters } from "@open-formats/three-modifiers";
import * as THREE from "three";

import { fileName, importedBaseOf, model, problem, actions } from "./studio.ts";
import { breaksUp, specOf } from "@3js-studio/materials";

const PRIMITIVES: Record<string, string> = { box: "Box", cone: "Cone", sphere: "Sphere", geosphere: "GeoSphere", cylinder: "Cylinder", tube: "Tube", torus: "Torus", pyramid: "Pyramid", teapot: "Teapot", plane: "Plane" };
const SHAPES: Record<string, string> = { rectangle: "Rectangle", circle: "Circle", ellipse: "Ellipse", arc: "Arc", donut: "Donut", ngon: "NGon", star: "Star", helix: "Helix", egg: "Egg", wrectangle: "WalledRectangle", channel: "Channel", angle: "Angle", tee: "Tee", wideflange: "WideFlange" };
/** MAXScript's names where they aren't the panel's with underscores. */
const MODIFIER_CLASS: Record<string, string> = { turbosmooth: "TurboSmooth", meshsmooth: "MeshSmooth", uvwmap: "Uvwmap", xform: "XForm", capholes: "Cap_Holes", noise: "Noise_Modifier", material: "Materialmodifier", normal: "Normalmodifier", deletemesh: "DeleteMesh", vertexweld: "Vertex_Weld", editpoly: "Edit_Poly", polyselect: "Poly_Select", editspline: "Edit_Spline", renderablespline: "Renderable_Spline", splinechamfer: "Spline_Chamfer", normalizespline: "Normalize_Spline", splinemirror: "Mirror" };
/** Max's parameter names where the engine's differ. */
const PRIMITIVE_PARAMS: Record<string, string> = { baseToPivot: "recenter", segments: "segs", lengthSegs: "lengthsegs", widthSegs: "widthsegs", heightSegs: "heightsegs" };
const AXES: Record<string, number> = { x: 0, y: 1, z: 2 };

const str = (s: string) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n")}"`;
const num = (n: number) => (Number.isFinite(n) ? String(Math.round(n * 1e6) / 1e6) : "0");
const point = (p: readonly number[]) => `[${num(p[0]!)},${num(p[1]!)},${num(p[2]!)}]`;
function color(hex: unknown): string {
  const c = new THREE.Color(typeof hex === "string" ? hex : "#808080");
  // As written: three reads a hex as sRGB and holds it linear; Max's colour swatches are the hex's own numbers.
  const [r, g, b] = c.getHex(THREE.SRGBColorSpace).toString(16).padStart(6, "0").match(/../g)!.map((x) => parseInt(x, 16));
  return `(color ${r} ${g} ${b})`;
}

const T2M = new THREE.Matrix4().makeRotationX(Math.PI / 2);
const M2T = new THREE.Matrix4().makeRotationX(-Math.PI / 2);

function localOf(node: SceneNode, at?: { position?: number[]; rotation?: number[]; scale?: number[] }): THREE.Matrix4 {
  const t = node.transform;
  return new THREE.Matrix4().compose(new THREE.Vector3(...((at?.position ?? t.position) as [number, number, number])), new THREE.Quaternion(...((at?.rotation ?? t.rotation) as [number, number, number, number])), new THREE.Vector3(...((at?.scale ?? t.scale) as [number, number, number])));
}

/** A node's transform in Max's world, as MAXScript writes one: rows, a point being a row vector. */
function matrix3(doc: SceneDocument, node: SceneNode, at?: Parameters<typeof localOf>[1], frame?: number): string {
  const world = localOf(node, at);
  // A parent stands where it stands at that frame, not where the time slider is now.
  const placed = (p: SceneNode) => {
    if (frame === undefined) return undefined;
    const out: NonNullable<Parameters<typeof localOf>[1]> = {};
    for (const part of ["position", "rotation", "scale"] as const) {
      const track = doc.animation?.tracks[trackId(`node:${p.id}/transform/${part}`)];
      if (track) out[part] = playedAt(doc, track, frame) as number[];
    }
    return out;
  };
  for (let p = node.parent ? doc.nodes[node.parent] : undefined; p; p = p.parent ? doc.nodes[p.parent] : undefined) world.premultiply(localOf(p, placed(p)));
  const e = T2M.clone().multiply(world).multiply(M2T).elements;
  return `(matrix3 ${point([e[0]!, e[1]!, e[2]!])} ${point([e[4]!, e[5]!, e[6]!])} ${point([e[8]!, e[9]!, e[10]!])} ${point([e[12]!, e[13]!, e[14]!])})`;
}

/** A plain setting's value for a property write; null for what doesn't translate. */
function value(v: unknown): string | null {
  if (typeof v === "number") return num(v);
  if (typeof v === "boolean") return String(v);
  if (typeof v === "string" && v in AXES) return String(AXES[v]);
  if (typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v)) return color(v);
  return null;
}

/** MAXScript's names, which a document may hold anything in: only plain ones go into the script, which Max runs. */
const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

function properties(params: Record<string, unknown>, rename: Record<string, string> = {}): string {
  const out: string[] = [];
  for (const [name, v] of Object.entries(params)) {
    const written = value(v);
    const property = rename[name] ?? name;
    if (written !== null && NAME.test(property)) out.push(`#(#${property}, ${written})`);
  }
  return `#(${out.join(", ")})`;
}

function polyScript(variable: string, mesh: { positions: number[]; polygons: number[][]; materials?: number[]; smoothing?: number[]; uv?: { coords: number[]; faces: number[][] }; channels?: { channel: number; coords: number[]; faces: number[][] }[] }): string[] {
  const lines = [`${variable} = convertToPoly (mesh vertices:#() faces:#())`];
  for (let k = 0; k < mesh.positions.length; k += 3) lines.push(`polyop.createVert ${variable} ${point([mesh.positions[k]!, mesh.positions[k + 1]!, mesh.positions[k + 2]!])}`);
  mesh.polygons.forEach((corners, k) => {
    lines.push(`polyop.createPolygon ${variable} #(${corners.map((c) => c + 1).join(",")})`);
    if (mesh.materials?.[k]) lines.push(`polyop.setFaceMatID ${variable} ${k + 1} ${mesh.materials[k]! + 1}`);
    if (mesh.smoothing?.[k]) lines.push(`polyop.setFaceSmoothGroup ${variable} ${k + 1} ${mesh.smoothing[k]}`);
  });
  // Channel 1 and Max's other map channels (a lightmap's on 2), each its own map verts and faces. polyop.setMapFace, not
  // defineMapFace, which Max's polyop doesn't have (it failed every Editable Poly with UVs until 2026-12-10; checked in Max 2027).
  for (const map of [...(mesh.uv ? [{ channel: 1, ...mesh.uv }] : []), ...(mesh.channels ?? [])]) {
    const c = map.channel;
    lines.push(`polyop.setNumMaps ${variable} (amax (polyop.getNumMaps ${variable}) ${c + 1}) keep:true`, `polyop.setMapSupport ${variable} ${c} true`, `polyop.setNumMapVerts ${variable} ${c} ${map.coords.length / 2}`, `polyop.setNumMapFaces ${variable} ${c} ${mesh.polygons.length}`);
    for (let k = 0; k < map.coords.length; k += 2) lines.push(`polyop.setMapVert ${variable} ${c} ${k / 2 + 1} ${point([map.coords[k]!, map.coords[k + 1]!, 0])}`);
    map.faces.forEach((corners, k) => lines.push(`polyop.setMapFace ${variable} ${c} ${k + 1} #(${corners.map((n) => n + 1).join(",")})`));
  }
  lines.push(`polyop.setVertSelection ${variable} #{}`, `update ${variable}`);
  return lines;
}

function mapScript(doc: SceneDocument, map: MapRecord, made: Map<string, string>, lines: string[]): string {
  const known = made.get(map.id);
  if (known) return known;
  const name = `map${made.size}`;
  made.set(map.id, name);
  // A setting left at its default isn't stored on the record: the type's default fills it, or an unset colour was
  // written grey (a Noise made with only its size came out grey on grey, flat, 2026-12-08).
  const p = { ...Object.fromEntries((specOf(map.type)?.settings ?? []).map((s) => [s.name, s.default])), ...map.params };
  const tiling = `${name}.coords.U_Tiling = ${num(Number(p.uTiling ?? 1))}; ${name}.coords.V_Tiling = ${num(Number(p.vTiling ?? 1))}`;
  if (map.type === "bitmap") {
    lines.push(`${name} = Bitmaptexture name:${str(map.name)} filename:${str(String(p.path ?? map.name))}`, tiling, `${name}.coords.U_Offset = ${num(Number(p.uOffset ?? 0))}; ${name}.coords.V_Offset = ${num(Number(p.vOffset ?? 0))}; ${name}.coords.W_Angle = ${num(Number(p.angle ?? 0))}`, `${name}.coords.U_Tile = ${Number(p.uTile ?? 1) !== 0}; ${name}.coords.V_Tile = ${Number(p.vTile ?? 1) !== 0}`);
    if (breaksUp(map)) lines.push(`warn ${str(`${map.name}: Max's Bitmap has no Break Up Tiling, so it repeats: an OSL Map with Max's RandomTilingBitmap does the like, in patches of its own`)}`);
  } else if (map.type === "checker") lines.push(`${name} = Checker name:${str(map.name)} color1:${color(p.color1)} color2:${color(p.color2)}`, tiling);
  else if (map.type === "noise") lines.push(`${name} = Noise name:${str(map.name)} color1:${color(p.color1)} color2:${color(p.color2)} size:${num(Number(p.size ?? 25))} levels:${num(Number(p.levels ?? 3))} phase:${num(Number(p.phase ?? 0))}`);
  else if (map.type === "gradient") lines.push(`${name} = Gradient name:${str(map.name)} color1:${color(p.color1)} color2:${color(p.color2)} color3:${color(p.color3)} color2Pos:${num(Number(p.center ?? 0.5))} gradientType:${p.gradientType === "Radial" ? 1 : 0}`);
  else if (!genericScript(doc, map, name, maps(made), lines)) lines.push(`${name} = undefined`);
  return name;
}

const maps = (made: Map<string, string>) => made;

/**
 * Any map or material of the catalogue with a Max class (@3js-studio/materials, specs.ts), Max's or V-Ray's: made by its class and
 * name, each setting written under its MAXScript property (a colour as Max's 0–255, a choice by its place, a yes-or-no
 * as true or false), each map wired under its slot's property. False for a type Max has no class for (an Attribute map).
 */
function genericScript(doc: SceneDocument, record: MapRecord | MaterialRecord, name: string, made: Map<string, string>, lines: string[]): boolean {
  const spec = specOf(record.type);
  if (!spec?.maxClass) return false;
  lines.push(`${name} = ${spec.maxClass} name:${str(record.name)}`);
  const mapOnly = record.type === "openPBR" ? OPENPBR_MAX.mapOnly : [];
  for (const s of spec.settings) {
    if (s.kind === "slot" || s.kind === "asset" || s.notInMax || mapOnly.includes(s.name)) continue;
    const v = record.params[s.name] ?? s.default;
    const value = s.kind === "color" ? color(v) : s.kind === "choice" ? String(Math.max(0, (s.choices ?? []).indexOf(String(v)))) : s.kind === "boolean" ? (v === true || v === 1 ? "true" : "false") : s.kind === "text" ? str(String(v)) : num(Number(v));
    lines.push(`${name}.${s.maxProp ?? s.name} = ${value}`);
  }
  const asset = spec.settings.find((s) => s.kind === "asset");
  // Its file, where the record knows one (a name is not a path).
  if (asset && typeof record.params.path === "string" && record.params.path) lines.push(`${name}.${asset.maxProp ?? "filename"} = ${str(record.params.path)}`);
  for (const [slot, id] of Object.entries(record.maps)) {
    const s = spec.settings.find((x) => x.name === slot);
    const wired = doc.maps?.[wiredId(id).id];
    if (!s || !wired || s.notInMax) continue;
    lines.push(`${name}.${s.maxMap ?? `${s.maxProp ?? s.name}_map`} = ${mapScript(doc, wired, made, lines)}`);
  }
  if (record.type === "openPBR") OPENPBR_MAX.after(record, name, lines);
  return true;
}

/**
 * Where Max's OpenPBR Material differs from OpenPBR 1.1 (read from Max 2027, 2026-12-08). Opacity is a map slot only
 * (`geometry_opacity_map`, no number), so a constant opacity is left out and said in the script. Emission has a
 * weight, 0 by default, beside its luminance (1.1 has luminance alone), so a material that emits is given weight 1.
 */
const OPENPBR_MAX = {
  mapOnly: ["geometry_opacity"],
  after(record: MapRecord | MaterialRecord, name: string, lines: string[]) {
    const opacity = Number(record.params.geometry_opacity ?? 1);
    if (opacity < 1 && !record.maps.geometry_opacity) lines.push(`-- ${record.name}: opacity ${num(opacity)} left out (Max's OpenPBR Material takes opacity only as a map)`);
    if (Number(record.params.emission_luminance ?? 0) > 0) lines.push(`${name}.emission_weight = 1.0`);
  },
};

const PHYSICAL_MAPS: Record<string, string> = { baseColor: "base_color_map", roughness: "roughness_map", metalness: "metalness_map", emitColor: "emit_color_map", bump: "bump_map", cutout: "cutout_map" };

function materialScript(doc: SceneDocument, record: MaterialRecord, made: Map<string, string>, maps: Map<string, string>, lines: string[]): string {
  const known = made.get(record.id);
  if (known) return known;
  const name = `mtl${made.size}`;
  made.set(record.id, name);
  const p = record.params;
  if (record.type === "multi") {
    const ids = Array.isArray(p.slotIds) ? (p.slotIds as number[]) : Array.from({ length: Number(p.count ?? 4) }, (_, k) => k + 1);
    lines.push(`${name} = Multimaterial name:${str(record.name)} numsubs:${ids.length}`);
    ids.forEach((id, k) => {
      lines.push(`${name}.materialIDList[${k + 1}] = ${num(Number(id))}`);
      const sub = record.maps[`slot${id}`] ? doc.materials?.[record.maps[`slot${id}`]!] : undefined;
      if (sub) lines.push(`${name}.materialList[${k + 1}] = ${materialScript(doc, sub, made, maps, lines)}`);
    });
    return name;
  }
  if (record.type !== "physical" && genericScript(doc, record, name, maps, lines)) return name;
  lines.push(`${name} = PhysicalMaterial name:${str(record.name)} base_color:${color(p.baseColor)} base_weight:${num(Number(p.baseWeight ?? 1))} roughness:${num(Number(p.roughness ?? 0))} metalness:${num(Number(p.metalness ?? 0))} trans_ior:${num(Number(p.ior ?? 1.52))} transparency:${num(Number(p.transparency ?? 0))} emission:${num(Number(p.emission ?? 0))} emit_color:${color(p.emitColor)}`);
  for (const [slot, id] of Object.entries(record.maps)) {
    const map = doc.maps?.[wiredId(id).id];
    const property = PHYSICAL_MAPS[slot];
    if (map && property) lines.push(`${name}.${property} = ${mapScript(doc, map, maps, lines)}`);
  }
  return name;
}

function objectScript(doc: SceneDocument, object: SceneObject, variable: string, label: string, lines: string[]): void {
  const base = object.base;
  for (const row of object.imported?.rows ?? []) lines.push(`warn ${str(`${label}: ${row.label} is ${row.inBase ? "folded into its mesh" : "left out"}`)}`);
  if (base.kind === "primitive") lines.push(`${variable} = make ${str(PRIMITIVES[base.type] ?? "Box")} ${properties(base.params, PRIMITIVE_PARAMS)}`);
  else if (base.kind === "shape" && base.type === "text") {
    // Max's Text, in Arial (Helvetiker, the studio's typeface, isn't a Windows font): the words and sizes carry over,
    // the letters' shapes differ a little.
    const p = base.params;
    lines.push(`${variable} = text text:${str(String(p.text ?? ""))} size:${num(Number(p.size ?? 100))} kerning:${num(Number(p.kerning ?? 0))} leading:${num(Number(p.leading ?? 0))} italic:${p.italic ? "true" : "false"} font:${str(p.bold ? "Arial Bold" : "Arial")} steps:${num(Number(p.steps ?? 6))}`);
    if (p.alignment && p.alignment !== "left") lines.push(`warn ${str(`${label}: Text's alignment (${String(p.alignment)}) is set by hand in Max`)}`);
  } else if (isCable(base) && base.kind === "shape") {
    // Max has no cable: its line as it lies, as thick as it is.
    const line = cableShape(base.params).splines[0]?.knots ?? [];
    lines.push(`${variable} = splineShape()`);
    if (line.length > 1) lines.push(`addNewSpline ${variable}`, ...line.map((k) => `addKnot ${variable} 1 #corner #line ${point(k.point)}`));
    else lines.push(`warn ${str(`${label}: it hasn't settled, so it has no line`)}`);
    lines.push(`updateShape ${variable}`, `${variable}.render_renderable = true`, `${variable}.render_displayRenderMesh = true`, `${variable}.render_mapcoords = true`, `${variable}.render_thickness = ${num(Number(base.params.thickness ?? 0))}`, `${variable}.render_sides = ${num(Number(base.params.sides ?? 8))}`);
  } else if (base.kind === "shape") lines.push(`${variable} = make ${str(SHAPES[base.type] ?? "Rectangle")} ${properties(base.params, { steps: "steps", optimize: "optimize" })}`);
  else if (base.kind === "spline") {
    lines.push(`${variable} = splineShape()`);
    if (base.shape.steps !== undefined) lines.push(`${variable}.steps = ${num(Number(base.shape.steps))}`);
    base.shape.splines.forEach((s, k) => {
      lines.push(`addNewSpline ${variable}`);
      for (const knot of s.knots) {
        const curve = knot.line ? "#line" : "#curve";
        const kind = knot.kind === "bezier" ? "#bezier" : knot.kind === "bezierCorner" ? "#bezierCorner" : knot.kind === "smooth" ? "#smooth" : "#corner";
        lines.push(`addKnot ${variable} ${k + 1} ${kind} ${curve} ${point(knot.point)}${knot.in && knot.out ? ` ${point(knot.in)} ${point(knot.out)}` : ""}`);
      }
      if (s.closed) lines.push(`close ${variable} ${k + 1}`);
    });
    lines.push(`updateShape ${variable}`);
  } else if (base.kind === "poly") lines.push(...polyScript(variable, base.mesh));
  else if (base.kind === "import") {
    const read = importedBaseOf(base.source, base.index);
    if (read) lines.push(...polyScript(variable, fromBytes(read.base)));
    else {
      lines.push(`${variable} = Dummy()`, `warn ${str(`${label}: its file isn't open, so a Dummy stands in`)}`);
      return;
    }
  } else if (base.kind === "light") {
    const p = base.params;
    const on = p.enabled === false ? "false" : "true";
    if (typeof p.ies === "string" && p.ies) lines.push(`warn ${str(`${label}: its web file isn't carried over`)}`);
    if (typeof p.image === "string" && p.image) lines.push(`warn ${str(`${label}: its image isn't carried over`)}`);
    if (base.type === "omniLight") lines.push(`${variable} = Omnilight rgb:${color(p.color)} multiplier:${num(Number(p.intensity ?? 1))} enabled:${on}`);
    else if (base.type === "spotLight") lines.push(`${variable} = FreeSpot rgb:${color(p.color)} multiplier:${num(Number(p.intensity ?? 1))} hotspot:${num(Number(p.hotspot ?? 43))} falloff:${num(Number(p.falloff ?? 45))} enabled:${on}`);
    else if (base.type === "sunLight") lines.push(`${variable} = FreeDirect rgb:${color(p.color)} multiplier:${num(Number(p.intensity ?? 3))} enabled:${on}`, `warn ${str(`${label}: a Sun goes as a Free Direct light; its sky and its colour by height aren't carried over`)}`);
    else if (base.type === "directLight") {
      // Lengths go in the file's own unit, as every size here does.
      const cone = ` hotspot:${num(Number(p.hotspot ?? 43))} falloff:${num(Number(p.falloff ?? 45))} coneShape:${p.coneShape === "rectangle" ? 2 : 1} aspect:${num(Number(p.aspect ?? 1))} overshoot:${p.overshoot === false ? "false" : "true"}`;
      lines.push(`${variable} = FreeDirect rgb:${color(p.color)} multiplier:${num(Number(p.intensity ?? 1))} enabled:${on}${cone}`);
    }
    else {
      // The area lights are V-Ray's where V-Ray is installed, a plain light otherwise.
      const type = base.type === "planeLight" ? 0 : base.type === "domeLight" ? 1 : base.type === "sphereLight" ? 2 : 4;
      lines.push(`${variable} = areaLight ${type} ${color(p.color)} ${num(Number(p.intensity ?? 1))} ${num(Number(p.width ?? p.radius ?? 10))} ${num(Number(p.length ?? p.radius ?? 10))} ${on}`);
    }
    return;
  } else if (base.kind === "camera") {
    const p = base.params;
    lines.push(`${variable} = make "Physical" #(#(#focal_length_mm, ${num(Number(p.focalLength ?? 40))}), #(#film_width_mm, ${num(Number(p.filmWidth ?? 36))}), #(#horizontal_shift, ${num(Number(p.shiftX ?? 0))}), #(#vertical_shift, ${num(Number(p.shiftY ?? 0))}))`);
    return;
  } else if (base.kind === "helper") {
    lines.push(
      base.type === "point"
        ? `${variable} = Point size:${num(Number(base.params.size ?? 10))}`
        : base.type === "grid"
          ? `${variable} = grid length:${num(Number(base.params.length ?? 100))} width:${num(Number(base.params.width ?? 100))} grid:${num(Number(base.params.spacing ?? 10))}`
          : `${variable} = Dummy()`,
    );
    return;
  } else if (base.kind === "reference") return;
  else if (base.kind === "scene" || base.kind === "generator" || base.kind === "output") {
    // Made by a host app or another scene's file, which Max can't run: a Dummy where it stands, so its name, place,
    // parent and children still come across, and said.
    const what = base.kind === "scene" ? `places ${base.file}` : base.kind === "generator" ? `is a host app's ${base.type}` : `is a host app's output ${base.key}`;
    lines.push(`${variable} = Dummy()`, `warn ${str(`${label}: ${what}, which Max can't build; a Dummy stands in for it`)}`);
    return;
  }
  for (const id of object.modifiers) {
    const m = doc.modifiers[id];
    if (!m) continue;
    // A Loft is Max's compound object, not a modifier, and MAXScript can't make one ("Not creatable"): left as its path,
    // said (Loft taken for a modifier class stopped the script there).
    if ((m.type as string) === "loft") {
      lines.push(`warn ${str(`${label}: its Loft is a compound object Max makes by hand (Create > Compound Objects > Loft, Get Shape), so only its path is carried over`)}`);
      continue;
    }
    if (m.type === "boolean") {
      lines.push(`warn ${str(`${label}: its Boolean's operands are other nodes, so it isn't carried over`)}`);
      continue;
    }
    if (m.type === "editpoly" || m.type === "editspline") lines.push(`warn ${str(`${label}: its ${m.type === "editpoly" ? "Edit Poly" : "Edit Spline"}'s recorded steps aren't carried over`)}`);
    if (m.type === "unwrap") {
      // Max's Unwrap UVW takes its layout only from the Modify panel, which a script can't count on.
      lines.push(`warn ${str(`${label}: its Unwrap UVW's layout isn't carried over`)}`, `addMod ${variable} "Unwrap_UVW" #() ${m.enabled}`);
      continue;
    }
    const label2 = modifierParameters[m.type as keyof typeof modifierParameters]?.label;
    const size = [2, 3, 4].includes(Number(m.params.size)) ? Number(m.params.size) : 2;
    const cls = MODIFIER_CLASS[m.type] ?? (m.type === "ffd" ? `FFD_${size}x${size}x${size}` : label2?.replaceAll(" ", "_"));
    // The class name is run by Max: only one of the engine's own, never what a document says.
    if (!cls || !NAME.test(cls)) {
      lines.push(`warn ${str(`${label}: a modifier of an unknown type isn't carried over`)}`);
      continue;
    }
    lines.push(`addMod ${variable} ${str(cls)} ${properties(m.params)} ${m.enabled}`);
  }
}

/**
 * Each Camera Map's camera, once the nodes are made (Max's map takes the node itself, found by id or name as the views find it),
 * and what its map needs from a person: the depth its ZBuffer Mask reads, and a frame shaped as the picture.
 */
function cameraMapsScript(doc: SceneDocument, maps: Map<string, string>, nodes: Map<string, string>, lines: string[]): void {
  for (const [id, variable] of maps) {
    const map = doc.maps?.[id];
    if (map?.type !== "cameraMap") continue;
    const ref = String(map.params.camera ?? "");
    const node = doc.nodes[ref] ?? Object.values(doc.nodes).find((n) => n.name === ref);
    const camera = node?.object && doc.objects[node.object]?.base.kind === "camera" ? nodes.get(node.id) : undefined;
    if (camera) lines.push(`try (${variable}.camera = ${camera}) catch (warn ${str(`${map.name}: Max didn't take its camera ${node!.name}: pick it by hand`)})`);
    else lines.push(`warn ${str(`${map.name}: ${ref ? `there is no camera ${ref} in the scene` : "it has no camera"}, so it projects nothing until one is picked`)}`);
    lines.push(`warn ${str(`${map.name}: Max's Camera Map has no Outside colour, and takes its frame from the render's size: set its Aspect Ratio to Attached Bitmap for the picture's own shape`)}`);
    const beyond = map.maps.outside ? doc.maps?.[wiredId(map.maps.outside).id] : undefined;
    if (beyond) lines.push(`warn ${str(`${map.name}: the map in its Outside, ${beyond.name}, is left out with what is wired into it`)}`);
    if (Number(map.params.useZBuffer)) lines.push(`warn ${str(`${map.name}: its ZBuffer Mask is on but Max reads the depth from a file: render ${camera ? node!.name : "its camera"}'s view to an .rpf or .rla with Z on, and pick it as the map's ZBuffer Mask`)}`);
  }
}

/** The scene as a MAXScript. */
export function maxScriptOf(doc: SceneDocument): string {
  const unit = MAX_UNIT[unitsOf(doc)];
  // Max reads these numbers in its System Unit: an empty scene takes the scene's; a scene with objects is told when it differs.
  const lines: string[] = [
    `if objects.count == 0 then (units.SystemType = ${unit}; units.SystemScale = 1)`,
    `else if units.SystemType != ${unit} or units.SystemScale != 1 then warn "this scene's unit is ${unit.slice(1)} and Max's System Unit isn't: sizes come out wrong (Customize > Units Setup > System Unit Setup)"`,
  ];
  const header = [
    `-- Written by 3js Studio: run it in 3ds Max (Scripting > Run Script, or drop it on a viewport).`,
    `-- It adds to the open scene, as one undo step, and lists anything it couldn't carry over in the Listener.`,
    `(`,
    `fn warn text = format "3js Studio: %\\n" text`,
    `fn setProps o props = for p in props do try (setProperty o p[1] p[2]) catch (warn ("no " + p[1] as string + " on " + (classof o) as string))`,
    `fn make cls props = (`,
    `  local c = try (execute cls) catch undefined`,
    `  if c == undefined then (warn ("no class " + cls); return Dummy())`,
    `  local o = c()`,
    `  setProps o props`,
    `  o`,
    `)`,
    `fn addMod o cls props enabled = (`,
    `  local c = try (execute cls) catch undefined`,
    `  if c == undefined or superclassof c != modifierClass and classof c != modifierClass then (`,
    `    if c == undefined then (warn ("no modifier " + cls); return undefined)`,
    `  )`,
    `  local m = c()`,
    `  addModifier o m`,
    `  setProps m props`,
    `  m.enabled = enabled`,
    `  m`,
    `)`,
    // V-Ray's light where it's there; Max's Free Light would need its own photometric units.
    `fn areaLight type col mult w l lit = (`,
    `  local c = try (execute "VRayLight") catch undefined`,
    `  if c == undefined then return (Omnilight rgb:col multiplier:mult enabled:lit)`,
    `  c type:type color:col multiplier:mult size0:(w/2.0) size1:(l/2.0) on:lit`,
    `)`,
    `local layerByName = #()`,
    `undo "3js Studio Scene" on (`,
  ];
  const materials = new Map<string, string>();
  const maps = new Map<string, string>();
  for (const m of Object.values(doc.materials ?? {})) if (Object.values(doc.nodes).some((n) => n.material === m.id) || Object.values(doc.materials ?? {}).some((o) => Object.values(o.maps).some((w) => wiredId(w).id === m.id))) materialScript(doc, m, materials, maps, lines);
  const made = new Map<string, string>();
  const objectFirst = new Map<string, string>();
  // A note's marks are the studio's notes, not the scene: they stay out.
  const nodes = Object.values(doc.nodes).filter((n) => !n.note);
  nodes.forEach((node, k) => {
    const variable = `n${k}`;
    made.set(node.id, variable);
    const object = node.object ? doc.objects[node.object] : undefined;
    const base = object && baseObjectOf(doc, object.id);
    const shared = node.object ? objectFirst.get(node.object) : undefined;
    if (shared) lines.push(`${variable} = instance ${shared}`);
    else if (node.group) lines.push(`${variable} = Dummy()`);
    else if (!object) lines.push(`${variable} = Dummy()`);
    else if (object.base.kind === "reference") {
      // Its own modifiers go above a copy of what it refers to, which Max's reference would hold live.
      lines.push(`warn ${str(`${node.name}: its Reference comes across as a copy`)}`);
      if (base) objectScript(doc, { ...base, modifiers: [...base.modifiers, ...object.modifiers] }, variable, node.name, lines);
    } else objectScript(doc, object, variable, node.name, lines);
    if (node.object && !shared) objectFirst.set(node.object, variable);
    lines.push(`${variable}.name = ${str(node.name)}`, `${variable}.wirecolor = ${color(node.wireColor)}`, `${variable}.transform = ${matrix3(doc, node)}`);
    if (node.objectOffset) {
      const o = node.objectOffset;
      lines.push(`${variable}.objectOffsetPos = ${point(o.position)}`, `${variable}.objectOffsetRot = inverse (quat ${o.rotation.map(num).join(" ")})`, `${variable}.objectOffsetScale = ${point(o.scale)}`);
    }
    if (node.material && materials.has(node.material)) lines.push(`${variable}.material = ${materials.get(node.material)}`);
    if (node.hidden) lines.push(`${variable}.isHidden = true`);
    if (node.frozen) lines.push(`${variable}.isFrozen = true`);
    const layer = doc.layers[node.layer];
    if (layer && layer.id !== "0") lines.push(`(local l = LayerManager.getLayerFromName ${str(layer.name)}; if l == undefined then l = LayerManager.newLayerFromName ${str(layer.name)}; if l != undefined then l.addNode ${variable})`);
  });
  for (const node of nodes) if (node.parent && made.has(node.parent)) lines.push(`${made.get(node.id)}.parent = ${made.get(node.parent)}`);
  cameraMapsScript(doc, maps, made, lines);
  // What aims at something: Max's own target where the class has one; the turn is already right where it hasn't.
  for (const node of nodes) if (node.lookAt && made.has(node.lookAt)) lines.push(`try (${made.get(node.id)}.target = ${made.get(node.lookAt)}) catch ()`);

  // Keys: a node's place at each frame any of its tracks has one; a base's parameter as itself.
  const a = doc.animation;
  if (a) {
    lines.push(`animationRange = interval ${num(a.start)} ${num(a.end)}`, `frameRate = ${num(a.fps)}`);
    const tracks = Object.values(a.tracks);
    // Parents first: a child's keys are worked out against its parent's, which must already be keyed.
    const depth = (n: SceneNode) => {
      let d = 0;
      for (let p = n.parent ? doc.nodes[n.parent] : undefined; p && d < 256; p = p.parent ? doc.nodes[p.parent] : undefined) d++;
      return d;
    };
    for (const node of [...nodes].sort((x, y) => depth(x) - depth(y))) {
      const own = tracks.filter((t) => t.path.startsWith(`node:${node.id}/transform/`));
      const variable = made.get(node.id)!;
      if (own.length) {
        const frames = [...new Set(own.flatMap((t) => t.keys.map((k) => k.t)))].sort((x, y) => x - y);
        for (const frame of frames) {
          const at: Parameters<typeof localOf>[1] = {};
          for (const t of own) at![t.path.split("/").pop() as "position"] = playedAt(doc, t, frame) as number[];
          lines.push(`with animate on at time ${num(frame)} ${variable}.transform = ${matrix3(doc, node, at, frame)}`);
        }
      }
      if (node.object) {
        const object = doc.objects[node.object];
        const others = tracks.filter((t) => t.path.startsWith("modifier:") ? object?.modifiers.some((m) => t.path.startsWith(`modifier:${m}/`)) : !!node.material && t.path.startsWith(`material:${node.material}/`));
        if (others.length) lines.push(`warn ${str(`${node.name}: keys on its modifiers or material aren't carried over`)}`);
        for (const t of tracks.filter((x) => x.path.startsWith(`object:${node.object}/base/params/`))) {
          const name = t.path.split("/").pop()!;
          const property = PRIMITIVE_PARAMS[name] ?? name;
          if (!NAME.test(property)) continue;
          for (const key of t.keys) if (typeof key.v === "number") lines.push(`with animate on at time ${num(key.t)} try (setProperty ${variable} #${property} ${num(key.v)}) catch ()`);
        }
      }
    }
  }
  const r = { ...RENDER_SETUP_DEFAULTS, ...doc.renderSettings };
  lines.push(`renderWidth = ${num(Number(r.width))}`, `renderHeight = ${num(Number(r.height))}`);
  return [...header, ...lines, `)`, `redrawViews()`, `format "3js Studio: % objects\\n" ${nodes.length}`, `)`].join("\n") + "\n";
}

/** Saves the scene as a MAXScript. */
export function exportMaxScript(): void {
  try {
    const text = maxScriptOf(model.doc);
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
    a.download = `${(fileName.value || "Untitled").replace(/\.(max|3js|glb)$/i, "")}.ms`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  } catch (error) {
    problem.value = `Not exported: ${error instanceof Error ? error.message : String(error)}`;
  }
}

/** Registers the action; studio.ts calls it once it has loaded (the two import each other). */
export function registerBackToMax(): void {
  actions.register("file.exportMaxScript", exportMaxScript);
}

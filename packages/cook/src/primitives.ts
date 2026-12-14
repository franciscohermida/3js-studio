// Max's Standard Primitives from their Max parameters (@3js-studio/scene's standardPrimitives), in
// Max's object space (Z up), where modifiers run as they do in Max; the node draws them turned into
// three.js's Y up.
//
// Box, Sphere, Cylinder and Plane come from open-formats (`maxPrimitive`, built as Max builds them,
// checked against Max vertex by vertex) where it covers the settings; the rest are three.js
// geometry standing in, built Y up as below and turned to Z up.
//
// The three.js stand-ins are welded by position only and carries no UVs: three's primitives split vertices at
// UV seams, and a modifier stack (TurboSmooth on a box) would pull those seams apart. UVs come
// back with UVW Map, or with open-formats' generators, which map as Max does.
import type { Primitive } from "@open-formats/three-modifiers";
import * as THREE from "three";
import { mergeVertices } from "three/addons/utils/BufferGeometryUtils.js";
import { TeapotGeometry } from "three/addons/geometries/TeapotGeometry.js";

type Params = Record<string, unknown>;
const num = (p: Params, name: string, fallback = 0) =>
  typeof p[name] === "number" ? (p[name] as number) : fallback;
const int = (p: Params, name: string, fallback = 1) =>
  Math.max(1, Math.round(num(p, name, fallback)));
const bool = (p: Params, name: string, fallback = true) =>
  typeof p[name] === "boolean" ? (p[name] as boolean) : fallback;
/** Three's geometries refuse zero sizes; a primitive being dragged out starts at zero. */
const atLeast = (v: number) => Math.max(Math.abs(v), 1e-4);

/** Turns a geometry upside down when its height is negative (Max allows it): mirrored, so the faces still face out. */
function standOn(geometry: THREE.BufferGeometry, height: number): THREE.BufferGeometry {
  if (height < 0) {
    geometry.scale(1, -1, 1);
    const index = geometry.index;
    if (index)
      for (let i = 0; i < index.count; i += 3) {
        const a = index.getX(i + 1);
        index.setX(i + 1, index.getX(i + 2));
        index.setX(i + 2, a);
      }
  }
  return geometry;
}

function torus(
  r1: number,
  r2: number,
  segments: number,
  sides: number,
  rotation: number,
  twist: number,
): THREE.BufferGeometry {
  const positions: number[] = [];
  const index: number[] = [];
  for (let i = 0; i < segments; i++) {
    const u = (i / segments) * Math.PI * 2;
    for (let j = 0; j < sides; j++) {
      const v = (j / sides) * Math.PI * 2 + rotation + (twist * i) / segments;
      const ring = r1 + r2 * Math.cos(v);
      positions.push(ring * Math.cos(u), r2 * Math.sin(v), -ring * Math.sin(u));
    }
  }
  for (let i = 0; i < segments; i++)
    for (let j = 0; j < sides; j++) {
      const a = i * sides + j;
      const b = ((i + 1) % segments) * sides + j;
      const c = ((i + 1) % segments) * sides + ((j + 1) % sides);
      const d = i * sides + ((j + 1) % sides);
      index.push(a, b, d, b, c, d);
    }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  g.setIndex(index);
  return g;
}

function raw(type: string, p: Params): THREE.BufferGeometry {
  const h = num(p, "height");
  switch (type) {
    case "box":
      return standOn(
        new THREE.BoxGeometry(
          atLeast(num(p, "width")),
          atLeast(h),
          atLeast(num(p, "length")),
          int(p, "widthSegs"),
          int(p, "heightSegs"),
          int(p, "lengthSegs"),
        ).translate(0, Math.abs(h) / 2, 0),
        h,
      );
    case "cone":
      return standOn(
        new THREE.CylinderGeometry(
          Math.abs(num(p, "radius2")),
          atLeast(num(p, "radius1")),
          atLeast(h),
          int(p, "sides", 24),
          int(p, "heightSegs", 5),
        ).translate(0, Math.abs(h) / 2, 0),
        h,
      );
    case "cylinder":
      return standOn(
        new THREE.CylinderGeometry(
          atLeast(num(p, "radius")),
          atLeast(num(p, "radius")),
          atLeast(h),
          int(p, "sides", 18),
          int(p, "heightSegs", 5),
        ).translate(0, Math.abs(h) / 2, 0),
        h,
      );
    case "tube": {
      const [inner, outer] = [num(p, "radius1"), num(p, "radius2")]
        .map(Math.abs)
        .sort((a, b) => a - b) as [number, number];
      const H = atLeast(h);
      const rows = int(p, "heightSegs", 5);
      const profile: THREE.Vector2[] = [
        new THREE.Vector2(inner, 0),
        new THREE.Vector2(atLeast(outer), 0),
      ];
      for (let k = 1; k <= rows; k++)
        profile.push(new THREE.Vector2(atLeast(outer), (H * k) / rows));
      profile.push(new THREE.Vector2(inner, H));
      for (let k = rows - 1; k >= 0; k--) profile.push(new THREE.Vector2(inner, (H * k) / rows));
      return standOn(new THREE.LatheGeometry(profile, int(p, "sides", 18)), h);
    }
    case "sphere": {
      const r = atLeast(num(p, "radius"));
      const segments = Math.max(4, int(p, "segments", 32));
      const g = new THREE.SphereGeometry(
        r,
        segments,
        Math.max(2, Math.round(segments / 2)),
        0,
        Math.PI * 2,
        0,
        Math.PI * (1 - Math.min(Math.max(num(p, "hemisphere"), 0), 0.99)),
      );
      return bool(p, "baseToPivot", false) ? g.translate(0, r, 0) : g;
    }
    case "geosphere": {
      const r = atLeast(num(p, "radius"));
      const g = new THREE.IcosahedronGeometry(r, Math.max(0, int(p, "segments", 4) - 1));
      return bool(p, "baseToPivot", false) ? g.translate(0, r, 0) : g;
    }
    case "torus":
      return torus(
        atLeast(num(p, "radius1")),
        atLeast(num(p, "radius2", 10)),
        Math.max(3, int(p, "segments", 24)),
        Math.max(3, int(p, "sides", 12)),
        THREE.MathUtils.degToRad(num(p, "rotation")),
        THREE.MathUtils.degToRad(num(p, "twist")),
      );
    case "pyramid": {
      const g = new THREE.ConeGeometry(1, atLeast(h), 4, int(p, "heightSegs")).rotateY(Math.PI / 4);
      return standOn(
        g
          .scale(atLeast(num(p, "width")) / Math.SQRT2, 1, atLeast(num(p, "depth")) / Math.SQRT2)
          .translate(0, Math.abs(h) / 2, 0),
        h,
      );
    }
    case "teapot": {
      const r = atLeast(num(p, "radius"));
      // As Max builds it (measured in 3ds Max 2027: radius 25 stands 39.375 tall, 50 across the
      // body, 1,024 faces at 4 segments): Blinn's proportions (three's `blinn`), Radius the body's
      // radius, Segments per patch edge. three's `size` is half the height: 3.15 / 2 × r / 2.
      // three's teapot has one switch for body, handle and spout together, and the bottom goes with the body.
      const body = bool(p, "body") || bool(p, "handle") || bool(p, "spout");
      const g = new TeapotGeometry(
        r * 0.7875,
        int(p, "segments", 4),
        bool(p, "body"),
        bool(p, "lid"),
        body,
        true,
        true,
      );
      g.computeBoundingBox();
      return g.translate(0, -g.boundingBox!.min.y, 0);
    }
    case "plane":
      return new THREE.PlaneGeometry(
        atLeast(num(p, "width")),
        atLeast(num(p, "length")),
        int(p, "widthSegs", 4),
        int(p, "lengthSegs", 4),
      ).rotateX(-Math.PI / 2);
    default:
      throw new Error(`No primitive called "${type}"`);
  }
}

/**
 * The primitive in open-formats' terms, when it builds this one with these settings; null for a
 * three.js stand-in. Sizes stay above zero: an object being dragged out starts at zero.
 */
export function maxPrimitive(type: string, p: Params): Primitive | null {
  const size = (name: string) =>
    Math.abs(num(p, name)) < 1e-4 ? Math.sign(num(p, name)) * 1e-4 || 1e-4 : num(p, name);
  const mapCoords = bool(p, "mapCoords", true);
  if (type === "box")
    return {
      type,
      length: size("length"),
      width: size("width"),
      height: size("height"),
      lengthSegs: int(p, "lengthSegs"),
      widthSegs: int(p, "widthSegs"),
      heightSegs: int(p, "heightSegs"),
      mapCoords,
    };
  if (type === "plane")
    return {
      type,
      length: size("length"),
      width: size("width"),
      lengthSegs: int(p, "lengthSegs", 4),
      widthSegs: int(p, "widthSegs", 4),
    };
  const smooth = bool(p, "smooth", true);
  if (type === "cone") return { type, radius1: size("radius1"), radius2: num(p, "radius2"), height: size("height"), heightSegs: int(p, "heightSegs", 5), capSegs: int(p, "capSegs"), sides: Math.max(3, int(p, "sides", 24)), smooth, mapCoords };
  if (type === "tube") return { type, radius1: size("radius1"), radius2: size("radius2"), height: size("height"), heightSegs: int(p, "heightSegs", 5), capSegs: int(p, "capSegs"), sides: Math.max(3, int(p, "sides", 18)), smooth, mapCoords };
  if (type === "torus") return { type, radius1: size("radius1"), radius2: size("radius2"), rotation: num(p, "rotation"), twist: num(p, "twist"), segs: Math.max(3, int(p, "segments", 24)), sides: Math.max(3, int(p, "sides", 12)), mapCoords };
  if (type === "pyramid") return { type, width: size("width"), depth: size("depth"), height: size("height"), widthSegs: int(p, "widthSegs"), depthSegs: int(p, "depthSegs"), heightSegs: int(p, "heightSegs"), mapCoords };
  if (type === "geosphere" && !bool(p, "baseToPivot", false)) return { type, radius: size("radius"), segs: int(p, "segments", 4), smooth, mapCoords };
  // A Sphere's hemisphere, Chop or Squash, and base to pivot are the engine's since three-modifiers 0.6.12 (closed by a
  // capped cut, matching Max vertex for vertex; ours built here left the cut open, 2026-12-08).
  if (type === "sphere" && p.smooth !== false)
    return { type, radius: size("radius"), segs: Math.max(4, int(p, "segments", 32)), hemisphere: Math.min(Math.max(num(p, "hemisphere"), 0), 1), chop: p.chop === "squash" ? 1 : 0, baseToPivot: bool(p, "baseToPivot", false), mapCoords } as never;
  // Not built there yet: Smooth off.
  if (p.smooth === false) return null;
  if (type === "cylinder")
    return {
      type,
      radius: size("radius"),
      height: size("height"),
      heightSegs: int(p, "heightSegs", 5),
      capSegs: int(p, "capSegs"),
      sides: Math.max(3, int(p, "sides", 18)),
      mapCoords,
    };
  return null;
}

/** A three.js stand-in in Max's object space (Z up): indexed, welded, without normals (see above); three's UVs when it generates mapping coordinates. */
export function primitiveGeometry(type: string, params: Params): THREE.BufferGeometry {
  const g = raw(type, params).rotateX(Math.PI / 2);
  const keep = bool(params, "mapCoords", true) ? ["position", "uv"] : ["position"];
  for (const name of Object.keys(g.attributes)) if (!keep.includes(name)) g.deleteAttribute(name);
  const welded = mergeVertices(g, 1e-5);
  g.dispose();
  return welded;
}

/** Faces meeting at less than this many degrees shade smoothly; Smooth off gives facets. */
export const smoothingOf = (params: Params): number => (params.smooth === false ? 0 : 30);

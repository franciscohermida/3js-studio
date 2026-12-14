// The home grid as each view sees it: square to an axis view, on the ground otherwise. Minor lines,
// a major line every tenth, and the two axes through the origin. On the ground of a perspective view
// it fades out toward its edge, as Max's does, so it has no hard far edge.
import { BufferGeometry, Float32BufferAttribute, Group, LineBasicMaterial, LineSegments } from "three";

import type { ViewKind } from "./view.ts";

export interface GridColors {
  minor: number;
  major: number;
  axis: number;
}

const PER_SIDE = 100;
/** Pieces each line is cut into in a perspective view, so its fade follows the distance. */
const FADE_PIECES = 24;

/** How far the grid reaches from the origin, in scene units. */
export const gridReach = (spacing: number): number => spacing * PER_SIDE;

/** A grid of `spacing` with 2 × PER_SIDE cells a side, through the origin, in the plane `kind` looks at. */
export function makeGrid(kind: ViewKind, spacing: number, colors: GridColors, layer: number): Group {
  const minor: number[] = [];
  const major: number[] = [];
  const axis: number[] = [];
  const extent = spacing * PER_SIDE;
  for (let i = -PER_SIDE; i <= PER_SIDE; i++) {
    const at = i * spacing;
    const into = i === 0 ? axis : i % 10 === 0 ? major : minor;
    into.push(at, -extent, at, extent, -extent, at, extent, at);
  }
  // Built in the plane's own (u, v); placed into x, y, z by which plane the view looks at.
  const place = (uv: number[]): number[] => {
    const out: number[] = [];
    for (let i = 0; i < uv.length; i += 2) {
      const u = uv[i]!;
      const v = uv[i + 1]!;
      if (kind === "front" || kind === "back") out.push(u, v, 0);
      else if (kind === "left" || kind === "right") out.push(0, v, u);
      else out.push(u, 0, v);
    }
    return out;
  };
  // An orthographic view draws the grid behind everything, as Max does; perspective depth-tests it.
  const flat = kind !== "perspective";
  /** Each segment cut into pieces, with an alpha per end: opaque near the origin, gone at the edge. */
  const faded = (uv: number[]): { uv: number[]; alpha: number[] } => {
    const out: number[] = [];
    const alpha: number[] = [];
    const fade = (u: number, v: number) => {
      const t = Math.min(Math.hypot(u, v) / extent, 1);
      const s = Math.min(Math.max((t - 0.35) / 0.6, 0), 1);
      return 1 - s * s * (3 - 2 * s);
    };
    for (let i = 0; i < uv.length; i += 4) {
      const [u0, v0, u1, v1] = [uv[i]!, uv[i + 1]!, uv[i + 2]!, uv[i + 3]!];
      for (let k = 0; k < FADE_PIECES; k++) {
        const a = k / FADE_PIECES;
        const b = (k + 1) / FADE_PIECES;
        const [ua, va, ub, vb] = [u0 + (u1 - u0) * a, v0 + (v1 - v0) * a, u0 + (u1 - u0) * b, v0 + (v1 - v0) * b];
        out.push(ua, va, ub, vb);
        alpha.push(fade(ua, va), fade(ub, vb));
      }
    }
    return { uv: out, alpha };
  };
  const group = new Group();
  group.name = "grid";
  const add = (uv: number[], color: number, order: number) => {
    const geometry = new BufferGeometry();
    let material: LineBasicMaterial;
    if (flat) {
      geometry.setAttribute("position", new Float32BufferAttribute(place(uv), 3));
      material = new LineBasicMaterial({ color });
      material.depthTest = false;
      material.depthWrite = false;
    } else {
      const pieces = faded(uv);
      geometry.setAttribute("position", new Float32BufferAttribute(place(pieces.uv), 3));
      // White with alpha per vertex, tinted by the material's colour.
      geometry.setAttribute("color", new Float32BufferAttribute(pieces.alpha.flatMap((a) => [1, 1, 1, a]), 4));
      material = new LineBasicMaterial({ color, vertexColors: true, transparent: true, depthWrite: false });
    }
    const lines = new LineSegments(geometry, material);
    lines.renderOrder = flat ? -100 + order : 0;
    lines.layers.set(layer);
    lines.frustumCulled = false;
    group.add(lines);
  };
  add(minor, colors.minor, 0);
  add(major, colors.major, 1);
  add(axis, colors.axis, 2);
  group.layers.set(layer);
  return group;
}

/** A round grid spacing for a scene of this size: 1, 10, 100… so about ten to forty cells span it. */
export function spacingFor(size: number): number {
  return 10 ** Math.round(Math.log10(Math.max(size, 1e-3) / 20));
}

export function disposeGroup(group: Group): void {
  group.traverse((o) => {
    if (o instanceof LineSegments) {
      o.geometry.dispose();
      (o.material as LineBasicMaterial).dispose();
    }
  });
}

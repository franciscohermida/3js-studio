// Max's Text shape: words as closed splines, which Extrude, Bevel and the rest take as any shape. open-formats' engine
// draws Max's other shapes and has no fonts, so text is laid out here, from a three.js typeface (fonts/, MgOpen's
// Helvetiker, under its licence there), and handed on as the engine's spline shape. The studio and the cooker both call
// it, so a game draws the same words. A leaf: it imports no studio.ts (docs/embedding.md).
import type { SplineKnot, SplineShape } from "@open-formats/three-modifiers";

import bold from "./fonts/helvetiker-bold.json" with { type: "json" };
import regular from "./fonts/helvetiker-regular.json" with { type: "json" };

interface Typeface {
  resolution: number;
  boundingBox: { yMin: number; yMax: number };
  underlineThickness: number;
  glyphs: Record<string, { ha: number; o: string }>;
}

type P = [number, number];
/** One contour as the font draws it: a start, then segments, each a line or a cubic curve to its end. */
interface Contour {
  start: P;
  segments: { c1: P | null; c2: P | null; end: P }[];
}

/** Max's Text settings, as the scene keeps them (shapes.ts in packages/scene). */
export interface TextSettings {
  text?: string;
  size?: number;
  bold?: boolean;
  italic?: boolean;
  /** "left", "center" or "right", each line by itself. */
  alignment?: string;
  /** Added between letters. */
  kerning?: number;
  /** Added between lines. */
  leading?: number;
  steps?: number;
  optimize?: boolean;
}

/** A glyph's contours, scaled and moved to where it stands. */
function glyphContours(o: string, scale: number, dx: number, dy: number): Contour[] {
  const t = o.split(" ").filter(Boolean);
  const out: Contour[] = [];
  const at = (k: number): P => [Number(t[k]) * scale + dx, Number(t[k + 1]) * scale + dy];
  for (let i = 0; i < t.length; ) {
    const op = t[i++];
    if (op === "m") {
      out.push({ start: at(i), segments: [] });
      i += 2;
    } else if (op === "l") {
      out.at(-1)?.segments.push({ c1: null, c2: null, end: at(i) });
      i += 2;
    } else if (op === "q") {
      // The end first, then the control point (three's FontLoader order), raised to a cubic.
      const end = at(i);
      const q = at(i + 2);
      const from = out.at(-1)?.segments.at(-1)?.end ?? out.at(-1)?.start ?? end;
      const c1: P = [from[0] + (2 / 3) * (q[0] - from[0]), from[1] + (2 / 3) * (q[1] - from[1])];
      const c2: P = [end[0] + (2 / 3) * (q[0] - end[0]), end[1] + (2 / 3) * (q[1] - end[1])];
      out.at(-1)?.segments.push({ c1, c2, end });
      i += 4;
    } else if (op === "b") {
      out.at(-1)?.segments.push({ c1: at(i + 2), c2: at(i + 4), end: at(i) });
      i += 6;
    } else break;
  }
  return out.filter((c) => c.segments.length >= 2);
}

const near = (a: P, b: P) => Math.abs(a[0] - b[0]) < 1e-9 && Math.abs(a[1] - b[1]) < 1e-9;

/** A contour as a closed spline: a knot at each segment's start, its handles from the curves either side. */
function splineOf(c: Contour, shear: number): { closed: boolean; knots: SplineKnot[] } {
  const segments = [...c.segments];
  // A contour that ends where it began closes on its last segment.
  if (!near(segments.at(-1)!.end, c.start)) segments.push({ c1: null, c2: null, end: c.start });
  const starts = [c.start, ...segments.slice(0, -1).map((s) => s.end)];
  const v = ([x, y]: P): [number, number, number] => [x + y * shear, y, 0];
  const knots = starts.map((point, k): SplineKnot => {
    const before = segments[(k - 1 + segments.length) % segments.length]!;
    const after = segments[k]!;
    const line = !after.c1;
    return { kind: "bezierCorner", point: v(point), in: v(before.c2 ?? point), out: v(after.c1 ?? point), ...(line && { line: true }) };
  });
  return { closed: true, knots };
}

/**
 * The text as a spline shape, lying on its XY plane: each line laid out by itself (left, centred or right), lines
 * apart by the font's line height and the leading, letters by their advance and the kerning; the whole block centred
 * on the pivot, as Max's Text is. Letters the font lacks are drawn as "?".
 */
export function textShape(settings: TextSettings): SplineShape {
  const font = (settings.bold ? bold : regular) as Typeface;
  const size = settings.size ?? 100;
  const scale = size / font.resolution;
  const kerning = settings.kerning ?? 0;
  const lineHeight = (font.boundingBox.yMax - font.boundingBox.yMin + font.underlineThickness) * scale + (settings.leading ?? 0);
  const shear = settings.italic ? Math.tan((12 * Math.PI) / 180) : 0;
  // Lines however the text was typed or pasted (Windows ends them with a carriage return too).
  const lines = String(settings.text ?? "").replace(/\r\n?/g, "\n").split("\n");
  const widthOf = (line: string) => {
    const chars = Array.from(line);
    return chars.reduce((w, ch) => w + (font.glyphs[ch] ?? font.glyphs["?"])!.ha * scale, 0) + kerning * Math.max(0, chars.length - 1);
  };
  const widest = Math.max(0, ...lines.map(widthOf));
  const contours: Contour[] = [];
  lines.forEach((line, row) => {
    const w = widthOf(line);
    let x = settings.alignment === "center" ? (widest - w) / 2 : settings.alignment === "right" ? widest - w : 0;
    const y = -row * lineHeight;
    for (const ch of Array.from(line)) {
      const glyph = font.glyphs[ch] ?? font.glyphs["?"];
      if (!glyph) continue;
      contours.push(...glyphContours(glyph.o, scale, x, y));
      x += glyph.ha * scale + kerning;
    }
  });
  const splines = contours.map((c) => splineOf(c, shear));
  // Centred on the pivot, as Max lays a Text object out about its own.
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const s of splines)
    for (const k of s.knots) {
      minX = Math.min(minX, k.point[0]);
      maxX = Math.max(maxX, k.point[0]);
      minY = Math.min(minY, k.point[1]);
      maxY = Math.max(maxY, k.point[1]);
    }
  if (splines.length) {
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    const move = (p: [number, number, number]): [number, number, number] => [p[0] - cx, p[1] - cy, 0];
    for (const s of splines) for (const k of s.knots) Object.assign(k, { point: move(k.point as [number, number, number]), in: move(k.in as [number, number, number]), out: move(k.out as [number, number, number]) });
  }
  return { splines, steps: settings.steps ?? 6, optimize: settings.optimize ?? true };
}

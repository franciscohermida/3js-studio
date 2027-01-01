// Linking keeps an object where it is, as Max's Link does: its new local transform is its world transform seen from the
// new parent. Plain 4×4 matrices (column-major, as three.js keeps them), so the script package needs no three.js. A
// parent scaled unevenly and turned can't hold every child exactly as a position, rotation and scale; the nearest is kept,
// as in Max.
import { metresPerUnit, type Quat, type SceneDocument, type SceneOf, scenesTo, type Transform, type Vec3 } from "@3js-studio/scene";

type M = number[];

function compose({ position: p, rotation: [x, y, z, w], scale: s }: Transform): M {
  const [x2, y2, z2] = [x + x, y + y, z + z];
  const [xx, xy, xz, yy, yz, zz, wx, wy, wz] = [x * x2, x * y2, x * z2, y * y2, y * z2, z * z2, w * x2, w * y2, w * z2];
  return [
    (1 - (yy + zz)) * s[0], (xy + wz) * s[0], (xz - wy) * s[0], 0,
    (xy - wz) * s[1], (1 - (xx + zz)) * s[1], (yz + wx) * s[1], 0,
    (xz + wy) * s[2], (yz - wx) * s[2], (1 - (xx + yy)) * s[2], 0,
    p[0], p[1], p[2], 1,
  ];
}

function multiply(a: M, b: M): M {
  const out = new Array<number>(16).fill(0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) out[c * 4 + r]! += a[k * 4 + r]! * b[c * 4 + k]!;
  return out;
}

/** An affine matrix's inverse (the last row is 0 0 0 1). */
function invert(m: M): M {
  const [a, b, c, d, e, f, g, h, i] = [m[0]!, m[4]!, m[8]!, m[1]!, m[5]!, m[9]!, m[2]!, m[6]!, m[10]!];
  const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
  if (Math.abs(det) < 1e-12) throw new Error("The parent is scaled to nothing: nothing can be linked to it.");
  const k = 1 / det;
  const r = [
    (e * i - f * h) * k, (c * h - b * i) * k, (b * f - c * e) * k,
    (f * g - d * i) * k, (a * i - c * g) * k, (c * d - a * f) * k,
    (d * h - e * g) * k, (b * g - a * h) * k, (a * e - b * d) * k,
  ];
  const [tx, ty, tz] = [m[12]!, m[13]!, m[14]!];
  return [
    r[0]!, r[3]!, r[6]!, 0,
    r[1]!, r[4]!, r[7]!, 0,
    r[2]!, r[5]!, r[8]!, 0,
    -(r[0]! * tx + r[1]! * ty + r[2]! * tz), -(r[3]! * tx + r[4]! * ty + r[5]! * tz), -(r[6]! * tx + r[7]! * ty + r[8]! * tz), 1,
  ];
}

/** As three.js's Matrix4 does (MIT, packages/scene/THIRD-PARTY-NOTICES.md). */
function decompose(m: M): Transform {
  const len = (o: number) => Math.hypot(m[o]!, m[o + 1]!, m[o + 2]!);
  let sx = len(0);
  const sy = len(4), sz = len(8);
  const det = m[0]! * (m[5]! * m[10]! - m[9]! * m[6]!) - m[4]! * (m[1]! * m[10]! - m[9]! * m[2]!) + m[8]! * (m[1]! * m[6]! - m[5]! * m[2]!);
  if (det < 0) sx = -sx;
  const [r00, r10, r20, r01, r11, r21, r02, r12, r22] = [m[0]! / sx, m[1]! / sx, m[2]! / sx, m[4]! / sy, m[5]! / sy, m[6]! / sy, m[8]! / sz, m[9]! / sz, m[10]! / sz];
  const trace = r00 + r11 + r22;
  let q: Quat;
  if (trace > 0) {
    const s = 0.5 / Math.sqrt(trace + 1);
    q = [(r21 - r12) * s, (r02 - r20) * s, (r10 - r01) * s, 0.25 / s];
  } else if (r00 > r11 && r00 > r22) {
    const s = 2 * Math.sqrt(1 + r00 - r11 - r22);
    q = [0.25 * s, (r01 + r10) / s, (r02 + r20) / s, (r21 - r12) / s];
  } else if (r11 > r22) {
    const s = 2 * Math.sqrt(1 + r11 - r00 - r22);
    q = [(r01 + r10) / s, 0.25 * s, (r12 + r21) / s, (r02 - r20) / s];
  } else {
    const s = 2 * Math.sqrt(1 + r22 - r00 - r11);
    q = [(r02 + r20) / s, (r12 + r21) / s, 0.25 * s, (r10 - r01) / s];
  }
  const round = (n: number) => Math.round(n * 1e9) / 1e9;
  return { position: [m[12]!, m[13]!, m[14]!].map(round) as Vec3, rotation: q.map(round) as Quat, scale: [sx, sy, sz].map(round) as Vec3 };
}

/** A node's world matrix: its transform under its parents'. */
function worldOf(doc: SceneDocument, id: string | null): M {
  let m: M = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  for (let n = id ? doc.nodes[id] : undefined, guard = 0; n && guard < 1000; n = n.parent ? doc.nodes[n.parent] : undefined, guard++) m = multiply(compose(n.transform), m);
  return m;
}

/** The transform that keeps `id` where it is in the world once its parent is `parent` (null: the scene). */
export function keepWorld(doc: SceneDocument, id: string, parent: string | null): Transform {
  return decompose(multiply(invert(worldOf(doc, parent)), worldOf(doc, id)));
}

/** Max's object space in the document's axes, and back. */
const MAX: M = [1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1];
/**
 * Where something stands in the open scene, whatever carries it: a node, or an exposed object by its id through the scenes
 * placed ("<placement>|<object>"). `under` is the place under its own parent, in its own scene's unit, of one that stands
 * somewhere else. Null where it isn't there.
 */
export function standsIn(doc: SceneDocument, sceneOf: SceneOf | undefined, id: string): { at: Transform; under(world: Partial<Transform>): Transform } | null {
  const scenes = scenesTo(doc, sceneOf, id);
  const last = scenes?.at(-1);
  if (!scenes || !last) return null;
  let m: M = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  scenes.slice(0, -1).forEach(({ doc: outer, node }, k) => {
    m = multiply(m, worldOf(outer, node));
    const offset = outer.nodes[node]!.objectOffset;
    if (offset) m = multiply(multiply(multiply(m, MAX), compose(offset)), invert(MAX));
    const unit = metresPerUnit(scenes[k + 1]!.doc) / metresPerUnit(outer);
    m = multiply(m, compose({ position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [unit, unit, unit] }));
  });
  m = multiply(m, worldOf(last.doc, last.doc.nodes[last.node]!.parent));
  const at = decompose(multiply(m, compose(last.doc.nodes[last.node]!.transform)));
  return { at, under: (world) => decompose(multiply(invert(m), compose({ ...at, ...world }))) };
}

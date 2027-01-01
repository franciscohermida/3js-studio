// What `look`'s `surfaces` shading draws: every exact surface the engine knows (a plane, a cylinder, a cone, a sphere, a
// torus) in a flat colour of its own, and the faces on none in one grey. Made only for the picture that asks for it.
import { polygonsIn } from "@3js-studio/poly";
import type { SURFACE_KINDS } from "@3js-studio/scene";
import type { ModifierStack } from "@open-formats/three-modifiers";
import * as THREE from "three";

type Kind = (typeof SURFACE_KINDS)[number];

/** A stack, and the level of it that is drawn where that isn't its end result. */
export interface StackLevel {
  stack: ModifierStack;
  upTo?: number;
}

/** A colour in Oklab (Björn Ottosson, 2020), where a distance is about how different two colours look. */
type Lab = [number, number, number];

function linearRgb([L, a, b]: Lab): [number, number, number] {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3, m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3, s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const rgb = [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
  return rgb.map((c) => Math.min(1, Math.max(0, c))) as [number, number, number];
}

const GREY = linearRgb([0.62, 0, 0]);
/** Each surface chooses among these many hues at each of these lightnesses, all well off the grey. */
const HUES = 12;
const LIGHTNESS = [0.68, 0.84, 0.52];
const CHROMA = 0.14;

/**
 * Which surfaces meet: those of polygons sharing a vertex. A bevel's strips have none of their own, so an unmarked polygon
 * counts as the marked one nearest it, and the two sides of a bevel as neighbours.
 */
function neighbours(bytes: Uint8Array, marks: Uint32Array, count: number): Set<number>[] {
  const { vertices, starts, corners } = polygonsIn(bytes);
  const side = Uint32Array.from(marks);
  // Each vertex's polygons: `around[first[v]]` up to `around[first[v + 1]]`.
  const first = new Uint32Array(vertices + 1);
  for (let c = 0; c < starts[side.length]!; c++) first[corners[c]! + 1]!++;
  for (let v = 0; v < vertices; v++) first[v + 1]! += first[v]!;
  const around = new Uint32Array(first[vertices]!);
  const next = first.slice();
  for (let f = 0; f < side.length; f++) for (let c = starts[f]!; c < starts[f + 1]!; c++) around[next[corners[c]!]!++] = f;
  // Out from the marked ones, each polygon and vertex once.
  const queue = new Uint32Array(side.length);
  let end = 0;
  for (let f = 0; f < side.length; f++) if (side[f]) queue[end++] = f;
  const at = new Uint32Array(vertices);
  for (let k = 0; k < end; k++) {
    const f = queue[k]!;
    for (let c = starts[f]!; c < starts[f + 1]!; c++) {
      const v = corners[c]!;
      if (at[v]) continue;
      at[v] = side[f]!;
      for (let a = first[v]!; a < first[v + 1]!; a++)
        if (!side[around[a]!]) {
          side[around[a]!] = side[f]!;
          queue[end++] = around[a]!;
        }
    }
  }
  const meet = Array.from({ length: count + 1 }, () => new Set<number>());
  // At each vertex: the first surface, and the others where it has several.
  const others = new Map<number, number[]>();
  at.fill(0);
  for (let f = 0; f < side.length; f++) {
    const s = side[f]!;
    if (!s) continue;
    for (let c = starts[f]!; c < starts[f + 1]!; c++) {
      const v = corners[c]!;
      if (!at[v]) at[v] = s;
      if (at[v] === s) continue;
      const more = others.get(v) ?? [];
      if (more.includes(s)) continue;
      for (const t of [at[v]!, ...more]) (meet[t]!.add(s), meet[s]!.add(t));
      others.set(v, [...more, s]);
    }
  }
  return meet;
}

/** A colour for each surface (from 1), as unlike its neighbours' as the choice allows; `first`: how many were coloured before these. */
function colours(meet: Set<number>[], first: number): [number, number, number][] {
  const labs: Lab[] = [];
  for (let s = 1; s < meet.length; s++) {
    const near = [...meet[s]!].flatMap((t) => (labs[t] ? [labs[t]] : []));
    let best: Lab = [0, 0, 0], apart = -1;
    // The hues start somewhere else for each, so that two surfaces far apart are seldom quite the same.
    const start = (((first + s) * 0.618034) % 1) * 2 * Math.PI;
    for (const L of LIGHTNESS)
      for (let h = 0; h < HUES; h++) {
        const hue = start + (2 * Math.PI * h) / HUES;
        const lab: Lab = [L, CHROMA * Math.cos(hue), CHROMA * Math.sin(hue)];
        // Beyond this, unlike enough: the first such is taken, so a surface alone has the lightness of most.
        const d = near.reduce((least, n) => Math.min(least, Math.hypot(lab[0] - n[0], lab[1] - n[1], lab[2] - n[2])), 0.25);
        if (d > apart + 1e-9) [best, apart] = [lab, d];
      }
    labs[s] = best;
  }
  return labs.map(linearRgb);
}

/** One object's surfaces: its mesh as drawn with a colour on every face, how many there are of each kind, and which triangles are on one. */
interface Coloured {
  geometry: THREE.BufferGeometry;
  kinds: Kind[];
  marked: (triangle: number) => boolean;
}

function colourStack({ stack, upTo }: StackLevel, first: number): Coloured {
  const level = upTo === undefined ? {} : { upTo };
  const { list, polygons, triangles } = stack.surfaces(level);
  const source = stack.geometry(level);
  const geometry = source.index ? source.toNonIndexed() : source;
  if (geometry !== source) source.dispose();
  const colour = list.length ? colours(neighbours(stack.toBytes(upTo), polygons, list.length), first) : [];
  const out = new Float32Array(9 * triangles.length);
  triangles.forEach((s, t) => {
    const c = s ? colour[s]! : GREY;
    for (let k = 0; k < 3; k++) out.set(c, 9 * t + 3 * k);
  });
  geometry.setAttribute("color", new THREE.BufferAttribute(out, 3));
  geometry.clearGroups();
  return { geometry, kinds: list.map((s) => s.kind), marked: (t) => triangles[t]! > 0 };
}

/** The area of a mesh's triangles where it stands: all of them, and those `marked`. */
function areas(geometry: THREE.BufferGeometry, matrix: THREE.Matrix4, marked: (triangle: number) => boolean): { all: number; on: number } {
  const position = geometry.getAttribute("position"), index = geometry.index;
  const [a, b, c] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  let all = 0, on = 0;
  for (let t = 0; t < (index ?? position).count / 3; t++) {
    [a, b, c].forEach((p, k) => p.fromBufferAttribute(position, index ? index.getX(3 * t + k) : 3 * t + k).applyMatrix4(matrix));
    const area = b.sub(a).cross(c.sub(a)).length() / 2;
    all += area;
    if (marked(t)) on += area;
  }
  return { all, on };
}

/** The meshes of one picture dressed in their surfaces' colours, and the count of them for its caption. */
export class SurfaceDress {
  readonly #plain = new THREE.MeshBasicMaterial({ color: new THREE.Color(...GREY), side: THREE.DoubleSide });
  readonly #coloured = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide });
  /** Copies of one object share their stack's result. */
  readonly #made = new Map<ModifierStack, Coloured>();
  #surfaces = 0;
  #area = 0;
  #on = 0;
  readonly #kinds = new Map<Kind, number>();

  /** Dresses a mesh, whose stack this is if it draws one; gives back what undresses it. */
  dress(mesh: THREE.Mesh, drawn: StackLevel | undefined): () => void {
    const { geometry, material } = mesh;
    let made = drawn && this.#made.get(drawn.stack);
    if (drawn && !made) {
      this.#made.set(drawn.stack, (made = colourStack(drawn, this.#surfaces)));
      this.#surfaces += made.kinds.length;
    }
    mesh.updateWorldMatrix(true, false);
    const area = areas(made?.geometry ?? geometry, mesh.matrixWorld, made?.marked ?? (() => false));
    // Packed copies: as much again for each, by how large it is.
    let times = 1;
    const copies = mesh as THREE.InstancedMesh;
    if (copies.isInstancedMesh) {
      const place = new THREE.Matrix4();
      times = 0;
      for (let k = 0; k < copies.count; k++) times += Math.abs(place.fromArray(copies.instanceMatrix.array, 16 * k).determinant()) ** (2 / 3);
    }
    this.#area += area.all * times;
    this.#on += area.on * times;
    for (const kind of made?.kinds ?? []) this.#kinds.set(kind, (this.#kinds.get(kind) ?? 0) + 1);
    if (made) mesh.geometry = made.geometry;
    mesh.material = made ? this.#coloured : this.#plain;
    return () => Object.assign(mesh, { geometry, material });
  }

  /** How many surfaces of each kind the picture's objects have, and the share of their area on one. */
  caption(): Record<string, number> {
    return { ...Object.fromEntries(this.#kinds), areaMarked: this.#area ? Math.round((1000 * this.#on) / this.#area) / 1000 : 0 };
  }

  dispose(): void {
    for (const { geometry } of this.#made.values()) geometry.dispose();
    this.#plain.dispose();
    this.#coloured.dispose();
  }
}

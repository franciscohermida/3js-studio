// An output's parts as one mesh and back: a builder makes an output as many parts (a skip's body: rim, posts, ribs,
// studs), but its stack works on the output as one object, as Max's does on one mesh, so a Bend or an FFD over it
// deforms the whole, not each part about its own centre. The parts are merged with each one's number carried as a
// vertex attribute, which the engine carries through the stack (a vertex it makes takes it from the ones it is made
// from: within one part, the same number), then split back by it, each part keeping its own material.
import * as THREE from "three";

/** The attribute a part's number rides in through a stack. */
export const PART = "_part";

/** Several geometries as one, indexed, each vertex marked with its geometry's number; attributes one has and another lacks filled with zeros. */
export function mergeParts(parts: readonly THREE.BufferGeometry[]): THREE.BufferGeometry {
  const sizes = new Map<string, number>();
  for (const g of parts) for (const [name, a] of Object.entries(g.attributes)) if (!sizes.has(name)) sizes.set(name, (a as THREE.BufferAttribute).itemSize);
  let vertices = 0;
  let indices = 0;
  for (const g of parts) {
    const n = g.getAttribute("position").count;
    vertices += n;
    indices += g.index ? g.index.count : n;
  }
  const out = new THREE.BufferGeometry();
  const arrays = new Map([...sizes].map(([name, size]) => [name, new Float32Array(vertices * size)]));
  const part = new Float32Array(vertices);
  const index = new Uint32Array(indices);
  let v = 0;
  let i = 0;
  parts.forEach((g, k) => {
    const n = g.getAttribute("position").count;
    for (const [name, size] of sizes) {
      const a = g.getAttribute(name) as THREE.BufferAttribute | undefined;
      if (!a) continue;
      const into = arrays.get(name)!;
      for (let j = 0; j < n; j++) for (let c = 0; c < size; c++) into[(v + j) * size + c] = a.getComponent(j, c);
    }
    part.fill(k, v, v + n);
    if (g.index) for (let j = 0; j < g.index.count; j++) index[i++] = g.index.getX(j) + v;
    else for (let j = 0; j < n; j++) index[i++] = v + j;
    v += n;
  });
  for (const [name, size] of sizes) out.setAttribute(name, new THREE.BufferAttribute(arrays.get(name)!, size));
  out.setAttribute(PART, new THREE.BufferAttribute(part, 1));
  out.setIndex(new THREE.BufferAttribute(index, 1));
  return out;
}

/**
 * The polygon edges the engine noted on a whole geometry (what a wireframe draws), for a part of it whose vertices were
 * numbered anew: each edge with both its ends in the part. `remap`: the part's number of each of the whole's vertices.
 */
function edgesOfPart(whole: THREE.BufferGeometry, remap: ReadonlyMap<number, number>): Record<string, unknown> {
  const noted = whole.userData.modifiers as { edges?: Uint32Array } | undefined;
  if (!noted?.edges) return {};
  const edges: number[] = [];
  for (let k = 0; k + 1 < noted.edges.length; k += 2) {
    const a = remap.get(noted.edges[k]!), b = remap.get(noted.edges[k + 1]!);
    if (a !== undefined && b !== undefined) edges.push(a, b);
  }
  return { modifiers: { ...noted, edges: Uint32Array.from(edges) } };
}

/** A merged geometry back into its parts, by the number each triangle carries; a part the stack left nothing of is empty. */
export function splitParts(merged: THREE.BufferGeometry, count: number): THREE.BufferGeometry[] {
  const part = merged.getAttribute(PART) as THREE.BufferAttribute | undefined;
  const position = merged.getAttribute("position");
  const index = merged.getIndex();
  const corners = index ? index.count : position.count;
  const corner = (j: number) => (index ? index.getX(j) : j);
  const names = Object.keys(merged.attributes).filter((n) => n !== PART);
  // Each part's triangles, by the number at their first corner (the stack keeps one part's triangles in one number).
  const triangles: number[][] = Array.from({ length: count }, () => []);
  for (let t = 0; t + 2 < corners; t += 3) {
    const k = part ? Math.round(part.getX(corner(t))) : 0;
    triangles[Math.min(Math.max(k, 0), count - 1)]!.push(t);
  }
  return triangles.map((list) => {
    const remap = new Map<number, number>();
    const order: number[] = [];
    const out = new Uint32Array(list.length * 3);
    let o = 0;
    for (const t of list)
      for (let c = 0; c < 3; c++) {
        const old = corner(t + c);
        let now = remap.get(old);
        if (now === undefined) {
          now = order.length;
          remap.set(old, now);
          order.push(old);
        }
        out[o++] = now;
      }
    const g = new THREE.BufferGeometry();
    for (const name of names) {
      const a = merged.getAttribute(name) as THREE.BufferAttribute;
      const size = a.itemSize;
      const into = new Float32Array(order.length * size);
      order.forEach((old, j) => {
        for (let c = 0; c < size; c++) into[j * size + c] = a.getComponent(old, c);
      });
      g.setAttribute(name, new THREE.BufferAttribute(into, size, a.normalized));
    }
    g.setIndex(new THREE.BufferAttribute(out, 1));
    Object.assign(g.userData, edgesOfPart(merged, remap));
    return g;
  });
}

// A cable's mesh carried along its line as that moves: each vertex keeps its place along the cable and its place across it, so
// whatever section it was swept with, and whatever was done to that, goes along as it was made.
import * as THREE from "three";

/** A line with, at each of its points, how far along it is, the way it goes there and two ways across. */
interface Framed {
  line: ArrayLike<number>;
  run: Float64Array;
  /** Nine numbers a point. */
  frames: Float64Array;
}

export class CarriedTube {
  readonly geometry: THREE.BufferGeometry;
  /** Each vertex: how far along the cable, as a share of it, then where it stands off the line there. */
  readonly #along: Float32Array;
  readonly #off: Float32Array;
  readonly #normals: Float32Array | null;
  /** The way across at its start, kept from frame to frame so that it doesn't spin. */
  #side: THREE.Vector3;

  /** `rest`: from the geometry's own numbers to where `line` is. */
  constructor(made: THREE.BufferGeometry, line: ArrayLike<number>, rest: THREE.Matrix4) {
    this.geometry = made.clone();
    const position = this.geometry.getAttribute("position"), normal = this.geometry.getAttribute("normal");
    for (const a of [position, normal]) if (a instanceof THREE.BufferAttribute) a.setUsage(THREE.DynamicDrawUsage);
    this.#side = across(wayAt(line, 0));
    const at = framed(line, this.#side);
    const n = line.length / 3, long = at.run[n - 1] || 1;
    this.#along = new Float32Array(position.count);
    this.#off = new Float32Array(position.count * 3);
    this.#normals = normal ? new Float32Array(position.count * 3) : null;
    const turn = new THREE.Matrix3().getNormalMatrix(rest);
    const p = new THREE.Vector3(), f = new Float64Array(12);
    for (let i = 0; i < position.count; i++) {
      p.fromBufferAttribute(position, i).applyMatrix4(rest);
      let best = Infinity, run = 0, near = 0;
      for (let s = 0; s < n; s++) {
        const far = (p.x - line[s * 3]!) ** 2 + (p.y - line[s * 3 + 1]!) ** 2 + (p.z - line[s * 3 + 2]!) ** 2;
        if (far < best) [best, near] = [far, s];
      }
      best = Infinity;
      for (let s = Math.max(0, near - 1); s <= Math.min(near, n - 2); s++) {
        const a = s * 3, b = a + 3;
        const d = [line[b]! - line[a]!, line[b + 1]! - line[a + 1]!, line[b + 2]! - line[a + 2]!] as const;
        const t = Math.min(1, Math.max(0, ((p.x - line[a]!) * d[0] + (p.y - line[a + 1]!) * d[1] + (p.z - line[a + 2]!) * d[2]) / (d[0] ** 2 + d[1] ** 2 + d[2] ** 2 || 1)));
        const far = (p.x - line[a]! - d[0] * t) ** 2 + (p.y - line[a + 1]! - d[1] * t) ** 2 + (p.z - line[a + 2]! - d[2] * t) ** 2;
        if (far < best) [best, run] = [far, at.run[s]! + (at.run[s + 1]! - at.run[s]!) * t];
      }
      this.#along[i] = run / long;
      frameAt(at, this.#along[i]!, f);
      this.#off.set(inFrame(f, p.x - f[9]!, p.y - f[10]!, p.z - f[11]!), i * 3);
      if (!normal) continue;
      p.fromBufferAttribute(normal, i).applyMatrix3(turn).normalize();
      this.#normals!.set(inFrame(f, p.x, p.y, p.z), i * 3);
    }
  }

  /** Brings it to a line, in a mesh that stands at `at` where the line is. */
  along(line: ArrayLike<number>, at: THREE.Matrix4): void {
    const position = this.geometry.getAttribute("position"), normal = this.geometry.getAttribute("normal");
    // Turned as little as its start turned.
    const way = wayAt(line, 0);
    this.#side.addScaledVector(way, -this.#side.dot(way));
    if (this.#side.lengthSq() < 1e-6) this.#side = across(way);
    this.#side.normalize();
    const framedLine = framed(line, this.#side);
    const back = at.clone().invert();
    const turn = new THREE.Matrix3().getNormalMatrix(back);
    const f = new Float64Array(12), v = new THREE.Vector3();
    for (let i = 0; i < position.count; i++) {
      // The vertices of one ring come together more often than not.
      if (!i || this.#along[i] !== this.#along[i - 1]) frameAt(framedLine, this.#along[i]!, f);
      outOf(f, this.#off, i * 3, v);
      v.set(v.x + f[9]!, v.y + f[10]!, v.z + f[11]!).applyMatrix4(back);
      position.setXYZ(i, v.x, v.y, v.z);
      if (!this.#normals) continue;
      outOf(f, this.#normals, i * 3, v);
      v.applyMatrix3(turn).normalize();
      normal.setXYZ(i, v.x, v.y, v.z);
    }
    position.needsUpdate = true;
    if (normal) normal.needsUpdate = true;
    this.geometry.computeBoundingSphere();
    if (this.geometry.boundingBox) this.geometry.computeBoundingBox();
  }
}

function wayAt(line: ArrayLike<number>, i: number): THREE.Vector3 {
  const last = line.length / 3 - 1, a = Math.max(0, i - 1) * 3, b = Math.min(last, i + 1) * 3;
  const way = new THREE.Vector3(line[b]! - line[a]!, line[b + 1]! - line[a + 1]!, line[b + 2]! - line[a + 2]!);
  return way.lengthSq() > 1e-18 ? way.normalize() : way.set(0, 1, 0);
}
const across = (way: THREE.Vector3) => new THREE.Vector3(...(Math.abs(way.x) < 0.9 ? [1, 0, 0] : [0, 1, 0])).cross(way).normalize();

/** The line's frames, each turned from the one before it by no more than the line turns. */
function framed(line: ArrayLike<number>, start: THREE.Vector3): Framed {
  const n = line.length / 3;
  const run = new Float64Array(n), frames = new Float64Array(n * 9);
  const side = start.clone(), other = new THREE.Vector3();
  for (let i = 0; i < n; i++) {
    const way = wayAt(line, i);
    side.addScaledVector(way, -side.dot(way));
    if (side.lengthSq() < 1e-6) side.copy(across(way));
    side.normalize();
    other.crossVectors(way, side);
    frames.set([way.x, way.y, way.z, side.x, side.y, side.z, other.x, other.y, other.z], i * 9);
    if (i) run[i] = run[i - 1]! + Math.hypot(line[i * 3]! - line[i * 3 - 3]!, line[i * 3 + 1]! - line[i * 3 - 2]!, line[i * 3 + 2]! - line[i * 3 - 1]!);
  }
  return { line, run, frames };
}
/** The frame at a share of the line, and its place: twelve numbers into `out`. */
function frameAt({ line, run, frames }: Framed, share: number, out: Float64Array): void {
  const last = run.length - 1, at = share * run[last]!;
  let low = 0, high = last - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (run[mid]! <= at) low = mid;
    else high = mid - 1;
  }
  const t = Math.min(1, Math.max(0, (at - run[low]!) / (run[low + 1]! - run[low]! || 1)));
  for (let c = 0; c < 9; c++) out[c] = frames[low * 9 + c]! + (frames[low * 9 + 9 + c]! - frames[low * 9 + c]!) * t;
  for (let c = 0; c < 9; c += 3) {
    const long = Math.hypot(out[c]!, out[c + 1]!, out[c + 2]!) || 1;
    for (let r = 0; r < 3; r++) out[c + r] = out[c + r]! / long;
  }
  for (let c = 0; c < 3; c++) out[9 + c] = line[low * 3 + c]! + (line[low * 3 + 3 + c]! - line[low * 3 + c]!) * t;
}
const inFrame = (f: Float64Array, x: number, y: number, z: number) => [f[0]! * x + f[1]! * y + f[2]! * z, f[3]! * x + f[4]! * y + f[5]! * z, f[6]! * x + f[7]! * y + f[8]! * z];
const outOf = (f: Float64Array, v: Float32Array, i: number, out: THREE.Vector3) =>
  out.set(f[0]! * v[i]! + f[3]! * v[i + 1]! + f[6]! * v[i + 2]!, f[1]! * v[i]! + f[4]! * v[i + 1]! + f[7]! * v[i + 2]!, f[2]! * v[i]! + f[5]! * v[i + 1]! + f[8]! * v[i + 2]!);

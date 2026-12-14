// Camera Match, as 3ds Max's (Utilities > Camera Match): the camera a photo was taken with, solved from points known
// in both, a pixel in the photo and the place on the model (or in the scene) it shows. An agent matching a reference
// photo by eye without it ends up writing its own solver, and an error in depth that a solve shows at once takes it
// several rounds to find.
//
// A pinhole camera with square pixels and the principal point at the photo's centre: seven unknowns (where it is, which
// way it turns, its vertical field of view), so four points at least, six or more spread in depth for a sure answer.
// Levenberg–Marquardt from many starts round the points, the best kept.
import * as THREE from "three";

export interface MatchPoint {
  /** In the photo, pixels from its top-left corner. */
  pixel: [number, number];
  /** In the scene (three's axes). */
  at: THREE.Vector3;
}

export interface Match {
  eye: THREE.Vector3;
  quaternion: THREE.Quaternion;
  /** Vertical field of view, degrees (three's). */
  fov: number;
  /** Each point's distance from where the camera puts it, pixels. */
  errors: number[];
  rms: number;
}

/** Each point's pixel as the camera with these parameters sees it; null behind it. */
function project(params: number[], base: THREE.Quaternion, points: MatchPoint[], half: number, centre: [number, number]): ([number, number] | null)[] {
  const [ex, ey, ez, wx, wy, wz, f] = params as [number, number, number, number, number, number, number];
  const w = new THREE.Vector3(wx, wy, wz);
  const angle = w.length();
  const q = base.clone();
  if (angle > 1e-12) q.multiply(new THREE.Quaternion().setFromAxisAngle(w.divideScalar(angle), angle));
  const inv = q.invert();
  const eye = new THREE.Vector3(ex, ey, ez);
  return points.map((p) => {
    const c = p.at.clone().sub(eye).applyQuaternion(inv);
    if (c.z > -1e-9) return null;
    return [centre[0] + (f * c.x) / -c.z * half, centre[1] - (f * c.y) / -c.z * half];
  });
}

function residuals(params: number[], base: THREE.Quaternion, points: MatchPoint[], half: number, centre: [number, number]): number[] {
  const seen = project(params, base, points, half, centre);
  return seen.flatMap((s, i) => (s ? [s[0] - points[i]!.pixel[0], s[1] - points[i]!.pixel[1]] : [1e4, 1e4]));
}

const sumSq = (r: number[]) => r.reduce((s, x) => s + x * x, 0);

/** Solves the linear system A x = b (small, dense) by Gaussian elimination with partial pivoting. */
function solve(A: number[][], b: number[]): number[] | null {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]!]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r]![c]!) > Math.abs(M[p]![c]!)) p = r;
    if (Math.abs(M[p]![c]!) < 1e-14) return null;
    [M[c], M[p]] = [M[p]!, M[c]!];
    for (let r = c + 1; r < n; r++) {
      const k = M[r]![c]! / M[c]![c]!;
      for (let k2 = c; k2 <= n; k2++) M[r]![k2]! -= k * M[c]![k2]!;
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = M[r]![n]!;
    for (let c = r + 1; c < n; c++) s -= M[r]![c]! * x[c]!;
    x[r] = s / M[r]![r]!;
  }
  return x;
}

/** Levenberg–Marquardt with a numeric Jacobian; f stays positive (a field of view between about 2° and 170°). */
function refine(start: number[], base: THREE.Quaternion, points: MatchPoint[], half: number, centre: [number, number], scale: number): { params: number[]; cost: number } {
  let params = [...start];
  let r = residuals(params, base, points, half, centre);
  let cost = sumSq(r);
  let lambda = 1e-3;
  const steps = [scale * 1e-4, scale * 1e-4, scale * 1e-4, 1e-5, 1e-5, 1e-5, 1e-5];
  for (let it = 0; it < 80; it++) {
    const J: number[][] = r.map(() => new Array<number>(7).fill(0));
    for (let k = 0; k < 7; k++) {
      const p = [...params];
      p[k]! += steps[k]!;
      const rk = residuals(p, base, points, half, centre);
      for (let i = 0; i < r.length; i++) J[i]![k] = (rk[i]! - r[i]!) / steps[k]!;
    }
    const JtJ = Array.from({ length: 7 }, (_, a) => Array.from({ length: 7 }, (_, b) => J.reduce((s, row) => s + row[a]! * row[b]!, 0)));
    const Jtr = Array.from({ length: 7 }, (_, a) => J.reduce((s, row, i) => s + row[a]! * r[i]!, 0));
    let improved = false;
    for (let tries = 0; tries < 8; tries++) {
      const A = JtJ.map((row, a) => row.map((v, b) => (a === b ? v * (1 + lambda) + 1e-12 : v)));
      const delta = solve(A, Jtr.map((v) => -v));
      if (!delta) break;
      const next = params.map((v, k) => v + delta[k]!);
      next[6] = Math.min(Math.max(next[6]!, 0.09), 60);
      const rn = residuals(next, base, points, half, centre);
      const cn = sumSq(rn);
      if (cn < cost) {
        params = next;
        r = rn;
        const done = cost - cn < 1e-10 * cost;
        cost = cn;
        lambda = Math.max(lambda / 3, 1e-9);
        improved = true;
        if (done) return { params, cost };
        break;
      }
      lambda *= 4;
    }
    if (!improved) break;
  }
  return { params, cost };
}

/**
 * The camera that sees each point at its pixel in a photo `width` × `height`. `up` is the scene's up (three's axes), for
 * the starting guesses only.
 */
export function matchCamera(points: MatchPoint[], width: number, height: number, up = new THREE.Vector3(0, 1, 0)): Match {
  if (points.length < 4) throw new Error("Camera Match needs four points at least (six or more, spread in depth, for a sure answer).");
  const half = height / 2;
  const centre: [number, number] = [width / 2, height / 2];
  const centroid = points.reduce((s, p) => s.add(p.at), new THREE.Vector3()).multiplyScalar(1 / points.length);
  const spread = Math.max(...points.map((p) => p.at.distanceTo(centroid)), 1e-6);
  let best: { params: number[]; base: THREE.Quaternion; cost: number } | null = null;
  // Starts all round the points: directions on a sphere, three distances, a moderate lens.
  const n = 48;
  for (let i = 0; i < n; i++) {
    const y = 1 - (2 * (i + 0.5)) / n;
    const r = Math.sqrt(1 - y * y);
    const phi = i * Math.PI * (3 - Math.sqrt(5));
    const dir = new THREE.Vector3(Math.cos(phi) * r, y, Math.sin(phi) * r);
    for (const d of [2.5, 5, 10]) {
      const eye = centroid.clone().addScaledVector(dir, spread * d);
      const m = new THREE.Matrix4().lookAt(eye, centroid, Math.abs(dir.dot(up)) > 0.99 ? new THREE.Vector3(1, 0, 0) : up);
      const base = new THREE.Quaternion().setFromRotationMatrix(m);
      const f = 1 / Math.tan(THREE.MathUtils.degToRad(40 / 2));
      const start = [eye.x, eye.y, eye.z, 0, 0, 0, f];
      if (residuals(start, base, points, half, centre).some((v) => v === 1e4)) continue;
      const fit = refine(start, base, points, half, centre, spread);
      if (!best || fit.cost < best.cost) best = { ...fit, base };
    }
  }
  if (!best) throw new Error("No camera sees all the points in front of it: check the pixels and the places.");
  const [ex, ey, ez, wx, wy, wz, f] = best.params as [number, number, number, number, number, number, number];
  const w = new THREE.Vector3(wx, wy, wz);
  const angle = w.length();
  const quaternion = best.base.clone();
  if (angle > 1e-12) quaternion.multiply(new THREE.Quaternion().setFromAxisAngle(w.divideScalar(angle), angle));
  const seen = project(best.params, best.base, points, half, centre);
  const errors = seen.map((s, i) => (s ? Math.hypot(s[0] - points[i]!.pixel[0], s[1] - points[i]!.pixel[1]) : Infinity));
  return { eye: new THREE.Vector3(ex, ey, ez), quaternion, fov: THREE.MathUtils.radToDeg(2 * Math.atan(1 / f)), errors, rms: Math.sqrt(errors.reduce((s, e) => s + e * e, 0) / errors.length) };
}

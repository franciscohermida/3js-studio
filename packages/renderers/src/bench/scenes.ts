// The bench's scenes: plain three.js, built from code with a fixed seed, so every tracer reads the
// same thing on any machine and nothing needs downloading. Metres, Y up.
import * as THREE from "three";

export interface BenchScene {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  triangles: number;
  dispose(): void;
}

export interface BenchSceneKind {
  id: string;
  label: string;
  /** What it tests, shown beside the choice. */
  note: string;
  build(aspect: number): BenchScene;
}

/** A small repeatable random generator (mulberry32). */
function seeded(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A sky to light by: an equirectangular float gradient, the one kind of environment all of them read. */
function sky(zenith: number, horizon: number): THREE.DataTexture {
  const width = 128;
  const height = 64;
  const data = new Float32Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const up = (y + 0.5) / height;
    const k = up < 0.5 ? horizon * 0.45 : horizon + (zenith - horizon) * (up - 0.5) * 2;
    for (let x = 0; x < width; x++) data.set([k * 0.95, k, k * 1.08, 1], (y * width + x) * 4);
  }
  const texture = new THREE.DataTexture(data, width, height, THREE.RGBAFormat, THREE.FloatType);
  texture.mapping = THREE.EquirectangularReflectionMapping;
  texture.colorSpace = THREE.LinearSRGBColorSpace;
  texture.minFilter = texture.magFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

function checker(): THREE.Texture {
  const size = 512;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const on = (Math.floor(x / 64) + Math.floor(y / 64)) % 2 === 0;
      data.set(on ? [210, 205, 195, 255] : [60, 70, 90, 255], (y * size + x) * 4);
    }
  const texture = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.generateMipmaps = true;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

function count(scene: THREE.Scene): number {
  let total = 0;
  scene.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    const g = o.geometry as THREE.BufferGeometry;
    const each = (g.index ? g.index.count : g.getAttribute("position").count) / 3;
    total += each * (o instanceof THREE.InstancedMesh ? o.count : 1);
  });
  return Math.round(total);
}

function finish(scene: THREE.Scene, camera: THREE.PerspectiveCamera, extra: THREE.Texture[] = []): BenchScene {
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
  scene.updateMatrixWorld(true);
  return {
    scene,
    camera,
    triangles: count(scene),
    dispose() {
      scene.traverse((o) => {
        if (o instanceof THREE.Mesh) {
          o.geometry.dispose();
          for (const m of [o.material].flat() as THREE.Material[]) m.dispose();
        }
      });
      scene.environment?.dispose();
      for (const t of extra) t.dispose();
    },
  };
}

function box(scene: THREE.Scene, size: [number, number, number], at: [number, number, number], color: number | THREE.Material, turn = 0) {
  const material = color instanceof THREE.Material ? color : new THREE.MeshStandardMaterial({ color, roughness: 0.9 });
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(...size), material);
  mesh.position.set(...at);
  mesh.rotation.y = turn;
  scene.add(mesh);
  return mesh;
}

export const BENCH_SCENES: BenchSceneKind[] = [
  {
    id: "room",
    label: "Lit room",
    note: "Light bouncing in a closed box from one area light: what matters most for interiors",
    build(aspect) {
      const scene = new THREE.Scene();
      const white = 0xc8c8c8;
      box(scene, [4, 0.02, 4], [0, -0.01, 0], white);
      box(scene, [4, 0.02, 4], [0, 4.01, 0], white);
      box(scene, [4, 4, 0.02], [0, 2, -2.01], white);
      box(scene, [0.02, 4, 4], [-2.01, 2, 0], 0xa83226);
      box(scene, [0.02, 4, 4], [2.01, 2, 0], 0x2f7a3a);
      box(scene, [1.2, 2.4, 1.2], [-0.7, 1.2, -0.6], white, 0.3);
      box(scene, [1.2, 1.2, 1.2], [0.8, 0.6, 0.6], white, -0.3);
      const light = new THREE.RectAreaLight(0xffffff, 18, 1, 1);
      light.position.set(0, 3.98, 0);
      light.lookAt(0, 0, 0);
      scene.add(light);
      const camera = new THREE.PerspectiveCamera(40, aspect, 0.1, 100);
      camera.position.set(0, 2, 7.2);
      camera.lookAt(0, 2, 0);
      return finish(scene, camera);
    },
  },
  {
    id: "materials",
    label: "Materials",
    note: "Metal, mirror, glass, glow, a texture: shows what each one reads and what it leaves out",
    build(aspect) {
      const scene = new THREE.Scene();
      scene.environment = sky(1.6, 0.8);
      scene.background = scene.environment;
      const map = checker();
      map.repeat.set(4, 4);
      const ground = new THREE.Mesh(new THREE.PlaneGeometry(14, 14).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ map, roughness: 0.6 }));
      scene.add(ground);
      const sphere = new THREE.SphereGeometry(0.6, 64, 40);
      const put = (x: number, z: number, material: THREE.Material) => {
        const mesh = new THREE.Mesh(sphere.clone(), material);
        mesh.position.set(x, 0.6, z);
        scene.add(mesh);
      };
      put(-2.8, 0, new THREE.MeshStandardMaterial({ color: 0xc7472f, roughness: 0.5 }));
      put(-1.4, 0, new THREE.MeshStandardMaterial({ color: 0xe0c090, roughness: 0.25, metalness: 1 }));
      put(0, 0, new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0, metalness: 1 }));
      put(1.4, 0, new THREE.MeshPhysicalMaterial({ color: 0xffffff, roughness: 0, metalness: 0, transmission: 1, ior: 1.5, thickness: 1.2 }));
      put(2.8, 0, new THREE.MeshStandardMaterial({ color: 0x000000, emissive: 0xffa040, emissiveIntensity: 4 }));
      const camera = new THREE.PerspectiveCamera(32, aspect, 0.1, 100);
      camera.position.set(0, 2.2, 9);
      camera.lookAt(0, 0.5, 0);
      return finish(scene, camera, [map]);
    },
  },
  {
    id: "instances",
    label: "20,000 copies",
    note: "One object placed many times: about 40 million triangles to trace, one to store",
    build(aspect) {
      const scene = new THREE.Scene();
      scene.environment = sky(1.4, 0.7);
      scene.background = scene.environment;
      scene.add(new THREE.Mesh(new THREE.PlaneGeometry(400, 400).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0x8a8d90, roughness: 0.8 })));
      const random = seeded(7);
      const n = 20000;
      const instanced = new THREE.InstancedMesh(new THREE.TorusKnotGeometry(0.5, 0.17, 128, 8), new THREE.MeshStandardMaterial({ color: 0xc08a3e, roughness: 0.35, metalness: 0.6 }), n);
      const o = new THREE.Object3D();
      for (let k = 0; k < n; k++) {
        o.position.set((random() - 0.5) * 180, 0.8 + random() * 0.6, (random() - 0.5) * 180);
        o.rotation.set(random() * 6, random() * 6, random() * 6);
        o.scale.setScalar(0.6 + random() * 0.8);
        o.updateMatrix();
        instanced.setMatrixAt(k, o.matrix);
      }
      instanced.computeBoundingSphere();
      scene.add(instanced);
      const camera = new THREE.PerspectiveCamera(35, aspect, 0.1, 500);
      camera.position.set(0, 16, 44);
      camera.lookAt(0, 0, 0);
      return finish(scene, camera);
    },
  },
  {
    id: "heavy",
    label: "2 million triangles",
    note: "Unique geometry, nothing shared, as a detailed imported model is",
    build: (aspect) => heavyScene(aspect, 2_000_000),
  },
  {
    id: "very-heavy",
    label: "8 million triangles",
    note: "The same, four times over: where memory limits show",
    build: (aspect) => heavyScene(aspect, 8_000_000),
  },
];

/** Many separate bumpy objects, each its own geometry, adding up to about `triangles`. */
export function heavyScene(aspect: number, triangles: number): BenchScene {
  const scene = new THREE.Scene();
  scene.environment = sky(1.4, 0.7);
  scene.background = scene.environment;
  scene.add(new THREE.Mesh(new THREE.PlaneGeometry(200, 200).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0x7c8085, roughness: 0.85 })));
  const random = seeded(11);
  const segments = 100;
  const rows = 50;
  const each = segments * rows * 2;
  const objects = Math.round(triangles / each);
  const side = Math.ceil(Math.sqrt(objects));
  const materials = [0xb5543a, 0x3f6f9e, 0xc9b27a, 0x5b8a4f, 0x9a9a9a].map((color, k) => new THREE.MeshStandardMaterial({ color, roughness: 0.3 + k * 0.12, metalness: k === 2 ? 0.8 : 0 }));
  for (let k = 0; k < objects; k++) {
    const geometry = new THREE.SphereGeometry(0.75, segments, rows);
    const position = geometry.getAttribute("position") as THREE.BufferAttribute;
    const a = 2 + random() * 6;
    const b = 2 + random() * 6;
    const lift = 0.1 + random() * 0.15;
    for (let v = 0; v < position.count; v++) {
      const x = position.getX(v);
      const y = position.getY(v);
      const z = position.getZ(v);
      const s = 1 + lift * Math.sin(x * a * 2) * Math.cos(y * b * 2 + z * a);
      position.setXYZ(v, x * s, y * s, z * s);
    }
    geometry.computeVertexNormals();
    const mesh = new THREE.Mesh(geometry, materials[k % materials.length]!);
    const gx = k % side;
    const gz = Math.floor(k / side);
    mesh.position.set((gx - side / 2) * 1.9, 0.95, (gz - side / 2) * 1.9);
    scene.add(mesh);
  }
  const spread = side * 1.9;
  const camera = new THREE.PerspectiveCamera(35, aspect, 0.1, 1000);
  camera.position.set(0, spread * 0.55, spread * 1.05);
  camera.lookAt(0, 0, 0);
  return finish(scene, camera);
}

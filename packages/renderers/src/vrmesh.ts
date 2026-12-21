// A mesh as V-Ray's proxy file (.vrmesh): how a mesh that deforms goes to boa-ray, one file a version, beside a .vrscene
// that names them (GeomMeshFile). Raw numbers, where the scene's text writes each byte as two letters. The layout is the one
// boa-ray reads (a header, the mesh as one voxel of channels, a table of voxels); files written here haven't been opened
// in V-Ray. Imports nothing, so a script in Node can write a simulation's frames without the studio.

export interface MeshData {
  /** x, y, z for each vertex, in the object's own space. */
  positions: Float32Array;
  /** Three vertices for each triangle. */
  faces: Int32Array | Uint32Array;
  /** x, y, z for each vertex, by the same faces. */
  normals?: Float32Array;
  /** Map channels: u, v, w for each entry; `faces` when a triangle's corners have entries of their own. */
  channels?: { id: number; uvw: Float32Array; faces?: Int32Array | Uint32Array }[];
  /** Each triangle's material ID. */
  ids?: Int32Array | Uint32Array;
}

const VERT = 1;
const TOPO = 2;
const FACE = 8;
const FACE_TOPO = 1;

/** The file's bytes. Throws when an index points past what it names. */
export function writeVrmesh(mesh: MeshData): Uint8Array<ArrayBuffer> {
  const within = (faces: ArrayLike<number>, count: number, what: string) => {
    for (let i = 0; i < faces.length; i++) if (!(faces[i]! >= 0 && faces[i]! < count)) throw new Error(`A ${what} index (${faces[i]}) is past the ${count} there are.`);
  };
  within(mesh.faces, mesh.positions.length / 3, "triangle");
  if (mesh.normals && mesh.normals.length !== mesh.positions.length) throw new Error("A mesh's normals go one to a vertex.");
  /** [element size, id, the topology it goes by, flags, data] */
  const channels: [number, number, number, number, ArrayBufferView][] = [
    [12, 0, FACE_TOPO, VERT, mesh.positions],
    [12, FACE_TOPO, 0, TOPO, mesh.faces],
  ];
  if (mesh.normals) channels.push([12, 4, FACE_TOPO, VERT, mesh.normals]);
  if (mesh.ids) channels.push([4, 6, FACE_TOPO, FACE, mesh.ids]);
  for (const c of mesh.channels ?? []) {
    within(c.faces ?? mesh.faces, c.uvw.length / 3, `map channel ${c.id}`);
    channels.push([12, 1000 + c.id, c.faces ? 2000 + c.id : FACE_TOPO, VERT, c.uvw]);
    if (c.faces) channels.push([12, 2000 + c.id, 0, TOPO, c.faces]);
  }
  const start = 7 + 4 + 8;
  const body = 4 + channels.length * 16 + channels.reduce((n, c) => n + c[4].byteLength, 0);
  const table = start + body;
  const out = new Uint8Array(table + 4 + 8 + 24 + 4 + 4);
  const view = new DataView(out.buffer);
  out.set([0x76, 0x72, 0x6d, 0x65, 0x73, 0x68, 0]);
  view.setUint32(7, 1, true);
  view.setBigUint64(11, BigInt(table), true);
  let at = start;
  view.setUint32(at, channels.length, true);
  at += 4;
  for (const [element, id, depends, flags, data] of channels) {
    view.setUint32(at, element, true);
    view.setUint32(at + 4, data.byteLength / element, true);
    view.setUint16(at + 8, id, true);
    view.setUint16(at + 10, depends, true);
    view.setUint32(at + 12, flags, true);
    at += 16;
  }
  for (const [, , , , data] of channels) {
    out.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength), at);
    at += data.byteLength;
  }
  // One frame's voxels: this one, its box, "geometry"; then a count of none, which ends the table.
  view.setUint32(at, 1, true);
  view.setBigUint64(at + 4, BigInt(start), true);
  const low = [Infinity, Infinity, Infinity];
  const high = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < mesh.positions.length; i++) {
    const k = i % 3;
    low[k] = Math.min(low[k]!, mesh.positions[i]!);
    high[k] = Math.max(high[k]!, mesh.positions[i]!);
  }
  [...low, ...high].forEach((v, k) => view.setFloat32(at + 12 + 4 * k, v, true));
  view.setUint32(at + 36, 1, true);
  return out;
}

const sameNumbers = (a: ArrayLike<number> | undefined, b: ArrayLike<number> | undefined): boolean => {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
};
/** The same mesh by its numbers: a stack worked out again gives new arrays, changed or not. */
export const sameMesh = (a: MeshData, b: MeshData): boolean =>
  a === b ||
  (sameNumbers(a.positions, b.positions) && sameNumbers(a.faces, b.faces) && sameNumbers(a.normals, b.normals) && sameNumbers(a.ids, b.ids) &&
    (a.channels?.length ?? 0) === (b.channels?.length ?? 0) && (a.channels ?? []).every((c, k) => c.id === b.channels![k]!.id && sameNumbers(c.uvw, b.channels![k]!.uvw) && sameNumbers(c.faces, b.channels![k]!.faces)));

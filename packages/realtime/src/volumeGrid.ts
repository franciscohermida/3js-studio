// A streamed volume frame made into the shared layout (boa-ray's volume_core.wgsl, boa-ray-scene's VolumeGrid) on the GPU: the tables
// are worked out here from the frame's leaves (a few thousand), the bricks' bytes filled by volume_fill.wgsl, so only the leaves' codes
// go up each frame. The grid's cell is the sequence's; grid cell i + 8 is the sequence's cell i (a whole tile in, so cell 0 is empty
// and tile t's brick is leaf t - 1 with the first cells of the leaves after it).
import fillWgsl from "../../../vendor/boa-ray/crates/boa-ray-gpu/src/volume_fill.wgsl?raw";
import { codeValue, type VolumeFrame, type VolumeSequenceIndex } from "./volumeSequence.ts";

const EMPTY = 0xffffffff;
const BRICK_WORDS = 183;

/** 80 bytes: the VolumeGrid header as volume_core.wgsl reads it */
export const VOLUME_GRID_HEADER_BYTES = 80;

export class GpuVolumeGrid {
  readonly device: GPUDevice;
  readonly index: VolumeSequenceIndex;
  /** The words volume_core.wgsl's `volume_word` reads */
  data: GPUBuffer;
  /** Bricks in the frame shown */
  bricks = 0;
  /** The header for the frame shown (VolumeGrid) */
  readonly header = new ArrayBuffer(VOLUME_GRID_HEADER_BYTES);
  /** Which frame was uploaded last */
  frame = -1;

  private values: GPUBuffer;
  private sources: GPUBuffer;
  private readonly params: GPUBuffer;
  private readonly pipeline: GPUComputePipeline;
  private bindGroup: GPUBindGroup | null = null;
  private readonly tiles: [number, number, number];
  private readonly blocks: [number, number, number];
  private readonly scaleOf: Float32Array;

  constructor(device: GPUDevice, index: VolumeSequenceIndex) {
    this.device = device;
    this.index = index;
    this.tiles = [index.leaves[0] + 1, index.leaves[1] + 1, index.leaves[2] + 1];
    this.blocks = [Math.ceil(this.tiles[0] / 16), Math.ceil(this.tiles[1] / 16), Math.ceil(this.tiles[2] / 16)];
    this.scaleOf = new Float32Array(256).map((_, c) => codeValue(c, index.levels, index.top));
    this.data = this.buffer("volume data", 1 << 20);
    this.values = this.buffer("volume leaves", 1 << 20);
    this.sources = this.buffer("volume sources", 1 << 16);
    this.params = device.createBuffer({ label: "volume fill params", size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const module = device.createShaderModule({ label: "volume_fill.wgsl", code: fillWgsl });
    this.pipeline = device.createComputePipeline({ label: "volume fill", layout: "auto", compute: { module, entryPoint: "main" } });
    // the map from the sequence's space into the grid's: q = (p - corner) / cell + 8
    const h = new Float32Array(this.header);
    const s = 1 / index.cell;
    h.set([s, 0, 0, 8 - index.corner[0] * s, 0, s, 0, 8 - index.corner[1] * s, 0, 0, s, 8 - index.corner[2] * s], 0);
  }

  private buffer(label: string, size: number): GPUBuffer {
    return this.device.createBuffer({ label, size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  }

  private grow(which: "data" | "values" | "sources", bytes: number): void {
    const b = this[which];
    if (b.size >= bytes) return;
    b.destroy();
    this[which] = this.buffer(`volume ${which}`, Math.ceil((bytes * 1.25) / 256) * 256);
    this.bindGroup = null;
  }

  // Reused from frame to frame, so a frame's tables make no garbage: which leaf slot each leaf index holds (or EMPTY), which tiles hold a
  // brick, and the arrays written up
  private leafSlot: Uint32Array | null = null;
  private tileMark: Uint8Array | null = null;
  private tileList = new Uint32Array(0);
  private sourcesArr = new Uint32Array(0);
  private scalesArr = new Float32Array(0);
  private tablesArr = new Uint32Array(0);
  private blockTable: Uint32Array | null = null;

  /** Makes the frame's bricks: tables written now, the fill dispatched in `encoder` (or submitted alone). */
  upload(frame: VolumeFrame, encoder?: GPUCommandEncoder, timestampWrites?: GPUComputePassTimestampWrites): void {
    const [lx, ly, lz] = this.index.leaves;
    const [tx, ty, tz] = this.tiles;
    const leaves = lx * ly * lz, tiles = tx * ty * tz;
    if (!this.leafSlot) this.leafSlot = new Uint32Array(leaves).fill(EMPTY);
    if (!this.tileMark) this.tileMark = new Uint8Array(tiles);
    const slot = this.leafSlot, mark = this.tileMark;
    for (let i = 0; i < frame.count; i++) slot[frame.index[i]!] = i;
    // every tile one of whose eight leaves (t - 1 + c) holds anything, in order
    if (this.tileList.length < frame.count * 8) this.tileList = new Uint32Array(Math.ceil(frame.count * 8 * 1.25));
    let n = 0;
    for (let i = 0; i < frame.count; i++) {
      const k = frame.index[i]!;
      const x = k % lx, y = Math.floor(k / lx) % ly, z = Math.floor(k / (lx * ly));
      for (let c = 0; c < 8; c++) {
        const t = x + 1 - (c & 1) + (y + 1 - ((c >> 1) & 1)) * tx + (z + 1 - (c >> 2)) * tx * ty;
        if (!mark[t]) { mark[t] = 1; this.tileList[n++] = t; }
      }
    }
    const tileKeys = this.tileList.subarray(0, n).sort();
    if (this.sourcesArr.length < n * 8) { this.sourcesArr = new Uint32Array(Math.ceil(n * 8 * 1.25)); this.scalesArr = new Float32Array(Math.ceil(n * 1.25)); }
    const sources = this.sourcesArr, scales = this.scalesArr;
    const [bx, by, bz] = this.blocks;
    if (!this.blockTable) this.blockTable = new Uint32Array(bx * by * bz);
    const blockTable = this.blockTable.fill(EMPTY);
    // a table for each block that holds a brick: first count them
    let tableCount = 0;
    for (let b = 0; b < n; b++) {
      const t = tileKeys[b]!;
      const x = t % tx, y = Math.floor(t / tx) % ty, z = Math.floor(t / (tx * ty));
      const blk = (x >> 4) + (y >> 4) * bx + (z >> 4) * bx * by;
      if (blockTable[blk]! === EMPTY) blockTable[blk] = tableCount++;
    }
    if (this.tablesArr.length < tableCount * 4096) this.tablesArr = new Uint32Array(tableCount * 4096);
    const tables = this.tablesArr.subarray(0, tableCount * 4096).fill(EMPTY);
    for (let b = 0; b < n; b++) {
      const t = tileKeys[b]!;
      mark[t] = 0;
      const x = t % tx, y = Math.floor(t / tx) % ty, z = Math.floor(t / (tx * ty));
      let most = 0;
      for (let c = 0; c < 8; c++) {
        const qx = x - 1 + (c & 1), qy = y - 1 + ((c >> 1) & 1), qz = z - 1 + (c >> 2);
        const s = qx < 0 || qy < 0 || qz < 0 || qx >= lx || qy >= ly || qz >= lz ? EMPTY : slot[qx + qy * lx + qz * lx * ly]!;
        sources[b * 8 + c] = s;
        if (s !== EMPTY && frame.most[s]! > most) most = frame.most[s]!;
      }
      scales[b] = this.scaleOf[most]!;
      const blk = (x >> 4) + (y >> 4) * bx + (z >> 4) * bx * by;
      tables[blockTable[blk]! * 4096 + (x & 15) + (y & 15) * 16 + (z & 15) * 256] = b;
    }
    for (let i = 0; i < frame.count; i++) slot[frame.index[i]!] = EMPTY;
    // [blocks' table][tile tables][bricks' bytes][scales]
    const tablesAt = blockTable.length;
    const cellsAt = tablesAt + tableCount * 4096;
    const scalesAt = cellsAt + n * BRICK_WORDS;
    this.grow("data", (scalesAt + n) * 4);
    this.grow("values", Math.max(4, frame.count * 512));
    this.grow("sources", Math.max(4, n * 32));
    const q = this.device.queue;
    q.writeBuffer(this.data, 0, blockTable);
    if (tableCount) q.writeBuffer(this.data, tablesAt * 4, tables);
    if (n) q.writeBuffer(this.data, scalesAt * 4, scales, 0, n);
    if (frame.count) q.writeBuffer(this.values, 0, frame.codes.buffer, frame.codes.byteOffset, frame.count * 512);
    if (n) q.writeBuffer(this.sources, 0, sources, 0, n * 8);
    const row = 65535 * 64;
    const p = new ArrayBuffer(32);
    new Uint32Array(p, 0, 5).set([cellsAt, scalesAt, n, 2, row]);
    new Float32Array(p, 20, 2).set([this.index.levels, this.index.top]);
    q.writeBuffer(this.params, 0, p);
    if (!this.bindGroup) {
      this.bindGroup = this.device.createBindGroup({
        layout: this.pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: this.data } },
          { binding: 1, resource: { buffer: this.values } },
          { binding: 2, resource: { buffer: this.sources } },
          { binding: 3, resource: { buffer: this.params } },
        ],
      });
    }
    const own = !encoder;
    const enc = encoder ?? this.device.createCommandEncoder({ label: "volume fill" });
    const pass = enc.beginComputePass({ label: "volume fill", timestampWrites });
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.bindGroup);
    const groups = Math.ceil((n * BRICK_WORDS) / 64);
    if (groups > 0) pass.dispatchWorkgroups(Math.min(groups, 65535), Math.ceil(groups / 65535));
    pass.end();
    if (own) q.submit([enc.finish()]);
    const u = new Uint32Array(this.header);
    u.set([tx, ty, this.tiles[2], 0], 12);
    u.set([tablesAt, cellsAt, scalesAt, n], 16);
    this.bricks = n;
    this.frame = frame.frame;
  }

  /** Bytes the frame shown takes on the GPU */
  get gpuBytes(): number {
    return this.data.size + this.values.size + this.sources.size;
  }
}

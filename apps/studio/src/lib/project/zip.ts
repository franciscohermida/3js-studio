// A zip of files the page holds as Blobs (a project's, for Download Project), stored rather than compressed: a volume or
// an image is compressed already, and stored entries let the zip be a Blob made of the files themselves between small
// headers, so a project of a gigabyte is never copied into the page's memory. Each file is read once, streamed, for its
// CRC-32. ZIP64 where a file or the whole passes 4 GB.
import { crc32 } from "../crc32.ts";

async function crcOf(blob: Blob): Promise<number> {
  let crc = 0;
  const reader = blob.stream().getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    crc = crc32(value, crc);
  }
  return crc;
}

/** A date as the zip's DOS time and date. */
function dosTime(at: Date): { time: number; date: number } {
  const year = Math.max(1980, at.getFullYear());
  return { time: (at.getHours() << 11) | (at.getMinutes() << 5) | (at.getSeconds() >> 1), date: ((year - 1980) << 9) | ((at.getMonth() + 1) << 5) | at.getDate() };
}

const FOUR_GB = 0xffffffff;

export interface ZipEntry {
  /** Its path in the zip; a folder's ends with `/` and has no blob. */
  path: string;
  blob?: Blob;
  modified?: Date;
}

/** The zip, as a Blob of headers and the files' own Blobs. `progress` is told each file's bytes as its CRC is read. */
export async function zipOf(entries: ZipEntry[], progress?: (done: number, of: number) => void): Promise<Blob> {
  const parts: BlobPart[] = [];
  const central: Uint8Array<ArrayBuffer>[] = [];
  const total = entries.reduce((n, e) => n + (e.blob?.size ?? 0), 0);
  let offset = 0;
  let read = 0;
  for (const entry of entries) {
    const name = new TextEncoder().encode(entry.path);
    const size = entry.blob?.size ?? 0;
    const crc = entry.blob ? await crcOf(entry.blob) : 0;
    read += size;
    progress?.(read, total);
    const { time, date } = dosTime(entry.modified ?? new Date());
    const big = size >= FOUR_GB || offset >= FOUR_GB;
    // ZIP64's extra field: the sizes in the local header; sizes and offset in the central one.
    const extraLocal = big ? 20 : 0;
    const local = new Uint8Array(30 + name.length + extraLocal);
    const l = new DataView(local.buffer);
    l.setUint32(0, 0x04034b50, true);
    l.setUint16(4, big ? 45 : 20, true);
    l.setUint16(6, 0x0800, true); // the name is UTF-8
    l.setUint16(8, 0, true); // stored
    l.setUint16(10, time, true);
    l.setUint16(12, date, true);
    l.setUint32(14, crc, true);
    l.setUint32(18, big ? FOUR_GB : size, true);
    l.setUint32(22, big ? FOUR_GB : size, true);
    l.setUint16(26, name.length, true);
    l.setUint16(28, extraLocal, true);
    local.set(name, 30);
    if (big) {
      l.setUint16(30 + name.length, 0x0001, true);
      l.setUint16(32 + name.length, 16, true);
      l.setBigUint64(34 + name.length, BigInt(size), true);
      l.setBigUint64(42 + name.length, BigInt(size), true);
    }
    const extraCentral = big ? 28 : 0;
    const head = new Uint8Array(46 + name.length + extraCentral);
    const c = new DataView(head.buffer);
    c.setUint32(0, 0x02014b50, true);
    c.setUint16(4, big ? 45 : 20, true);
    c.setUint16(6, big ? 45 : 20, true);
    c.setUint16(8, 0x0800, true);
    c.setUint16(10, 0, true);
    c.setUint16(12, time, true);
    c.setUint16(14, date, true);
    c.setUint32(16, crc, true);
    c.setUint32(20, big ? FOUR_GB : size, true);
    c.setUint32(24, big ? FOUR_GB : size, true);
    c.setUint16(28, name.length, true);
    c.setUint16(30, extraCentral, true);
    c.setUint32(38, entry.path.endsWith("/") ? 0x10 : 0, true); // a folder
    c.setUint32(42, big ? FOUR_GB : offset, true);
    head.set(name, 46);
    if (big) {
      c.setUint16(46 + name.length, 0x0001, true);
      c.setUint16(48 + name.length, 24, true);
      c.setBigUint64(50 + name.length, BigInt(size), true);
      c.setBigUint64(58 + name.length, BigInt(size), true);
      c.setBigUint64(66 + name.length, BigInt(offset), true);
    }
    parts.push(local);
    if (entry.blob) parts.push(entry.blob);
    central.push(head);
    offset += local.length + size;
  }
  const centralSize = central.reduce((n, h) => n + h.length, 0);
  parts.push(...central);
  const big = offset >= FOUR_GB || entries.length >= 0xffff;
  if (big) {
    // The ZIP64 end of central directory, and where it is.
    const end64 = new Uint8Array(56 + 20);
    const e = new DataView(end64.buffer);
    e.setUint32(0, 0x06064b50, true);
    e.setBigUint64(4, 44n, true);
    e.setUint16(12, 45, true);
    e.setUint16(14, 45, true);
    e.setBigUint64(24, BigInt(entries.length), true);
    e.setBigUint64(32, BigInt(entries.length), true);
    e.setBigUint64(40, BigInt(centralSize), true);
    e.setBigUint64(48, BigInt(offset), true);
    e.setUint32(56, 0x07064b50, true);
    e.setBigUint64(64, BigInt(offset + centralSize), true);
    e.setUint32(72, 1, true);
    parts.push(end64);
  }
  const end = new Uint8Array(22);
  const d = new DataView(end.buffer);
  d.setUint32(0, 0x06054b50, true);
  d.setUint16(8, Math.min(entries.length, 0xffff), true);
  d.setUint16(10, Math.min(entries.length, 0xffff), true);
  d.setUint32(12, Math.min(centralSize, FOUR_GB), true);
  d.setUint32(16, Math.min(offset, FOUR_GB), true);
  parts.push(end);
  return new Blob(parts, { type: "application/zip" });
}

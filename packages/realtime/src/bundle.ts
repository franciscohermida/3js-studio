// Several things in one file, so a page asks for few: a JSON head, then the parts' bytes one after another, each named by where it lies.
//   the file: the head's length (u32), the head (JSON), the parts, each beginning on a multiple of 4 bytes from the head's end

/** Where a part lies: its first byte after the head, and its length. */
export type Part = [at: number, bytes: number];

/** Gathers parts, giving each its place, for a head that names them. */
export class BundleWriter {
  readonly #parts: Uint8Array[] = [];
  #at = 0;
  add(data: ArrayBufferView): Part {
    const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    const part: Part = [this.#at, bytes.byteLength];
    const pad = (4 - (bytes.byteLength % 4)) % 4;
    this.#parts.push(bytes, new Uint8Array(pad));
    this.#at += bytes.byteLength + pad;
    return part;
  }
  write(head: unknown): Uint8Array {
    let json = new TextEncoder().encode(JSON.stringify(head));
    if (json.byteLength % 4) json = new TextEncoder().encode(JSON.stringify(head) + " ".repeat(4 - (json.byteLength % 4)));
    const out = new Uint8Array(4 + json.byteLength + this.#at);
    new DataView(out.buffer).setUint32(0, json.byteLength, true);
    out.set(json, 4);
    let at = 4 + json.byteLength;
    for (const p of this.#parts) {
      out.set(p, at);
      at += p.byteLength;
    }
    return out;
  }
}

/** A bundle read: its head, and a part's bytes (a view, not a copy). */
export function readBundle<H>(file: Uint8Array): { head: H; part: (p: Part) => Uint8Array<ArrayBuffer> } {
  const n = new DataView(file.buffer, file.byteOffset, file.byteLength).getUint32(0, true);
  const head = JSON.parse(new TextDecoder().decode(file.subarray(4, 4 + n))) as H;
  return { head, part: ([at, bytes]) => new Uint8Array(file.buffer as ArrayBuffer, file.byteOffset + 4 + n + at, bytes) };
}

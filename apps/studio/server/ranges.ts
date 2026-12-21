// Parts of a file, for a Range request. Safari asks for a video's first two bytes before anything else, and doesn't play one whose
// server answers with the whole file; a page whose download broke off asks for the rest. A file from the public bucket is read there from
// the byte asked for (publicFiles.ts).

/** The bytes a single `bytes=` range asks for of a file this long, inclusive; null when it asks for none of them; undefined when it isn't one. */
export function rangeOf(header: string, size: number): [number, number] | null | undefined {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (!m[1] && !m[2])) return undefined;
  const from = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  const to = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  return from > to || from >= size ? null : [from, to];
}

/** Says in a response's headers which part of a file it holds, and its status: the whole (200), a part (206), or none there is (416). */
export function sayRange(headers: Headers, range: [number, number] | null | undefined, size: number): 200 | 206 | 416 {
  headers.set("accept-ranges", "bytes");
  if (range === undefined) {
    headers.set("content-length", String(size));
    return 200;
  }
  if (range === null) {
    headers.delete("content-length");
    headers.set("content-range", `bytes */${size}`);
    return 416;
  }
  headers.set("content-range", `bytes ${range[0]}-${range[1]}/${size}`);
  headers.set("content-length", String(range[1] - range[0] + 1));
  return 206;
}

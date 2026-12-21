// How a scene names a file: one of three kinds.
// - embedded: the bytes are in the scene, by the SHA-256 of their bytes (a Bitmap's image, materials/assets.ts);
// - in the project: a path relative to the project's root, `assets/volumes/steam.####.vdb`, # standing for the frame;
// - outside: a full path (a drive, a leading slash, a network share), allowed and marked, since it doesn't travel with the
//   project.
// Pure: no page, no server; the resolver (resolver.ts) reads what a reference names.

export type Reference = { kind: "embedded"; key: string } | { kind: "project"; path: string } | { kind: "outside"; path: string };

/** A full path on any system this studio runs on: from a drive (either slash), from `/`, or a network share's. */
export const isFullPath = (text: string) => /^[A-Za-z]:[\\/]/.test(text) || text.startsWith("/") || text.startsWith("\\\\");

/** An embedded file's key: the SHA-256 of its bytes, as the scene keeps its images. */
const EMBEDDED = /^[0-9a-f]{64}$/;

/** What a reference as typed or stored names; null for an empty one. */
export function referenceOf(text: string): Reference | null {
  const t = text.trim();
  if (!t) return null;
  if (EMBEDDED.test(t)) return { kind: "embedded", key: t };
  if (isFullPath(t)) return { kind: "outside", path: t.replaceAll("\\", "/") };
  // A project path as people type it: `./assets/x`, `assets\x`; never above the root.
  return { kind: "project", path: t.replaceAll("\\", "/").replace(/^(\.\/)+/, "") };
}

/**
 * `path` with its last run of # replaced by `frame`, at least as many digits, as boa-ray and V-Ray read a sequence's name
 * (`smoke.####.vdb` at 7 is `smoke.0007.vdb`; -5 is `smoke.-005.vdb`).
 */
export function framePath(path: string, frame: number): string {
  const end = path.lastIndexOf("#") + 1;
  if (!end) return path;
  let start = end;
  while (start > 0 && path[start - 1] === "#") start--;
  const n = Math.floor(frame);
  const digits = (n < 0 ? "-" : "") + String(Math.abs(n)).padStart(end - start - (n < 0 ? 1 : 0), "0");
  return path.slice(0, start) + digits + path.slice(end);
}

/** A project path's own steps, or why it isn't one (it climbs out of the root). */
export function projectPathProblem(path: string): string | null {
  return path.split("/").some((step) => step === "..") ? `${path} climbs out of the project: a project path stays inside it` : null;
}

/** A full path inside `root` as its path in the project; null when it is elsewhere. Letter case is ignored (Windows). */
export function insideProject(fullPath: string, root: string): string | null {
  const p = fullPath.replaceAll("\\", "/");
  const r = root.replaceAll("\\", "/").replace(/\/+$/, "");
  return p.toLowerCase().startsWith(`${r.toLowerCase()}/`) ? p.slice(r.length + 1) : null;
}

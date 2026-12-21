// What a folder holds as the file dialog shows it: folders, files, and numbered files gathered into one sequence
// (`steam.0224.vdb` … `steam.0232.vdb` as `steam.####.vdb`, 224 to 232), named as a scene names it, # for the frame's
// digits (references.ts framePath fills them). Pure: no page, no server.
import type { ProjectEntry } from "./resolver.ts";

/** The kinds a file field takes, by extension, as the dialog's Files of Type lists them. */
export const FILE_KINDS = {
  volumes: { label: "OpenVDB volumes (*.vdb)", one: "an OpenVDB file", many: "OpenVDB files", extensions: ["vdb"] },
  images: { label: "Images (*.png, *.jpg, *.exr, *.hdr, …)", one: "an image", many: "images", extensions: ["png", "jpg", "jpeg", "webp", "exr", "hdr", "tga", "tif", "tiff", "bmp"] },
  scenes: { label: "Scenes (*.3js, *.max)", one: "a scene", many: "scenes", extensions: ["3js", "max"] },
} as const;
export type FileKind = keyof typeof FILE_KINDS;

const extensionOf = (name: string) => (/\.([^./]+)$/.exec(name)?.[1] ?? "").toLowerCase();
/** Whether a file's name is of a kind (every file for none). */
export const ofKind = (name: string, kind: FileKind | null) => !kind || (FILE_KINDS[kind].extensions as readonly string[]).includes(extensionOf(name));

export type FolderItem = { kind: "folder"; path: string; name: string };
export type FileItem = { kind: "file"; path: string; name: string; size: number; modified: string };
export type SequenceItem = {
  kind: "sequence";
  /** The sequence's path, its frame's digits as # (`assets/volumes/steam.####.vdb`). */
  path: string;
  name: string;
  /** Its frames, in order. */
  frames: number[];
  first: number;
  last: number;
  /** Frames between the first and last that have no file. */
  missing: number;
  /** All its files' bytes. */
  size: number;
  /** When the newest of them changed. */
  modified: string;
};
export type DialogItem = FolderItem | FileItem | SequenceItem;

/** A name's frame number: its last run of digits before the extension (`steam.0224.vdb`: 0224), after a non-digit. */
const NUMBERED = /^(.*?\D)?(\d+)(\.[^.]+)$/;

/** Frames said short: `224–232`, with a count, and the gaps if any. */
export function framesText(item: Pick<SequenceItem, "first" | "last" | "frames" | "missing">): string {
  const count = `${item.frames.length} ${item.frames.length === 1 ? "frame" : "frames"}`;
  return `${item.first}–${item.last} (${count}${item.missing ? `, ${item.missing} missing` : ""})`;
}

/**
 * A folder's entries (one level, as the local server lists them) as the dialog shows them: folders first, then files of
 * `kind`, with two or more numbered alike (same name around the number, same extension) as one sequence. The number's
 * width is the fewest digits among them, which the frame fills to (`####` at 7 is 0007), so 0224 and 1000 stay one
 * sequence; numbers padded otherwise (07 beside 0007) keep to their own widths.
 */
export function dialogItems(entries: readonly ProjectEntry[], kind: FileKind | null, sequences = true): DialogItem[] {
  const folders: FolderItem[] = [];
  const files: FileItem[] = [];
  for (const e of entries) {
    const name = e.path.replace(/\/$/, "").split("/").pop() ?? e.path;
    if (e.kind === "folder") folders.push({ kind: "folder", path: e.path, name });
    else if (ofKind(name, kind)) files.push({ kind: "file", path: e.path, name, size: e.size ?? 0, modified: e.modified ?? "" });
  }
  if (!sequences) return [...folders, ...files];

  const groups = new Map<string, { prefix: string; ext: string; members: { file: FileItem; digits: string }[] }>();
  for (const file of files) {
    const m = NUMBERED.exec(file.name);
    if (!m) continue;
    const dir = file.path.slice(0, file.path.length - file.name.length);
    const key = `${dir}\n${m[1] ?? ""}\n${m[3]!.toLowerCase()}`;
    let group = groups.get(key);
    if (!group) groups.set(key, (group = { prefix: dir + (m[1] ?? ""), ext: m[3]!, members: [] }));
    group.members.push({ file, digits: m[2]! });
  }
  const gathered = new Set<FileItem>();
  const made: SequenceItem[] = [];
  for (const group of groups.values()) {
    // By width where numbers are padded unlike each other: those that fill to the narrowest go together, the rest by their own.
    const narrowest = Math.min(...group.members.map((m) => m.digits.length));
    const byWidth = new Map<number, typeof group.members>();
    for (const m of group.members) {
      const width = String(Number(m.digits)).padStart(narrowest, "0") === m.digits ? narrowest : m.digits.length;
      byWidth.set(width, [...(byWidth.get(width) ?? []), m]);
    }
    for (const [width, members] of byWidth) {
      if (members.length < 2) continue;
      const sorted = [...members].sort((a, b) => Number(a.digits) - Number(b.digits));
      const frames = sorted.map((m) => Number(m.digits));
      const first = frames[0]!;
      const last = frames.at(-1)!;
      const path = `${group.prefix}${"#".repeat(width)}${group.ext}`;
      made.push({
        kind: "sequence",
        path,
        name: path.split("/").pop()!,
        frames,
        first,
        last,
        missing: last - first + 1 - new Set(frames).size,
        size: sorted.reduce((sum, m) => sum + m.file.size, 0),
        modified: sorted.map((m) => m.file.modified).sort().at(-1) ?? "",
      });
      for (const m of members) gathered.add(m.file);
    }
  }
  const items: (FileItem | SequenceItem)[] = [...files.filter((f) => !gathered.has(f)), ...made].sort((a, b) => a.name.localeCompare(b.name));
  return [...folders, ...items];
}

/** A size as people read it: 92.6 MB. */
export function sizeText(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = bytes;
  let k = -1;
  while (v >= 1000 && k < units.length - 1) {
    v /= 1000;
    k++;
  }
  return `${v < 100 ? v.toFixed(1) : Math.round(v)} ${units[k]}`;
}

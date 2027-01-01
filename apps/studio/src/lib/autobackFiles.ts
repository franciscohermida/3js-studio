// What a project's autoback/ folder holds, as plain functions: how a copy is named, which are let go, and what is said of them
// beside them. No page in it: the local server asks it too, for what may be removed (projectsPlugin.ts).
//
// Every file there belongs to one session, which one tab has open, and only that tab's browser writes or removes it. So a folder
// shared by browsers or machines needs no agreement between them: no list in common, no lock, no clock compared.
import type { SceneLine } from "./keeping.ts";

export const AUTOBACK = "autoback";
/** The folder in it of what is said of each scene, a file each: its line in Recover Scene, and what was written here. */
export const ABOUT = "about";
/** How many copies a scene keeps, the newest. */
export const KEEP_BACKS = 3;

/**
 * "chair 2026-12-22 14.32.05 (mjh2k1ab-x7f3qz 7).3js": the scene and when, for a person; which session it is of, whatever the scene
 * is called, and which of its copies. The number alone orders them: a clock set back, or summer time's end, would put the time out of order.
 */
const COPY = /^([^\\/:*?"<>|]+) (\d{4}-\d\d-\d\d \d\d\.\d\d\.\d\d) \(([a-z0-9]+-[a-z0-9]+) (\d{1,12})\)\.3js$/;
const LINE = /^([a-z0-9]+-[a-z0-9]+)\.json$/;
const two = (n: number) => String(n).padStart(2, "0");
/**
 * A scene's name as a file's may begin: without what a disk doesn't take in a name, nor what Chrome doesn't in a folder the person
 * picked (measured, character by character): what isn't seen (a soft hyphen, a zero-width space, the joiner in an emoji of several),
 * a space, a dot or a "~" at the start, and Windows' own names (con, nul) before a dot.
 */
const fileable = (name: string): string =>
  name
    .replace(/[\\/:*?"<>|\p{Cc}]+/gu, "-")
    .replace(/[\p{Cf}\p{Cs}\p{Noncharacter_Code_Point}]/gu, "")
    .normalize("NFC")
    .replace(/^[\s.~]+/u, "")
    .replace(/^(con|prn|aux|nul|com\d|lpt\d|clock\$|conin\$|conout\$)\./i, "$1-");
/** A name of whole characters (an emoji cut in two is written as another name than the one asked for), short enough for any disk. */
function shortened(name: string): string {
  let out = "";
  for (const { segment } of new Intl.Segmenter().segment(name)) {
    if (new TextEncoder().encode(out + segment).length > 120) break;
    out += segment;
  }
  return out;
}
export function backName(scene: string, id: string, n: number, at = new Date()): string {
  // One opened from a copy isn't named after both.
  const plain = COPY.exec(`${scene}.3js`)?.[1] ?? scene;
  const name = shortened(fileable(plain)).trim() || "Untitled";
  return `${name} ${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}.${two(at.getMinutes())}.${two(at.getSeconds())} (${id} ${n}).3js`;
}
/** Which session a file there is a copy of, which of its copies, and what the scene was called; null for any other file. */
export function backOf(file: string): { id: string; n: number; scene: string } | null {
  const m = COPY.exec(file);
  return m && { scene: m[1]!, id: m[3]!, n: Number(m[4]) };
}
/** Whether a path in a project is a copy's, or what is said of one: all that may be removed from the folder. */
export function isBackPath(path: string): boolean {
  const [folder, name = "", inner] = path.split("/");
  return folder === AUTOBACK && (inner === undefined ? !!backOf(name) : name === ABOUT && LINE.test(inner) && path.split("/").length === 3);
}

/** A copy as it was written: one that differs since was saved over or renamed by a person, and is theirs. No time: it was only begun. */
interface Written {
  name: string;
  size: number;
  modified?: string;
}
/** What is said of a scene there: the line of its last copy that landed, and the copies written, by number. */
export type Backed = SceneLine & { files: Record<number, Written> };
/** A file of the folder, as its backend lists it. */
export interface There {
  name: string;
  size?: number;
  modified?: string;
}

/** What a scene's file in about/ says; null when it can't be read. */
export function readAbout(text: string): Backed | null {
  try {
    const said = JSON.parse(text) as Backed | null;
    return said && typeof said === "object" && said.files && typeof said.files === "object" ? said : null;
  } catch {
    return null;
  }
}
export const writeAbout = (said: Backed): string => `${JSON.stringify(said, null, 2)}\n`;

/** A session's copies among what the folder holds, newest first. */
export const copiesOf = (id: string, there: readonly There[]): (There & { n: number })[] =>
  there
    .flatMap((f) => {
      const back = backOf(f.name);
      return back?.id === id ? [{ ...f, n: back.n }] : [];
    })
    .sort((a, b) => b.n - a.n);

/** Whether a file is the one of a name (a disk may write an accent as a character of its own). */
export const isNamed = (f: There, name: string | undefined): boolean => f.name.normalize("NFC") === name;
/** Whether a copy is still as it was written here. A disk may keep times to two seconds only. */
const asWritten = (f: There, was: Written | undefined): boolean =>
  !!was && isNamed(f, was.name) && f.size === was.size && (was.modified === undefined || f.modified === was.modified || Math.abs(Date.parse(f.modified ?? "") - Date.parse(was.modified)) <= 2000);

/**
 * Which of a session's copies go, for it to keep its newest few (none when it is let go whole), and which stay. Only a file written here,
 * by its exact name, and unchanged since goes, or an empty one, left by a page that went as it wrote it, once there is a later copy.
 */
export function tidy(id: string, said: Backed, there: readonly There[], keep = KEEP_BACKS): { remove: string[]; files: Record<number, Written> } {
  const all = copiesOf(id, there);
  const ours = all.filter((f) => !!f.size && asWritten(f, said.files[f.n]));
  const stay = ours.slice(0, keep);
  const cut = all.filter((f) => f.size === 0 && isNamed(f, said.files[f.n]?.name) && (!keep || f.n < (ours[0]?.n ?? 0)));
  return { remove: [...ours.slice(keep), ...cut].map((f) => f.name), files: Object.fromEntries(stay.map((f) => [f.n, said.files[f.n]!])) };
}

/** Whether a copy's bytes are all there: a `.3js` is a zip, which ends in its table's own end. A write cut short, or a file still coming from another machine, doesn't. */
export const isWhole = (bytes: Uint8Array): boolean => bytes.length >= 22 && [0x50, 0x4b, 0x05, 0x06].every((b, k) => bytes[bytes.length - 22 + k] === b);

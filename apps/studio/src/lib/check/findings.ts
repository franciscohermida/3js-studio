// What a check found, in words for someone who doesn't model: a line for each object, what is wrong and what it leads to, the
// worst first. Which of what was measured (shapes.ts, collect.ts) is worth a line is decided here, and nothing else is: a list
// full of what was meant is worse than none.
import type { Snapshot } from "./collect.ts";
import type { Faces, Rim } from "./faults.ts";
import type { ShapesFound } from "./shapes.ts";

type Vec3 = [number, number, number];

/** Each kind's heading, in the order a person would want to know: what is missing, what looks wrong, what may, what only weighs. */
export const KINDS = {
  nothing: "Shows nothing",
  failed: "Couldn't be made",
  pictures: "Pictures not found",
  views: "Materials not drawn as set",
  holes: "Holes",
  faces: "Faces turned the wrong way",
  flicker: "Flickering",
  through: "Going through each other",
  floating: "Floating",
  render: "Different in a render",
  open: "Open on one side",
  small: "Small leftovers",
  heavy: "Heavy",
  gltf: "Different in a .glb",
} as const;
export type Kind = keyof typeof KINDS;

export type Fix = "flip" | "cap" | "delete";
export const FIXES: Record<Fix, { label: string; does: string }> = {
  flip: { label: "Turn it round", does: "Adds a Normal modifier that flips its faces. One undo." },
  cap: { label: "Close it", does: "Adds a Cap Holes modifier. One undo." },
  delete: { label: "Delete the copy", does: "Deletes the second of the two. One undo." },
};

export interface Finding {
  /** The same from check to check, for what is ignored. */
  key: string;
  kind: Kind;
  /** The objects a click selects, by id; none for what no object is known to have. */
  objects: string[];
  /** Whose line it is. */
  title: string;
  what: string;
  /** What it leads to, and what to do where nothing here can. */
  leads: string;
  /** Where on it, in the scene's units and three.js's axes: a place, edges (six numbers each) and faces (nine each). */
  where?: { at: Vec3; edges?: number[]; triangles?: number[] };
  fix?: Fix;
}

export interface Report {
  findings: Finding[];
  /** What weighs most, whether or not it is too much: objects as places in the snapshot. */
  weighs: { triangles: number; pictures: number; byTriangles: Weight[]; byPictures: Weight[] };
  checked: number;
  /** What was seen and taken for meant or for too small to see, in words. */
  passed: string[];
}
export interface Weight {
  id: string;
  name: string;
  amount: number;
}

/** Shares of an object's own surface under which a fault of it can't be seen. */
const SEEN = { hole: 0.005 ** 2, turned: 0.001, folded: 0.005, inward: 0.01, against: 0.01 };
/** Faces with no area are worth a word from this share of an object's. */
const EMPTY = 0.05;
/** Shares of the scene's usual size: how large a thing, how deep, how wide a shared patch has to be for it to show. */
const SHOWS = { thing: 0.03, depth: 0.003, patch: 0.02 };
/** An object this heavy, and this much of all there is; a picture this large on the graphics card, and all of them together. */
const HEAVY = { triangles: 500_000, share: 0.2, picture: 170e6, pictures: 1.5e9 };

export function findingsOf(snap: Snapshot, shapes: ShapesFound): Report {
  const { objects } = snap;
  const findings: Finding[] = [];
  const say = (kind: Kind, on: number[], what: string, leads: string, more: Partial<Finding> = {}) => {
    const names = on.map((o) => objects[o]!.name);
    findings.push({ key: `${kind}:${on.map((o) => objects[o]!.id).join("+")}:${more.key ?? ""}`, kind, objects: on.map((o) => objects[o]!.id), title: names.length > 2 ? `${names[0]} and ${names.length - 1} more` : names.join(" and "), what, leads, ...(more.where && { where: more.where }), ...(more.fix && { fix: more.fix }), ...(more.title && { title: more.title }) });
  };
  const inside = (o: number) => (objects[o]!.placed ? " It is in the scene placed here: open that file to mend it." : "");

  for (const { object, why } of snap.nothing) say("nothing", [object], "It is in the scene, and nothing of it shows.", why || "It has no faces. Delete it, or undo what emptied it.");
  for (const { object, what, why } of snap.failed) say("failed", [object], `${what} failed.`, sentence(why), { key: what });

  // One picture not there is one thing to find, however many materials want it.
  const lost = new Map<string, { why: string; on: Set<number>; materials: Set<string>; name: string }>();
  for (const m of snap.materials)
    for (const p of m.missing) {
      const key = p.file || p.name;
      const known = lost.get(key) ?? { why: p.why, on: new Set(), materials: new Set(), name: p.file ? p.file.split(/[\\/]/).pop()! : p.name };
      for (const o of m.on) known.on.add(o);
      known.materials.add(m.name);
      lost.set(key, known);
    }
  for (const [key, { why, on, materials, name }] of lost)
    say("pictures", [...on], why === "empty" ? `The map ${name} has no picture chosen.` : why === "unreadable" ? `The picture ${name} is there and can't be read.` : `The picture ${name} isn't where the scene says.`, `${list([...materials])} ${materials.size === 1 ? "shows" : "show"} a plain colour in its place. ${why === "empty" ? "Choose one, or take the map away." : "Put the file back, or choose another in the map."}`, { key });
  for (const [names, why] of [[snap.files.missing, "aren't in the project folder"], [snap.files.unreadable, "can't be read by the browser"]] as const)
    if (names.length) findings.push({ key: `pictures:file:${why}`, kind: "pictures", objects: [], title: names.length === 1 ? names[0]! : `${names.length} pictures of the opened file`, what: names.length === 1 ? why.replace("aren't", "It isn't").replace("can't", "It can't") + "." : `${list(names, 6)} ${why}.`, leads: "What wears them shows a plain colour. File, Project Folder says where to look." });

  for (const m of snap.materials) {
    if (m.views.length) say("views", m.on, `It leaves out ${list(m.views)}.`, m.views.some((v) => v.includes("mistake")) ? "It shows bright pink there, or the code as it last worked. The Slate Material Editor says which line." : "It shows a plain colour there, in the views and in a render.", { key: m.name, title: m.name });
    if (m.render.length) say("render", m.on, `${snap.renderer} leaves out ${list(m.render)}.`, "A render shows a plain colour there, where the views show the map.", { key: m.name, title: m.name });
    if (m.gltf.length) say("gltf", m.on, sentence(m.gltf[0]!) + (m.gltf.length > 1 ? ` And ${m.gltf.length - 1} more.` : ""), "Only a .glb exported from here has it so: the views and a render don't change.", { key: m.name, title: m.name });
  }

  // The size of the scene's larger things, which a view of it is framed by: a ground a kilometre wide left out, and a case of four
  // hundred small books not taken for a book.
  const sizes = shapes.sizes.filter((s) => s > 0).sort((a, b) => a - b);
  const at = (share: number) => sizes[Math.floor(share * (sizes.length - 1))] ?? 0;
  const usual = Math.max(at(0.9), at(0.98) / 2);
  const passed = { sheets: 0, tubes: 0, small: 0, joints: 0, near: 0 };

  /** Those inside out: standing on a floor they share its plane from within, which turning them round mends too. */
  const insideOut = new Set<number>();
  for (const { on, open, faults: f } of shapes.surfaces) {
    const all = [...new Set(on.map((o) => o.object))], first = all[0]!;
    // The same shape in several places is one fault, and mended in one.
    const same = all.length > 1 ? ` The same in ${all.length} objects of this shape.` : "";
    const area = shapes.areas[first]!, whole = objects[first]!;
    const part = String(on[0]!.part);
    const only = !whole.placed && snap.shapes.objects[first]!.parts.length === 1;
    const where = (x: Rim | Faces) => ("edges" in x ? { at: x.at, edges: x.edges } : { at: x.at, triangles: x.triangles });
    const large = f.holes.filter((h) => h.area >= SEEN.hole * area), mouths = f.mouths.filter((h) => h.area >= SEEN.hole * area && h.bent < 0.1);
    passed.small += f.holes.length - large.length + f.mouths.length - mouths.length;
    const holes = large.filter((h) => !h.room), doors = large.filter((h) => h.room);
    // Cap Holes closes every opening there is: only where each of them is one of these is it what the line says.
    const cap = only && !f.sheets && !f.tubes && open === holes.length;
    if (holes.length)
      say("holes", all, `${holes.length === 1 ? "There is a hole in its surface," : `There are ${holes.length} holes in its surface, the largest`} about ${across(holes[0]!.area)} across.`, `You see into it, or through it, and light gets in. ${cap ? "Cap Holes, in the Modify tab, closes it." : "An Edit Poly's Cap closes one opening alone."}${same}${inside(first)}`, {
        key: part,
        where: { at: holes[0]!.at, edges: holes.flatMap((h) => h.edges) },
        ...(cap && { fix: "cap" as const }),
      });
    if (doors.length)
      say("open", all, `Its faces look in, as a room's do, and it has ${doors.length === 1 ? "an opening" : `${doors.length} openings, the largest`} about ${across(doors[0]!.area)} across.`, `Fine for a door or a window. If it is no room, it is inside out and has a hole.${same}${inside(first)}`, { key: `room${part}`, where: { at: doors[0]!.at, edges: doors.flatMap((h) => h.edges) } });
    if (mouths.length)
      say("open", all, `It is closed but for one side, about ${across(mouths[0]!.area)} across.`, `Fine for a cup or a shade. If it should be solid, a side is missing: add Cap Holes in the Modify tab.${same}${inside(first)}`, { key: part, where: { at: mouths[0]!.at, edges: mouths.flatMap((h) => h.edges) } });

    const inward = f.inward.filter((x) => x.area >= SEEN.inward * area);
    if (inward.length) {
      const entire = inward.length === f.pieces;
      if (entire) for (const o of all) insideOut.add(o);
      say("faces", all, entire ? "It is inside out: every face looks in." : `${inward.length === 1 ? "A part of it is" : `${inward.length} parts of it are`} inside out.`, `It can look right here, and black or see-through in a render, a game or a .glb.${same}${entire && only ? " A Normal modifier with Flip Normals turns it round." : " Turn those faces with an Edit Poly's Flip."}${inside(first)}`, { key: `in${part}`, where: { at: inward[0]!.at, triangles: inward.flatMap((x) => x.triangles) }, ...(entire && only && { fix: "flip" as const }) });
    }
    const faces: [Faces | null, number, string, string, string][] = [
      [f.turned, SEEN.turned, "looks the other way from the rest", "look the other way from the rest", "Dark patches in a render, and holes in a game that draws one side. Turn them with an Edit Poly's Flip."],
      [f.against, SEEN.against, "is lit as if it looked the other way", "are lit as if they looked the other way", "It is shaded wrongly, black in some renders. A Smooth modifier works the shading out again."],
      [f.folded, SEEN.folded, "is folded flat onto the one beside it", "are folded flat onto the ones beside them", "A dark or flickering patch where they lie. Delete the face that lies over the other."],
    ];
    for (const [x, least, one, many, leads] of faces) {
      if (!x) continue;
      if (x.area < least * area) passed.small += x.count;
      else say("faces", all, x.count === 1 ? `A face ${one}.` : `${count(x.count)} faces ${many}.`, leads + same + inside(first), { key: one + part, where: where(x) });
    }
    if (f.empty && f.empty.count >= EMPTY * whole.triangles) say("small", all, `${f.empty.count === 1 ? "A face has" : `${count(f.empty.count)} faces have`} no size.`, `Nothing shows: they only weigh, and can leave a dark speck in a render. A Weld on an Edit Poly's vertices takes them out.${same}${inside(first)}`, { key: `empty${part}`, where: { at: f.empty.at } });
    else passed.small += f.empty?.count ?? 0;
    // A crack this narrow is where a long edge meets two short ones, as a Boolean leaves them: nothing is seen through it.
    if (f.seams) passed.small++;
  }
  passed.sheets = shapes.sheets;
  passed.tubes = shapes.tubes;

  for (const [a, b] of shapes.doubled)
    // Two that part when the scene moves only meet here at this moment.
    if (objects[a]!.moves !== objects[b]!.moves) passed.near++;
    else say("flicker", [a, b], "The same object twice, in the same place.", "It weighs twice, and shimmers where its material can be seen through. Delete one of them.", { key: "twice", fix: "delete" });
  const told = new Set<string>();
  const pairOf = (a: number, b: number) => [a, b].sort((x, y) => x - y).join();
  for (const { between, at, area } of shapes.flicker) {
    if (Math.sqrt(area) < SHOWS.patch * usual || between.some((o) => insideOut.has(o))) passed.near++;
    // Told once: where two overlap a little, they share a plane and go into each other at one place.
    else told.add(pairOf(...between)), say("flicker", between, `Two of their faces lie in one place, over about ${across(area)} across.`, "The two flicker through each other as the view moves. Move one a little, or make it larger or smaller than the other.", { where: { at } });
  }

  // What goes in deepest says it for the two of them.
  for (const c of [...shapes.crossing].sort((a, b) => b.depth - a.depth)) {
    const pair = pairOf(c.object, c.into);
    const [own, other] = c.sizes, alike = !snap.shapes.objects[c.object]!.bare && shapes.looks[c.object] === shapes.looks[c.into];
    const shows = Math.min(own, other) >= SHOWS.thing * usual && c.depth >= SHOWS.depth * usual && c.depth >= 0.005 * Math.min(own, other);
    const sunk = c.share >= 0.25 && c.depth >= 0.08 * own;
    if (!c.apart || alike || !shows || !(c.through || sunk) || (snap.shapes.objects[c.into]!.clear && !c.through)) {
      if (!told.has(pair)) passed.joints++;
      told.add(pair);
      continue;
    }
    if (told.has(pair)) continue;
    told.add(pair);
    // The smaller goes through the larger, whichever was measured in which.
    const on = c.through && c.share <= 0.95 && own > other ? [c.into, c.object] : [c.object, c.into], [a, b] = on.map((o) => objects[o]!.name);
    say("through", on, c.share > 0.95 ? `${a} is wholly inside ${b}.` : c.through ? `${a} goes through ${b}.` : `${a} is sunk ${length(c.depth)} into ${b}.`, c.share > 0.95 ? "It can't be seen there. Move it out, or delete it." : "Two solid things in one place look wrong up close. Move one of them.", { where: { at: c.at } });
  }
  for (const f of shapes.floating) {
    const meant = f.stands || f.gap < 0.01 * f.size || f.gap < 0.001 * usual || f.gap > (f.apart ? 0.5 : 1) * f.size;
    if (meant) passed.near++;
    else say("floating", f.objects, `${f.objects.length === 1 ? "It touches" : "They touch"} nothing: the nearest thing is ${length(f.gap)} away.`, "It looks as if it hangs in the air, and its shadow comes loose from it. Move it until it touches.", { where: { at: f.ends[0], edges: f.ends.flat() } });
  }

  const triangles = objects.reduce((n, o) => n + o.triangles, 0), pictures = snap.pictures.reduce((n, p) => n + p.bytes, 0);
  for (const [o, { triangles: own }] of objects.entries())
    if (own >= HEAVY.triangles && own >= HEAVY.share * triangles) say("heavy", [o], `It draws ${count(own)} triangles, ${percent(own / triangles)} of the scene's.`, "The views and a game slow down for it. An Optimize modifier, or less smoothing, makes it lighter.", { key: "triangles" });
  for (const p of snap.pictures) if (p.bytes >= HEAVY.picture) say("heavy", p.on, `Its picture ${p.name} is ${p.width} × ${p.height}: ${megabytes(p.bytes)} on the graphics card.`, "Several this large fill a graphics card, however small their files. Half the width is a quarter of it.", { key: p.name });
  if (pictures >= HEAVY.pictures) findings.push({ key: "heavy:pictures", kind: "heavy", objects: [], title: "All pictures together", what: `They take ${megabytes(pictures)} on the graphics card.`, leads: "A phone or an older computer may not open the scene. Make the largest ones smaller, below." });

  // Two lines of one key (two materials of one name on the same objects) are still two to ignore.
  const keys = new Map<string, number>();
  for (const f of findings) {
    const n = (keys.get(f.key) ?? 0) + 1;
    keys.set(f.key, n);
    if (n > 1) f.key += `#${n}`;
  }

  const order = Object.keys(KINDS);
  const top = (of: "triangles" | "pictures") => objects.map((o) => ({ id: o.id, name: o.name, amount: o[of] })).filter((o) => o.amount > 0).sort((a, b) => b.amount - a.amount).slice(0, 20);
  const amount = (n: number, one: string, many: string) => (n ? [`${count(n)} ${n === 1 ? one : many}`] : []);
  return {
    findings: findings.map((f, k) => ({ f, k })).sort((a, b) => order.indexOf(a.f.kind) - order.indexOf(b.f.kind) || a.k - b.k).map(({ f }) => f),
    weighs: { triangles, pictures, byTriangles: top("triangles"), byPictures: top("pictures") },
    checked: objects.length,
    passed: [
      ...amount(passed.sheets, "open sheet, as a wall, a leaf or a cloth is", "open sheets, as a wall, a leaf or a cloth is"),
      ...amount(passed.tubes, "tube open at its ends", "tubes open at their ends"),
      ...amount(shapes.filled, "opening something stands in, or a room's own", "openings something stands in, or a room's own"),
      ...amount(passed.joints, "pair joined by going into each other", "pairs joined by going into each other"),
      ...amount(passed.near + shapes.sameButUnseen, "gap or shared face too small to see, or hidden", "gaps or shared faces too small to see, or hidden"),
      ...amount(passed.small, "fault in a surface too small to see", "faults in a surface too small to see"),
      ...amount(shapes.dense.length, "object too dense to hold against the others", "objects too dense to hold against the others"),
      ...amount(snap.hidden, "hidden object, not looked at", "hidden objects, not looked at"),
    ],
  };
}

const sentence = (s: string) => {
  const t = s.trim();
  return t ? t[0]!.toUpperCase() + t.slice(1) + (/[.!?]$/.test(t) ? "" : ".") : "";
};
const list = (names: string[], most = 3) => (names.length > most ? `${names.slice(0, most).join(", ")} and ${names.length - most} more` : names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : (names[0] ?? ""));
export const count = (n: number) => Math.round(n).toLocaleString("en-US");
const percent = (n: number) => `${Math.round(100 * n)} %`;
export const megabytes = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${Math.round(n / 1e6)} MB` : `${Math.max(1, Math.round(n / 1e3))} kB`);
/** A length given in metres, in the unit a person would say it in. */
const length = (m: number) => (m >= 1 ? `${+m.toFixed(1)} m` : m >= 0.01 ? `${Math.round(100 * m)} cm` : m >= 0.001 ? `${Math.round(1000 * m)} mm` : "less than 1 mm");
const across = (area: number) => length(Math.sqrt(area));

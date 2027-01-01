// A scene kept as text (`.scene.json`) written again so that only what changed is another: its lines, its spacing and its numbers stay
// as whoever wrote the file has them, and a difference of the two files shows the edit. The installed studio saves by it, and the
// development server's own writes (vite.config.ts).

/** A value on one line, spaced as people write it: `[1, 2]`, `{ "a": 1 }`. */
function oneLine(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(oneLine).join(", ")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value).filter(([, v]) => v !== undefined);
    return entries.length ? `{ ${entries.map(([k, v]) => `${JSON.stringify(k)}: ${oneLine(v)}`).join(", ")} }` : "{}";
  }
  return JSON.stringify(value) ?? "null";
}

/** JSON as people's tools write it: two-space indents, and an array or object that fits on a line (a point, a params block) kept on one. */
export function compactJson(value: unknown, indent = ""): string {
  const inline = oneLine(value);
  if (value === null || typeof value !== "object" || inline.length + indent.length <= 110) return inline;
  const next = `${indent}  `;
  if (Array.isArray(value)) return `[\n${value.map((v) => next + compactJson(v, next)).join(",\n")}\n${indent}]`;
  return `{\n${Object.entries(value).filter(([, v]) => v !== undefined).map(([k, v]) => `${next}${JSON.stringify(k)}: ${compactJson(v, next)}`).join(",\n")}\n${indent}}`;
}

/** Where a value lies in a text, [start, end), and what is in it: `from` is where an object's member begins, its key first. */
interface Lies {
  start: number;
  end: number;
  members?: Map<string, Lies & { from: number }>;
  items?: Lies[];
}

/** Where everything lies in the text of a JSON value, which is known to be one. */
function lay(text: string): Lies {
  let i = 0;
  const space = () => {
    while (text.charCodeAt(i) <= 32) i++;
  };
  const string = () => {
    for (i++; text[i] !== '"'; i++) if (text[i] === "\\") i++;
    i++;
  };
  const value = (): Lies => {
    space();
    const start = i;
    const c = text[i];
    if (c === "{") {
      const members = new Map<string, Lies & { from: number }>();
      i++;
      for (space(); text[i] !== "}"; space()) {
        const from = i;
        string();
        const key = JSON.parse(text.slice(from, i)) as string;
        space();
        i++;
        members.set(key, { from, ...value() });
        space();
        if (text[i] === ",") i++;
      }
      return { start, end: ++i, members };
    }
    if (c === "[") {
      const items: Lies[] = [];
      i++;
      for (space(); text[i] !== "]"; space()) {
        items.push(value());
        space();
        if (text[i] === ",") i++;
      }
      return { start, end: ++i, items };
    }
    if (c === '"') string();
    else while (i < text.length && !/[\s,\]}]/.test(text[i]!)) i++;
    return { start, end: i };
  };
  return value();
}

function alike(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || !a || !b || Array.isArray(a) !== Array.isArray(b)) return false;
  const [x, y] = [Object.keys(a), Object.keys(b)];
  // In the same order: a scene's objects are listed in theirs.
  return x.length === y.length && x.every((k, n) => k === y[n] && alike((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

/**
 * The new JSON written into the old text: what is unchanged keeps its text exactly as it was, down to a single number in a list; what is
 * new is written as `compactJson` does, or all on one line where the whole file is. No old text, or one that isn't JSON: written anew.
 */
export function rewriteJson(old: string | null, next: unknown): string {
  // As it will be read: without what is undefined.
  const wanted = JSON.parse(JSON.stringify(next)) as unknown;
  const anew = () => `${compactJson(wanted)}\n`;
  if (old === null) return anew();
  // The mark some editors begin a file with is no part of the JSON, and stays.
  if (old.startsWith("\uFEFF")) return `\uFEFF${rewriteJson(old.slice(1), next)}`;
  const text = old;
  let before: unknown;
  try {
    before = JSON.parse(text);
  } catch {
    return anew();
  }
  const print = text.trimEnd().includes("\n") ? compactJson : /": /.test(text) ? oneLine : (value: unknown) => JSON.stringify(value);
  const colon = /"\s*:(\s*)/.exec(text)?.[1] ?? " ";
  /** The spaces a line begins with, where something stands first on it; null where something is before it. */
  const indentAt = (at: number) => /(?:^|\n)([ \t]*)$/.exec(text.slice(text.lastIndexOf("\n", at - 1) < 0 ? 0 : text.lastIndexOf("\n", at - 1), at))?.[1] ?? null;
  /** The parts of a list put together again, with the spaces that stood between them. */
  const joined = (at: Lies, was: { from: number; end: number }[], parts: { text: string; was: number }[]): string => {
    const first = text.slice(at.start + 1, was[0]!.from);
    const between = was[1] ? text.slice(was[0]!.end, was[1].from) : `,${first}`;
    let out = text[at.start]! + first;
    parts.forEach((part, k) => {
      const had = k && part.was > 0 && parts[k - 1]!.was === part.was - 1;
      out += (k ? (had ? text.slice(was[part.was - 1]!.end, was[part.was]!.from) : between) : "") + part.text;
    });
    return out + text.slice(was.at(-1)!.end, at.end);
  };
  const written = (at: Lies, was: unknown, now: unknown, indent: string): string => {
    if (alike(was, now)) return text.slice(at.start, at.end);
    const whole = () => print(now, indent);
    if (at.members?.size && now && typeof now === "object" && !Array.isArray(now)) {
      const had = [...at.members.keys()];
      const keys = Object.keys(now);
      const kept = keys.filter((k) => at.members!.has(k));
      // In another order, or with nothing left of it, it is another object.
      if (!kept.length || kept.join("\0") !== had.filter((k) => k in now).join("\0")) return whole();
      const inside = indentAt(at.members.get(had[0]!)!.from) ?? indent;
      const parts = keys.map((k) => {
        const m = at.members!.get(k);
        const value = (now as Record<string, unknown>)[k];
        return m ? { text: text.slice(m.from, m.start) + written(m, (was as Record<string, unknown>)[k], value, inside), was: had.indexOf(k) } : { text: `${JSON.stringify(k)}:${colon}${print(value, inside)}`, was: -1 };
      });
      return joined(at, [...at.members.values()], parts);
    }
    if (at.items?.length && Array.isArray(now) && now.length) {
      const items = at.items;
      const then = was as unknown[];
      const inside = indentAt(items[0]!.start) ?? indent;
      let head = 0;
      while (head < items.length && head < now.length && alike(then[head], now[head])) head++;
      let tail = 0;
      while (tail < items.length - head && tail < now.length - head && alike(then[items.length - 1 - tail], now[now.length - 1 - tail])) tail++;
      const same = items.length === now.length;
      const parts = now.map((value: unknown, k) => {
        const from = k < head || same ? k : k >= now.length - tail ? k - now.length + items.length : -1;
        return { text: from < 0 ? print(value, inside) : written(items[from]!, then[from], value, inside), was: from };
      });
      return joined(at, items.map((i) => ({ from: i.start, end: i.end })), parts);
    }
    return whole();
  };
  const at = lay(text);
  return text.slice(0, at.start) + written(at, before, wanted, "") + text.slice(at.end);
}

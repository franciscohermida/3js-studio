// The modelling guide (docs/modelling) as agents get it, from one set of files: a skill (MCP's Skills extension, what
// mcpModern.ts serves) for a client that loads those, and the `modelling_guide` tool for every other. The rules and the
// index come at once, a feature's note only when asked for. No file system and no bundler here: the page and the Worker
// bundle the files, the dev server reads them, and each passes them in.

/** The guide's files by their path in docs/modelling: SKILL.md, categories.md and notes/<name>.md. */
export type GuideFiles = Record<string, string>;

/** Whether a file of docs/modelling is the agent's to read; the rest (README.md, brief-template.md) is for who keeps it. */
export const isGuideFile = (path: string): boolean => path === "SKILL.md" || path === "categories.md" || /^notes\/[a-z0-9-]+\.md$/.test(path);

/** The same bytes wherever they are read: a checkout on Windows may hold CRLF, and a skill's files are known by their digest. */
const text = (raw: string) => raw.replaceAll("\r\n", "\n");

/** SKILL.md's frontmatter (one `key: value` a line) and what follows it. */
function parts(raw: string): { frontmatter: { name: string; description: string; [key: string]: string }; body: string } {
  const found = /^---\n([\s\S]*?)\n---\n+/.exec(text(raw));
  const fields = Object.fromEntries((found?.[1] ?? "").split("\n").map((line) => [line.slice(0, line.indexOf(":")), line.slice(line.indexOf(":") + 1).trim()]));
  if (!found || !fields.name || !fields.description) throw new Error("docs/modelling/SKILL.md needs a frontmatter with a name and a description.");
  return { frontmatter: { ...fields, name: fields.name, description: fields.description }, body: text(raw).slice(found[0].length) };
}

// ---- The tool -------------------------------------------------------------------------------------------------------

export const GUIDE_TOOL = {
  name: "modelling_guide",
  description:
    "How to model well here: the rules and an index of technique notes. Read it once before you model, unless you loaded it as a skill. `note` gives one note by its name in the index (\"glass\", \"soft-goods\"): read it when your model has that feature.",
  inputSchema: { type: "object", properties: { note: { type: "string" } } },
} as const;

/** modelling_guide's answer: the rules and the index, or one note by its name ("stitching", or its path in the index). */
export function readGuide(files: GuideFiles, note?: unknown): { content: { type: "text"; text: string }[]; isError?: boolean } {
  const wanted = typeof note === "string" ? note.trim().toLowerCase().replace(/^notes\//, "").replace(/\.md$/, "") : "";
  if (!wanted || wanted === "skill") return { content: [{ type: "text", text: parts(files["SKILL.md"] ?? "").body }] };
  const found = files[`notes/${wanted}.md`] ?? (wanted === "categories" ? files["categories.md"] : undefined);
  if (found !== undefined) return { content: [{ type: "text", text: text(found) }] };
  const names = Object.keys(files).filter((path) => path.startsWith("notes/")).map((path) => path.slice("notes/".length, -".md".length));
  return { isError: true, content: [{ type: "text", text: `There is no note ${wanted}. The notes: ${names.sort().join(", ")}; or "categories", which groups them by kind of object.` }] };
}

// ---- The skill ------------------------------------------------------------------------------------------------------

/** A skill's entry, as `skills/list` and `skills/get` give it: its frontmatter, and every file with its digest and size. */
export interface SkillEntry {
  uri: string;
  frontmatter: { name: string; description: string; [key: string]: string };
  resources: { uri: string; digest: string; size: number }[];
}

export interface ServedSkill {
  entry: SkillEntry;
  /** Each file's text by its address, the bytes its digest was taken from. */
  files: Map<string, string>;
}

/** The guide as a skill, its files at skill://<its name>/<path>. */
export async function guideSkill(files: GuideFiles): Promise<ServedSkill> {
  const { frontmatter } = parts(files["SKILL.md"] ?? "");
  const root = `skill://${frontmatter.name}/`;
  const served = new Map(Object.keys(files).sort().map((path) => [root + path, text(files[path]!)]));
  const resources = await Promise.all(
    [...served].map(async ([uri, content]) => {
      const bytes = new TextEncoder().encode(content);
      const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
      return { uri, digest: `sha256:${[...hash].map((b) => b.toString(16).padStart(2, "0")).join("")}`, size: bytes.length };
    }),
  );
  return { entry: { uri: `${root}SKILL.md`, frontmatter, resources }, files: served };
}

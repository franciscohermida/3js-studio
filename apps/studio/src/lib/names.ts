// Max's names for new objects: a label and the next free number. Apart from create.ts, which starts its tools on load.
import { model } from "./studio.ts";

export function nextName(label: string): string {
  const taken = new Set(Object.values(model.doc.nodes).map((n) => n.name));
  // A name that already ends in numbers goes on from its stem.
  const stem = label.replace(/\d+$/, "");
  for (let k = 1; ; k++) {
    const name = `${stem}${String(k).padStart(3, "0")}`;
    if (!taken.has(name)) return name;
  }
}

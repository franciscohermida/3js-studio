// Help > What's New (WhatsNew.vue): the repository's CHANGELOG.md, read as it is written there. A dot stands on Help until the newest of it has
// been opened in this browser. The installed studio has news of its own before it (`virtual:program-news`, empty in any other build).
import { useLocalStorage } from "@vueuse/core";
import { computed, ref } from "vue";

import changelog from "../../../../CHANGELOG.md?raw";
import ofProgram from "virtual:program-news";
import { actions } from "./studio.ts";

/** A run of a line: plain, **strong** or `code`. */
export interface Piece {
  text: string;
  as: "span" | "strong" | "code";
}
export interface NewsDay {
  /** The day the site was updated, or "Next": written and not on the site yet. */
  day: string;
  groups: { label: string; lines: Piece[][] }[];
}

const pieces = (line: string): Piece[] =>
  line
    .split(/(\*\*[^*]+\*\*|`[^`]+`)/)
    .filter(Boolean)
    .map((t) => (t.startsWith("**") ? { text: t.slice(2, -2), as: "strong" } : t.startsWith("`") ? { text: t.slice(1, -1), as: "code" } : { text: t, as: "span" }));

function read(text: string): NewsDay[] {
  const days: NewsDay[] = [];
  for (const line of text.split(/\r?\n/)) {
    const day = days.at(-1);
    if (line.startsWith("## ")) days.push({ day: line.slice(3).trim(), groups: [] });
    else if (!day) continue;
    else if (/^\*\*[^*]+\*\*$/.test(line.trim())) day.groups.push({ label: line.trim().slice(2, -2), lines: [] });
    else if (line.startsWith("- ")) {
      if (!day.groups.length) day.groups.push({ label: "", lines: [] });
      day.groups.at(-1)!.lines.push(pieces(line.slice(2)));
    }
  }
  return days.filter((d) => d.groups.some((g) => g.lines.length));
}

/** Newest first. What waits for the site is left out of it, and shown by a studio run from its source, which has it. */
export const news = [...read(ofProgram), ...read(changelog).filter((d) => import.meta.env.DEV || d.day !== "Next")];

// The day and how much it says: a second update on one day is news too.
const newest = news[0] ? `${news[0].day} ${news[0].groups.reduce((n, g) => n + g.lines.length, 0)}` : "";
const seen = useLocalStorage("3js-studio:news-seen", "");
export const newsUnread = computed(() => !!newest && seen.value !== newest);

export const newsOpen = ref(false);
actions.register("help.whatsNew", () => {
  newsOpen.value = !newsOpen.value;
  if (newsOpen.value) seen.value = newest;
});

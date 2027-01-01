// A scene on its way into the tab (the last one coming back, a file being read): until it is there, whatever was drawn would
// go when it lands, so the page takes no clicks or keys and agents' tools wait. Imports nothing of the studio, so any
// module can ask.
import { computed, ref } from "vue";

const under = ref<string[]>([]);
/** What is opening, as the status bar says it; "" when nothing is. */
export const opening = computed(() => under.value.at(-1) ?? "");

/** Runs what opens a scene, the page held until it is done. One inside another (a link opening a file) holds once. */
export async function whileOpening<T>(what: string, run: () => Promise<T>): Promise<T> {
  under.value = [...under.value, what];
  document.body.inert = true;
  try {
    return await run();
  } finally {
    const k = under.value.lastIndexOf(what);
    under.value = under.value.filter((_, i) => i !== k);
    document.body.inert = under.value.length > 0;
  }
}

// Keys still reach the window while the page is inert: the studio's own stop here, the browser's (a reload) go on. A file
// dropped then would open in place of the page.
for (const type of ["keydown", "keyup", "paste"]) addEventListener(type, (event) => opening.value && event.stopImmediatePropagation(), { capture: true });
for (const type of ["dragover", "drop"]) addEventListener(type, (event) => opening.value && event.preventDefault(), { capture: true });

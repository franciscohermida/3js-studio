// First, before anything that could fail to load: the reload a code change asks for.
import "./lib/reloadOnChange.ts";
// Then the ticket in the address, before anything reads that (lib/program/installed.ts).
import { INSTALLED } from "./lib/program/installed.ts";
import { webgpuSupport } from "@3js-studio/viewport/support";

import { linkAt, mostAt, stillSharing } from "./lib/sync/link.ts";

const app = document.getElementById("app")!;

/** WebGPU only (@3js-studio/viewport, webgpu.ts): what is said without it, and what it needs, rather than starting on WebGL 2 and failing later, far from the cause. */
function needsWebGPU(reason: string): void {
  app.innerHTML = `
    <main style="max-width: 34rem; margin: 18vh auto 0; padding: 0 1.5rem; font: 15px/1.55 system-ui, sans-serif; color: #e6e1d8">
      <h1 style="font-size: 20px; margin: 0 0 0.75rem">3js Studio needs WebGPU</h1>
      <p style="margin: 0 0 0.75rem"></p>
      <p style="margin: 0; color: #a8a297">It runs in current Chrome or Edge (Windows, macOS, ChromeOS, Android 12 and later), Safari 26 (macOS, iOS, iPadOS) and Firefox 141 or later on Windows (145 on Apple silicon Macs), with hardware acceleration on.</p>
    </main>`;
  app.querySelector("p")!.textContent = reason;
  document.body.style.background = "#16151a";
}

const support = webgpuSupport();
async function editor(coming = import("./editor.ts")): Promise<void> {
  const can = await support;
  if (can.ok) (await coming).openEditor(app);
  else needsWebGPU(can.reason);
}

/**
 * A shared scene's link: its room says what this person may do before anything is loaded for it, as who only looks needs far less than the editor
 * (viewer/). A room that can't be asked is the editor's to tell of, as is one with no scene; and a tab still sharing its scene has it.
 */
async function openLink(room: string): Promise<void> {
  const slow = setTimeout(() => void import("./viewer/pages.ts").then((pages) => waiting && pages.opening(app)), 1500);
  let waiting = true;
  const look = await mostAt(room, 8);
  waiting = false;
  clearTimeout(slow);
  if (look?.state !== "open" || look.access === "edit") return editor();
  if (look.access === "none") return (await import("./viewer/pages.ts")).privatePage(app, room);
  const can = await support;
  if (!can.ok) return needsWebGPU(can.reason);
  const { openViewer } = await import("./viewer/open.ts");
  await openViewer(app, room, look, async (copy) => {
    const [shared, title] = [location.href, document.title];
    try {
      if (copy) {
        (await import("./lib/sync/copyAsked.ts")).askCopy(copy);
        // A scene of the person's own from here. Back leads to the shared one. Before the editor loads, which reads it.
        history.pushState(null, "", "/");
      }
      await editor();
    } catch (error) {
      console.error("3js Studio: the editor didn't load:", error);
      // Reloaded, it is the shared scene again, to copy.
      history.replaceState(null, "", shared);
      document.title = title;
      (await import("./viewer/pages.ts")).notLoaded(app);
    }
  });
}
const link = INSTALLED ? null : linkAt(location.pathname);
void (link && !stillSharing(link.room) ? openLink(link.room) : editor());

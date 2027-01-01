// The installed studio's page works on when its program is closed, or another version by now: a window opened then still finds its code.
// Every file of the build is fetched once into the browser's cache, which keeps them as long as the program said when it served
// them, after the page has settled and one at a time. `assets.json` is the list, made from the finished build.
import { INSTALLED } from "./installed.ts";

const AFTER_MS = 8000;

export async function keepAll(): Promise<void> {
  if (!INSTALLED) return;
  await new Promise((r) => setTimeout(r, AFTER_MS));
  const list = await fetch("/assets.json").then((r) => (r.ok ? (r.json() as Promise<string[]>) : []), () => []);
  for (const file of list) await fetch(file, { priority: "low" }).then((r) => r.blob(), () => undefined);
}

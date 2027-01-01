// Help > Report a Problem, in the installed studio: a text file for the person to read and send. The program writes its part,
// whose first lines say what is in it; this adds the browser and what went wrong in this tab.
import { INSTALLED, troubles } from "./installed.ts";
import { askProgram, programState } from "./program.ts";

async function graphics(): Promise<string> {
  const info = (await navigator.gpu?.requestAdapter().catch(() => null))?.info;
  return info ? [info.vendor, info.architecture, info.device, info.description].filter(Boolean).join(" ") : "none";
}

export async function writeReport(): Promise<void> {
  const program = await askProgram("/report")
    .then(async (answer) => ((await answer.json()) as { report: string }).report)
    .catch((error: unknown) => `3js Studio: a report of a problem\nIt holds what this tab knows: the program couldn't add its part (${error instanceof Error ? error.message : String(error)}).\nWhat is in it: the version of 3js Studio, your browser, and the errors this tab met. Not in it: your scenes, your pictures, and any key.\n`);
  // An error may name an address or a file: without what lets someone in, and the person's own folder as ~, as the program writes it
  const plain = (t: string) => t.replace(/[0-9a-f]{32,}/g, "…").replace(/(?:[a-z]:[\\/]+Users|\/Users|\/home)[\\/]+[^\\/:*?"<>|\n]+/gi, "~");
  const errors = troubles.map((t) => `  ${plain(t).replaceAll("\n", "\n    ")}`).join("\n") || "  none";
  const text = `${program}\nTHE BROWSER\n  this page is ${INSTALLED}, the program is ${"version" in programState.value ? programState.value.version : "not there"}\n  ${navigator.userAgent}\n  graphics: ${await graphics()}\n\nERRORS IN THIS TAB\n${errors}\n`;
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
  link.download = "3js-studio-report.txt";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}

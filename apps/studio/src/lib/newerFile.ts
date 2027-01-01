// Save never writes over a file that changed since this tab opened it without asking: another tab or a program (a builder, an
// agent) wrote it again, and this scene doesn't have that work. What a file was when this tab read or wrote it is kept with the
// tab, across a reload, by the file's address.
import { shallowRef } from "vue";

const KEY = "3js-studio:opened-files";

function all(): Record<string, string> {
  try {
    return JSON.parse(sessionStorage.getItem(KEY) ?? "{}") as Record<string, string>;
  } catch {
    return {};
  }
}

/** This tab has just read or written that file, which then was `mark` (the server's ETag, or a file's time). */
export function nowIs(address: string, mark: string | null): void {
  const { [address]: _, ...rest } = all();
  try {
    sessionStorage.setItem(KEY, JSON.stringify(mark ? { ...rest, [address]: mark } : rest));
  } catch {
    // Kept nowhere: Save then asks, as for a file whose mark isn't known.
  }
}

/** What the file was when this tab last read or wrote it, or null when that isn't known. */
export const wasThen = (address: string): string | null => all()[address] ?? null;

/** What a save over a file says to the server: only if it is still that one. */
export const onlyIfStill = (address: string): Record<string, string> => ({ "if-match": wasThen(address) ?? '"unknown"' });

/** Thrown by a save that would have replaced a newer file. `at` is when it was written, where that is known. */
export class NewerFile extends Error {
  constructor(
    readonly file: string,
    readonly at: Date | null,
    /** Whether it did change: not known for a file this tab opened before it kept marks. */
    readonly known: boolean,
    instead: string,
  ) {
    super(`${file} wasn't saved: ${changed(file, at, known)} Saving would replace that. ${instead}`);
  }
}

function changed(file: string, at: Date | null, known: boolean): string {
  const time = at && !Number.isNaN(at.getTime()) ? ` at ${at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : "";
  return known ? `it was written again${time}, by another tab or program, after this tab opened it.` : `it was last written${time}, and this tab can't tell whether that was after it opened ${file}.`;
}

/** The server's answer to a save it refused, as the error to throw. */
export const newerFrom = (address: string, file: string, answer: Response, instead: string): NewerFile => new NewerFile(file, new Date(answer.headers.get("Last-Modified") ?? ""), !!wasThen(address), instead);

export type NewerAnswer = "over" | "beside" | "open" | null;
/** The question on screen (NewerFileDialog.vue): `beside` names the way to keep both, for a file that has one. */
export const newerAsked = shallowRef<{ file: string; said: string; beside: string | null; /** False where the file is another scene's, or any other. */ newer: boolean; answer(a: NewerAnswer): void } | null>(null);

/** Asks what to do with a file that is newer than the scene here; null when nothing is to be written. */
export function askNewer(newer: NewerFile, beside: string | null): Promise<NewerAnswer> {
  const said = changed(newer.file, newer.at, newer.known);
  return ask(newer.file, said[0]!.toUpperCase() + said.slice(1), beside, true);
}
/** Asks before a file that is there is replaced, where no dialog of Windows' asked. */
export const askReplace = (file: string, beside: string): Promise<NewerAnswer> => ask(file, `A file of that name is there already.`, beside, false);

const ask = (file: string, said: string, beside: string | null, newer: boolean): Promise<NewerAnswer> =>
  new Promise((resolve) => {
    newerAsked.value?.answer(null);
    newerAsked.value = {
      file,
      said,
      beside,
      newer,
      answer(a) {
        newerAsked.value = null;
        resolve(a);
      },
    };
  });

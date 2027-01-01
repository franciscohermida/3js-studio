// Keyboard chords from a keymap ("Ctrl+Shift+Z") matched against key events. Letters and digits are
// read from the key's position (KeyboardEvent.code), so Alt+W is Alt+W on any layout and on a Mac,
// where Alt changes the character typed.
import type { Keymap } from "@3js-studio/behaviour";

interface Chord {
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  key: string;
}

export function parseChord(chord: string): Chord {
  const parts = chord.split("+").map((p) => p.trim());
  const key = parts.pop()!.toUpperCase();
  const has = (m: string) => parts.some((p) => p.toLowerCase() === m);
  return { ctrl: has("ctrl"), alt: has("alt"), shift: has("shift"), key };
}

/** Keys a keymap names as Max does, not as the browser does. */
const NAMES: Record<string, string> = { ArrowUp: "UP", ArrowDown: "DOWN", ArrowLeft: "LEFT", ArrowRight: "RIGHT", " ": "SPACE" };

/** The key an event stands for, in a keymap's terms: "W", "7", "F3", "DELETE", "UP". */
function keyOf(event: KeyboardEvent): string {
  if (/^Key[A-Z]$/.test(event.code)) return event.code.slice(3);
  if (/^Digit\d$/.test(event.code)) return event.code.slice(5);
  return NAMES[event.key] ?? event.key.toUpperCase();
}

/** The chord an event makes, written as a keymap writes it. */
export function chordOf(event: KeyboardEvent): string {
  const mods = [event.ctrlKey || event.metaKey ? "Ctrl" : "", event.altKey ? "Alt" : "", event.shiftKey ? "Shift" : ""];
  return [...mods.filter(Boolean), keyOf(event)].join("+");
}

/** Whether focus is somewhere typing belongs: keys there are the field's, not the editor's. */
function typing(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  // A box, a radio, a colour or a slider takes no typing: keys pressed after clicking one (Ctrl+Z
  // after ticking a box) are the editor's.
  if (target instanceof HTMLInputElement) return !NOT_TYPED.has(target.type);
  return target.isContentEditable || ["TEXTAREA", "SELECT"].includes(target.tagName);
}
const NOT_TYPED = new Set(["checkbox", "radio", "color", "range", "button", "submit", "reset", "file", "image"]);

/** Whether Space belongs to what has the focus: it presses a button or ticks a box, or a control has used it already. */
function pressedBySpace(event: KeyboardEvent): boolean {
  return event.defaultPrevented || (event.target instanceof Element && event.target.matches("button, summary, input:not([type=range]), [role=button]"));
}

/**
 * Listens for the keymap's chords on `target` and calls `run` with the bound action. A chord whose
 * action ran has its browser default prevented (Ctrl+O, Ctrl+D, F3). While `paused` says so (a dialog
 * is open) none runs, and the browser doesn't act on them either: F5 is an axis here, not a reload.
 * Returns a function that stops listening.
 */
export function bindKeys(target: Window | HTMLElement, keymap: Keymap, run: (action: string) => boolean, paused: () => boolean = () => false): () => void {
  const bindings = keymap.keys.map((b) => ({ action: b.action, repeat: !!b.repeat, chord: parseChord(b.keys) }));
  // A held key runs once a frame at most. Where an undo takes longer than the keyboard's repeat, the repeats that came meanwhile
  // are dropped: kept, they went on undoing for seconds after the key was let go, with nothing drawn.
  let drawn = true;
  const onKey = (event: Event) => {
    const e = event as KeyboardEvent;
    if (typing(e.target)) return;
    const key = keyOf(e);
    if (key === "SPACE" && pressedBySpace(e)) return;
    const ctrl = e.ctrlKey || e.metaKey;
    const match = bindings.find((b) => b.chord.key === key && b.chord.ctrl === ctrl && b.chord.alt === e.altKey && b.chord.shift === e.shiftKey);
    if (!match) return;
    if (paused()) {
      // Escape closes what is open, unless it is marked as used; Ctrl+C copies text picked in it; Space scrolls it.
      if (key !== "ESCAPE" && key !== "SPACE" && !(ctrl && key === "C")) e.preventDefault();
      return;
    }
    if (e.repeat && !match.repeat) {
      // Held, Space would scroll the panel last clicked.
      if (key === "SPACE") e.preventDefault();
      return;
    }
    if (e.repeat && !drawn) return e.preventDefault();
    if (!run(match.action)) return;
    e.preventDefault();
    if (!match.repeat) return;
    drawn = false;
    requestAnimationFrame(() => (drawn = true));
  };
  target.addEventListener("keydown", onKey);
  return () => target.removeEventListener("keydown", onKey);
}

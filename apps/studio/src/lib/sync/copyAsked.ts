// A copy of a shared scene asked for on the page that only shows it (viewer/open.ts), left here for the editor, which is loaded after.
import type { SceneDocument } from "@3js-studio/scene";

export interface AskedCopy {
  room: string;
  name: string;
  doc: SceneDocument;
}
let asked: AskedCopy | null = null;
export const askCopy = (copy: AskedCopy): void => void (asked = copy);
/** Once. */
export function takeCopy(): AskedCopy | null {
  const mine = asked;
  asked = null;
  return mine;
}

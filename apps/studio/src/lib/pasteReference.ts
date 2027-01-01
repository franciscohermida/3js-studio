// An image pasted into the studio (Ctrl+V) becomes a reference plane: a plane of the image's proportions, its longer
// side half the active view's height, standing where the active view looks and facing it (flat in a top or bottom view), with a
// material showing the image self-lit, as Max users make reference planes (Self-Illumination 100), and not renderable.
// A quick way to have references. Ctrl+V is Max's Clone too: it is read from the paste event, so
// an image on the clipboard makes a reference and anything else clones as before.
import { metresPerUnit } from "@3js-studio/scene";
import * as THREE from "three";

import { addAsset } from "./materials/assets.ts";
import { popupOpen } from "./popups.ts";
import { pageStudio } from "./script.ts";
import { actions, model, problem, selection, viewports } from "./studio.ts";

const NOT_TYPED = new Set(["checkbox", "radio", "color", "range", "button", "submit", "reset", "file", "image"]);
/** Whether a paste lands in something typed into (a field keeps its own paste). */
function typing(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target instanceof HTMLInputElement) return !NOT_TYPED.has(target.type);
  return target.isContentEditable || ["TEXTAREA", "SELECT"].includes(target.tagName);
}

/** The image on a paste's clipboard, if there is one. */
function imageOf(data: DataTransfer | null): File | null {
  for (const item of data?.items ?? []) if (item.kind === "file" && item.type.startsWith("image/")) return item.getAsFile();
  return null;
}

/** Max's axes (Z up) from the views' (Y up). */
const toMax = (v: THREE.Vector3): [number, number, number] => [v.x, -v.z, v.y];

/** Makes a reference plane of an image file; resolves to its node's id. */
export async function pasteReference(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const bitmap = await createImageBitmap(file);
  const { width: w, height: h } = bitmap;
  bitmap.close();
  const name = file.name && file.name !== "image.png" ? file.name : `reference.${file.type.split("/")[1] ?? "png"}`;
  const asset = await addAsset(name, file.type, bytes);
  const v = viewports.value;
  const view = v?.views[v.active];
  // Its longer side half what the view shows top to bottom, so it is seen at once whatever the scene's scale (a metre
  // was a dot in a view framing fifty); a metre without a view.
  const side = view ? view.halfHeight : 1 / metresPerUnit(model.doc);
  const across = w >= h ? side : (side * w) / h;
  const tall = w >= h ? (side * h) / w : side;
  const flat = !view || view.kind === "top" || view.kind === "bottom";
  const at: [number, number, number] = view ? toMax(view.target.clone()) : [0, 0, 0];
  // Upright, its face toward the view's eye on the ground plane: the plane lies in Max's XY facing up, turned 90° about X
  // to face −Y, then about Z toward the eye.
  let rotation: [number, number, number] = [0, 0, 0];
  if (!flat && view) {
    const eye = toMax(view.eye.clone());
    const dx = eye[0] - at[0];
    const dy = eye[1] - at[1];
    rotation = [90, 0, THREE.MathUtils.radToDeg(Math.atan2(dx, -dy))];
  }
  const studio = pageStudio();
  const base = name.replace(/\.[a-z0-9]+$/i, "");
  const label = base === "reference" ? "Reference" : `Reference ${base}`;
  return studio.step("Paste Reference", () => {
    const material = studio.material("openPBR", {
      name: label,
      params: { base_color: "#000000", specular_weight: 0, emission_luminance: 1 },
      maps: { emission_color: studio.map("bitmap", { params: { asset } }) },
    });
    const plane = studio.plane({ name: label, width: across, length: tall, lengthSegs: 1, widthSegs: 1, pos: flat ? at : [at[0], at[1], at[2] + tall / 2], rotation });
    plane.material = material;
    // A reference is for looking at while modelling: not in renders.
    model.set(`node:${plane.id}/render`, { renderable: false });
    selection.set([plane.id]);
    return plane.id;
  });
}

/** Ctrl+V: an image on the clipboard makes a reference plane; anything else is Max's Clone, as the key always was. */
export function listenForPaste(): () => void {
  const onPaste = (event: ClipboardEvent) => {
    if (typing(event.target) || popupOpen()) return;
    const image = imageOf(event.clipboardData);
    event.preventDefault();
    if (!image) {
      actions.run("edit.clone");
      return;
    }
    pasteReference(image).catch((error: unknown) => (problem.value = `The image couldn't be made a reference: ${error instanceof Error ? error.message : String(error)}`));
  };
  window.addEventListener("paste", onPaste);
  return () => window.removeEventListener("paste", onPaste);
}

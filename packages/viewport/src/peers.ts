// Other people's views in a shared scene, drawn in their colour with their name, so you see where
// everyone is looking: a perspective view as a camera cone from their eye, an axis or
// orthographic view as the area it shows, with an arrow the way they look onto it.
import { BufferGeometry, CanvasTexture, Group, LineBasicMaterial, LineSegments, Quaternion, Sprite, SpriteMaterial, Vector3 } from "three";

import type { ViewSnapshot } from "./view.ts";

export interface PeerView {
  id: string;
  name: string;
  /** CSS colour. */
  color: string;
  view: ViewSnapshot;
}

/** The views' horizontal field of view (view.ts). */
const HORIZONTAL_FOV = (45 * Math.PI) / 180;

const labels = new Map<string, CanvasTexture>();

/** A name on a pill in the person's colour, as a texture, made once per name and colour. */
function labelTexture(name: string, color: string): CanvasTexture {
  const key = `${color}|${name}`;
  let texture = labels.get(key);
  if (texture) return texture;
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d")!;
  const font = "600 26px 'Segoe UI', system-ui, sans-serif";
  ctx.font = font;
  const width = Math.ceil(ctx.measureText(name).width) + 24;
  canvas.width = width;
  canvas.height = 40;
  ctx.font = font;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.roundRect(0, 0, width, 40, 8);
  ctx.fill();
  ctx.fillStyle = "#15181d";
  ctx.textBaseline = "middle";
  ctx.fillText(name, 12, 21);
  texture = new CanvasTexture(canvas);
  labels.set(key, texture);
  // Names change as people type theirs: keep the latest few, free the rest.
  while (labels.size > 64) {
    const [oldest, old] = labels.entries().next().value!;
    labels.delete(oldest);
    old.dispose();
  }
  return texture;
}

function label(name: string, color: string, at: Vector3, layer: number): Sprite {
  const texture = labelTexture(name, color);
  const sprite = new Sprite(new SpriteMaterial({ map: texture, depthTest: false, sizeAttenuation: false, transparent: true }));
  const image = texture.image as HTMLCanvasElement;
  // A constant size on screen: about 20 pixels tall in a typical view.
  const h = 0.045;
  sprite.scale.set((h * image.width) / image.height, h, 1);
  sprite.center.set(0, 0);
  sprite.position.copy(at);
  sprite.renderOrder = 300;
  sprite.layers.set(layer);
  return sprite;
}

/** Everyone's view as lines and labels, in one group on `layer`; a cone is at least `minReach` long, to stay findable. */
export function makePeerViews(peers: PeerView[], layer: number, minReach = 0): Group {
  const group = new Group();
  group.name = "peer views";
  for (const peer of peers) {
    const v = peer.view;
    const q = new Quaternion().fromArray(v.orientation);
    const target = new Vector3().fromArray(v.target);
    const right = new Vector3(1, 0, 0).applyQuaternion(q);
    const up = new Vector3(0, 1, 0).applyQuaternion(q);
    const back = new Vector3(0, 0, 1).applyQuaternion(q);
    const points: Vector3[] = [];
    let labelAt: Vector3;
    if (v.kind === "perspective") {
      const eye = target.clone().addScaledVector(back, v.distance);
      const vertical = 2 * Math.atan(Math.tan(HORIZONTAL_FOV / 2) / Math.max(v.aspect, 1e-3));
      // A cone a fifth of the way to what they look at: big enough to find, small enough not to clutter.
      const reach = Math.max(v.distance * 0.2, minReach);
      const halfH = reach * Math.tan(vertical / 2);
      const halfW = halfH * v.aspect;
      const center = eye.clone().addScaledVector(back, -reach);
      const corners = [
        [-1, -1],
        [1, -1],
        [1, 1],
        [-1, 1],
      ].map(([x, y]) => center.clone().addScaledVector(right, x! * halfW).addScaledVector(up, y! * halfH));
      for (let i = 0; i < 4; i++) points.push(eye, corners[i]!, corners[i]!, corners[(i + 1) % 4]!);
      // The camera's top, as Max marks it: a small triangle above the frame.
      const top = center.clone().addScaledVector(up, halfH * 1.5);
      points.push(corners[3]!, top, top, corners[2]!);
      labelAt = eye;
    } else {
      const halfH = v.height / 2;
      const halfW = halfH * v.aspect;
      const corners = [
        [-1, -1],
        [1, -1],
        [1, 1],
        [-1, 1],
      ].map(([x, y]) => target.clone().addScaledVector(right, x! * halfW).addScaledVector(up, y! * halfH));
      for (let i = 0; i < 4; i++) points.push(corners[i]!, corners[(i + 1) % 4]!);
      // An arrow the way they look, from their side onto the area (down onto it in a Top view).
      const length = halfH * 0.5;
      const tail = target.clone().addScaledVector(back, length);
      points.push(tail, target);
      for (const side of [-1, 1]) points.push(target, target.clone().addScaledVector(back, length * 0.3).addScaledVector(right, side * length * 0.18));
      labelAt = corners[3]!;
    }
    const lines = new LineSegments(new BufferGeometry().setFromPoints(points), new LineBasicMaterial({ color: peer.color, depthTest: false, transparent: true, opacity: 0.85 }));
    lines.renderOrder = 250;
    lines.frustumCulled = false;
    lines.layers.set(layer);
    group.add(lines, label(peer.name, peer.color, labelAt, layer));
  }
  group.layers.set(layer);
  return group;
}

/** Frees what `makePeerViews` made (the label textures are kept for reuse). */
export function disposePeerViews(group: Group): void {
  group.traverse((o) => {
    if (o instanceof LineSegments) {
      o.geometry.dispose();
      (o.material as LineBasicMaterial).dispose();
    } else if (o instanceof Sprite) o.material.dispose();
  });
}

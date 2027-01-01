// The game's side of it, whole: what an author writes to have the lamp box in a game. The scene owns how a lid opens, what a
// lamp lights and what a click on either means; the game puts it in its world, and tells it what was clicked (`box.click(ray)`).
import { materialFor } from "@3js-studio/materials";
import { type AssetCopy, loadAsset } from "@3js-studio/runtime";
import type * as THREE from "three";

export async function lampBox(world: THREE.Object3D, address: string): Promise<AssetCopy> {
  const asset = await loadAsset(address, { material: materialFor });
  const box = asset.make();
  world.add(box.object);
  return box;
}

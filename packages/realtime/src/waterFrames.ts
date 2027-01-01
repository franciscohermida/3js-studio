// Where the water's two grids of steps lie as someone walks (plugins/water's field.ts): the fine one ahead of them, the wide one round them, or
// a grid held where a place needs it. Each lies on whole cells of its own axes, so its samples stay where they were as it moves and the water
// doesn't shimmer. And which part of the waves' work a frame does, when it is shared out over several (qualityLadder.ts).
import type { FieldGridSpec, GridFrame } from "../../../plugins/water/water/field.ts";
import { type Place, toWorld, wrapAngle } from "./place.ts";

type Grid = Pick<FieldGridSpec, "cells" | "cell">;

/** A frame's corner moved onto whole cells of its own axes. */
function snap([x, y]: [number, number], th: number, d: number): GridFrame {
  const c = Math.cos(th);
  const s = Math.sin(th);
  const a = Math.round((x * c + y * s) / d) * d;
  const b = Math.round((-x * s + y * c) / d) * d;
  return { origin: [a * c - b * s, a * s + b * c], rotation: th };
}

/**
 * A grid long along a walker's view, its rows across it, turned in steps of 1/64 of a turn, its middle `ahead` metres before them: at a
 * walk their newest steps keep their short waves for about 3 m behind, and the water they see ahead is in it too.
 */
export function frameAhead(grid: Grid, x: number, y: number, yaw: number, ahead = 0.3): GridFrame {
  const fx = -Math.sin(yaw);
  const fy = Math.cos(yaw);
  let th = Math.atan2(-fx, fy);
  th = Math.round(th / ((2 * Math.PI) / 64)) * ((2 * Math.PI) / 64);
  const [Lx, Ly] = [grid.cells[0] * grid.cell, grid.cells[1] * grid.cell];
  const c = [x + fx * ahead, y + fy * ahead];
  const u = [Math.cos(th), Math.sin(th)];
  const v = [-Math.sin(th), Math.cos(th)];
  const o: [number, number] = [c[0]! - (u[0]! * Lx) / 2 - (v[0]! * Ly) / 2, c[1]! - (u[1]! * Lx) / 2 - (v[1]! * Ly) / 2];
  return snap(o, th, grid.cell);
}

/** A square grid round a point, never turned. */
export function frameRound(grid: Grid, x: number, y: number): GridFrame {
  const L = grid.cells[0] * grid.cell;
  return snap([x - L / 2, y - L / 2], 0, grid.cell);
}

/** A grid held at a place, turned as it is, its first corner at `corner` of the place's own ground. */
export function frameAt(grid: Grid, place: Place, corner: [number, number]): GridFrame {
  return snap(toWorld(place, corner[0], corner[1]), place.yaw, grid.cell);
}

/** A grid on its way from one frame to another, `t` of it (0 to 1). */
export function blendFrames(grid: Grid, a: GridFrame, b: GridFrame, t: number): GridFrame {
  const th = a.rotation + wrapAngle(b.rotation - a.rotation) * t;
  return snap([a.origin[0] + (b.origin[0] - a.origin[0]) * t, a.origin[1] + (b.origin[1] - a.origin[1]) * t], th, grid.cell);
}

/**
 * Which parts of the water (RealtimeWater.cook) frame `index` works out, when they are shared over `every` frames in shares of about the same
 * work; all of them when it is one.
 */
export function waterTurn(every: 1 | 2 | 3, index: number): { near: boolean; far: boolean; fine: boolean; wide: boolean } {
  const turn = index % every;
  const part = (of: 1 | 2 | 3 | 4) => every === 1 || (every === 2 ? (of < 3 ? 0 : 1) : [0, 1, 2, 1][of - 1]) === turn;
  return { near: part(1), far: part(2), fine: part(3), wide: part(4) };
}

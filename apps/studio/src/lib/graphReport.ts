// What a graph's cook had to say, for the graph editor and the page's tools: each node's points, time and problem, why it
// came out empty, and the ranges asked for. Plain values, so that it comes from a worker's cook as from one on the page.
import { attributeRange, type GraphNodeStats, type GraphResult } from "@3js-studio/cook";
import type { Id } from "@3js-studio/scene";

export interface GraphReport {
  problems: string[];
  /** Why it draws nothing though none of its nodes failed; null while it draws something. */
  empty: GraphResult["empty"] | null;
  stats: Record<Id, GraphNodeStats>;
  /** The attribute it is coloured by, over what it made. */
  colour: ReturnType<typeof attributeRange>;
  /** Its point attributes, each part's least and most. */
  ranges?: Record<string, [number, number][]>;
}

export function graphReport(result: GraphResult, asked: { colour?: string; ranges?: boolean } = {}): GraphReport {
  const g = result.geometry;
  const report: GraphReport = { problems: result.problems, empty: result.empty ?? null, stats: result.stats, colour: asked.colour ? attributeRange(g, asked.colour) : null };
  if (!asked.ranges) return report;
  report.ranges = {};
  for (const [name, a] of g?.attributes.point ?? []) {
    if (a.group || a.storage !== "f32") continue;
    const parts: [number, number][] = Array.from({ length: a.size }, () => [Infinity, -Infinity]);
    for (let i = 0; i < g!.pointCount; i++)
      for (let c = 0; c < a.size; c++) {
        const v = a.data[i * a.size + c]!;
        if (!Number.isFinite(v)) continue;
        parts[c]![0] = Math.min(parts[c]![0], v);
        parts[c]![1] = Math.max(parts[c]![1], v);
      }
    report.ranges[name] = parts.map(([lo, hi]) => [Number(lo.toPrecision(4)), Number(hi.toPrecision(4))]);
  }
  return report;
}

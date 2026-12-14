// three.js layers decide what each view draws, so one scene serves views in different modes.
export const LAYER = {
  /** Surfaces, splines and lights: what a shaded view draws. */
  content: 0,
  /** Polygon edges: what a wireframe view draws, and what edged faces adds. */
  edges: 1,
  /** Selection brackets and other overlays, drawn in every view. */
  overlay: 2,
  /** What renders but no view draws: a surface shown as its box (Display as Box). */
  renderOnly: 3,
  /** Icons of what doesn't render (lights, cameras), which a traced view still shows so they can be found. */
  helpers: 8,
  /** Each view's own grid, on layer gridBase + the view's index. */
  gridBase: 4,
  /** Max's active grid (an activated Grid helper), drawn in every view in place of the home grids. */
  activeGrid: 9,
} as const;

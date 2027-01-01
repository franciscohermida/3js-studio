// What a cable's stack starts from. A cable is a round tube along its line, as thick as it says, its mapping running once
// along it (V) and once around (U): any modifier acts on that tube. One that takes a shape (Sweep, Lathe, a Renderable
// Spline of its own) gets the line instead, and shapes the section its way.
import { cableShape } from "@3js-studio/scene";
import { ModifierStack, type SplineShape } from "@open-formats/three-modifiers";

/** The modifiers that take a shape: Max lists them only over one. */
export const SHAPE_MODIFIERS: ReadonlySet<string> = new Set(["extrude", "lathe", "bevel", "sweep", "renderablespline", "splinechamfer", "normalizespline", "splinemirror", "editspline", "loft"]);

/** Whether a cable's stack works on its line rather than on its tube. */
export const takesLine = (modifiers: readonly { type: string; enabled?: boolean }[]) => modifiers.some((m) => m.enabled !== false && SHAPE_MODIFIERS.has(m.type));

/** A cable's section: a circle of so many sides, swept with mapping, which a Renderable Spline has none of. */
const section = (thickness: number, sides: number): SplineShape => ({
  steps: 0,
  splines: [{ closed: true, knots: Array.from({ length: sides }, (_, i) => ({ kind: "corner" as const, point: [(thickness / 2) * Math.cos((2 * Math.PI * i) / sides), (thickness / 2) * Math.sin((2 * Math.PI * i) / sides), 0] as [number, number, number] })) }],
});

/** The stack a cable starts: its tube, or its line (`takesLine`). A cable not laid yet has neither, and draws nothing. */
export function cableStack(params: Record<string, unknown>, line: boolean): ModifierStack {
  const { splines, render } = cableShape(params) as unknown as SplineShape;
  const stack = ModifierStack.fromShape({ splines });
  if (line || !render || !splines.length) return stack;
  stack.push({ type: "sweep", customSection: section(render.thickness, render.sides), mapCoords: true, materialIds: false });
  // Round all the way along, its flat ends left sharp: a section of straight sides comes out of the Sweep with an edge at each.
  stack.push({ type: "smooth", auto: true, threshold: 80 });
  try {
    return ModifierStack.fromMesh(stack.toBytes());
  } finally {
    stack.dispose();
  }
}

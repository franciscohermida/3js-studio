// Code maps compiled by themselves before any material draws them: a mistake inside a function comes back with its line and
// the compiler's reason, and never reaches a material's shader, where it would take the whole surface away. The app gives
// the GPU device (`checkCodeMapsOn`); without one (a game, whose scene was checked where it was made) they are drawn
// as they come.
import { codeSignature } from "@3js-studio/scene";
import { codeMapForShader, codeMapName, codeMapProblem, type CodeMapProblem, codeMapSource } from "./codeMap.ts";

/** Whether a function can be drawn: "ready", "checking" while the GPU's compiler reads it, or what is wrong. */
export type CodeMapState = "ready" | "checking" | CodeMapProblem;

let device: (() => Promise<GPUDevice>) | null = null;
let landed: () => void = () => {};
/** By the function's text: two maps with one text are one check, and Undo to an earlier text is known at once. */
const states = new Map<string, CodeMapState>();
const running = new Map<string, Promise<void>>();

/** Checks code maps on this device, `done` called as each check ends (to draw what it lets through, or say what is wrong). */
export function checkCodeMapsOn(gpu: () => Promise<GPUDevice>, done: () => void): void {
  device = gpu;
  landed = done;
}

/** How many functions the compiler is still reading. */
export const codeMapsChecking = (): number => running.size;

/** A function's state now; asked for the first time, its check starts. */
export function codeMapState(code: string): CodeMapState {
  const known = states.get(code);
  if (known) return known;
  const problem = codeMapProblem(code);
  const state = problem ?? (device ? "checking" : "ready");
  states.set(code, state);
  if (state === "checking") {
    const check = compile(code)
      // A lost device or the like says nothing of the function: it is drawn as it comes (asked again, it would be for ever).
      .then((found) => void states.set(code, found ?? "ready"), () => void states.set(code, "ready"))
      .finally(() => {
        running.delete(code);
        landed();
      });
    running.set(code, check);
  }
  return state;
}

/** What is wrong with a function, once the compiler has read it; null when nothing is. */
export async function checkCodeMap(code: string): Promise<CodeMapProblem | null> {
  codeMapState(code);
  await running.get(code);
  const state = states.get(code);
  return typeof state === "object" ? state : null;
}

/** A shader that only calls the function, its arguments from a buffer so nothing is worked out ahead. */
function shaderAround(code: string, name: string, types: string[]): string {
  const part = (type: string) => (type.startsWith("vec2") ? ".xy" : type.startsWith("vec3") ? ".xyz" : ".x");
  return `${code}
@group(0) @binding(0) var<storage, read_write> cm__values: array<vec4f>;
@compute @workgroup_size(1) fn cm__entry() {
  cm__values[0] = vec4f(vec3f(${name}(${types.map((type, i) => `cm__values[${i + 1}]${part(type)}`).join(", ")})), 1.0);
}`;
}

async function compile(code: string): Promise<CodeMapProblem | null> {
  const gpu = await device!();
  const inputs = codeSignature(code)!.params.map((p) => p.type);
  // As written first: its lines are the person's own.
  const source = codeMapSource(code);
  // In a scope of its own, or the device's owner is told of the mistake as an error of the app's.
  gpu.pushErrorScope("validation");
  const module = gpu.createShaderModule({ label: "code map", code: shaderAround(source, codeMapName(source), inputs) });
  void gpu.popErrorScope();
  const error = (await module.getCompilationInfo()).messages.find((m) => m.type === "error");
  if (error) {
    const own = error.lineNum > 0 && error.lineNum <= code.split("\n").length;
    return { reason: error.message, ...(own && { line: error.lineNum, column: error.linePos }) };
  }
  // Then through the driver, as it is drawn (its loops bounded): what only the driver refuses would fail the material.
  const drawn = codeMapForShader(code);
  const text = [drawn.code, drawn.turns ? `var<private> ${drawn.turns}: i32;` : "", ...drawn.library.map((f) => f.source)].join("\n");
  gpu.pushErrorScope("validation");
  const bounded = gpu.createShaderModule({ label: "code map, bounded", code: shaderAround(text, codeMapName(text), inputs) });
  const wrong = gpu.popErrorScope();
  try {
    const refused = await wrong;
    if (refused) throw new Error(refused.message);
    await gpu.createComputePipelineAsync({ label: "code map", layout: "auto", compute: { module: bounded, entryPoint: "cm__entry" } });
  } catch (reason) {
    if (reason instanceof GPUPipelineError || reason instanceof Error) return { reason: `The graphics driver refused it: ${reason.message.split("\n")[0]}` };
    throw reason;
  }
  return null;
}

// @3js-studio/cook: a scene document cooked to three.js geometry with no editor in it (package.json). The studio draws
// with the same pieces: Max's primitives, a modifier record as the engine takes it, picked splines, and where things stand.
export { loadModifiers } from "@open-formats/three-modifiers";
export * from "./primitives.ts";
export * from "./picks.ts";
export * from "./space.ts";
export * from "./modifiers.ts";
export * from "./guides.ts";
export * from "./cook.ts";
export * from "./clips.ts";
export * from "./driven.ts";
export * from "./cableTube.ts";
export * from "./carriedTube.ts";
export { madeFrom, outsideWorld, trianglesOf } from "./world.ts";
export * from "./instances.ts";
export * from "./vertexBake.ts";
export * from "./gltfLightmap.ts";
export * from "./text.ts";
export * from "./cables.ts";
// Scenes a script builds (packages/script): run at cook time from a placement's values, then cooked as any scene.
export { sceneFromScript, type SceneScript, ScriptError, Studio } from "@3js-studio/script";
export * from "./graph.ts";
export { compileExpression } from "./expression.ts";

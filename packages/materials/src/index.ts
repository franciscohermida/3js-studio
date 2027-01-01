// @3js-studio/materials: a scene document's materials and maps as three.js materials (package.json). The catalogue
// (specs.ts: every family's types and settings, in MAXScript's names), the maps as TSL nodes (nodes.ts), and the
// materials made from records (build.ts), drawn the same in the studio and in an app showing a scene the studio made.
export * from "./specs.ts";
export { codeMapInputs, codeMapProblem, type CodeMapProblem, codeMapSource, libraryUsed, LOOP_TURNS, problemText } from "./codeMap.ts";
export { checkCodeMap, checkCodeMapsOn, codeMapState, type CodeMapState } from "./codeMapCheck.ts";
export { codeMapForRay, namedForRay, type RayCodeMap, type RayInput, rayRefuses } from "./codeMapForRay.ts";
export { type DrawnMap, type DrawnMaps, drawnMapsOf, type DrawnSlot } from "./drawnMaps.ts";
export { BREAK_UP_FUNCTIONS, breaksUp, patchShape, patchTurn } from "./breakUp.ts";
export { isBitmap, type MapPlace, placeRows, placeTexture } from "./mapPlace.ts";
export { LIBRARY, type LibraryFunction } from "./codeLibrary.ts";
export { type MapReads, mapReads } from "./mapReads.ts";
export * from "./nodes.ts";
export { covered, drawProjectorDepth, PROJECTOR_DEPTH_SIDE, type ProjectorDepth } from "./projectorDepth.ts";
export * from "./build.ts";
export { drawsThroughMaterialX, settingsOf as materialXSettingsOf, inputsOf, isMaterialXMap, materialXDocument, materialXFiles, outputsOf } from "./materialx.ts";
export { type ImportedMaterialX, readMaterialX } from "./mtlxImport.ts";
export { catalog, catalogOf, catalogTree, DEFAULT_MATERIAL, matchesSearch, GROUPS, TAGS, type CatalogEntry, type CatalogGroup } from "./catalog.ts";

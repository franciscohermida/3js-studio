// @3js-studio/materials: a scene document's materials and maps as three.js materials (package.json). The catalogue
// (specs.ts: every family's types and settings, in MAXScript's names), the maps as TSL nodes (nodes.ts), and the
// materials made from records (build.ts), drawn the same in the studio and in an app showing a scene the studio made.
export * from "./specs.ts";
export { CODE_MAP_DEFAULT, CODE_MAP_INPUTS, codeMapProblem } from "./codeMap.ts";
export * from "./nodes.ts";
export * from "./build.ts";
export { drawsThroughMaterialX, settingsOf as materialXSettingsOf, inputsOf, isMaterialXMap, materialXDocument, outputsOf } from "./materialx.ts";
export { type ImportedMaterialX, readMaterialX } from "./mtlxImport.ts";
export { catalog, catalogOf, catalogTree, DEFAULT_MATERIAL, matchesSearch, GROUPS, TAGS, type CatalogEntry, type CatalogGroup } from "./catalog.ts";

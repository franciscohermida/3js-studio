// @3js-studio/realtime: pieces of a WebGPU real-time renderer, each usable alone: a scene's lamps read from its document, dark water that mirrors
// them, light through openings and the haze and dust in it, volumes, someone walking, the finish, the sound. Every piece takes its settings;
// none knows what scene it is in,
// but for the three effects locked to an offline render's frames (beamVolume.ts, dust.ts, litVolume.ts): their packed files, and the shapes that
// shadow them, are that render's own.
// Free of Vue; runs exclusively on WebGPU via three.js's WebGPURenderer.

// A scene and its files.
export * from "./assets.ts";
export * from "./bundle.ts";
export * from "./gpuMaps.ts";
export * from "./lookImage.ts";
export * from "./sceneLoader.ts";
// Lamps, what they light, and the air between.
export * from "./dustSprites.ts";
export * from "./fog.ts";
export * from "./lamps.ts";
export * from "./lampTexture.ts";
export * from "./landedLight.ts";
export * from "./lightDust.ts";
export * from "./lightPicture.ts";
export * from "./litAir.ts";
export * from "./skylight.ts";
// Water.
export * from "./waterFrames.ts";
export * from "./waterSurface.ts";
// Volumes and effects locked to a render's frames.
export * from "./beamVolume.ts";
export * from "./dust.ts";
export * from "./litVolume.ts";
export * from "./volumeDct.ts";
export * from "./volumeGrid.ts";
export * from "./volumeSequence.ts";
// Someone walking, and what they walk toward.
export * from "./leadingPlace.ts";
export * from "./place.ts";
export * from "./walk/walkHead.ts";
export * from "./walk/walkInput.ts";
export * from "./walk/walker.ts";
// The finish and the sound.
export * from "./look.ts";
export * from "./postProcess.ts";
export * from "./sound.ts";
// What a frame costs, and how finely it is drawn.
export * from "./frameTrace.ts";
export * from "./gpu.ts";
export * from "./gpuTimer.ts";
export * from "./passTimes.ts";
export * from "./playTrace.ts";
export * from "./profile.ts";
export * from "./qualityLadder.ts";

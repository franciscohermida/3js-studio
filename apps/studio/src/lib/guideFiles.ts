// The modelling guide's files (docs/modelling), bundled as text: for the page (loaded when an agent asks for the guide)
// and for the Worker, whose rooms serve it. What is agents' to read is guide.ts's isGuideFile; the dev server reads the
// same files from disk (vite.config.ts).
/// <reference types="vite/client" />
import type { GuideFiles } from "@3js-studio/script/guide";

const FOLDER = "../../../../docs/modelling/";
const found = import.meta.glob<string>(["../../../../docs/modelling/SKILL.md", "../../../../docs/modelling/categories.md", "../../../../docs/modelling/notes/*.md"], { eager: true, query: "?raw", import: "default" });

export const GUIDE_FILES: GuideFiles = Object.fromEntries(Object.entries(found).map(([path, text]) => [path.slice(FOLDER.length), text]));

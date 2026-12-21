// What an agent reads before its first call, kept in one place: the page's tools and the lean set use these, and
// anything that measures agents puts the same words to a model.

/** run_script's description, in the page and over MCP. */
export const RUN_SCRIPT_DESCRIPTION =
  "Runs a script in the page as the MAXScript Listener (F11) does, `studio` in hand (docs/scripting.md: studio.create, node.modifier, studio.set, studio.step …), and returns its value: an expression's, or what the script `return`s, then what it printed with console.log as `logs:` (each cut at 60,000 characters). A script is one undo step, awaits included, taken back whole if it throws or leaves the scene broken: many edits in one call. It is the user's own page: write only what was asked.";

/** The lean set's instructions (`/__mcp-lean`'s initialize). */
export const LEAN_INSTRUCTIONS =
  "3js Studio, the lean set: a 3D editor that works as 3ds Max does, open in a browser tab. Read script_reference first (the script API in brief, how a Max modeller builds), then build with run_script: parametric objects and modifiers first, a Boolean for holes and cuts. Every writing call answers with a geometry report; check with measure, mesh_check and look; undo takes a step back. Every tool is at /__mcp.";

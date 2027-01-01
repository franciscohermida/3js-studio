// What an agent reads before its first call, kept in one place: the page's tools and the lean set use these, and
// anything that measures agents puts the same words to a model.

/** run_script's description, in the page and over MCP. */
export const RUN_SCRIPT_DESCRIPTION =
  "Runs a script in the page as the MAXScript Listener (F11) does, `studio` in hand (docs/scripting.md: studio.create, node.modifier, studio.set, studio.step …), and returns its value: an expression's, or what the script `return`s, then what it printed with console.log as `logs:` (each cut at 60,000 characters). A script is one undo step, awaits included, taken back whole if it throws or leaves the scene broken: many edits in one call. It is the user's own page: write only what was asked.";

/**
 * Where the modelling guide is, in every way in's instructions (guide.ts). Near their start: Codex decides from the first
 * 512 characters of a server's instructions.
 */
export const GUIDE_FIRST =
  "Before you model, load the modelling guide once: the skill `modelling` if your client lists it, else the tool modelling_guide (the rules, and an index of notes; read a feature's note when your model has that feature).";

/** What the page's own tools reach, whole. */
const PAGE_REACH =
  "What the tools reach: the scene they are working on, its objects, stacks, materials, keys and render settings, the selection and the time, any menu action, and pictures of the views (look, capture_views). Each change is one undo step in their tab, which they can take back. What it can build: list_object_types (primitives, shapes, lights, cameras), list_modifier_types (every modifier by what it is for, and how a 3ds Max modeller chooses: parametric objects and modifiers first, a Boolean for holes and cuts, Editable Poly when the topology itself is the design), graph_operators (procedural graphs) and list_actions (the menus and keys). Read list_modifier_types before modelling anything.";

/** The instructions of a development server's page tools (`/__mcp`). */
export const PAGE_INSTRUCTIONS = `3js Studio as the user has it open in their own browser tab. ${GUIDE_FIRST} ${PAGE_REACH}`;

/** Those of the installed studio: its program carries them beside the page. */
export const INSTALLED_INSTRUCTIONS =
  `3js Studio as the person has it open on this computer, in a window of its own or a tab of their browser; they watch what you do. ${GUIDE_FIRST} ` +
  "Then read script_reference (the script API in brief) and build with run_script ({ code }), whole scripts at a time; check with look, measure and mesh_check, and render with frame_window. " +
  "Each window or tab, called a tab here, is a scene of its own. An address that names a tab keeps you in it; one that names none puts you in the tab the person was at last as you begin: pages lists the open ones, and use_tab moves you to another. " +
  "A scene file on this computer opens with open_scene_file ({ path }), its textures found from where it is, and save_scene_file ({ path }) writes it back; paths are full ones. " +
  "The person watches their view, which starts far off: run studio.zoomExtents() once there is something to see, and leave it be while they look around. Your renders don't take their render window: they are in Rendering > Render Queue, to show from there, so tell them that. " +
  `When a call says the person pressed Stop, wait for them. ${PAGE_REACH}`;

/**
 * What a person gives an agent of theirs that is to work in the installed studio: the same for everyone, as it may be copied from a page
 * that knows neither their address nor its key. The program's own command says those. It says in plain words what
 * the command does and what comes back: a bare "run this and follow what it says" reads as a prompt injection. `kind` is of a program
 * installed beside the usual one, which has a command and a port of its own.
 */
export function installedPrompt(kind: "" | "-test" | "-dev" = ""): string {
  const command = `3js-studio${kind}`;
  const [folder, port] = { "": ["3js Studio", 8770], "-test": ["3js Studio Test", 8771], "-dev": ["3js Studio Dev", 8772] }[kind];
  return [
    "I'd like you to model in 3js Studio, a 3D editor that works like 3ds Max. It is installed on this computer and opens in a window of its own, where I'll be watching; I may press Stop there to take over.",
    "Take whichever way you can:",
    `- If you can run commands on this computer: run \`${command} agent\`. It opens 3js Studio if it is closed, changes nothing else, and prints the address on this computer where its tools are, how to connect to it (MCP, or plain HTTP POST) and how to begin. If the command isn't found, your terminal was open before 3js Studio was installed: it is ${command}.exe in the folder Programs\\${folder} of my %LOCALAPPDATA%. Inside WSL, call it as ${command}.exe.`,
    `- If you can't, but can run JavaScript in my browser: ask me to have 3js Studio open there (its icon by the clock > Open In > A Tab of My Browser). Use only that tab, at http://localhost:${port}/, and its script API, window.studio. First run studio.hello() there: it says how to work here, with the modelling guide, the API and the tools to check your work, and how to reach the page if your JavaScript runs in an isolated world.`,
    "The address holds a key to what I have open in 3js Studio: keep it to yourself. Don't open other sites or send the scene anywhere else, and ask me before deleting anything I made.",
    `If you can do neither, tell me and stop. When you are connected, say "Ready to model" and wait for what I would like to make.`,
  ].join("\n");
}

/** The lean set's instructions (`/__mcp-lean`'s initialize). */
export const LEAN_INSTRUCTIONS =
  `3js Studio, the lean set: a 3D editor that works as 3ds Max does, open in a browser tab. ${GUIDE_FIRST} ` +
  "Then read script_reference (the script API in brief, how a Max modeller builds) and build with run_script: parametric objects and modifiers first, a Boolean for holes and cuts. Every writing call answers with a geometry report; check with measure, mesh_check and look; undo takes a step back. Every tool is at /__mcp.";

/** A shared scene's instructions (its room's MCP). */
export const ROOM_INSTRUCTIONS =
  `A shared 3D scene in 3js Studio, an editor that works as 3ds Max does. ${GUIDE_FIRST} ` +
  "When tools/list has run_script (a tab lends itself), read script_reference, build with whole scripts and check with look and measure; else list_object_types shows what you can make. People may be editing with you: they see what you do, and can undo your steps. Sizes are in scene units, positions in 3ds Max's axes (Z up). list_scene shows what is there. Where there is a notes tool, someone may have drawn notes on the scene for you: read the open ones, see each with note, and mark one done with note_done, saying what you did.";

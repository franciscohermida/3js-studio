// What a scene room and its clients say to each other (server/SceneRoom.ts, client.ts). Scene edits
// travel as path writes, the document's own changes; presence (who is here, what they have
// selected) travels beside them and is never stored. Every message is JSON with a `type` that
// starts with "studio:", apart from the Agents SDK's own messages on the same socket.
import type { SceneDocument } from "@3js-studio/scene";

/** Days a shared scene is kept after it was last opened or edited, unless a service keeps it (server/Rooms.ts): the room lets it go, and the Share panel says so. */
export const EXPIRE_AFTER_DAYS = 30;

/** One write: a path and its new value (undefined removes, sent as a missing `value`). */
/** The most a shared scene may hold, in characters of JSON: about 5 MB, plenty for scenes made here (a box is a few hundred). */
export const MAX_DOCUMENT = 5_000_000;

export interface Write {
  path: string;
  value?: unknown;
  /** For a list of ids several people add to (an object's modifiers): what it was, so the room merges the two (edits.ts, mergeIds). */
  was?: unknown;
}

/** One edit of a person's, taken whole or refused whole; `n` is its number, which only grows with its writer. */
export interface Step {
  n: number;
  writes: Write[];
}

/** What a shared scene's link gives: anyone with it edits, or looks, or it opens nothing by itself (server/door.ts). */
export type SceneAccess = "edit" | "view" | "none";

/**
 * Said in a line's address by a tab that sends `studio:enter`, so the room waits to hear what it brings rather than turn it away. A tab from
 * before (2026-12-31) says nothing, and has nothing to bring.
 */
export const ENTERS = "enters";
/** The header a request says its link's word in, as its key goes in Authorization. */
export const LINK_HEADER = "x-scene-link";

/** What a tab asks to know the line is alive, and what the room answers, without waking for it. */
export const PING = "studio:ping";
export const PONG = "studio:pong";

/** A view as plain data, as @3js-studio/viewport's ViewSnapshot (kept here without three.js, for the Worker). */
export interface PeerViewData {
  kind: string;
  target: [number, number, number];
  orientation: [number, number, number, number];
  distance: number;
  height: number;
  aspect: number;
}

export interface Peer {
  /** Issued by the room, never chosen by the client. */
  id: string;
  name: string;
  color: string;
  /** Selected node ids. */
  selection: string[];
  /** Their active viewport, drawn for others as a camera or the area it shows. */
  view?: PeerViewData;
  /** An agent over the room's MCP: anyone here can undo its last step. */
  agent?: boolean;
  /** An agent's last step, as the room names it ("create material"), and whether someone has taken it back. */
  step?: { label: string; seq?: number; undone?: boolean; inTab?: boolean };
  /** This tab offers itself to the room's agents: calls the room can't run itself (scripts, pictures) go to it. */
  offering?: boolean;
}

/** A tool a tab offers the room's agents: what the room lists for it. */
export interface OfferedToolInfo {
  name: string;
  description: string;
  inputSchema: unknown;
  readOnly?: boolean;
}

/** A tool's answer, as MCP gives it. */
export interface ToolAnswer {
  content: { type: string; text?: string; data?: string; mimeType?: string }[];
  isError?: boolean;
}

export type ClientMessage =
  /**
   * First on every line: what this tab brings, so the room lets it in where its address alone doesn't. `key`: a pass from the service that keeps
   * the scene, or the secret of the browser that shared it. `link`: the word after the room in the link. Never in an address, where they'd be logged.
   */
  | { type: "studio:enter"; key?: string; link?: string }
  /** The browser that shared the scene says what its link gives, while no service keeps it; `newLink`: another link in place of this one. */
  | { type: "studio:share"; owner: string; access?: "edit" | "view"; copies?: boolean; newLink?: true }
  /** The first client of an empty room gives it its document. */
  /**
   * The scene for an empty room; `owner`, a secret the sharing tab keeps, is what lets a tab lend itself later. `steps`: whose steps are in
   * it already, each writer's up to which, so the room knows them when they are sent. `name`: what the sharer's file is called.
   */
  | { type: "studio:init"; doc: SceneDocument; name?: string; owner?: string; steps?: { writer: string; n: number }[] }
  /** Edits from a tab of before steps were numbered (2026-12-22): a batch taken whole or not at all. */
  | { type: "studio:writes"; writes: Write[] }
  /**
   * Edits. `writer` is a secret of the page that made them: with their numbers it lets the room know one it already has, so they can be
   * sent again whenever no answer came. `after` is the writer's last step sent before these and not answered for, 0 when there is none.
   */
  | { type: "studio:steps"; writer: string; after: number; steps: Step[] }
  /** Takes back an agent's last step; with `seq`, only that step, refused when the agent has taken another since. */
  | { type: "studio:undoAgent"; id: string; seq?: number }
  | { type: "studio:presence"; name?: string; selection?: string[]; view?: PeerViewData }
  /** This tab offers itself to the room's agents with these tools, or (null) stops. */
  | { type: "studio:offer"; tools: OfferedToolInfo[] | null; owner?: string }
  /** The tab that shared the scene pressed Stop (or Resume): the room refuses its agents' calls until it resumes. */
  | { type: "studio:pauseAgents"; paused: boolean; owner?: string }
  /**
   * Who is in by a key of their own (a pass, or the sharing browser's secret) lets their agents edit the scene where its link doesn't, or takes
   * that back. The room answers `studio:agents`.
   */
  | { type: "studio:agents"; give: boolean }
  /** The answer to an agent's call the room handed this tab. */
  | { type: "studio:agentResult"; call: number; result: ToolAnswer };

/** How a scene is shared, told to everyone in it (all of whom may edit). `link`: the word after the room in its link, once it was replaced. */
export interface Sharing {
  access: SceneAccess;
  copies: boolean;
  link?: string;
}

/** What the room says of itself to a page that has just opened its link, or that shows the scene: only a room that lets it look says more than `access`. */
export interface RoomLook {
  state: "open" | "expired" | "deleted" | "none";
  access: SceneAccess;
  name?: string;
  copies?: boolean;
  /** Goes up when the scene shown to who only looks has changed, at most every few seconds however busy the room is. */
  seq?: number;
  /** Seconds to wait before asking again: longer the more there are. */
  again?: number;
}

export type ServerMessage =
  /**
   * On joining: who you are, the document (null for an empty room), its sequence, who else is here, whether the scene is kept (never
   * expires). `steps`: this room takes numbered steps and answers a ping. `name`: the scene's, where it was shared with one.
   */
  | { type: "studio:welcome"; you: Peer; doc: SceneDocument | null; name?: string; seq: number; peers: Peer[]; kept?: boolean; steps?: true; share?: Sharing }
  /** What the scene's link gives, changed. */
  | { type: "studio:share"; share: Sharing }
  /**
   * To each as they come in, and at every change: whether they may let their own agents in (`may`: who is in by a key of their own), and until when,
   * in ms since 1970, those can edit. `key`, only in answer to who asked for it: what an agent sends as `Authorization: Bearer <key>` to the
   * room's address for agents, where it edits this one scene; it opens nothing else.
   */
  | { type: "studio:agents"; may: boolean; until?: number; key?: string }
  /** The scene is kept from here, or no longer. */
  | { type: "studio:kept"; kept: boolean }
  /** The room has stored the document this client gave it: from here the scene is the room's to keep. */
  | { type: "studio:holding"; seq?: number }
  | { type: "studio:writes"; by: string; seq: number; writes: Write[] }
  /**
   * To their writer alone: the room has its steps from one to another, but for those it refused, stored as batch `seq`. It speaks of no
   * step before `from`: a refusal among those may not have been told. `writes`, when what it stored isn't what was sent; `had`, when it
   * had them already.
   */
  | { type: "studio:done"; writer: string; from: number; upTo: number; seq: number; writes?: Write[]; had?: true }
  /** One step the room refused, by itself. */
  | { type: "studio:dropped"; writer: string; n: number; reason: string }
  /** The room didn't take those steps now (too many at once, or some before them never came): the writer sends all it has no answer for again. */
  | { type: "studio:again"; writer: string }
  /** A write the room couldn't apply (its object was deleted by someone else): the document, whole. */
  | { type: "studio:resync"; doc: SceneDocument; seq: number; reason: string }
  | { type: "studio:peer"; peer: Peer }
  /**
   * The room won't take you (it is full), its scene has gone, which `gone` says, or you may not edit it, or no longer, which `access` says with
   * what you still may: the connection closes after this.
   */
  | { type: "studio:refused"; reason: string; gone?: "expired" | "deleted"; access?: "view" | "none" }
  /** Something to tell the person who asked, in the Share panel. */
  | { type: "studio:notice"; text: string }
  | { type: "studio:left"; id: string }
  /** An agent's call for the tab that offered itself: run it there, answer with studio:agentResult. */
  | { type: "studio:agentCall"; call: number; name: string; args: Record<string, unknown>; agent: string };

/**
 * The page tools a tab may lend a room's agents, by name: the views, selection,
 * time, measuring and modelling, scripts in the tab's sandbox. Left out on purpose: whatever opens, saves or sends files,
 * fetches an address, runs menu actions, or reloads the page. Rendering is lent (frame_window, MuTracer and the others, 2026-12-09: an agent lighting a scene judges it in the path tracer); a render it reads back is of this tab's scene. The notes too (2026-12-13): the person's notes drawn on the scene, which an agent that came through the share link couldn't read. The room lists no other name a tab sends.
 */
export const LENT_TOOLS: ReadonlySet<string> = new Set(["run_script", "script_reference", "look", "match_camera", "frame_window", "capture_views", "view_point", "measure", "mesh_check", "object_bounds", "place", "poly_select", "poly_edit", "get_selection", "select_objects", "go_to_frame", "zoom_extents", "create_graph_object", "graph_operators", "show_graph", "graph_stats", "notes", "note", "note_done", "add_note"]);

export const isStudioMessage = (data: unknown): data is { type: string } =>
  typeof data === "object" && data !== null && typeof (data as { type?: unknown }).type === "string" && (data as { type: string }).type.startsWith("studio:");

/** Peers' colours: distinct from each other and from the selection's white and the active amber. */
export const PEER_COLORS = ["#5ec8f0", "#f07a5e", "#8be07a", "#c58cf0", "#f0d35e", "#5ef0c2", "#f05e9b", "#7a9ef0"];

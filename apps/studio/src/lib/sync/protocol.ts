// What a scene room and its clients say to each other (server/SceneRoom.ts, client.ts). Scene edits
// travel as path writes, the document's own changes; presence (who is here, what they have
// selected) travels beside them and is never stored. Every message is JSON with a `type` that
// starts with "studio:", apart from the Agents SDK's own messages on the same socket.
import type { SceneDocument } from "@3js-studio/scene";

/** One write: a path and its new value (undefined removes, sent as a missing `value`). */
export interface Write {
  path: string;
  value?: unknown;
}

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
  /** The first client of an empty room gives it its document. */
  /** The scene for an empty room; `owner`, a secret the sharing tab keeps, is what lets a tab lend itself later. */
  | { type: "studio:init"; doc: SceneDocument; owner?: string }
  | { type: "studio:writes"; writes: Write[] }
  /** Takes back an agent's last step; with `seq`, only that step, refused when the agent has taken another since. */
  | { type: "studio:undoAgent"; id: string; seq?: number }
  | { type: "studio:presence"; name?: string; selection?: string[]; view?: PeerViewData }
  /** This tab offers itself to the room's agents with these tools, or (null) stops. */
  | { type: "studio:offer"; tools: OfferedToolInfo[] | null; owner?: string }
  /** The tab that shared the scene pressed Stop (or Resume): the room refuses its agents' calls until it resumes. */
  | { type: "studio:pauseAgents"; paused: boolean; owner?: string }
  /** The answer to an agent's call the room handed this tab. */
  | { type: "studio:agentResult"; call: number; result: ToolAnswer }
  /** Files of the scene (their hashes) that aren't up there any more: expired, 30 days after they were stored. */
  | { type: "studio:missing"; hashes: string[] };

export type ServerMessage =
  /** On joining: who you are, the document (null for an empty room), its sequence, who else is here. */
  | { type: "studio:welcome"; you: Peer; doc: SceneDocument | null; seq: number; peers: Peer[] }
  | { type: "studio:writes"; by: string; seq: number; writes: Write[] }
  /** A write the room couldn't apply (its object was deleted by someone else): the document, whole. */
  | { type: "studio:resync"; doc: SceneDocument; seq: number; reason: string }
  | { type: "studio:peer"; peer: Peer }
  /** The room won't take you (it is full): the connection closes after this. */
  | { type: "studio:refused"; reason: string }
  /** Something to tell the person who asked, in the Share panel. */
  | { type: "studio:notice"; text: string }
  | { type: "studio:left"; id: string }
  /** An agent's call for the tab that offered itself: run it there, answer with studio:agentResult. */
  | { type: "studio:agentCall"; call: number; name: string; args: Record<string, unknown>; agent: string }
  /** Someone here found these files gone: whoever has them sends them again (roomFiles.ts, resend). */
  | { type: "studio:missing"; hashes: string[] };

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

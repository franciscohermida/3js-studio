// The studio's side of a shared scene: it joins the room named in the address (/s/<room>),
// loads the room's document, sends every local edit as path writes and applies everyone else's,
// and shows who else is here with what they have selected and where they look. Sharing a scene
// makes a room, gives it the current document, and moves the address to it. Protocol:
// protocol.ts; the room: server/SceneRoom.ts.
//
// Ordering: the room sends every batch to everyone, the sender included, in its own order. Your
// edits show at once; a path you have written and the room hasn't echoed yet ignores others'
// writes to it, since yours comes later in the room's order and wins there too. So every client
// ends with the room's scene.
import { documentProblem, type Path, type SceneDocument } from "@3js-studio/scene";
import { useLocalStorage } from "@vueuse/core";
import { AgentClient } from "agents/client";
import { computed, ref, shallowRef, watch } from "vue";

import { agent, agentSeen } from "../agentLink.ts";
import { autosavePaused, resumeAutosave, setAfterMerge } from "../files.ts";
import { sceneView } from "../studio.ts";
import { fetchRoomFiles, onMissing, resend, sendNewAssets, uploadForSharing, useRoom } from "./roomFiles.ts";
import { model, selected, viewports } from "../studio.ts";
import { type ClientMessage, isStudioMessage, type Peer, type ServerMessage, type Write } from "./protocol.ts";

/** The room the studio is in, from the address; null when working alone. */
export const roomId = ref<string | null>(roomFromAddress());
export const status = ref<"alone" | "connecting" | "connected" | "offline" | "refused">("alone");
/** Why the room refused or took back an edit, for the Share panel to show. */
export const notice = ref("");
export const me = shallowRef<Peer | null>(null);
export const peers = shallowRef<Peer[]>([]);
/** The name shown to others, remembered between visits. */
export const myName = useLocalStorage("3js-studio:name", "");

let client: AgentClient | null = null;
/** True while applying the room's writes, so they aren't sent back. */
let fromRoom = false;
/** Edits not sent yet: batched, and kept while offline. */
let outbox: Write[] = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;
/** Your writes the room hasn't echoed yet, by path. */
let pending = new Map<string, number>();

function roomFromAddress(): string | null {
  const match = /^\/s\/([A-Za-z0-9_-]{6,64})\/?$/.exec(location.pathname);
  return match ? match[1]! : null;
}

/** A room id nobody can guess: the link is its only key. */
function newRoomId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return [...bytes].map((b) => b.toString(36).padStart(2, "0")).join("").slice(0, 24);
}

function send(message: ClientMessage) {
  client?.send(JSON.stringify(message));
}

/** Takes back an agent's last step, for anyone in the room. */
export const undoAgent = (id: string, seq?: number) => send({ type: "studio:undoAgent", id, ...(seq !== undefined ? { seq } : {}) });
/** Where an agent's MCP client connects, for the room in use. */
export const agentAddress = () => `${location.origin}/agents/scene-room/${roomId.value}/mcp`;

/**
 * This tab offers itself to the room's agents (docs/scripting.md, "For agents"): what the room can't run
 * itself (a script, a picture of the views) it hands to this tab, scripts in the sandbox. One tab at a time: the room
 * takes the newest offer. Off by default and on leaving; kept across a reconnect.
 */
export const offering = ref(false);

/** The secret this tab keeps for a room it shared (sessionStorage, so a reload keeps it): what lets it lend itself. */
const ownerKey = (id: string) => `3js-studio:owner:${id}`;
const ownerToken = ref<string | null>(null);
/** Whether this tab shared the scene it is in: only that tab may lend itself to the room's agents. */
export const canLend = computed(() => !!ownerToken.value);

async function sendOffer() {
  if (!offering.value) return send({ type: "studio:offer", tools: null });
  const { toolsForRoom } = await import("../script.ts");
  send({ type: "studio:offer", tools: toolsForRoom().info, owner: ownerToken.value ?? undefined });
}
// Stop and Resume in the tab that shared the scene hold the room's agents too.
const sendPause = () => ownerToken.value && send({ type: "studio:pauseAgents", paused: agent.value.stopped, owner: ownerToken.value });
watch(
  () => agent.value.stopped,
  () => {
    if (status.value === "connected") sendPause();
  },
);

watch(offering, () => {
  if (status.value === "connected") void sendOffer();
});

/** The room's last refusal of this tab's edits (a resync), and when: an agent's call waits on it. */
let refused: { at: number; reason: string } | null = null;
/** Writes this tab has queued, ever: a call that queued none (a look, a measure) has nothing for the room to refuse. */
let queued = 0;

/**
 * Whether the room kept the edits this tab made since `since`: true once they are all echoed back, the reason when the
 * room refused them. The tab applies an edit at once and the room rules on it after; an agent told "done" for a
 * script the room then refused (over its size, say) rebuilt on nothing.
 */
async function roomVerdict(since: number): Promise<true | string> {
  // Edits still being batched go out first.
  if (outbox.length) {
    if (flushTimer) clearTimeout(flushTimer);
    flush();
  }
  for (let waited = 0; waited < 20_000; waited += 100) {
    if (refused && refused.at >= since) return refused.reason;
    if (!pending.size && !outbox.length) return true;
    if (status.value !== "connected") return "the tab lost its connection to the room before the room kept the change";
    await new Promise((r) => setTimeout(r, 100));
  }
  // No refusal in that time: taken as kept (a refusal comes back at once; a slow echo isn't one).
  return true;
}

/** An agent's call the room handed to this tab: run here, answered back. */
async function answerCall(call: number, name: string, args: Record<string, unknown>) {
  const since = Date.now();
  const queuedBefore = queued;
  let result: Extract<ClientMessage, { type: "studio:agentResult" }>["result"];
  if (!offering.value) result = { isError: true, content: [{ type: "text", text: "That tab no longer offers itself to agents." }] };
  else
    try {
      const { toolsForRoom } = await import("../script.ts");
      result = await toolsForRoom().call(name, args ?? {});
    } catch (error) {
      result = { isError: true, content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }] };
    }
  // Its edits answered for only once the room has them; a call that made none isn't failed by someone else's refused
  // edit (a review, 2026-12-09). Two calls writing at once can't yet be told apart: a refusal fails both.
  if (!result.isError && queued > queuedBefore && (pending.size || outbox.length || (refused && refused.at >= since))) {
    const verdict = await roomVerdict(since);
    if (verdict !== true) result = { isError: true, content: [{ type: "text", text: `The tab made the change, but the shared scene didn't keep it, so it was taken back: ${verdict}. Nothing of this call is in the scene; split it into smaller steps, or make less.` }] };
  }
  send({ type: "studio:agentResult", call, result });
}

function flush() {
  flushTimer = null;
  if (status.value !== "connected" || !outbox.length) return;
  const batch = outbox;
  outbox = [];
  for (const w of batch) pending.set(w.path, (pending.get(w.path) ?? 0) + 1);
  send({ type: "studio:writes", writes: batch });
}

/** Edits go out in batches, at most about 30 a second (a drag streams); offline, they wait. */
function queue(writes: Write[]) {
  queued += writes.length;
  // A path written again straight after itself (a drag, every frame) is sent once, with its latest value;
  // anything else keeps its order, since a later write may depend on an earlier one.
  for (const w of writes) {
    if (outbox.at(-1)?.path === w.path) outbox[outbox.length - 1] = w;
    else outbox.push(w);
  }
  flushTimer ??= setTimeout(flush, 33);
}

/** What this module set up, undone when a hot reload replaces it (else every reload left a ghost in the room). */
const disposers: (() => void)[] = [];

disposers.push(
  model.onChange((changes, cause) => {
    if (fromRoom || cause === "remote" || cause === "animate" || !client) return;
    // Opening a file or a new scene here leaves the room: the room keeps its own scene.
    if (cause === "load") return leave();
    // Undo applied each change's `before`; an edit or redo its `after`.
    queue(changes.map((c) => ({ path: c.path as Path, value: cause === "undo" ? c.before : c.after })));
    // An image named just now goes up, for the others to fetch.
    if (changes.some((c) => /^map:[^/]+$|^object:[^/]+$|\/params(\/(asset|image|ies))?$/.test(c.path))) void sendNewAssets().catch(reportUpload);
  }),
);

// Presence: the room tells everyone else, so your own entry is updated here.
disposers.push(
  watch(selected, (ids) => {
    if (status.value !== "connected") return;
    send({ type: "studio:presence", selection: [...ids] });
    if (me.value) me.value = { ...me.value, selection: [...ids] };
  }),
);

let nameTimer: ReturnType<typeof setTimeout> | null = null;
disposers.push(
  watch(myName, (name) => {
    if (status.value !== "connected") return;
    const shown = name.trim() || "Guest";
    if (me.value) me.value = { ...me.value, name: shown };
    // Sent once typing pauses, not on every key.
    if (nameTimer) clearTimeout(nameTimer);
    nameTimer = setTimeout(() => send({ type: "studio:presence", name: shown }), 400);
  }),
);

// Your active view, sent when it changes (checked a few times a second), for others to draw.
let lastView = "";
const viewTimer = setInterval(() => {
  const v = viewports.value;
  if (status.value !== "connected" || !v) return;
  const view = v.activeView.snapshot();
  const key = JSON.stringify(view, (_k, n: unknown) => (typeof n === "number" ? Math.round(n * 1000) / 1000 : n));
  if (key === lastView) return;
  lastView = key;
  send({ type: "studio:presence", view });
}, 150);
disposers.push(() => clearInterval(viewTimer));

function loadFromRoom(doc: SceneDocument) {
  fromRoom = true;
  try {
    model.load(doc);
  } finally {
    fromRoom = false;
  }
}

/** The room's messages wait while its files arrive: they name what those files draw. Each client's own: another's are its business. */
let waiting: { from: AgentClient | null; events: MessageEvent[] } | null = null;
async function withRoomFiles(doc: SceneDocument, then: () => void) {
  const mine = client;
  waiting = { from: mine, events: [] };
  try {
    await fetchRoomFiles(doc);
  } catch (error) {
    notice.value = `This scene's files didn't all arrive: ${error instanceof Error ? error.message : String(error)}.`;
  }
  // Left meanwhile, or opened something else: what this brought isn't wanted, and mustn't replace it.
  if (mine !== client) {
    if (waiting?.from === mine) waiting = null;
    return;
  }
  const held = waiting?.from === mine ? waiting.events : [];
  waiting = null;
  try {
    then();
  } finally {
    for (const event of held) onMessage(event, mine);
  }
}

function reportUpload(error: unknown) {
  notice.value = `A file didn't upload, so the others won't see it: ${error instanceof Error ? error.message : String(error)}.`;
}

/** Names a pack for the room (in place of an expired one, with `replacing`): not an edit of anyone's, so outside undo, and sent as the document's. */
function namePack(hash: string, replacing?: string) {
  const write = { path: "scene/packs", value: [...(model.doc.packs ?? []).filter((h) => h !== replacing), hash] };
  fromRoom = true;
  try {
    model.applyRemote([write]);
  } finally {
    fromRoom = false;
  }
  if (client) queue([write]);
}

function onMessage(event: MessageEvent, from: AgentClient | null) {
  // A client left behind (a room left, another joined) has nothing to say any more.
  if (from !== client) return;
  if (waiting?.from === from) {
    waiting.events.push(event);
    return;
  }
  let data: unknown;
  try {
    data = JSON.parse(String(event.data));
  } catch {
    return;
  }
  if (!isStudioMessage(data)) return;
  const message = data as ServerMessage;
  switch (message.type) {
    case "studio:welcome": {
      me.value = { ...message.you, name: myName.value.trim() || "Guest" };
      peers.value = message.peers;
      pending = new Map();
      if (message.doc) {
        // Connected once the room's scene is here: edits made while its files come wait with the offline ones, and go
        // on top of the room's scene and out to it.
        const doc = message.doc;
        void withRoomFiles(doc, () => {
          status.value = "connected";
          const offline = outbox;
          outbox = [];
          loadFromRoom(doc);
          if (offline.length) {
            fromRoom = true;
            try {
              model.applyRemote(offline);
            } finally {
              fromRoom = false;
            }
            queue(offline);
          }
          flush();
        });
      } else {
        status.value = "connected";
        send({ type: "studio:init", doc: structuredClone(model.doc) as SceneDocument, owner: ownerToken.value ?? undefined });
      }
      send({ type: "studio:presence", name: myName.value.trim() || "Guest", selection: [...selected.value] });
      if (offering.value) void sendOffer();
      sendPause();
      lastView = "";
      flush();
      break;
    }
    case "studio:writes": {
      if (message.by === me.value?.id) {
        // Your own, echoed: already applied here. But the packs, which the room joins with others' into one list.
        const joined: typeof message.writes = [];
        for (const w of message.writes) {
          const n = (pending.get(w.path) ?? 1) - 1;
          if (n > 0) pending.set(w.path, n);
          else pending.delete(w.path);
          if (w.path === "scene/packs" && n <= 0 && JSON.stringify(w.value) !== JSON.stringify(model.doc.packs)) joined.push(w);
        }
        if (joined.length) {
          fromRoom = true;
          try {
            model.applyRemote(joined);
          } finally {
            fromRoom = false;
          }
          void withRoomFiles(model.doc, () => sceneView.redrawFiles());
        }
        break;
      }
      // Others' writes, except to paths you have written since: yours win in the room's order.
      const writes = message.writes.filter((w) => !pending.has(w.path));
      fromRoom = true;
      let failed = 0;
      try {
        failed = model.applyRemote(writes).failed;
      } finally {
        fromRoom = false;
      }
      // Something here no longer matches the room: take the room's scene again.
      if (failed) client?.reconnect();
      // A pack or an image named just now: it comes, then what it draws shows.
      if (message.writes.some((w) => /^scene\/packs$|^map:|^object:[^/]+$|\/params(\/(asset|image|ies))?$/.test(w.path))) {
        const pack = message.writes.some((w) => w.path === "scene/packs");
        void withRoomFiles(model.doc, () => {
          if (pack) sceneView.redrawFiles();
        });
      }
      break;
    }
    case "studio:notice":
      notice.value = message.text;
      break;
    case "studio:resync":
      refused = { at: Date.now(), reason: message.reason };
      pending = new Map();
      outbox = [];
      loadFromRoom(message.doc);
      notice.value = `Your last edit wasn't kept: ${message.reason}.`;
      break;
    case "studio:refused":
      // Back to working alone, autosave on, at the plain address: a reload shouldn't land on the
      // room that refused (too big a scene, or full) and leave the work unsaved.
      leave();
      status.value = "refused";
      notice.value = message.reason;
      break;
    case "studio:peer":
      // Yours, when the room says whether this tab is the one offering itself (a newer offer elsewhere takes over).
      if (message.peer.id === me.value?.id) {
        me.value = { ...me.value, offering: message.peer.offering };
        if (!message.peer.offering) offering.value = false;
        break;
      }
      // An agent working through the room: the tab that shared the scene shows it on its chip, where Stop pauses them all.
      if (message.peer.agent && message.peer.step && !message.peer.step.undone && canLend.value) {
        const before = peers.value.find((p) => p.id === message.peer.id)?.step;
        if (before?.seq !== message.peer.step.seq || before?.label !== message.peer.step.label) agentSeen(`${message.peer.name}: ${message.peer.step.label}`);
      }
      peers.value = [...peers.value.filter((p) => p.id !== message.peer.id), message.peer];
      break;
    case "studio:agentCall":
      void answerCall(message.call, message.name, message.args);
      break;
    case "studio:missing":
      void resend(message.hashes)
        .then((replaced) => {
          for (const { old, next } of replaced) if (model.doc.packs?.includes(old)) namePack(next, old);
        })
        .catch(reportUpload);
      break;
    case "studio:left":
      peers.value = peers.value.filter((p) => p.id !== message.id);
      break;
  }
}

/** Joins a room (the one in the address when the studio opens, or a new one when sharing). */
export function join(id: string): void {
  client?.close();
  roomId.value = id;
  useRoom(id);
  // Lending is for the room it was ticked in; a tab that shared this one holds its secret.
  offering.value = false;
  ownerToken.value = sessionStorage.getItem(ownerKey(id));
  // The room keeps a shared scene; autosave here would overwrite your own last scene with it.
  autosavePaused.value = true;
  status.value = "connecting";
  client = new AgentClient({ agent: "scene-room", name: id, host: location.host });
  const mine = client;
  client.addEventListener("message", (event) => onMessage(event, mine));
  client.addEventListener("close", () => {
    if (status.value === "connected") status.value = "offline";
  });
  client.addEventListener("open", () => {
    if (status.value === "offline") status.value = "connecting";
  });
}

/** The scene's files going up, for the Share panel to say so. */
export const uploading = ref(false);

/** Shares the scene: its files go up, then a new room with this document, and the address that reaches it. */
/** Shared only so this person's own agent can reach the tab (the Agent dialog): the room doesn't ask them for a name. */
export const sharedForAgent = ref(false);

export async function share(): Promise<string | null> {
  // A room takes only a whole document: one it would refuse is said here, not left as an empty room.
  const problem = documentProblem(model.doc);
  if (problem) {
    notice.value = `Not shared: the scene has a problem (${problem}).`;
    return null;
  }
  uploading.value = true;
  notice.value = "";
  // The room's id first: its files are kept under it.
  const id = newRoomId();
  useRoom(id);
  try {
    const pack = await uploadForSharing();
    // A new room's document names only what is up there for it, not an earlier room's.
    fromRoom = true;
    try {
      model.applyRemote([{ path: "scene/packs", value: pack ? [pack] : undefined }]);
    } finally {
      fromRoom = false;
    }
  } catch (error) {
    notice.value = `Not shared: ${error instanceof Error ? error.message : String(error)}.`;
    return null;
  } finally {
    uploading.value = false;
  }
  sessionStorage.setItem(ownerKey(id), newRoomId() + newRoomId());
  history.pushState(null, "", `/s/${id}`);
  join(id);
  return location.href;
}

/** Leaves the room and keeps working alone on a copy. */
export function leave(): void {
  client?.close();
  client = null;
  resumeAutosave();
  roomId.value = null;
  offering.value = false;
  ownerToken.value = null;
  status.value = "alone";
  peers.value = [];
  me.value = null;
  pending = new Map();
  outbox = [];
  history.pushState(null, "", "/");
}

onMissing((hashes) => send({ type: "studio:missing", hashes }));

if (roomId.value) join(roomId.value);

// In a room: what is merged goes up as a pack the others fetch; a new image goes up as itself.
setAfterMerge(() => {
  if (!client) return;
  void uploadForSharing()
    .then((hash) => {
      if (hash && !model.doc.packs?.includes(hash)) namePack(hash);
    })
    .catch(reportUpload);
});

if (import.meta.hot)
  import.meta.hot.dispose(() => {
    client?.close();
    client = null;
    for (const dispose of disposers) dispose();
  });

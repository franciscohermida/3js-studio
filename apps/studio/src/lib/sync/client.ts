// The studio's side of a shared scene: it joins the room named in the address (/s/<room>),
// loads the room's document, sends every local edit as path writes and applies everyone else's,
// and shows who else is here with what they have selected and where they look. Sharing a scene
// makes a room, gives it the current document, and moves the address to it. Protocol:
// protocol.ts; the room: server/SceneRoom.ts.
//
// Ordering: the room applies everyone's edits in one order. Your edits show at once, and wait
// (edits.ts, RoomEdits) until the room answers for each: what shows is the room's scene with those
// over it, so every client ends with the room's scene. They wait as long as it takes: with the
// connection down, or gone without a word (`beat`), they are kept in this browser (unsent.ts) and go
// again once it is back, from this page or the next. The room knows a step it already has.
import { loadModifiers } from "@3js-studio/cook";
import { documentProblem, migrateDocument, peek, type SceneDocument } from "@3js-studio/scene";
import { useLocalStorage } from "@vueuse/core";
import { AgentClient } from "agents/client";
import { computed, ref, shallowRef, watch } from "vue";

import { agent, agentSeen, agentsPutOut } from "../agentLink.ts";
import { autosavePaused, baseName, fileNotice, forgetKeptViews, frameOpened, noRestore, openSharedPage, restoreAutosave, resumeAutosave, setAfterMerge, setAside, showRecovered } from "../files.ts";
import { holdsWork } from "../keeping.ts";
import { placedScenes } from "../generatorTypes.ts";
import { sceneView } from "../studio.ts";
import { namesImage, type Refused, refusedText, RoomEdits, unkeyed, whyRefused, type Waiting, writeOf } from "./edits.ts";
import type { AskedCopy } from "./copyAsked.ts";
import { bringLeft, cutUploads, fetchRoomFiles, filesOnlyHere, forgetLeft, imagesComing, onLateImage, sendNewAssets, uploadForSharing, useRoom } from "./roomFiles.ts";
import { askPass, entering, everPassed, knowLink, linkAt, ownerKey, pathOf, secretHere, SHARING, stillSharing, wordOf } from "./link.ts";
import { forgetShared, rememberShared } from "./sharedScenes.ts";
import { fileName, model, problem, selected, viewports } from "../studio.ts";
import { type ClientMessage, ENTERS, isStudioMessage, MAX_DOCUMENT, type Peer, PING, PONG, type ServerMessage, type Sharing, type Write } from "./protocol.ts";
import { forgetRoom, forgetStep, holdWriter, keepAtOnce, keepStep, letGo, takeLeft } from "./unsent.ts";

/** The room the studio is in, from the address; null when working alone. */
export const roomId = ref<string | null>(roomFromAddress());
export const status = ref<"alone" | "connecting" | "connected" | "offline" | "refused">("alone");
/** Why the room refused or took back an edit, for the Share panel to show. */
export const notice = ref("");
/** Whether the shared scene is kept for good rather than for its days without use, as the room says. */
export const kept = ref(false);
/** What the scene's link gives, as the room says; null until it has, or from a room of an older server. */
export const sharedAs = shallowRef<Sharing | null>(null);
/** Whether this browser may choose that here: it shared the scene, and no service keeps it. */
export const canShareAs = computed(() => !!roomId.value && status.value === "connected" && !kept.value && !!sharedAs.value && !!secretHere(roomId.value));
/** Set once this tab was let out of a scene someone worked in here: `why`; `look`, its link, where they may still look at it; `read`, once they were shown it whole. */
export const putOut = shallowRef<{ why: string; look?: string; read?: true } | null>(null);
export const putOutRead = (): void => void (putOut.value &&= { ...putOut.value, read: true });
export const me = shallowRef<Peer | null>(null);
export const peers = shallowRef<Peer[]>([]);
/** The name shown to others, remembered between visits. */
export const myName = useLocalStorage("3js-studio:name", "");

let client: AgentClient | null = null;
/** True while applying the room's writes, so they aren't sent back. */
let fromRoom = false;
/** This tab's edits and the room's scene, from joining it to leaving it. */
let edits: RoomEdits | null = null;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
/** The room takes numbered steps and answers a ping: one of an older server does neither. */
let numbered = false;
/** Counts the connections made and lost: what was begun on one isn't finished on the next. */
let line = 0;
/** What earlier pages of this browser left for the room, being taken over: nothing goes before it, as it was made before. */
let left: Promise<void> = Promise.resolve();

function roomFromAddress(): string | null {
  return linkAt(location.pathname)?.room ?? null;
}

/** A room id nobody can guess: the link is its first key. */
function newRoomId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return [...bytes].map((b) => b.toString(36).padStart(2, "0")).join("").slice(0, 24);
}

const open = () => !!client && client.readyState === WebSocket.OPEN;
/** Only on an open line: the socket would keep it for the next one, where it no longer means what it did. */
function send(message: ClientMessage) {
  if (open()) sendText(JSON.stringify(message));
}

/** Takes back an agent's last step, for anyone in the room. */
export const undoAgent = (id: string, seq?: number) => send({ type: "studio:undoAgent", id, ...(seq !== undefined ? { seq } : {}) });

/** What an agent is given to work in the scene from a terminal: the room's address for agents, and a key where the address alone doesn't let it edit. */
export interface AgentAccess {
  address: string;
  key?: string;
  until?: number;
}
/** This person's own agents, as the room says: until when they can edit here by the key they were given. Null for who came by the link, and may give none. */
export const ownAgents = shallowRef<{ until?: number } | null>(null);
/** The key as the room gives it, for who asked. */
let given: { key: string; until: number } | null = null;
let agentsOver: ReturnType<typeof setTimeout> | undefined;
/** Where the link lets anyone edit an agent comes by it too, as it always did; but for who isn't known here to have shared the scene, whose own agents alone use their tab. */
const byLink = () => sharedAs.value === null || (sharedAs.value.access === "edit" && !(ownAgents.value && !ownerToken.value));

function takeAgents({ may, until, key }: Extract<ServerMessage, { type: "studio:agents" }>): void {
  if (ownAgents.value?.until && !until) agentsPutOut();
  ownAgents.value = may ? { ...(until && { until }) } : null;
  if (key && until) given = { key, until };
  clearTimeout(agentsOver);
  if (may && until) agentsOver = setTimeout(() => ownAgents.value?.until === until && (ownAgents.value = {}), until - Date.now());
  // The room holds a person's own agents, which it may only now know of.
  if (may && agent.value.stopped) sendPause();
}
/** What an agent needs here, asked of the room where that is a key; null when the room gave none. */
export async function agentAccess(): Promise<AgentAccess | null> {
  const id = roomId.value;
  if (!id) return null;
  const address = `${location.origin}/agents/scene-room/${id}/mcp`;
  if (byLink()) return { address: `${address}${sharedAs.value?.link ? `?link=${sharedAs.value.link}` : ""}` };
  const heard = async (it: () => boolean) => {
    for (let k = 0; k < 100 && !it() && roomId.value === id; k++) await new Promise((r) => setTimeout(r, 50));
    return it();
  };
  // In by the secret of the browser that shared the scene until a service kept it: from then, by who the service knows them for.
  if (!ownAgents.value && (await askPass(id))) {
    send(await entering(id));
    await heard(() => !!ownAgents.value);
  }
  if (!ownAgents.value) return null;
  given = null;
  send({ type: "studio:agents", give: true });
  return (await heard(() => !!given)) ? { address, ...given! } : null;
}
/** Takes the key back from this person's agents: they are out at once. */
export const endAgents = () => send({ type: "studio:agents", give: false });

/** Chooses what the scene's link gives, whether copies may be made, or another link in place of this one. The room answers everyone in it. */
export function shareAs(next: { access?: "edit" | "view"; copies?: boolean; newLink?: true }): void {
  const owner = roomId.value && secretHere(roomId.value);
  if (owner) send({ type: "studio:share", owner, ...next });
}
function takeSharing(share: Sharing | undefined): void {
  const room = roomId.value;
  sharedAs.value = share ?? null;
  if (!share || !room) return;
  const link = { room, ...(share.link && { word: share.link }) };
  knowLink(link);
  // The address is the link people copy.
  if (location.pathname !== pathOf(link)) history.replaceState(history.state, "", pathOf(link) + location.hash);
}

/**
 * This tab offers itself to the room's agents (docs/scripting.md, "For agents"): what the room can't run
 * itself (a script, a picture of the views) it hands to this tab, scripts in the sandbox. One tab at a time: the room
 * takes the newest offer. Off by default and on leaving; kept across a reconnect.
 */
export const offering = ref(false);

/** The secret this tab keeps for a room it shared (link.ts): what lets it lend itself. */
const ownerToken = ref<string | null>(null);
/** Whether this tab may lend itself to agents: to all the room's where it shared the scene, to its person's own where they are in by a key of theirs. */
export const canLend = computed(() => !!ownerToken.value || !!ownAgents.value);
watch(canLend, (can) => !can && (offering.value = false));

export { secretHere };

async function sendOffer() {
  if (!offering.value) return send({ type: "studio:offer", tools: null });
  const { toolsForRoom } = await import("../script.ts");
  send({ type: "studio:offer", tools: toolsForRoom().info, owner: ownerToken.value ?? undefined });
}
// Stop and Resume hold the room's agents too: all of them from the tab that shared the scene, a person's own from any tab of theirs.
const sendPause = () => canLend.value && send({ type: "studio:pauseAgents", paused: agent.value.stopped, owner: ownerToken.value ?? undefined });
watch(
  () => agent.value.stopped,
  () => {
    if (status.value === "connected") sendPause();
  },
);

watch(offering, () => {
  if (status.value === "connected") void sendOffer();
});

/** This page's steps the room refused, lately: an agent's call waits on them. */
let refusals: { n: number; reason: string }[] = [];

/**
 * What became of the steps this tab made after `since`: "" once the room has them all, or what to tell an agent. The tab applies
 * an edit at once and the room rules on it after; an agent told "done" for a script the room then refused (over its size, say)
 * rebuilt on nothing.
 */
async function roomVerdict(since: number): Promise<string> {
  const mine = edits;
  if (!mine) return "";
  const upTo = mine.last;
  // Edits still being batched go out first.
  if (flushTimer) clearTimeout(flushTimer);
  flush();
  const waits = () => mine.waiting.some((s) => s.writer === mine.writer && s.n > since && s.n <= upTo);
  for (let waited = 0; waited < 20_000 && waits(); waited += 100) {
    if (status.value !== "connected") return "The change is made in this tab, but its connection to the shared scene went before the others could have it: it is kept, and goes to them once the connection is back.";
    await new Promise((r) => setTimeout(r, 100));
  }
  // No answer in that time: taken as kept (a refusal comes back at once; a slow answer isn't one).
  const refused = refusals.filter((r) => r.n > since && r.n <= upTo);
  if (!refused.length) return "";
  const reasons = [...new Set(refused.map((r) => r.reason))].join("; ");
  return `The tab made the change, but the shared scene refused ${refused.length === upTo - since ? "it" : `${refused.length} of its ${upTo - since} steps`}, so ${refused.length === 1 ? "that was" : "those were"} taken back: ${reasons}. Look at what is there, then split it into smaller steps, or make less.`;
}

/** An agent's call the room handed to this tab: run here, answered back. */
async function answerCall(call: number, name: string, args: Record<string, unknown>) {
  const since = edits?.last ?? 0;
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
  // edit. Two calls writing at once can't yet be told apart: a refusal fails both.
  if (!result.isError && edits && edits.last > since) {
    const verdict = await roomVerdict(since);
    if (verdict) result = { isError: true, content: [{ type: "text", text: verdict }] };
  }
  const answer: ClientMessage = { type: "studio:agentResult", call, result };
  // With the line down it waits for the next one: the room still waits for it.
  if (status.value === "connected" && open()) send(answer);
  else answers.push(answer);
}
let answers: ClientMessage[] = [];

/** Edits go out in batches, at most about 30 a second (a drag streams); offline, they wait, and are kept. */
function flush() {
  flushTimer = null;
  if (!edits) return;
  if (status.value !== "connected" || !open()) return keepSoon();
  if (numbered) {
    for (const message of edits.take()) send({ type: "studio:steps", ...message });
    for (const s of edits.tooBig.splice(0)) drop(s.writer, s.n, `it is ${(JSON.stringify(s.writes).length / 1_000_000).toFixed(0)} MB, and a shared scene holds at most ${MAX_DOCUMENT / 1_000_000} MB`);
    return;
  }
  // An older server refuses what comes faster than it allows, 60 a second.
  for (const s of edits.takeForOlder(20)) send({ type: "studio:writes", writes: s.writes });
  if (edits.waiting.some((s) => !s.sent)) flushTimer ??= setTimeout(flush, 500);
}

/** An edit made here, on its way to the room: `of`, the person's step it is a piece of. */
function queue(writes: Write[], label: string, of: string) {
  if (!edits || !writes.length) return;
  // Settled once this edit is over: it is still being told to whatever else listens.
  if (edits.edit(writes, label, of)) queueMicrotask(() => edits && show(edits.settle(model.doc)));
  counted();
  flushTimer ??= setTimeout(flush, 33);
}

/** Puts the room's side of things on screen: not this tab's edits, so neither undone here nor sent. */
function show(writes: readonly Write[], again = true) {
  if (!writes.length) return;
  fromRoom = true;
  let failed = 0;
  try {
    failed = model.applyRemote(writes).failed;
  } finally {
    fromRoom = false;
  }
  // Something here no longer matches: all of it is gone through.
  if (failed && again && edits) show(edits.differences(model.doc), false);
}

// ── What the room hasn't answered for ──
/** How many of this person's changes that is; and whether they are only in this tab, as the browser couldn't keep them. */
const unsent = ref(0);
const onlyHere = ref(false);
const counted = () => (unsent.value = edits?.count ?? 0);

let keepTimer: ReturnType<typeof setTimeout> | null = null;
function keepSoon() {
  keepTimer ??= setTimeout(() => {
    keepTimer = null;
    if (edits) void keep(edits.waiting);
  }, 250);
}
async function keep(steps: readonly Waiting[]) {
  const room = roomId.value;
  if (!room || !steps.length) return;
  const done = await Promise.allSettled(steps.map((s) => keepStep(room, s)));
  if (room === roomId.value) onlyHere.value = done.some((d) => d.status === "rejected");
}
/** The page may be going: at once. */
function keepNow() {
  if (edits?.waiting.length && roomId.value) keepAtOnce(roomId.value, edits.waiting);
}

/** Steps the room refused, said together while they keep coming. */
let refusedNow: Refused[] = [];
let refusedAt = 0;
function sayRefused(step: Waiting, reason: string) {
  if (Date.now() - refusedAt > 5000) refusedNow = [];
  refusedAt = Date.now();
  refusedNow.push({ writer: step.writer, n: step.n, of: step.of, label: step.label, reason });
  notice.value = problem.value = refusedText(refusedNow);
}

/** How many changes were waiting when the line came back: said once they are all in. */
let returning = 0;
/** The room has answered for these. */
function answered(steps: readonly Waiting[]) {
  for (const s of steps) forgetStep(roomId.value!, s);
  counted();
  if (edits?.waiting.length) return;
  onlyHere.value = false;
  if (returning) fileNotice.value = `Back online: ${returning === 1 ? "the change you made meanwhile is" : `the ${returning} changes you made meanwhile are`} in the shared scene.`;
  returning = 0;
}

/** This page's steps the room took a piece of, by what Undo has them as. */
const stands = new Set<string>();
/** A step the room refused: it goes from the screen and from Undo, and it alone; the person is told which. */
function drop(writer: string, n: number, reason: string) {
  const gone = edits?.refused(writer, n, model.doc);
  if (!edits || !gone) return;
  show(gone.writes);
  if (writer === edits.writer) {
    refusals = [...refusals.slice(-200), { n, reason: whyRefused(reason) }];
    // A long drag goes up in pieces: Undo has it still while one of them stands.
    if (/^\d+$/.test(gone.step.of) && !stands.has(gone.step.of)) model.history.forget(Number(gone.step.of));
  }
  returning = 0;
  sayRefused(gone.step, reason);
  answered([gone.step]);
}
/** The room has a writer's steps, from one up to another. */
function took(writer: string, from: number, upTo: number, answer: { seq: number; writes?: Write[]; had?: boolean }) {
  if (!edits) return;
  // The room takes steps only once it holds the scene.
  held();
  sendFiles();
  const gap = !answer.had && edits.seq !== null && answer.seq !== edits.seq + 1;
  const { steps, writes } = edits.done(writer, from, upTo, answer, model.doc);
  show(writes);
  for (const s of steps) if (writer === edits.writer) stands.add(s.of);
  if (stands.size > 200) stands.delete(stands.values().next().value!);
  answered(steps);
  // Someone else's packs, joined with the ones named here.
  if (writes.some((w) => w.path === "scene/packs")) void withRoomFiles(model.doc, () => sceneView.redrawFiles());
  if (gap) client?.reconnect();
}

// ── Whether the line is alive ──
// A line can die without closing (a laptop that slept, a change of network), and the browser says so only minutes later. So
// a tab that has heard nothing for a while asks, and the room's side answers by itself; no answer in time is a dead line.
const BEAT_MS = 500;
const QUIET_MS = 1500;
/** Beats without an answer: each is a turn of the page's own, so a page that was busy doesn't blame the line. */
const PATIENCE = 5;
/** An open line on which nothing comes at all, not even the room's welcome. */
const WELCOME_MS = 30_000;
/** Doubled each time it isn't enough, up to four minutes: a big scene on a slow line comes as one message, and nothing says it is coming. */
let welcomeSlack = 1;
/** A sent step with no answer on a line that is alive: long enough for a big one on a slow line. */
const STUCK_MS = 30_000;
let stuck: { step: Waiting; since: number } | undefined;
let heard = 0;
let asked = 0;
/** What went out and may still be on its way, taking a line of 100 KB a second: the answer comes after it. */
let onItsWay = 0;
/** Beats given to the question asked last, and what the socket still held then. */
let patience = PATIENCE;
let held0 = 0;
/** Doubled each time a line is given up soon after the one before, for a slow one. */
let slack = 1;
let gaveUp = -Infinity;
/** Since when the room can't be reached, and whether that is said. */
let awaySince = 0;
const away = ref(false);
const hear = () => {
  heard = performance.now();
  asked = 0;
};
function sendText(text: string) {
  onItsWay += text.length;
  client?.send(text);
}
function ask() {
  if (asked || !numbered || !open() || status.value !== "connected") return;
  asked = 1;
  patience = PATIENCE + onItsWay / BEAT_BYTES;
  held0 = client!.bufferedAmount;
  sendText(PING);
}
const BEAT_BYTES = 50_000;
const beat = setInterval(() => {
  onItsWay = Math.max(0, onItsWay - BEAT_BYTES);
  if (!client || !edits) return;
  const now = performance.now();
  if (status.value !== "connected") {
    // A first connection is given longer; one open is only waiting for the scene.
    if (open()) {
      if (!waiting && now - heard > WELCOME_MS * welcomeSlack) {
        welcomeSlack = Math.min(8, welcomeSlack * 2);
        hear();
        client.reconnect();
      }
      return;
    }
    awaySince ||= now;
    away.value ||= now - awaySince > (status.value === "offline" || unsent.value ? 1000 : 3000);
    return;
  }
  awaySince = 0;
  away.value = false;
  // What the socket holds is going out: the line is slow, not dead.
  if (asked && client.bufferedAmount < held0) {
    held0 = client.bufferedAmount;
    asked = 1;
  }
  if (asked && ++asked > patience * slack) {
    slack = now - gaveUp < 60_000 ? Math.min(8, slack * 2) : 1;
    gaveUp = now;
    asked = 0;
    // Given up here and tried again at once; what was sent and not answered for goes again.
    client.reconnect();
    away.value = true;
    return;
  }
  if (now - heard > QUIET_MS) ask();
  // The line is alive and the oldest step still has no answer (the room failed at it): it goes again, which does no harm.
  const oldest = edits.waiting.find((s) => s.sent);
  if (!numbered || !oldest || oldest !== stuck?.step) stuck = oldest && { step: oldest, since: now };
  else if (now - stuck.since > STUCK_MS) {
    stuck = undefined;
    edits.unsend();
    flush();
  }
  // Answered for in a moment, as a rule: one that isn't is kept.
  const late = edits.waiting.filter((s) => Date.now() - s.at > 1000);
  if (late.length) void keep(late);
}, BEAT_MS);
/** The browser says something of the network, or the tab is looked at again: asked now. */
function onNetwork() {
  if (!client || document.visibilityState === "hidden") return;
  if (status.value === "connected") ask();
  else if (navigator.onLine && status.value === "offline") client.reconnect();
}

/** Said in the status bar while the room can't be reached. */
export const offlineLine = computed(() => {
  if (!away.value || sharing.value) return "";
  const n = unsent.value;
  if (onlyHere.value || filesOnlyHere.value) return "Offline: your last changes are only in this tab, as this browser couldn't keep them. Leave it open until the connection is back.";
  if (n) return `Offline: ${n === 1 ? "your change is kept in this browser, and goes" : `your ${n} changes are kept in this browser, and go`} to the shared scene once the connection is back.`;
  return "Offline: what you change is kept in this browser, and goes to the shared scene once the connection is back.";
});

/** What this module set up, undone when a hot reload replaces it (else every reload left a ghost in the room). */
const disposers: (() => void)[] = [];
const listen = (target: EventTarget, type: string, listener: (event: Event) => void) => {
  target.addEventListener(type, listener);
  disposers.push(() => target.removeEventListener(type, listener));
};
listen(window, "pagehide", keepNow);
listen(document, "visibilitychange", () => (document.visibilityState === "hidden" ? keepNow() : onNetwork()));
listen(window, "online", onNetwork);
listen(window, "offline", onNetwork);
// The browser's own "Leave site?": only while changes are nowhere but here.
listen(window, "beforeunload", (event) => ((onlyHere.value && unsent.value) || filesOnlyHere.value) && event.preventDefault());
disposers.push(() => clearInterval(beat));

/** Undo and Redo are steps of their own; one that takes back several edits is one. */
let turn = "";
let turns = 0;
function thisTurn(): string {
  if (!turn) {
    turn = `u${++turns}`;
    queueMicrotask(() => (turn = ""));
  }
  return turn;
}

disposers.push(
  model.onChange((changes, cause) => {
    if (fromRoom || cause === "remote" || cause === "animate" || !client) return;
    // Opening a file or a new scene here leaves the room: the room keeps its own scene.
    if (cause === "load") return leave();
    // Undo applied each change's `before`; an edit or redo its `after`.
    const undoing = cause === "undo";
    // The step as Undo has it: the one open, or the last one done, which is this.
    const { history, inProgress } = model;
    const [label, of] = cause === "edit" ? [inProgress ?? history.next.undo ?? "Change", String(inProgress ? history.mark() : (model.settlingInto ?? history.mark() - 1))] : [undoing ? "Undo" : "Redo", thisTurn()];
    const writes = changes.map((c) => (undoing ? writeOf(c.path, c.before, c.after) : writeOf(c.path, c.after, c.before)));
    // Without its keys a value stays as it is here, and each of the others has it at a time of their own.
    for (const c of changes) for (const path of undoing ? unkeyed(c.path, c.after, c.before) : unkeyed(c.path, c.before, c.after)) {
      const value = peek(model.doc, path);
      if (value !== undefined) writes.push({ path, value });
    }
    queue(writes, label, of);
    // An image named just now goes up, for the others to fetch.
    if (changes.some((c) => namesImage(c.path))) void sendNewAssets().catch(reportUpload);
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
async function withRoomFiles(doc: SceneDocument, then: () => void, first?: () => Promise<void>) {
  const mine = client;
  waiting = { from: mine, events: [] };
  await first?.();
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
    showRecovered(fileNotice.value);
  } finally {
    for (const event of held) onMessage(event, mine);
  }
}

/** A file didn't go up, or an earlier page was still sending one: asked for again when the line is back. */
let owed = false;
function reportUpload(error: unknown) {
  // One stopped by leaving the room: there is nobody to send it to any more.
  if (!client) return;
  owed = true;
  if (status.value !== "connected") return;
  notice.value = `A file didn't upload, so the others won't see it: ${error instanceof Error ? error.message : String(error)}.`;
}

onLateImage(() => void sendNewAssets().catch(reportUpload));

/** Names a pack for the room: not an edit of anyone's, so outside undo, and sent as the document's. */
const namePack = (hash: string) => queue([{ path: "scene/packs", value: [...(model.doc.packs ?? []), hash] }], "Files", hash);
/** What the scene draws with that isn't up there goes, and its pack is named. */
async function sendAll(): Promise<void> {
  const { pack, failed } = await uploadForSharing();
  if (pack && !model.doc.packs?.includes(pack)) namePack(pack);
  if (failed) throw failed;
}
function sendOwed(): void {
  if (!owed) return;
  owed = false;
  void sendAll().then(forgetLeft).catch(reportUpload);
}

/** The room's scene as it says it is now. One on screen already changes only where it differs, and Undo goes on. */
function takeScene(doc: SceneDocument, seq: number) {
  if (!edits) return;
  if (edits.room) {
    migrateDocument(doc);
    edits.start(doc, seq);
  } else {
    loadFromRoom(doc);
    edits.start(model.doc, seq);
  }
  show(edits.differences(model.doc));
}
/** The room this tab last framed: a reload there gives its views back, and any other scene is framed as it opens. */
const FRAMED = "3js-studio:framed-room";
function framedHere(id: string): boolean {
  try {
    if (sessionStorage.getItem(FRAMED) === id) return true;
    sessionStorage.setItem(FRAMED, id);
  } catch {
    // No session storage: no views kept either.
  }
  return false;
}
/** The room's scene opened in this tab, as a file is: under its name, the views on it. Without this a small model was a speck in the grid's views. */
function sceneOpened(name: string | undefined): void {
  if (name) fileName.value = name;
  if (!framedHere(roomId.value!)) forgetKeptViews();
  void frameOpened();
}
/** This tab's scene, given to a room that has none: what was done to it before is in it. */
function giveScene() {
  if (!edits) return;
  // Steps an earlier page kept may be later than the copy of the scene this one has from it (a crash): they are done over it.
  if (edits.waiting.some((s) => s.writer !== edits!.writer) && !documentProblem(edits.over(model.doc))) {
    edits.start(model.doc, null);
    show(edits.differences(model.doc));
  }
  // An older server doesn't know them by number, and would do them again.
  if (!numbered) {
    for (const s of edits.waiting) forgetStep(roomId.value!, s);
    edits.waiting = [];
    counted();
  }
  const steps = edits.give(model.doc);
  send({ type: "studio:init", doc: edits.room!, name: fileName.value ? baseName() : undefined, owner: ownerToken.value ?? undefined, steps });
}
/** In the room: what waited goes. */
function connected() {
  status.value = "connected";
  welcomeSlack = 1;
  hear();
  returning = edits?.count ?? 0;
  flush();
  for (const answer of answers.splice(0)) send(answer);
  if (joined) void adopt();
  joined = true;
}
/** Back in the room after a break: what another tab of this browser left meanwhile, closed with the line down, goes too. */
let joined = false;
async function adopt() {
  const [mine, id] = [edits, roomId.value];
  if (!mine || !id) return;
  const steps = await takeLeft(id);
  if (!steps.length || edits !== mine || !mine.room) return;
  mine.takeOver(steps);
  show(mine.differences(model.doc));
  counted();
  if (status.value === "connected") flush();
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
      kept.value = !!message.kept;
      askedAgain = false;
      passWait = 5000;
      takeSharing(message.share);
      numbered = !!message.steps;
      edits?.unsend();
      const mine = line;
      if (message.doc) {
        // Connected once the room's scene is here: edits made while its files come wait with the offline ones, and go
        // on top of the room's scene and out to it.
        const doc = message.doc;
        let aside: Awaited<ReturnType<typeof setAside>> | null = null;
        // The room took this tab's scene and the connection went before it said so. What was changed here since is among the steps
        // kept for it; anything that isn't is in no room, and stays in Recover.
        const first = async () => {
          await left;
          const plain = (d: SceneDocument) => JSON.stringify({ ...d, packs: undefined });
          if (edits && !edits.room && sharing.value && plain(edits.over(doc)) !== plain(model.doc)) aside = await setAside();
        };
        void withRoomFiles(doc, () => {
          // The line went meanwhile: the next one's welcome says how things are.
          if (line !== mine) return;
          // Said before `held` ends the share: the tab's own scene was restored, and the room's takes its place.
          if (sharing.value) fileNotice.value = aside ? `This is the shared scene. ${aside.kept ? "What you changed after sharing it, before the server answered, is in File > Recover Scene." : "What you changed after sharing it couldn't be kept."}` : "";
          // Not this tab's own scene, shared from here a moment ago, nor one it already had when the line went.
          const opens = !sharing.value && !edits?.room && !reloadedHere;
          reloadedHere = false;
          held();
          holdsScene = true;
          takeScene(doc, message.seq);
          if (opens) sceneOpened(message.name);
          aside?.left();
          connected();
          sendFiles();
          sendOwed();
        }, first);
      } else if (!holdsScene) {
        // A link to nothing: an empty scene given to it would be the room's for everyone who came after.
        turnedAway("There is no shared scene at this address: the link may be cut short, or the scene has expired.");
        break;
      } else {
        const asked = client;
        void left.then(() => {
          if (line !== mine) return;
          giveScene();
          connected();
          // They went with the scene: nobody was offline.
          returning = 0;
          // A server from before `studio:holding` never says so, but answers every write it takes: one that changes nothing is
          // written then, as the room joins the packs it is given to its own.
          setTimeout(() => client === asked && sharing.value && status.value === "connected" && queue([{ path: "scene/packs", value: model.doc.packs ?? [] }], "Files", "asked"), 2000);
        });
      }
      send({ type: "studio:presence", name: myName.value.trim() || "Guest", selection: [...selected.value] });
      if (offering.value) void sendOffer();
      sendPause();
      lastView = "";
      break;
    }
    case "studio:writes": {
      // Of a line since lost: the next one brings the scene whole.
      if (!edits?.room || status.value !== "connected") break;
      // An older server sends a tab its own too, in the order they went.
      const oldest = numbered ? undefined : edits.waiting.find((s) => s.sent);
      if (oldest && message.by === me.value?.id) {
        took(oldest.writer, oldest.n, oldest.n, { seq: message.seq, writes: message.writes });
        break;
      }
      // One is missing: the scene is taken whole again.
      if (edits.seq !== null && message.seq !== edits.seq + 1) {
        client?.reconnect();
        break;
      }
      show(edits.others(message.writes, message.seq, model.doc));
      // A pack or an image named just now: it comes, then what it draws shows.
      if (message.writes.some((w) => w.path === "scene/packs" || namesImage(w.path))) {
        const pack = message.writes.some((w) => w.path === "scene/packs");
        void withRoomFiles(model.doc, () => {
          if (pack) sceneView.redrawFiles();
        });
      }
      break;
    }
    case "studio:done":
      took(message.writer, message.from, message.upTo, message);
      break;
    case "studio:dropped":
      drop(message.writer, message.n, message.reason);
      break;
    case "studio:again":
      edits?.unsend(message.writer);
      // Too many at once, as a rule: given a moment.
      if (flushTimer) clearTimeout(flushTimer);
      flushTimer = setTimeout(flush, 1000);
      break;
    case "studio:holding":
      if (edits && edits.seq === null) edits.seq = message.seq ?? null;
      held();
      sendFiles();
      break;
    case "studio:notice":
      notice.value = message.text;
      break;
    case "studio:resync":
      // An older server's answer to the oldest of this tab's steps; or a room that already had a scene when it was given one.
      if (!numbered) {
        const oldest = edits?.waiting.find((s) => s.sent);
        if (oldest) drop(oldest.writer, oldest.n, message.reason);
      } else held();
      takeScene(message.doc, message.seq);
      break;
    case "studio:kept":
      kept.value = message.kept;
      // Who was in by the sharing browser's secret is no longer anybody's here (`agentAccess` asks for their pass).
      if (message.kept) ownAgents.value = null;
      break;
    case "studio:agents":
      takeAgents(message);
      break;
    case "studio:share":
      takeSharing(message.share);
      break;
    case "studio:refused":
      if (message.access) {
        void shutOut(message.access, message.reason);
        break;
      }
      if (message.gone) sceneGone();
      // Back to working alone, autosave on, at the plain address: a reload shouldn't land on the
      // room that refused (too big a scene, or full) and leave the work unsaved.
      turnedAway(message.reason);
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
    case "studio:left":
      peers.value = peers.value.filter((p) => p.id !== message.id);
      break;
  }
}

/**
 * The room lets this tab edit no longer, or not by what it brought. A person the scene's service knows may still: a pass is asked for, and the tab
 * comes back with it, its steps waiting meanwhile as they do for a line that broke. Else the scene here is the tab's own from now on.
 */
async function shutOut(access: "view" | "none", reason: string) {
  const [mine, id] = [client, roomId.value];
  if (!id || asking) return;
  asking = true;
  const pass = askedAgain ? null : await askPass(id);
  asking = false;
  if (mine !== client) return;
  // The secret of the browser that shared the scene opens it again once no service keeps it.
  if (pass || (!askedAgain && pass === null && secretHere(id))) {
    askedAgain = true;
    mine?.reconnect();
    return;
  }
  // Who had a pass here may well be given another: the service that gives them couldn't be asked, which is as a line that broke.
  if (pass === undefined && everPassed(id)) {
    status.value = "offline";
    keepSoon();
    setTimeout(() => mine === client && status.value === "offline" && mine?.reconnect(), passWait);
    passWait = Math.min(60_000, passWait * 2);
    return;
  }
  // What waited is in the scene on screen, and may not go up later by itself, when nobody expects it.
  const onScreen = !!edits?.room;
  const lacks = onScreen ? (edits?.count ?? 0) : 0;
  if (onScreen) stepsGone(id);
  if (onScreen && !reason.includes("a scene of your own")) reason += " What you have open is now a scene of your own.";
  if (lacks) reason += ` ${lacks === 1 ? "The last change you made is" : `The last ${lacks} changes you made are`} in it, and not in the shared scene.`;
  const link = pathOf({ room: id, word: wordOf(id) });
  turnedAway(reason);
  putOut.value = { why: notice.value, ...(access === "view" && { look: link }) };
}
/** A pass is being asked for; and one was, since the room last let this tab in. */
let asking = false;
let askedAgain = false;
/** How long until the room is tried again when whether there is a pass couldn't be asked, in ms. */
let passWait = 5000;

/** The room's scene is no more: what waited for it has nowhere to go. It is still in the scene on screen, which is this tab's own now. */
function sceneGone() {
  const id = roomId.value;
  if (!id) return;
  forgetShared(id);
  stepsGone(id);
}
function stepsGone(id: string) {
  for (const s of edits?.waiting ?? []) forgetStep(id, s);
  if (edits) edits.waiting = [];
  counted();
  void forgetRoom(id);
}

/** Not in the room after all: back to working alone, and why, where it shows without the Share panel open. */
function turnedAway(reason: string) {
  const unsentToo = workAlone();
  if (unsentToo) reason += ` ${unsentToo}`;
  history.pushState(null, "", "/");
  status.value = "refused";
  notice.value = problem.value = reason;
}

/** Joins a room (the one in the address when the studio opens, or a new one when sharing). */
export function join(id: string): void {
  hangUp();
  putOut.value = null;
  roomId.value = id;
  useRoom(id);
  // Lending is for the room it was ticked in; a tab that shared this one holds its secret.
  offering.value = false;
  ownerToken.value = sessionStorage.getItem(ownerKey(id));
  // The room keeps a shared scene; autosave here would overwrite your own last scene with it. But one this tab is still
  // sharing is only here until the room has it.
  if (!sharing.value) autosavePaused.value = true;
  status.value = "connecting";
  line++;
  const room = (edits = new RoomEdits(crypto.randomUUID()));
  holdWriter(room.writer);
  left = Promise.all([takeLeft(id), bringLeft()]).then(([steps, files]) => {
    if (edits !== room) return;
    room.takeOver(steps);
    owed ||= files > 0;
    counted();
  });
  client = new AgentClient({ agent: "scene-room", name: id, host: location.host, query: { [ENTERS]: "1" } });
  const mine = client;
  client.addEventListener("message", (event) => {
    if (mine === client) hear();
    if (event.data === PONG) return;
    onMessage(event, mine);
  });
  client.addEventListener("close", () => {
    if (mine !== client) return;
    line++;
    edits?.unsend();
    cutUploads();
    if (status.value === "connected") status.value = "offline";
    keepSoon();
  });
  client.addEventListener("open", () => {
    if (mine !== client) return;
    hear();
    if (status.value === "offline") status.value = "connecting";
    // While a pass is asked for, the line that comes back with it says this.
    if (!asking) void entering(id).then((message) => mine === client && send(message));
  });
}

/** The scene's files going up, for the Share panel to say so. */
export const uploading = ref(false);

/** Shares the scene: its files go up, then a new room with this document, and the address that reaches it. */
/** Shared only so this person's own agent can reach the tab (the Agent dialog): the room doesn't ask them for a name. */
export const sharedForAgent = ref(false);

/** Set by share() until the room says it holds the scene: the scene is only this tab's, so autosave goes on. */
export const sharing = ref(false);
/** The scene still isn't shared a few seconds after it was asked for: said in the status bar until it is. */
export const notSharedYet = ref(false);
let slowShare: ReturnType<typeof setTimeout> | null = null;
// Loaded at another address (Back, then a reload), the tab has left that share: opening its link again would give the room whatever
// the tab has by then.
try {
  if (sessionStorage.getItem(SHARING) !== roomId.value) sessionStorage.removeItem(SHARING);
} catch {
  // No session storage.
}
function startSharing(id: string): void {
  sharing.value = sharingFiles = holdsScene = true;
  // Kept with the tab, so a reload in that time shares the scene it brings back rather than find an empty room.
  sessionStorage.setItem(SHARING, id);
  framedHere(id);
  if (slowShare) clearTimeout(slowShare);
  slowShare = setTimeout(() => (notSharedYet.value = sharing.value), 3000);
}
function stopSharing(): void {
  sharing.value = notSharedYet.value = false;
  if (slowShare) clearTimeout(slowShare);
  sessionStorage.removeItem(SHARING);
}
/** The room holds the scene: it keeps it from here. */
function held(): void {
  if (!sharing.value) return;
  stopSharing();
  autosavePaused.value = true;
  if (roomId.value && ownerToken.value) rememberShared(roomId.value, ownerToken.value, fileName.value && baseName());
}
/** The shared scene's files go up once the room holds it (it takes files only then), its pack named as a merge's is. */
function sendFiles(): void {
  if (!sharingFiles) return;
  sharingFiles = false;
  uploading.value = true;
  void sendAll()
    .catch(reportUpload)
    .finally(() => (uploading.value = false));
}

/** Set by share(): the scene's files are to go up. */
let sharingFiles = false;
/** This module was hot-reloaded in a room: the scene and the views are still here. */
let reloadedHere = false;
/** What is open here is the room's scene, shared from this tab or come from the room: a room found empty is given it. */
let holdsScene = false;

export async function share(): Promise<string | null> {
  // A room takes only a whole document: one it would refuse is said here, not left as an empty room.
  const problem = documentProblem(model.doc);
  if (problem) {
    notice.value = `Not shared: the scene has a problem (${problem}).`;
    return null;
  }
  notice.value = "";
  // The room first, holding the scene; its files after (the welcome, sharingFiles), into the room's own prefix. A new
  // room's document names only what is up there for it, not an earlier room's packs.
  const id = newRoomId();
  useRoom(id);
  fromRoom = true;
  try {
    // And the folder its placed scenes were found in, for people whose folders are listed otherwise.
    const from = placedScenes.from(model.doc);
    model.applyRemote([{ path: "scene/packs", value: undefined }, ...(from && !model.doc.placesFrom ? [{ path: "scene/placesFrom", value: from }] : [])]);
  } finally {
    fromRoom = false;
  }
  sessionStorage.setItem(ownerKey(id), newRoomId() + newRoomId());
  knowLink({ room: id });
  startSharing(id);
  history.pushState(null, "", `/s/${id}`);
  join(id);
  return location.href;
}

/** Leaves the room and keeps working alone on a copy, at the plain address. */
export function leave(): void {
  workAlone();
  history.pushState(null, "", "/");
}

/** The line put down. The last edits go; what the room hasn't answered for stays in this browser, for who opens its link here next. Whether it could. */
function hangUp(): boolean {
  if (status.value === "connected") flush();
  const kept = !edits?.waiting.length || !roomId.value || keepAtOnce(roomId.value, edits.waiting);
  const from = client;
  client = null;
  from?.close();
  edits = null;
  letGo();
  counted();
  onlyHere.value = away.value = owed = numbered = joined = asking = askedAgain = false;
  answers = [];
  ownAgents.value = given = null;
  clearTimeout(agentsOver);
  refusals = [];
  stands.clear();
  returning = awaySince = 0;
  return kept;
}

/** Nothing more goes to the room or comes from it: the scene here is this tab's own. Answers what is said when the room lacks some of it. */
function workAlone(): string {
  const n = status.value === "connected" || sharing.value ? 0 : unsent.value;
  const files = filesOnlyHere.value;
  const inBrowser = hangUp() && !files;
  const some = n === 1 ? "a change the shared scene doesn't have yet" : `${n} changes the shared scene doesn't have yet`;
  const left = !n ? "" : inBrowser ? `You left with ${some}: ${n === 1 ? "it goes" : "they go"} there when its link is next opened in this browser.` : `You left with ${some}, and this browser couldn't keep ${n === 1 ? "it" : "them"} for it: only the scene here has ${n === 1 ? "it" : "them"}.`;
  if (left) fileNotice.value = left;
  // Uploads under way stop with it.
  useRoom("");
  sharingFiles = holdsScene = false;
  stopSharing();
  resumeAutosave();
  roomId.value = null;
  offering.value = false;
  kept.value = false;
  sharedAs.value = null;
  ownerToken.value = null;
  status.value = "alone";
  peers.value = [];
  me.value = null;
  return left;
}

/**
 * The browser's Back and Forward. The address says which scene is shared, so one that is no longer the room's leaves the
 * room (Back after Share): it used to stay in it, sending every edit while nothing here said so. One that is a room's
 * again (Forward) opens it as its link does, with the scene this tab has kept first.
 */
async function onAddress(): Promise<void> {
  const id = roomFromAddress();
  if (id === roomId.value) return;
  if (roomId.value) workAlone();
  if (!id) return;
  const going = await openSharedPage(() => roomFromAddress() === id);
  if (!going && roomFromAddress() === id) history.replaceState(null, "", "/");
}
const onPopState = () => void onAddress();
addEventListener("popstate", onPopState);
disposers.push(() => removeEventListener("popstate", onPopState));

/**
 * The studio opened at a shared scene's address: joins it. One this tab was still sharing when it was reloaded is in no room
 * yet: the tab's own scene comes back first, and is shared as it was going to be.
 */
export async function joinFromAddress(): Promise<void> {
  const id = roomId.value;
  if (!id) return;
  if (!stillSharing(id)) {
    noRestore();
    return join(id);
  }
  useRoom(id);
  startSharing(id);
  await restoreAutosave();
  if (roomId.value !== id) return;
  // Nothing came back to share: a visitor like any other, told what the address holds.
  if (!holdsWork(model.doc)) {
    stopSharing();
    sharingFiles = holdsScene = false;
  }
  join(id);
}

/**
 * A copy of a shared scene, this person's own from here on: nothing in it leads back to the room, and none of what it draws with is asked of the
 * room again. What they had changed there and the room never had is in it.
 */
export async function openCopy({ room, name, doc }: AskedCopy): Promise<void> {
  autosavePaused.value = true;
  useRoom(room);
  let lost = "";
  try {
    const [steps] = await Promise.all([takeLeft(room), bringLeft()]);
    const mine = new RoomEdits(crypto.randomUUID());
    mine.takeOver(steps);
    const theirs = steps.length ? mine.over(doc) : doc;
    const whole = steps.length && documentProblem(theirs) ? doc : theirs;
    const without = whole === doc && steps.length ? " What you changed in the shared scene before doesn't fit it as it is now, and isn't in the copy: it is kept in this browser." : "";
    letGo();
    await loadModifiers();
    const { images } = await fetchRoomFiles(whole).catch((error: unknown) => {
      lost = ` Its files didn't all arrive: ${error instanceof Error ? error.message : String(error)}.`;
      return { images: imagesComing() };
    });
    model.load({ ...whole, packs: undefined });
    const opened = model.doc;
    if (name) fileName.value = name;
    fileNotice.value = `This is your own copy: what you change stays here.${without}${lost}`;
    showRecovered(fileNotice.value);
    forgetKeptViews();
    void frameOpened();
    if (whole !== doc) void forgetRoom(room);
    // Kept again once its images are here: until then a reload would bring it back without them.
    void images.then(() => {
      if (roomId.value || model.doc !== opened) return;
      autosavePaused.value = true;
      resumeAutosave();
    });
  } finally {
    useRoom("");
    resumeAutosave();
  }
}

// In a room: what is merged goes up as a pack the others fetch; a new image goes up as itself.
setAfterMerge(() => {
  if (!client) return;
  void sendAll().catch(reportUpload);
});

// A hot reload of this module: the room the one before was in.
if (import.meta.hot?.data.joined && roomId.value) {
  if (stillSharing(roomId.value)) startSharing(roomId.value);
  reloadedHere = true;
  join(roomId.value);
}
if (import.meta.hot)
  import.meta.hot.dispose((data) => {
    data.joined = !!client;
    hangUp();
    for (const dispose of disposers) dispose();
  });

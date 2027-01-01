// An account service beside the studio, on the same site: who is signed in, and the shared scenes they keep (docs/embedding.md, "A
// service that keeps shared scenes"). The build names its path (STUDIO_ACCOUNT_SERVICE); without one nothing is asked and nothing
// shows, and signing in only adds. The page speaks to it by accountCall.ts alone.
import { documentProblem } from "@3js-studio/scene";
import { until } from "@vueuse/core";
import { computed, ref, shallowRef, watch } from "vue";

import { type Account, addressOf, refusalOf, withReturn } from "./accountAnswers.ts";
import { call, said, whoIsHere } from "./accountCall.ts";
import { baseName, leavePage, sceneReady } from "./files.ts";
import { fileName, model } from "./studio.ts";
import { kept, leave, roomId, secretHere, share, sharing, status } from "./sync/client.ts";
import { sharedHere } from "./sync/sharedScenes.ts";

/** Who is signed in; null while it isn't known, and for good where there is no such service. */
export const account = shallowRef<Account | null>(null);

let asks = 0;
async function askWho(): Promise<void> {
  const mine = ++asks;
  const who = await whoIsHere();
  // The same answer is no change: what follows the account would ask again.
  if (mine === asks && JSON.stringify(who) !== JSON.stringify(account.value)) account.value = who;
}

// ── Signing in and out: another page, and back to this one ──

/** To the service's own page, the scene open here kept to come back to; whether it is going. */
const goTo = (address: string, doing: string, failed: string) => leavePage(doing, failed, () => location.assign(withReturn(address, location)));
export const signIn = async (): Promise<boolean> => !!account.value && !account.value.signedIn && goTo(account.value.signIn, "Signing in", "Signing in didn't start");
export const signOut = async (): Promise<boolean> => !!account.value?.signedIn && goTo(account.value.signOut, "Signing out", "Signing out didn't start");

/**
 * Set for this tab when keeping a scene led to signing in: on coming back the Share panel opens at it. The scene isn't kept by
 * itself, as that may share it, and the person may have come back for something else.
 */
const TO_KEEP = "3js-studio:to-keep";
/** The Share panel is to open, at the button; it says when it has. */
export const backToKeep = ref(false);
async function cameBack(): Promise<void> {
  if (!account.value) return;
  const from = sessionStorage.getItem(TO_KEEP);
  sessionStorage.removeItem(TO_KEEP);
  if (!account.value.signedIn || from !== location.pathname) return;
  await sceneReady;
  backToKeep.value = true;
}

// ── The scene open here, among theirs ──

/** Whether the shared scene open here is among theirs, as the service answered; `why` when it couldn't. */
const answered = shallowRef<{ room: string; mine: boolean; url?: string; sharing?: string; why?: string } | null>(null);
const here = computed(() => (account.value?.signedIn && answered.value?.room === roomId.value ? answered.value : null));
/** The room open here, when it is among the scenes of whoever is signed in. */
export const mineHere = computed(() => (here.value?.mine ? here.value.room : null));

/** Where a scene of theirs is on the service's pages: among the others, and where who may open it is changed. */
function placesOf(body: unknown): { url?: string; sharing?: string } {
  const { url, sharing } = (body ?? {}) as { url?: unknown; sharing?: unknown };
  const [at, who] = [addressOf(url, location.href), addressOf(sharing, location.href)];
  return { ...(at && { url: at }), ...(who && { sharing: who }) };
}

let looks = 0;
export async function lookHere(): Promise<void> {
  const room = roomId.value;
  const mine = ++looks;
  if (!room || !account.value?.signedIn) return;
  const answer = await call(`/scenes/${room}`).catch(() => null);
  const body = answer && (await said(answer));
  if (mine !== looks) return;
  if (answer?.status === 200 && (body as { mine?: unknown } | null)?.mine === true) answered.value = { room, mine: true, ...placesOf(body) };
  else answered.value = { room, mine: false, ...(answer?.status !== 404 && { why: refusalOf(body) }) };
  if (answer?.status === 401) void askWho();
}

export type Keeping =
  /** Among theirs, and where it is there; `sharing`: where who may open it is changed, which a service that keeps every link open has none of. */
  | { is: "mine"; url: string; sharing?: string }
  /** Not known yet, or `why` it couldn't be. */
  | { is: "unknown"; why?: string }
  /** What keeping it takes: sharing it first, its secret, or a copy, as it is someone else's (or kept already). */
  | { is: "alone" | "shared here" | "someone else's" };
/** How the scene open here stands with the account; null where there is none. */
export const keepingHere = computed<Keeping | null>(() => {
  if (!account.value) return null;
  const room = roomId.value;
  if (!room) return { is: "alone" };
  if (account.value.signedIn && !sharing.value) {
    if (!here.value) return { is: "unknown" };
    if (here.value.mine) return { is: "mine", url: here.value.url ?? account.value.scenes, ...(here.value.sharing && { sharing: here.value.sharing }) };
    if (here.value.why) return { is: "unknown", why: here.value.why };
  }
  // Kept already, by whom isn't known: the panel says it is kept. (The room says so before the service answers this tab.)
  if (!account.value.signedIn && kept.value) return null;
  return { is: secretHere(room) && (!kept.value || keeping.value) ? "shared here" : "someone else's" };
});

/** The room kept by this tab just now: it has no picture yet. */
export const justKept = ref<string | null>(null);
/** Its picture; what comes of it is nobody's to hear of. */
export const sendPicture = async (room: string, picture: Blob): Promise<void> => void (await call(`/scenes/${room}/picture`, { method: "PUT", headers: { "content-type": "image/webp" }, body: picture }).catch(() => null));

export const keeping = ref(false);
/** Why the last try at keeping didn't, as the service said it. */
export const notKeptWhy = ref("");

/**
 * Keep in my scenes, one click: a scene that isn't shared is shared first, and one that isn't this browser's to keep is left for a
 * copy, shared as a room of its own. Signed out, it leads to signing in.
 */
export async function keepHere(): Promise<void> {
  const how = keepingHere.value?.is;
  if (!account.value || keeping.value || !how || how === "mine" || how === "unknown" || (roomId.value && status.value !== "connected")) return;
  notKeptWhy.value = "";
  if (!account.value.signedIn) {
    sessionStorage.setItem(TO_KEEP, location.pathname);
    if (!(await signIn())) sessionStorage.removeItem(TO_KEEP);
    return;
  }
  keeping.value = true;
  try {
    // Left first, so the tab keeps the copy itself until its own room has it. Not a scene that can't be shared.
    const copy = how === "someone else's";
    if (copy && !documentProblem(model.doc)) leave();
    // Why it can't be is said by the panel already.
    if ((copy || !roomId.value) && !(await share())) return;
    const room = roomId.value!;
    // The service can keep only what the room holds.
    await until(() => !sharing.value || roomId.value !== room).toBe(true);
    const secret = secretHere(room);
    if (roomId.value !== room || !secret) return;
    const name = (fileName.value ? baseName() : sharedHere(room)?.name) || "Untitled";
    const answer = await call("/scenes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ room, secret, name }) }).catch(() => null);
    const body = answer && (await said(answer));
    if (answer?.status === 201) {
      looks++;
      answered.value = { room, mine: true, ...placesOf(body) };
      justKept.value = room;
      // Where it is shared from is in the answer about a scene, not in this one.
      if (!answered.value.sharing) void lookHere();
    } else {
      notKeptWhy.value = refusalOf(body);
      if (answer?.status === 401) void askWho();
    }
  } finally {
    keeping.value = false;
  }
}

/** Being made private; why the last try didn't. */
export const closing = ref(false);
export const notClosedWhy = ref("");
/**
 * Lets nobody open a scene of theirs but them and whoever they let in. Only this way: giving more than a scene gives is asked of the person on the
 * service's own page. The room tells everyone in it, this tab too, which comes back in with a pass (client.ts, shutOut).
 */
export async function makePrivate(): Promise<void> {
  const room = mineHere.value;
  if (!room || closing.value) return;
  closing.value = true;
  notClosedWhy.value = "";
  const answer = await call(`/scenes/${room}/access`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ access: "none" }) }).catch(() => null);
  if (!answer?.ok) notClosedWhy.value = refusalOf(answer && (await said(answer)));
  if (answer?.status === 401) void askWho();
  closing.value = false;
}

if (__ACCOUNT_SERVICE__) {
  void askWho().then(cameBack);
  // Back from the service's page to this one as it was left: someone may have signed in or out there.
  addEventListener("pageshow", (event) => event.persisted && void askWho().then(cameBack));
  // Kept or let go elsewhere (`kept`): asked again.
  watch([account, roomId, kept], () => void lookHere());
  watch(roomId, () => (notKeptWhy.value = notClosedWhy.value = ""));
  void import("./accountPicture.ts");
}

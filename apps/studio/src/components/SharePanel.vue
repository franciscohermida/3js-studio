<script setup lang="ts">
// Sharing, at the right of the top bar: Share makes a room for the scene and copies its link;
// in a room, everyone here as a coloured initial (their selections show in the views in that
// colour), your name, the link again, and Leave. Others' selections are drawn here too.
import type { ViewSnapshot } from "@3js-studio/viewport";
import { Bot, Eye, FolderHeart, Link2, Lock, LogOut, RefreshCw, Share2, Users } from "@lucide/vue";
import { computed, ref, watch } from "vue";

import { account, backToKeep, closing, keepHere, keeping, keepingHere, lookHere, makePrivate, notClosedWhy, notKeptWhy } from "../lib/account.ts";
import { agentAccess, canLend, canShareAs, kept, leave, me, myName, notice, offering, peers, roomId, share, shareAs, sharedAs, sharedForAgent, putOut, putOutRead, status, undoAgent, uploading } from "../lib/sync/client.ts";
import { docVersion, model, partsOf, viewports } from "../lib/studio.ts";
import { EXPIRE_AFTER_DAYS } from "../lib/sync/protocol.ts";
import AgentsLetIn from "./AgentsLetIn.vue";
import { Button } from "./ui/button/index.ts";
import { Checkbox } from "./ui/checkbox/index.ts";
import { Input } from "./ui/input/index.ts";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover/index.ts";

const copied = ref(false);
const copiedAgent = ref(false);
const notCopied = ref(false);
/** The agent address, shown for copying by hand where the browser refuses the copy: asking the room for a key takes a moment after the click. */
const agentByHand = ref("");
async function copyAgent() {
  agentByHand.value = "";
  const access = await agentAccess();
  notCopied.value = !access;
  if (!access) return;
  const text = `${access.address}${access.key ? `\nAuthorization: Bearer ${access.key}` : ""}`;
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    return void (agentByHand.value = text);
  }
  copiedAgent.value = true;
  setTimeout(() => (copiedAgent.value = false), 1500);
}
const open = ref(false);
/**
 * In a room without a name yet: a button asks for one, so others don't see a list of Guests. The panel opened by itself until 2026-12-30, over the scene someone had come
 * to see. Not when the scene was shared just for the person's own agent (the Agent dialog): nobody else is there to see a name.
 */
const nameless = computed(() => status.value === "connected" && !me.value?.agent && !myName.value.trim() && !sharedForAgent.value);

// Back from signing in to keep this scene: at the button that led there.
watch(backToKeep, (back) => back && (open.value = true));
function onOpenFocus(event: Event) {
  if (!backToKeep.value) return;
  backToKeep.value = false;
  event.preventDefault();
  (event.target as HTMLElement).querySelector<HTMLElement>("[data-keep] button")?.focus();
}

async function copyLink() {
  await navigator.clipboard?.writeText(location.href).catch(() => {});
  copied.value = true;
  setTimeout(() => (copied.value = false), 1500);
}

async function start() {
  if (await share()) await copyLink();
}

/** What the scene's link gives, in words; as it always was where the room says nothing of it. */
const linkGives = computed(() => (sharedAs.value?.access === "none" ? "Private: its link opens it for nobody but its owner and who they let in." : `Anyone with the link can ${sharedAs.value?.access === "view" ? "view it" : "edit it"}.`));
/** A new link asks once more: everyone who has this one is out. */
const surely = ref(false);
function newLink() {
  if (!surely.value) return void (surely.value = true);
  surely.value = false;
  shareAs({ newLink: true });
}
watch([open, roomId], () => ((surely.value = false), (agentByHand.value = "")));
// Let out of the scene someone was working in: said whole, and where to go from here, as the status bar has room for the start of it alone.
watch(putOut, (out) => out && !out.read && (open.value = true));
/** The news on screen: the panel's own content is loaded on first use and may not have come, when the line under the top bar says it (NotLoadedNotice.vue). */
const news = ref<HTMLElement | null>(null);
watch(news, (shown) => shown && !putOut.value?.read && putOutRead());
const others = computed(() => peers.value.filter((p) => !p.agent).length);

const initial = (name: string) => (name.trim()[0] ?? "?").toUpperCase();

/** Your active viewport takes on their view. */
function goTo(p: { view?: unknown }) {
  if (p.view) viewports.value?.adoptView(p.view as ViewSnapshot);
}

// Others' selections, in their colours, in every view.
watch(
  [peers, docVersion],
  () => {
    viewports.value?.setPeerSelections(
      peers.value.map((p) => ({ color: p.color, items: p.selection.filter((id) => model.doc.nodes[id]).map((id) => partsOf(id)) })),
    );
    viewports.value?.setPeerViews(peers.value.filter((p) => p.view).map((p) => ({ id: p.id, name: p.name, color: p.color, view: p.view as ViewSnapshot })));
  },
  { deep: false },
);
</script>

<template>
  <div class="flex items-center gap-1.5">
    <template v-if="roomId">
      <div class="flex -space-x-1" :title="status === 'connected' ? 'In this scene' : status === 'offline' ? 'Offline: reconnecting' : 'Connecting'">
        <component
          :is="p!.id === me?.id ? 'span' : 'button'"
          v-for="p in [me, ...peers].filter(Boolean)"
          :key="p!.id"
          :type="p!.id === me?.id ? undefined : 'button'"
          class="grid size-6 place-items-center rounded-full border-2 border-sunken text-[11px] font-semibold text-sunken"
          :class="p!.id === me?.id ? '' : 'cursor-pointer hover:border-ink'"
          :style="{ background: p!.color }"
          :title="p!.id === me?.id ? `${p!.name} (you)` : `${p!.name}: click to go to their view`"
          @click="p!.id !== me?.id && goTo(p!)"
        >
          {{ initial(p!.name) }}
        </component>
      </div>
      <span v-if="status !== 'connected'" class="text-faint" :title="notice">{{ status === "offline" ? "Offline" : status === "refused" ? "Not joined" : "Connecting…" }}</span>
    </template>
    <button v-if="nameless && !open" type="button" class="h-6 px-1 text-muted underline underline-offset-2 hover:text-ink" title="Others here see you as Guest" data-name-ask @click="open = true">Add your name</button>
    <Popover v-model:open="open">
      <PopoverTrigger as-child>
        <button type="button" class="flex h-6 items-center gap-1.5 rounded-[3px] border border-rule bg-raised px-2.5 hover:bg-hover" :title="roomId ? 'This shared scene' : 'Edit this scene with others'">
          <component :is="roomId ? Users : Share2" class="size-3.5 text-muted" aria-hidden="true" />
          {{ roomId ? peers.length + 1 : "Share" }}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" class="w-72 border-rule bg-panel p-3 text-[12px]" @open-auto-focus="onOpenFocus">
        <template v-if="!roomId">
          <template v-if="putOut">
            <p ref="news" class="mb-2" role="alert" data-put-out>{{ putOut.why }}</p>
            <a v-if="putOut.look" :href="putOut.look" target="_blank" rel="noopener" class="mb-2 flex items-center gap-1.5 underline underline-offset-2"><Eye class="size-3.5" aria-hidden="true" /> See the shared scene</a>
            <hr class="my-3 border-rule" />
          </template>
          <p class="mb-2">Share this scene: everyone with the link edits it with you, live, until you choose that they only view it. The link lasts until nobody has opened it for {{ EXPIRE_AFTER_DAYS }} days.</p>
          <p v-if="notice && notice !== putOut?.why" class="mb-2 text-danger">{{ notice }}</p>
          <Button size="sm" class="w-full" :disabled="uploading" @click="start">
            <Share2 class="size-3.5" aria-hidden="true" /> Share and copy the link
          </Button>
        </template>
        <template v-else>
          <p v-if="notice" class="mb-2 text-danger">{{ notice }}</p>
          <label class="mb-2 grid gap-1">
            <span class="text-muted">Your name, as others see it</span>
            <Input v-model="myName" data-name-input placeholder="Type your name" class="h-7 text-[12px]" maxlength="40" @keydown.enter="open = false" />
          </label>
          <ul class="mb-3 grid gap-1">
            <li v-for="p in [me, ...peers].filter(Boolean)" :key="p!.id" class="flex items-center gap-2">
              <span class="size-2.5 rounded-full" :style="{ background: p!.color }" />
              {{ p!.name }}<span v-if="p!.id === me?.id" class="text-faint">(you)</span>
              <span v-if="p!.agent" class="text-faint">(agent)</span>
              <span v-if="p!.offering" class="text-faint" title="Agents with this scene's address run scripts and take pictures in this tab">(lends tab)</span>
              <span v-if="p!.selection.length" class="ml-auto text-faint">{{ p!.selection.length }} selected</span>
              <button v-if="p!.agent && p!.step && !p!.step.undone && !p!.step.inTab" type="button" class="text-muted hover:text-ink" :class="p!.selection.length ? '' : 'ml-auto'" title="Take back this agent's last step" @click="undoAgent(p!.id, p!.step.seq)">Undo</button>
            </li>
          </ul>
          <label v-if="canLend" class="mb-2 flex items-start gap-2" title="The room's agents run scripts, measure and take pictures of the views in this tab (scripts in a sandbox, cut off from your files and accounts). One tab at a time">
            <Checkbox v-model="offering" class="mt-px" />
            <span>Let agents use this tab<span class="block text-faint">Needed for scripts and pictures; their steps show in your views and Stop takes over.</span></span>
          </label>
          <div class="mb-2">
            <Button size="sm" variant="outline" class="w-full" title="The address an agent's MCP client connects to: it joins this scene as one more person here, and anyone can undo what it does" :disabled="!!sharedAs && sharedAs.access !== 'edit' && status !== 'connected'" @click="copyAgent">
              <Bot class="size-3.5" aria-hidden="true" /> {{ copiedAgent ? "Copied" : "Copy agent address (MCP)" }}
            </Button>
            <p v-if="notCopied" class="mt-1 text-danger" role="alert">The scene couldn't be asked for it. Try again in a moment.</p>
            <p v-else-if="sharedAs && sharedAs.access !== 'edit'" class="mt-1 text-faint">With a key of your agents' own, which edits this scene and nothing else: the second line is a header to send.</p>
            <template v-if="agentByHand">
              <p class="mt-1 text-danger" role="alert">The browser didn't let it be copied: copy it from here.</p>
              <textarea readonly class="mt-1 h-16 w-full resize-none rounded-[3px] border border-rule bg-sunken p-1.5 text-[11px] text-ink" aria-label="Agent address" :value="agentByHand" @focus="($event.target as HTMLTextAreaElement).select()" />
            </template>
            <AgentsLetIn class="mt-2" />
          </div>
          <!-- Who the link lets in, and as what: chosen here by who shared a scene no service keeps, told to everyone else. -->
          <div v-if="canShareAs" class="mb-2 grid gap-2" data-link-gives>
            <label class="flex items-center gap-2">
              <span class="flex-1">Anyone with the link</span>
              <select :value="sharedAs!.access" class="h-6 rounded-[3px] border border-rule bg-raised px-1.5" @change="shareAs({ access: ($event.target as HTMLSelectElement).value as 'edit' | 'view' })">
                <option value="edit">can edit</option>
                <option value="view">can view</option>
              </select>
            </label>
            <p v-if="sharedAs!.access === 'edit' && others" class="text-faint">With "can view", {{ others === 1 ? "the other person here stops editing" : `the ${others} others here stop editing` }} at once and keep{{ others === 1 ? "s" : "" }} a copy of what they have open.</p>
            <label v-if="sharedAs!.access === 'view'" class="flex items-start gap-2">
              <Checkbox :model-value="sharedAs!.copies" class="mt-px" @update:model-value="shareAs({ copies: $event === true })" />
              <span>Offer Make a Copy<span class="block text-faint">Turning it off takes the button away and no more: a scene somebody can see can always be taken from their browser.</span></span>
            </label>
          </div>
          <p v-else-if="sharedAs && keepingHere?.is !== 'mine'" class="mb-2" data-link-gives>{{ linkGives }}{{ sharedAs.access === "edit" ? "" : " You are let in to edit." }}</p>
          <div class="flex gap-1.5">
            <Button size="sm" variant="outline" class="flex-1" @click="copyLink">
              <Link2 class="size-3.5" aria-hidden="true" /> {{ copied ? "Copied" : "Copy link" }}
            </Button>
            <Button size="sm" variant="outline" title="Leave the shared scene and keep working on your own" @click="leave">
              <LogOut class="size-3.5" aria-hidden="true" /> Leave
            </Button>
          </div>
          <Button v-if="canShareAs" size="sm" variant="outline" class="mt-1.5 w-full" title="Another link in place of this one, which opens the scene no longer. You copy the new one and send it to whoever should have it" data-new-link @click="newLink">
            <RefreshCw class="size-3.5" aria-hidden="true" /> {{ surely ? "Stop the current link?" : "New link" }}
          </Button>
          <p v-if="surely" class="mt-1 text-faint">Everyone who has it is out, those here now too. Press again to do it.</p>
          <p v-if="kept && keepingHere?.is !== 'mine'" class="mt-2 text-faint">This scene is kept: its link stays until its owner deletes it.</p>
          <p v-else-if="keepingHere?.is !== 'mine'" class="mt-2 text-faint">The link lasts until nobody has opened it for {{ EXPIRE_AFTER_DAYS }} days. Save to a file to keep the scene.</p>
        </template>
        <!-- An account service's part (account.ts): the scene among the person's own. -->
        <div v-if="keepingHere && status !== 'refused'" class="mt-3 border-t border-rule pt-3" data-keep>
          <template v-if="keepingHere.is === 'mine'">
            <p>Kept in <a :href="keepingHere.url" target="_blank" rel="noopener" class="underline underline-offset-2">your scenes</a>: its link stays until you delete it there.</p>
            <template v-if="sharedAs">
              <p class="mt-2" data-link-gives>{{ linkGives }}</p>
              <p v-if="notClosedWhy" class="mt-2 text-danger" role="alert">{{ notClosedWhy }}</p>
              <div v-if="keepingHere.sharing" class="mt-2 grid gap-1.5">
                <Button size="sm" variant="outline" as="a" :href="keepingHere.sharing" target="_blank" rel="noopener"><Users class="size-3.5" aria-hidden="true" /> Who can open it…</Button>
                <Button v-if="sharedAs.access !== 'none'" size="sm" variant="outline" :disabled="closing || status !== 'connected'" title="Nobody opens it by its link any more, but you and who you let in; those here now are out" data-make-private @click="makePrivate"><Lock class="size-3.5" aria-hidden="true" /> {{ closing ? "Closing…" : "Make private" }}</Button>
              </div>
            </template>
          </template>
          <template v-else-if="keepingHere.is === 'unknown'">
            <p v-if="!keepingHere.why" class="text-faint">Looking in your scenes…</p>
            <template v-else>
              <p class="mb-2 text-danger">{{ keepingHere.why }}</p>
              <Button size="sm" variant="outline" class="w-full" @click="lookHere">Try again</Button>
            </template>
          </template>
          <template v-else>
            <p v-if="keepingHere.is === 'someone else\'s'" class="mb-2">{{ kept ? "This scene is already in someone's scenes." : "Someone else shared this scene, so it isn't yours to keep." }} You can keep a copy: you leave this one, and the copy gets a link of its own.</p>
            <p v-if="notKeptWhy" class="mb-2 text-danger" role="alert">{{ notKeptWhy }}</p>
            <Button size="sm" variant="outline" class="w-full" :disabled="keeping || uploading || (!!roomId && status !== 'connected')" @click="keepHere">
              <FolderHeart class="size-3.5" aria-hidden="true" /> {{ keeping ? "Keeping…" : keepingHere.is === "someone else's" ? "Keep a copy in my scenes" : "Keep in my scenes" }}
            </Button>
            <p class="mt-2 text-faint">{{ account?.signedIn ? "" : "You sign in first, then come back to this scene. " }}{{ keepingHere.is === "alone" ? "Keeping shares it: anyone with the link can edit it." : keepingHere.is === "shared here" ? linkGives : "Anyone with the copy's link can edit it." }}</p>
          </template>
        </div>
      </PopoverContent>
    </Popover>
  </div>
</template>

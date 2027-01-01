<script setup lang="ts">
// "Connect an agent": one prompt for any agent, copied with one button (docs/scripting.md, "For agents"). An
// agent that can run JavaScript in this tab (Claude in Chrome and the like) works through `window.studio`; one that
// works from a terminal (Claude Code, Codex) calls the shared scene's address over HTTP, and the room hands its scripts
// and pictures to this tab. The agent picks the way it can take. Copying shares the scene to a private link and lets
// agents use this tab, which the terminal way needs. The instructions are in the prompt itself, in plain words, so the
// person and the agent both see what is asked: a tiny "run this and follow what it returns" reads as a prompt
// injection. What an agent reads on connecting (hello, the room's instructions) isn't said twice. The dialog itself
// stays light: the person reads the prompt where they paste it, so it shows only if the browser refuses the copy.
//
// Where the scene's link doesn't let anyone edit, the prompt has a key of the agent's own for this one scene (server/door.ts), said for what it is.
// It goes in a header: an address is what logs and histories keep.
import { ref } from "vue";

import { type AgentAccess, agentAccess, canLend, notice, offering, ownAgents, roomId, share, sharedForAgent, status } from "../lib/sync/client.ts";
import { EXPIRE_AFTER_DAYS } from "../lib/sync/protocol.ts";
import AgentsLetIn from "./AgentsLetIn.vue";
import ToolWindow from "./ToolWindow.vue";

const open = ref(false);
const copied = ref(false);
const busy = ref(false);
const problem = ref("");

const keyOf = ({ key, until }: AgentAccess): string =>
  key
    ? ` Each request also needs the header "Authorization: Bearer ${key}": that is a key I made in the studio for my agents. It edits this one scene and opens nothing else, and it ends when I take it back, or ${Math.round((until! - Date.now()) / 3_600_000)} hours from now (${new Date(until!).toLocaleString([], { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZoneName: "short" })}). Send it in that header only, and don't save it in a project or a commit.`
    : "";
function promptFor(access: AgentAccess | null): string {
  return [
    `I'd like you to model in 3js Studio, a 3D editor that works like 3ds Max, open in my browser at ${location.origin}${location.pathname}. I'll be watching and may press Stop to take over.`,
    "Take whichever way you can:",
    "- If you can run JavaScript in that browser tab: use only that tab and its script API, window.studio. First run studio.hello() there: it says how to work here, with the modelling guide, the API and the tools to check your work, and how to reach the page if your JavaScript runs in an isolated world.",
    ...(access
      ? [
          `- If you work from a terminal instead: the scene's address is ${access.address}.${keyOf(access)} Send it JSON-RPC 2.0 by HTTP POST (curl, content-type application/json): first "initialize", whose instructions say how to work here, then send the mcp-session-id header it returns with every request; "tools/list" gives each tool's description and inputs; "tools/call" with { name, arguments } runs one. Pictures (look, capture_views) come back as base64 PNG: save each to a file and look at it to check your work. In Windows PowerShell, read a script file with [IO.File]::ReadAllText, not Get-Content: ConvertTo-Json can hang on what that returns.`,
        ]
      : []),
    "Don't open other sites or send the scene anywhere else, and ask me before deleting anything I made.",
    `If you can do neither, tell me and stop. When you are connected, say "Ready to model" and wait for what I would like to make.`,
  ].join("\n");
}

/** The prompt shown for copying by hand, only when the browser refused to copy it. */
const manual = ref("");

/** Waits (a few seconds at most) for the room to take this tab in. */
async function connected(): Promise<boolean> {
  for (let i = 0; i < 100 && status.value !== "connected"; i++) await new Promise((r) => setTimeout(r, 100));
  return status.value === "connected";
}

async function copy() {
  busy.value = true;
  problem.value = manual.value = "";
  let access: AgentAccess | null = null;
  try {
    // The terminal way needs the scene in a room with this tab lent to its agents: shared now if it isn't.
    if (!roomId.value) sharedForAgent.value = true;
    if (!roomId.value && !(await share())) problem.value = `Copied for a browser agent only: ${notice.value || "the scene couldn't be shared"}`;
    else if (await connected()) {
      access = await agentAccess();
      if (!access) problem.value = "Copied for a browser agent only: the scene couldn't be asked to let one in from a terminal. Try again in a moment.";
      else if (canLend.value) offering.value = true;
      else problem.value = "Someone else shared this scene, so only their tab can run scripts for agents from a terminal; a browser agent works here as usual.";
    }
    const prompt = promptFor(access);
    try {
      await navigator.clipboard.writeText(prompt);
      copied.value = true;
      setTimeout(() => (copied.value = false), 2000);
    } catch {
      // Some browsers refuse a copy that comes long after the click (the sharing took a while): the prompt is above.
      problem.value ||= "The browser didn't let the prompt be copied: copy it from here.";
      manual.value = prompt;
    }
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <button
    type="button"
    class="flex h-6 items-center gap-1.5 rounded-[3px] border border-rule bg-raised px-2 hover:bg-hover"
    title="Let your agent model in this tab"
    @click="open = !open"
  >
    Agent
  </button>
  <ToolWindow v-if="open" name="agent-prompt" title="Connect an Agent" :width="340" @close="open = false">
    <div class="space-y-3 p-3">
      <button
        type="button"
        class="h-9 w-full rounded-[3px] bg-sodium text-[13px] font-semibold text-sunken hover:brightness-110 disabled:opacity-60"
        :disabled="busy"
        @click="copy"
      >
        {{ busy ? "Sharing…" : copied ? "Copied" : "Copy prompt" }}
      </button>
      <ol class="space-y-2">
        <li class="flex gap-2">
          <span class="mt-px flex size-4 shrink-0 items-center justify-center rounded-full border border-sodium text-[10px] text-sodium">1</span>
          <span><span class="text-ink">Paste it into your agent</span><br /><span class="text-muted">Claude Code, Codex, or one that uses your browser</span></span>
        </li>
        <li class="flex gap-2">
          <span class="mt-px flex size-4 shrink-0 items-center justify-center rounded-full border border-sodium text-[10px] text-sodium">2</span>
          <span><span class="text-ink">Watch it model here</span><br /><span class="text-muted">Press Stop on the views to take over</span></span>
        </li>
      </ol>
      <p v-if="problem" class="text-danger" role="alert" data-agent-problem>{{ problem }}</p>
      <textarea v-if="manual" readonly class="h-28 w-full resize-none rounded-[3px] border border-rule bg-sunken p-2 text-[11px] text-ink" :value="manual" @focus="($event.target as HTMLTextAreaElement).select()" />
      <AgentsLetIn />
      <p class="border-t border-rule pt-2 text-[11px] text-faint">
        {{ roomId ? "This scene is shared; agents can use this tab." : `Copying shares this scene to a private link for your agent, which lasts until nobody has used it for ${EXPIRE_AFTER_DAYS} days.` }} Use an agent you trust; {{ ownAgents?.until ? "Take back" : "Share › Leave" }} ends it.
      </p>
    </div>
  </ToolWindow>
</template>

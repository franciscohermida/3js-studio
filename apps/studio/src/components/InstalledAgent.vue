<script setup lang="ts">
// "Connect an agent" in the installed studio: the same button as AgentPrompt.vue's. The prompt is the same for everyone, and has the agent
// run the program's own command, which says the address, its key and how to begin. Nothing is shared online.
// The program is told which window the prompt was copied in, and leads the next agent there. Below, the address to add once, for every
// project, which goes to the tab the person was at last.
import { installedPrompt } from "@3js-studio/script/agent-text";
import { useEventListener } from "@vueuse/core";
import { computed, ref, watch } from "vue";

import { promptCopied } from "../lib/program/channel.ts";
import { askProgram, programIn } from "../lib/program/program.ts";
import { place } from "../lib/program/installed.ts";
import ToolWindow from "./ToolWindow.vue";

const open = ref(false);
const address = ref("");
const problem = ref("");
const copied = ref("");
/** What the browser refused to copy, to copy by hand. */
const manual = ref("");

async function ask(method: "GET" | "POST") {
  problem.value = "";
  try {
    const answer = await askProgram("/agents", { method });
    if (!answer.ok) throw new Error(`it answered ${answer.status}`);
    address.value = ((await answer.json()) as { address: string }).address;
  } catch (error) {
    address.value = "";
    problem.value = `No address: ${error instanceof Error ? error.message : String(error)}.`;
  }
}
watch([open, programIn], () => open.value && void ask("GET"));
// Another tab may have made a new one meanwhile
useEventListener(window, "focus", () => open.value && void ask("GET"));

/** A trial and a development build are installed beside the usual one, each at a port of its own. */
const prompt = installedPrompt(({ 8771: "-test", 8772: "-dev" } as const)[location.port] ?? "");
const once = computed(() => [
  { who: "Claude Code", text: `claude mcp add --transport http --scope user 3js-studio ${address.value}` },
  { who: "Codex", text: `codex mcp add 3js-studio --url ${address.value}` },
  { who: "Another agent, as an MCP server over HTTP", text: address.value },
]);

async function copy(text: string) {
  manual.value = "";
  try {
    await navigator.clipboard.writeText(text);
    copied.value = text;
    if (text === prompt) promptCopied();
    setTimeout(() => copied.value === text && (copied.value = ""), 2000);
  } catch {
    manual.value = text;
  }
}
</script>

<template>
  <button type="button" class="flex h-6 items-center gap-1.5 rounded-[3px] border border-rule bg-raised px-2 hover:bg-hover" :title="`Let your agent model in this ${place}`" @click="open = !open">Agent</button>
  <ToolWindow v-if="open" name="agent-prompt" title="Connect an Agent" :width="340" @close="open = false">
    <div class="space-y-3 p-3">
      <button type="button" class="h-9 w-full rounded-[3px] bg-sodium text-[13px] font-semibold text-sunken hover:brightness-110" @click="copy(prompt)">
        {{ copied === prompt ? "Copied" : "Copy prompt" }}
      </button>
      <ol class="space-y-2">
        <li class="flex gap-2">
          <span class="mt-px flex size-4 shrink-0 items-center justify-center rounded-full border border-sodium text-[10px] text-sodium">1</span>
          <span><span class="text-ink">Paste it into your agent</span><br /><span class="text-muted">Claude Code, Codex, or another that runs on this computer</span></span>
        </li>
        <li class="flex gap-2">
          <span class="mt-px flex size-4 shrink-0 items-center justify-center rounded-full border border-sodium text-[10px] text-sodium">2</span>
          <span><span class="text-ink">Watch it model in this {{ place }}</span><br /><span class="text-muted">Press Stop on the views to take over</span></span>
        </li>
      </ol>
      <p v-if="problem || !programIn" class="text-danger" role="status">{{ programIn ? problem : "3js Studio's program isn't running. The prompt still works: your agent starts it." }}</p>
      <textarea v-if="manual" readonly aria-label="Copy this by hand" class="h-28 w-full resize-none rounded-[3px] border border-rule bg-sunken p-2 text-[11px] text-ink" :value="manual" @focus="($event.target as HTMLTextAreaElement).select()" />
      <details v-if="address" class="border-t border-rule pt-2">
        <summary class="cursor-default text-muted hover:text-ink">Or add it once, for every project</summary>
        <ul class="mt-2 space-y-2">
          <li v-for="way in once" :key="way.who">
            <span class="text-muted">{{ way.who }}</span>
            <span class="mt-0.5 flex items-center gap-1.5">
              <code class="min-w-0 flex-1 truncate rounded-[3px] border border-rule bg-sunken px-1.5 py-1 text-[11px]" :title="way.text">{{ way.text }}</code>
              <button type="button" class="h-6 shrink-0 rounded-[3px] border border-rule bg-raised px-2 hover:bg-hover" :aria-label="`Copy for ${way.who}`" @click="copy(way.text)">{{ copied === way.text ? "Copied" : "Copy" }}</button>
            </span>
          </li>
        </ul>
        <p class="mt-2 text-[11px] text-faint">Added once, it works whenever 3js Studio is open, in the {{ place }} you were at last as it begins.</p>
      </details>
      <div class="flex items-start gap-2 border-t border-rule pt-2 text-[11px] text-faint">
        <p class="flex-1">Nothing is shared online. Your agent gets an address on this computer: whoever has it can work in your open {{ place }}s, and through them with your renders and the project folders you gave 3js Studio: use an agent you trust.</p>
        <button type="button" class="h-6 shrink-0 rounded-[3px] border border-rule px-2 text-muted hover:bg-hover hover:text-ink" :disabled="!programIn" title="The address before stops working: give the prompt again to the agents you go on with" @click="ask('POST')">New address</button>
      </div>
    </div>
  </ToolWindow>
</template>

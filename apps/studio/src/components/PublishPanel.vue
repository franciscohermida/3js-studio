<script setup lang="ts">
// Utilities, Published Controls: what this scene publishes to whoever places it, an agent and a game. An input is made from a setting of the
// selected object, named and ranged here; its slider poses the scene; the inputs' present values are saved as a state;
// an event moves a part from one state to another.
import type { SceneInput } from "@3js-studio/scene";
import { EASES, type Ease, peek, type PrimitiveParameter } from "@3js-studio/scene";
import { Trash } from "@lucide/vue";
import { computed, ref } from "vue";

import { addEvent, addMove, canSend, changeInput, controlsOf, dropInput, dropMove, dropState, keepStop, publishable, publishSetting, saveState, sendEvent, setInputs, setState, startIn } from "../lib/controls.ts";
import { expose, exposedHere, stopExposing } from "../lib/exposing.ts";
import { openPlay } from "../lib/playControls.ts";
import { docVersion, model, selectedItems, selection } from "../lib/studio.ts";
import ClickTargets from "./ClickTargets.vue";
import ParameterField from "./ParameterField.vue";
import Rollout from "./Rollout.vue";

const said = ref("");
/** Runs an edit, and says why where it can't be done. */
function attempt(run: () => void) {
  said.value = "";
  try {
    run();
  } catch (error) {
    said.value = error instanceof Error ? error.message : String(error);
  }
}

const node = computed(() => (selectedItems.value.length === 1 ? selectedItems.value[0]! : null));
const controls = computed(() => (void docVersion.value, controlsOf(null)!));
const inputs = computed(() => (void docVersion.value, model.doc.asset?.interface?.inputs ?? []));
const values = computed(() => inputs.value.filter((i) => i.type !== "trigger"));
const events = computed(() => inputs.value.filter((i) => i.type === "trigger"));
const playable = computed(() => inputs.value.length > 0);
const parts = computed(() => (void docVersion.value, model.doc.asset?.interface?.parts ?? []));

/** The objects this scene exposes, and the one selected that could be. */
const objects = computed(() => (void docVersion.value, exposedHere()));
const offered = computed(() => (node.value && model.doc.nodes[node.value.id] && !objects.value.some((o) => o.node === node.value!.id) ? node.value : null));

const settings = computed(() => (void docVersion.value, publishable(node.value?.id ?? null)));
const groups = computed(() => [...new Set(settings.value.map((s) => s.group))].map((group) => ({ group, of: settings.value.filter((s) => s.group === group) })));
const picked = ref("");
const into = ref("");
function add() {
  const from = settings.value.find((s) => s.id === picked.value);
  if (from) attempt(() => publishSetting(from, into.value || undefined));
  picked.value = "";
}

const specFor = (i: SceneInput): PrimitiveParameter => ({ name: i.key, label: i.label ?? i.key, kind: (i.step && Number.isInteger(i.step) ? "integer" : i.type) as "number", default: i.default!, ...(i.min !== undefined && { min: i.min }), ...(i.max !== undefined && { max: i.max }), ...(i.options && { choices: i.options }), ...(i.doc && { hint: i.doc }) });
/** What a drive writes, by the names on screen: "lid rotation". */
function driveLabel(path: string): string {
  const [head = "", ...keys] = path.split("/");
  const id = head.slice(head.indexOf(":") + 1);
  const of = head.startsWith("object:") ? Object.values(model.doc.nodes).find((n) => n.object === id)?.name : (peek(model.doc, head) as { name?: string; type?: string } | undefined)?.name;
  return `${of ?? head} ${keys.at(-1)}`;
}
const number = (e: Event) => (e.target as HTMLInputElement).valueAsNumber;
const typed = (e: Event) => (e.target as HTMLInputElement).value.trim();
function setRange(i: SceneInput, end: "min" | "max", e: Event) {
  const v = number(e);
  if (Number.isFinite(v)) attempt(() => changeInput(i.key, { [end]: v }));
}

const ticked = ref(new Set<string>());
const tick = (key: string) => {
  const next = new Set(ticked.value);
  if (!next.delete(key)) next.add(key);
  ticked.value = next;
};
const partName = ref("");
const stateName = ref("");
function save() {
  if (!partName.value.trim() || !stateName.value.trim()) return void (said.value = "Name the part and its state.");
  attempt(() => {
    saveState(partName.value, stateName.value.trim(), parts.value.some((p) => p.key === partName.value || p.label === partName.value.trim()) ? [] : [...ticked.value]);
    stateName.value = "";
    ticked.value = new Set();
  });
}

const eventName = ref("");
function newEvent() {
  if (!eventName.value.trim()) return;
  attempt(() => addEvent(eventName.value.trim()));
  eventName.value = "";
}
const move = ref({ part: "", on: "", from: "", to: "", seconds: 1, ease: "smooth" as Ease });
const movePart = computed(() => parts.value.find((p) => p.key === move.value.part) ?? parts.value[0]);
function newMove() {
  const m = move.value;
  const p = movePart.value;
  if (!p || !m.to) return void (said.value = "Pick the state it goes to.");
  attempt(() => addMove(p.key, { ...(m.on && { on: m.on }), ...(m.from && { from: m.from }), to: m.to, seconds: m.seconds, ...(m.ease !== "smooth" && { ease: m.ease }) }));
}

const FIELD = "h-6 min-w-0 rounded-[3px] border border-rule bg-sunken px-1.5 outline-none focus:border-sodium/70";
const BUTTON = "h-6 rounded-[3px] border border-rule bg-raised px-2 hover:bg-hover disabled:opacity-40";
const SMALL = "grid size-6 shrink-0 place-items-center rounded-[3px] text-muted hover:bg-hover hover:text-ink";
</script>

<template>
  <div class="overflow-y-auto">
    <h2 class="px-3 py-2.5 text-[13px] font-semibold">Published Controls</h2>
    <p class="px-3 pb-2 text-muted">What this scene offers whoever places it, an agent, and a game. A slider here poses the scene, as an edit you can undo.</p>
    <div v-if="playable" class="px-3 pb-2.5">
      <button type="button" :class="BUTTON" class="w-full" title="Move it as a game would, without changing the scene" @click="openPlay(null).catch(() => {})">Play Controls...</button>
    </div>
    <p v-if="said" class="px-3 pb-2 text-danger" role="alert">{{ said }}</p>

    <Rollout title="Inputs">
      <div class="grid grid-cols-[minmax(0,1fr)] gap-3">
        <div v-for="i in values" :key="i.key" class="grid grid-cols-[minmax(0,1fr)] gap-1 border-b border-rule pb-2.5">
          <div class="flex items-center gap-1">
            <input type="checkbox" class="size-3.5 shrink-0 accent-sodium" :checked="ticked.has(i.key)" :aria-label="`${i.key} in the next state`" title="In the state saved next, for a part it makes" @change="tick(i.key)" />
            <input :class="FIELD" class="flex-1" :value="i.label ?? i.key" :aria-label="`Name of ${i.key}`" :title="`Its key: ${i.key}`" @change="attempt(() => changeInput(i.key, { label: typed($event) || undefined }))" />
            <button type="button" :class="SMALL" :title="`Stop publishing ${i.key}`" @click="attempt(() => dropInput(i.key))"><Trash class="size-3.5" aria-hidden="true" /><span class="sr-only">Stop publishing {{ i.key }}</span></button>
          </div>
          <ParameterField :spec="specFor(i)" label="Now" :value="controls.values[i.key]" :scale="1" @change="attempt(() => setInputs(null, { [i.key]: $event }))" />
          <details>
            <summary class="min-h-6 cursor-default py-1 text-muted hover:text-ink">Set up{{ i.drives?.length ? `, moves ${i.drives.length} ${i.drives.length === 1 ? "thing" : "things"}` : "" }}</summary>
            <div class="grid grid-cols-[minmax(0,1fr)] gap-1">
              <div v-if="i.type === 'number'" class="grid grid-cols-[minmax(0,6.5rem)_minmax(0,1fr)_minmax(0,1fr)] items-center gap-x-2">
                <span class="text-muted">Range</span>
                <input type="number" step="any" :class="FIELD" :value="i.min" :aria-label="`Least ${i.key}`" @change="setRange(i, 'min', $event)" />
                <input type="number" step="any" :class="FIELD" :value="i.max" :aria-label="`Most ${i.key}`" @change="setRange(i, 'max', $event)" />
              </div>
              <input :class="FIELD" :value="i.doc" placeholder="One sentence: what it does" :aria-label="`What ${i.key} does`" @change="attempt(() => changeInput(i.key, { doc: typed($event) || undefined }))" />
              <ClickTargets v-if="i.type === 'boolean'" :input="i" @edit="attempt" />
              <div v-for="d in i.drives" :key="'clip' in d ? d.clip : d.path" class="flex min-h-6 items-center gap-1 text-faint">
                <span class="min-w-0 flex-1 truncate">{{ "clip" in d ? `the clip ${d.clip}` : driveLabel(d.path) }}{{ "path" in d && d.stops ? `, at ${d.stops.map((s) => (typeof s.at === "number" ? Math.round(s.at * 100) / 100 : s.at)).join(", ")}` : "" }}</span>
                <button v-if="'path' in d && d.stops" type="button" :class="BUTTON" class="text-ink" title="Move or change it in the scene, then keep it as its value where this input stands" @click="attempt(() => keepStop(i.key, d.path))">Keep</button>
              </div>
            </div>
          </details>
        </div>
        <p v-if="!values.length" class="text-muted">None yet. Pick a setting below to publish it.</p>
        <div class="grid grid-cols-[minmax(0,1fr)] gap-1">
          <select v-model="picked" :class="FIELD" aria-label="Setting to publish">
            <option value="">{{ node ? `A setting of ${node.name}, or a clip` : "A clip, or select an object" }}</option>
            <optgroup v-for="g in groups" :key="g.group" :label="g.group">
              <option v-for="s in g.of" :key="s.id" :value="s.id">{{ s.label }}</option>
            </optgroup>
          </select>
          <div class="flex gap-1">
            <select v-model="into" :class="FIELD" class="flex-1" aria-label="As">
              <option value="">as a new input</option>
              <option v-for="i in values" :key="i.key" :value="i.key">driven by {{ i.label ?? i.key }}</option>
            </select>
            <button type="button" :class="BUTTON" :disabled="!picked" @click="add">Publish</button>
          </div>
        </div>
      </div>
    </Rollout>

    <Rollout title="Objects">
      <div class="grid grid-cols-[minmax(0,1fr)] gap-3">
        <p class="text-muted">Whoever places this scene can open it and move, turn, scale or hide these. What isn't here moves only with the whole.</p>
        <div v-for="o in objects" :key="o.node" class="grid grid-cols-[minmax(0,1fr)] gap-1 border-b border-rule pb-2.5">
          <div class="flex items-center gap-1">
            <input :class="FIELD" class="flex-1" :value="o.name" :aria-label="`Name of ${o.name}`" :title="o.of ? `The object ${o.of}` : undefined" @change="attempt(() => expose([{ node: o.node, name: typed($event) }]))" />
            <button v-if="o.of" type="button" :class="BUTTON" :title="`Select ${o.of}`" @click="selection.set([o.node])">Select</button>
            <button type="button" :class="SMALL" :title="`Stop exposing ${o.name}`" @click="stopExposing([o.node])"><Trash class="size-3.5" aria-hidden="true" /><span class="sr-only">Stop exposing {{ o.name }}</span></button>
          </div>
          <p v-if="!o.of" class="text-muted">Its object is gone from this scene: nothing is exposed until it is back.</p>
          <input :class="FIELD" :value="o.kind" placeholder="What kind of thing (lamp, hand hold)" :aria-label="`Kind of ${o.name}`" @change="attempt(() => expose([{ node: o.node, kind: typed($event) }]))" />
          <input :class="FIELD" :value="o.doc" placeholder="One sentence: what it is, what moving it means" :aria-label="`What ${o.name} is`" @change="attempt(() => expose([{ node: o.node, doc: typed($event) }]))" />
        </div>
        <button type="button" :class="BUTTON" :disabled="!offered" @click="attempt(() => expose([{ node: offered!.id }]))">{{ offered ? `Expose ${offered.name}` : node ? `${node.name} is exposed` : "Select an object to expose it" }}</button>
      </div>
    </Rollout>

    <Rollout title="States">
      <div class="grid grid-cols-[minmax(0,1fr)] gap-2">
        <div v-for="p in parts" :key="p.key" class="grid grid-cols-[minmax(0,1fr)] gap-1">
          <h3 class="text-muted" :title="p.doc">{{ p.label ?? p.key }}</h3>
          <div v-for="s in p.states" :key="s.name" class="flex items-center gap-1">
            <input type="radio" class="size-3.5 shrink-0 accent-sodium" :name="`start-${p.key}`" :checked="p.start === s.name" :aria-label="`${p.label ?? p.key} starts ${s.name}`" title="Where it starts" @change="attempt(() => startIn(p.key, s.name))" />
            <button type="button" class="h-6 min-w-0 flex-1 truncate rounded-[3px] border px-2 text-left" :class="controls.states[p.key] === s.name ? 'border-sodium bg-hover' : 'border-rule bg-raised hover:bg-hover'" :title="Object.entries(s.values).map(([k, v]) => `${k}: ${v}`).join('\n')" @click="attempt(() => setState(null, p, s.name))">
              {{ s.name }}
            </button>
            <button type="button" :class="BUTTON" title="Its values become the inputs' present ones" @click="attempt(() => saveState(p.key, s.name, []))">Update</button>
            <button type="button" :class="SMALL" :title="`Delete ${s.name}`" @click="attempt(() => dropState(p.key, s.name))"><Trash class="size-3.5" aria-hidden="true" /><span class="sr-only">Delete {{ s.name }}</span></button>
          </div>
        </div>
        <p class="text-muted">Save the present values as a state. For a new part, tick the inputs it sets above.</p>
        <div class="grid grid-cols-2 gap-1">
          <input v-model="partName" :class="FIELD" placeholder="Part (Lid)" aria-label="Part" list="published-parts" />
          <input v-model="stateName" :class="FIELD" placeholder="State (open)" aria-label="State" @keydown.enter="save" />
          <datalist id="published-parts"><option v-for="p in parts" :key="p.key" :value="p.label ?? p.key" /></datalist>
        </div>
        <button type="button" :class="BUTTON" @click="save">Save State</button>
      </div>
    </Rollout>

    <Rollout title="Events">
      <div class="grid grid-cols-[minmax(0,1fr)] gap-2">
        <div v-for="e in events" :key="e.key" class="grid grid-cols-[minmax(0,1fr)] gap-1">
          <div class="flex items-center gap-1">
            <button type="button" :class="BUTTON" class="min-w-0 flex-1 truncate text-left" :disabled="!canSend(controls, e.key)" :title="`Send ${e.key}`" @click="attempt(() => sendEvent(null, e.key))">{{ e.label ?? e.key }}</button>
            <button type="button" :class="SMALL" :title="`Stop publishing ${e.key}`" @click="attempt(() => dropInput(e.key))"><Trash class="size-3.5" aria-hidden="true" /><span class="sr-only">Stop publishing {{ e.key }}</span></button>
          </div>
          <input :class="FIELD" :value="e.doc" placeholder="One sentence: what it does" :aria-label="`What ${e.key} does`" @change="attempt(() => changeInput(e.key, { doc: typed($event) || undefined }))" />
          <ClickTargets :input="e" @edit="attempt" />
        </div>
        <div class="flex gap-1">
          <input v-model="eventName" :class="FIELD" class="flex-1" placeholder="Event (Press the latch)" aria-label="New event" @keydown.enter="newEvent" />
          <button type="button" :class="BUTTON" :disabled="!eventName.trim()" @click="newEvent">Add</button>
        </div>
        <template v-if="parts.length">
          <h3 class="text-muted">Moves</h3>
          <template v-for="p in parts" :key="p.key">
            <div v-for="(m, k) in p.moves" :key="k" class="flex items-center gap-1">
              <span class="min-w-0 flex-1 truncate">{{ m.on ?? "by itself" }}: {{ p.label ?? p.key }} {{ m.from ?? "any" }} → {{ m.to }}, {{ m.seconds ?? 0 }} s</span>
              <button type="button" :class="SMALL" title="Delete this move" @click="attempt(() => dropMove(p.key, k))"><Trash class="size-3.5" aria-hidden="true" /><span class="sr-only">Delete this move</span></button>
            </div>
          </template>
          <div class="grid grid-cols-2 gap-1">
            <select v-model="move.on" :class="FIELD" aria-label="Event">
              <option value="">by itself</option>
              <option v-for="e in events" :key="e.key" :value="e.key">{{ e.label ?? e.key }}</option>
            </select>
            <select :class="FIELD" aria-label="Part" :value="movePart?.key" @change="move = { ...move, part: ($event.target as HTMLSelectElement).value, from: '', to: '' }">
              <option v-for="p in parts" :key="p.key" :value="p.key">{{ p.label ?? p.key }}</option>
            </select>
            <select v-model="move.from" :class="FIELD" aria-label="From">
              <option value="">from any state</option>
              <option v-for="s in movePart?.states" :key="s.name" :value="s.name">from {{ s.name }}</option>
            </select>
            <select v-model="move.to" :class="FIELD" aria-label="To">
              <option value="">to…</option>
              <option v-for="s in movePart?.states" :key="s.name" :value="s.name">to {{ s.name }}</option>
            </select>
            <label class="flex items-center gap-1 text-muted"><input v-model.number="move.seconds" type="number" min="0" step="0.1" :class="FIELD" class="w-full text-ink" aria-label="Seconds" /> s</label>
            <select v-model="move.ease" :class="FIELD" aria-label="Easing">
              <option v-for="e in EASES" :key="e" :value="e">{{ e }}</option>
            </select>
          </div>
          <button type="button" :class="BUTTON" @click="newMove">Add Move</button>
        </template>
      </div>
    </Rollout>
  </div>
</template>

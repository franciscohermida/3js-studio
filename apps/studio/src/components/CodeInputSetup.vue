<script setup lang="ts">
// Set up, under a Code Map's inputs in the Parameter Editor: what the function's text can't say of each, its label, the value
// Reset gives and a number's range, as Published Controls has it for a scene's own inputs. Emptied, a field is as it was before
// anyone set it.
import type { CodeInput, MapRecord, Value } from "@3js-studio/scene";

/** The inputs come beside the map, which is the same object after an edit: by itself it would leave the rows as they were. */
const props = defineProps<{ map: MapRecord; inputs: CodeInput[] }>();
/** One input's entry by its own path, so that another's, written meanwhile, stays; the whole table where there is none. */
const emit = defineEmits<{ change: [path: string, value: Value] }>();

type Entries = Record<string, Record<string, Value>>;
function set(input: CodeInput, part: "label" | "default" | "min" | "max", e: Event) {
  const field = e.target as HTMLInputElement;
  const value: Value = part === "label" || input.kind === "color" ? field.value.trim() : Number.parseFloat(field.value);
  const all = props.map.params.inputs as Entries | undefined;
  const entry = { ...all?.[input.name] };
  if (value === "" || Number.isNaN(value)) delete entry[part];
  else entry[part] = value;
  // A range the wrong way round holds nothing: the field goes back.
  if (Number(entry.min ?? -Infinity) >= Number(entry.max ?? Infinity)) return void (field.value = String(input[part] ?? ""));
  if (all) emit("change", `inputs/${input.name}`, entry);
  else emit("change", "inputs", { [input.name]: entry });
}
const FIELD = "h-6 min-w-0 rounded-[3px] border border-rule bg-sunken px-1.5 outline-none focus:border-sodium/70";
</script>

<template>
  <details v-if="inputs.length" class="mb-1.5 text-[11px]">
    <summary class="min-h-6 cursor-default py-1 text-muted hover:text-ink">Set up</summary>
    <div class="grid grid-cols-[minmax(0,1fr)_3.25rem_3.25rem_3.25rem] items-center gap-1">
      <span class="text-faint">Name</span><span class="text-faint">Start</span><span class="text-faint">Least</span><span class="text-faint">Most</span>
      <template v-for="i in inputs" :key="i.name">
        <input :class="FIELD" :value="i.label" :aria-label="`Name of ${i.name}`" :title="`${i.name} in the code`" @change="set(i, 'label', $event)" />
        <input v-if="i.kind === 'color'" type="color" class="h-6 w-full cursor-pointer rounded-[3px] border border-rule bg-sunken" :value="i.default" :aria-label="`Start of ${i.name}`" @change="set(i, 'default', $event)" />
        <template v-else>
          <input type="number" step="any" :class="FIELD" :value="i.default" :aria-label="`Start of ${i.name}`" @change="set(i, 'default', $event)" />
          <input type="number" step="any" :class="FIELD" :value="i.min" :aria-label="`Least ${i.name}`" @change="set(i, 'min', $event)" />
          <input type="number" step="any" :class="FIELD" :value="i.max" :aria-label="`Most ${i.name}`" @change="set(i, 'max', $event)" />
        </template>
        <template v-if="i.kind === 'color'"><span /><span /></template>
      </template>
    </div>
  </details>
</template>

<script setup lang="ts">
// The windows of Max's object tools: Mirror, Array, Align and the Transform Type-In (lib/tools.ts).
// Each change shows in the views at once; OK keeps it, Cancel (or closing) takes it back.
import { computed } from "vue";

import { selected, tool, viewportVersion, viewports } from "../lib/studio.ts";
import { align, type AlignPoint, applyOffsetTypeIn, array, arrayTooMany, arrayTotal, closeAlign, closeArray, closeMirror, mirror, type MirrorAxis, offsetShown, typeInAbsolute, typeInOpen, typeInValues, updateAlign, updateArray, updateMirror } from "../lib/tools.ts";
import { transformTick } from "../lib/transform.ts";
import LengthSpinner from "./LengthSpinner.vue";
import Spinner from "./Spinner.vue";
import ToolWindow from "./ToolWindow.vue";

const AXES: MirrorAxis[] = ["x", "y", "z", "xy", "yz", "zx"];
const XYZ = ["X", "Y", "Z"] as const;
const step = computed(() => (void viewportVersion.value, (viewports.value?.gridSpacing ?? 1) / 20));
const POINTS: { id: AlignPoint; label: string }[] = [
  { id: "min", label: "Minimum" },
  { id: "center", label: "Center" },
  { id: "pivot", label: "Pivot Point" },
  { id: "max", label: "Maximum" },
];
const CLONES = [
  { id: "none", label: "No Clone" },
  { id: "copy", label: "Copy" },
  { id: "instance", label: "Instance" },
  { id: "reference", label: "Reference" },
] as const;

// Transform Type-In: the tool in use decides what it types (Move, Rotate or Scale), as in Max.
const kind = computed(() => (tool.value === "rotate" ? "rotation" : tool.value === "scale" ? "scale" : "position"));
const typeInTitle = computed(() => (kind.value === "rotation" ? "Rotate Transform Type-In" : kind.value === "scale" ? "Scale Transform Type-In" : "Move Transform Type-In"));
const absolute = computed(() => {
  void transformTick.value;
  void selected.value;
  return typeInValues(kind.value);
});
const unit = computed(() => (kind.value === "rotation" ? "°" : kind.value === "scale" ? "%" : ""));
const radio = (on: boolean) => (on ? "bg-sodium/90 font-semibold text-sunken" : "bg-sunken hover:bg-hover");
</script>

<template>
  <ToolWindow v-if="mirror.open" name="mirror" title="Mirror: World Coordinates" :width="280" @close="closeMirror(false)">
    <div class="grid gap-3 p-3">
      <div>
        <p class="mb-1.5 text-faint">Mirror Axis</p>
        <div class="grid grid-cols-3 overflow-hidden rounded-[3px] border border-rule" role="radiogroup" aria-label="Mirror Axis">
          <button v-for="a in AXES" :key="a" type="button" role="radio" :aria-checked="mirror.axis === a" class="h-6 border-r border-b border-rule uppercase [&:nth-child(3n)]:border-r-0 [&:nth-child(n+4)]:border-b-0" :class="radio(mirror.axis === a)" @click="(mirror.axis = a), updateMirror()">{{ a }}</button>
        </div>
      </div>
      <div class="grid grid-cols-[minmax(0,1fr)_7rem] items-center gap-2">
        <span class="text-muted">Offset</span>
        <LengthSpinner :model-value="mirror.offset" label="Offset" :step="step" @update:model-value="(mirror.offset = $event), updateMirror()" />
      </div>
      <div>
        <p class="mb-1.5 text-faint">Clone Selection</p>
        <div class="grid grid-cols-2 gap-1">
          <label v-for="c in CLONES" :key="c.id" class="flex h-6 items-center gap-2">
            <input type="radio" name="mirror-clone" class="accent-sodium" :checked="mirror.clone === c.id" @change="(mirror.clone = c.id), updateMirror()" />{{ c.label }}
          </label>
        </div>
      </div>
    </div>
    <template #footer>
      <button type="button" class="h-6 rounded-[3px] border border-rule px-3 hover:bg-hover" @click="closeMirror(false)">Cancel</button>
      <button type="button" class="h-6 rounded-[3px] bg-sodium/90 px-3 font-semibold text-sunken hover:bg-sodium" @click="closeMirror(true)">OK</button>
    </template>
  </ToolWindow>

  <ToolWindow v-if="array.open" name="array" title="Array" :width="420" @close="closeArray(false)">
    <div class="grid gap-3 p-3">
      <div class="grid grid-cols-[4.5rem_repeat(3,minmax(0,1fr))] items-center gap-1.5">
        <span class="text-faint">Incremental</span>
        <span v-for="a in XYZ" :key="a" class="text-center text-faint">{{ a }}</span>
        <span class="text-muted">Move</span>
        <LengthSpinner v-for="(_, k) in XYZ" :key="`m${k}`" :model-value="array.move[k]!" :label="`Move ${XYZ[k]}`" :step="step" @update:model-value="(array.move[k] = $event), updateArray()" />
        <span class="text-muted">Rotate</span>
        <Spinner v-for="(_, k) in XYZ" :key="`r${k}`" :model-value="array.rotate[k]!" :label="`Rotate ${XYZ[k]}`" :step="0.5" suffix="°" @update:model-value="(array.rotate[k] = $event), updateArray()" />
        <span class="text-muted">Scale</span>
        <Spinner v-for="(_, k) in XYZ" :key="`s${k}`" :model-value="array.scale[k]!" :label="`Scale ${XYZ[k]}`" :step="0.5" suffix="%" @update:model-value="(array.scale[k] = $event), updateArray()" />
      </div>
      <div class="grid grid-cols-[4.5rem_4.5rem_repeat(3,minmax(0,1fr))] items-center gap-1.5">
        <span class="text-faint">Dimensions</span>
        <span class="text-center text-faint">Count</span>
        <span v-for="a in XYZ" :key="a" class="text-center text-faint">Row {{ a }}</span>
        <span class="text-muted">1D</span>
        <Spinner :model-value="array.counts[0]" label="1D Count" :min="1" :max="2000" integer :step="0.1" @update:model-value="(array.counts[0] = $event), updateArray()" />
        <span class="col-span-3 text-faint">steps by the increments above</span>
        <span class="text-muted">2D</span>
        <Spinner :model-value="array.counts[1]" label="2D Count" :min="1" :max="2000" integer :step="0.1" @update:model-value="(array.counts[1] = $event), updateArray()" />
        <LengthSpinner v-for="(_, k) in XYZ" :key="`a${k}`" :model-value="array.row2[k]!" :label="`2D offset ${XYZ[k]}`" :step="step" @update:model-value="(array.row2[k] = $event), updateArray()" />
        <span class="text-muted">3D</span>
        <Spinner :model-value="array.counts[2]" label="3D Count" :min="1" :max="2000" integer :step="0.1" @update:model-value="(array.counts[2] = $event), updateArray()" />
        <LengthSpinner v-for="(_, k) in XYZ" :key="`b${k}`" :model-value="array.row3[k]!" :label="`3D offset ${XYZ[k]}`" :step="step" @update:model-value="(array.row3[k] = $event), updateArray()" />
      </div>
      <div class="flex items-center gap-3">
        <label v-for="c in CLONES.slice(1)" :key="c.id" class="flex h-6 items-center gap-2">
          <input type="radio" name="array-clone" class="accent-sodium" :checked="array.clone === c.id" @change="(array.clone = c.id as typeof array.clone), updateArray()" />{{ c.label }}
        </label>
        <span class="ml-auto" :class="arrayTooMany() ? 'text-danger' : 'text-muted'">Total in Array: {{ arrayTotal() }}</span>
      </div>
      <p v-if="arrayTooMany()" class="text-danger">At most 2,000 at once: lower a count.</p>
    </div>
    <template #footer>
      <button type="button" class="h-6 rounded-[3px] border border-rule px-3 hover:bg-hover" @click="closeArray(false)">Cancel</button>
      <button type="button" class="h-6 rounded-[3px] bg-sodium/90 px-3 font-semibold text-sunken hover:bg-sodium disabled:opacity-50" :disabled="arrayTooMany()" @click="closeArray(true)">OK</button>
    </template>
  </ToolWindow>

  <ToolWindow v-if="align.open" name="align" title="Align Selection" :width="330" @close="closeAlign(false)">
    <div class="grid gap-3 p-3">
      <div>
        <p class="mb-1.5 text-faint">Align Position (World)</p>
        <div class="flex gap-4">
          <label v-for="(a, k) in XYZ" :key="a" class="flex h-6 items-center gap-2"><input type="checkbox" class="size-3.5 accent-sodium" :checked="align.position[k]" @change="(align.position[k] = ($event.target as HTMLInputElement).checked), updateAlign()" />{{ a }} Position</label>
        </div>
      </div>
      <div class="grid grid-cols-2 gap-3">
        <div v-for="side in ['current', 'onto'] as const" :key="side">
          <p class="mb-1.5 text-faint">{{ side === "current" ? "Current Object" : "Target Object" }}</p>
          <label v-for="p in POINTS" :key="p.id" class="flex h-6 items-center gap-2">
            <input type="radio" :name="`align-${side}`" class="accent-sodium" :checked="align[side] === p.id" @change="(align[side] = p.id), updateAlign()" />{{ p.label }}
          </label>
        </div>
      </div>
      <div>
        <p class="mb-1.5 text-faint">Align Orientation (Local)</p>
        <div class="flex gap-4">
          <label v-for="(a, k) in XYZ" :key="a" class="flex h-6 items-center gap-2"><input type="checkbox" class="size-3.5 accent-sodium" :checked="align.orientation[k]" @change="(align.orientation[k] = ($event.target as HTMLInputElement).checked), updateAlign()" />{{ a }} Axis</label>
        </div>
      </div>
      <div>
        <p class="mb-1.5 text-faint">Match Scale</p>
        <div class="flex gap-4">
          <label v-for="(a, k) in XYZ" :key="a" class="flex h-6 items-center gap-2"><input type="checkbox" class="size-3.5 accent-sodium" :checked="align.scale[k]" @change="(align.scale[k] = ($event.target as HTMLInputElement).checked), updateAlign()" />{{ a }} Axis</label>
        </div>
      </div>
    </div>
    <template #footer>
      <button type="button" class="h-6 rounded-[3px] border border-rule px-3 hover:bg-hover" @click="closeAlign(false)">Cancel</button>
      <button type="button" class="h-6 rounded-[3px] bg-sodium/90 px-3 font-semibold text-sunken hover:bg-sodium" @click="closeAlign(true)">OK</button>
    </template>
  </ToolWindow>

  <ToolWindow v-if="typeInOpen" name="type-in" :title="typeInTitle" :width="380" @close="typeInOpen = false">
    <div class="grid grid-cols-2 gap-4 p-3">
      <div>
        <p class="mb-1.5 text-faint">Absolute: World</p>
        <div v-if="absolute" class="grid grid-cols-[1rem_minmax(0,1fr)] items-center gap-1.5">
          <template v-for="(a, k) in XYZ" :key="a">
            <span class="text-muted">{{ a }}</span>
            <LengthSpinner v-if="kind === 'position'" :model-value="absolute[k]!" :label="`Absolute ${a}`" :step="step" @update:model-value="typeInAbsolute(kind, k as 0 | 1 | 2, $event)" />
            <Spinner v-else :model-value="absolute[k]!" :label="`Absolute ${a}`" :step="0.5" :suffix="unit" @update:model-value="typeInAbsolute(kind, k as 0 | 1 | 2, $event)" />
          </template>
        </div>
        <p v-else class="text-faint">One object at a time.</p>
      </div>
      <div>
        <p class="mb-1.5 text-faint">Offset: World</p>
        <div class="grid grid-cols-[1rem_minmax(0,1fr)] items-center gap-1.5">
          <template v-for="(a, k) in XYZ" :key="a">
            <span class="text-muted">{{ a }}</span>
            <LengthSpinner v-if="kind === 'position'" :model-value="offsetShown[kind][k]!" :label="`Offset ${a}`" :step="step" @update:model-value="applyOffsetTypeIn(kind, k as 0 | 1 | 2, $event)" />
            <Spinner v-else :model-value="offsetShown[kind][k]!" :label="`Offset ${a}`" :step="0.5" :suffix="unit" @update:model-value="applyOffsetTypeIn(kind, k as 0 | 1 | 2, $event)" />
          </template>
        </div>
      </div>
    </div>
  </ToolWindow>
</template>

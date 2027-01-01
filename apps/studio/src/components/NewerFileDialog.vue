<script setup lang="ts">
// Save, when the file was written again since this tab opened it (newerFile.ts): keep both, take the newer one, or replace it.
import { newerAsked } from "../lib/newerFile.ts";
import { Button } from "./ui/button/index.ts";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog/index.ts";
</script>

<template>
  <Dialog :open="!!newerAsked" @update:open="(open) => !open && newerAsked?.answer(null)">
    <DialogContent v-if="newerAsked" class="gap-4 border-rule bg-panel p-4 text-[12px] sm:max-w-lg">
      <DialogHeader>
        <DialogTitle class="text-[13px]">Replace {{ newerAsked.newer ? "the newer " : "" }}{{ newerAsked.file }}?</DialogTitle>
        <DialogDescription class="text-[12px] text-muted">{{ newerAsked.said }} Saving replaces that with the scene you have here.</DialogDescription>
      </DialogHeader>
      <DialogFooter>
        <Button variant="outline" size="sm" class="text-[12px]" @click="newerAsked.answer(null)">Cancel</Button>
        <Button variant="outline" size="sm" class="text-[12px]" :title="`Write this scene over ${newerAsked.newer ? 'the newer one' : 'that file'}, which is then gone`" @click="newerAsked.answer('over')">Replace It</Button>
        <Button v-if="newerAsked.newer" variant="outline" size="sm" class="text-[12px]" title="Open the newer one in place of this scene, which stays in File > Recover Scene" @click="newerAsked.answer('open')">Open the Newer One</Button>
        <Button v-if="newerAsked.beside" size="sm" class="text-[12px]" title="Keep both" @click="newerAsked.answer('beside')">{{ newerAsked.beside }}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>

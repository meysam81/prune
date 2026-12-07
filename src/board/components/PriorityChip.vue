<script setup lang="ts">
import type { Priority } from "../lib/model";

defineProps<{ priority: Priority | null }>();
</script>

<template>
  <span v-if="priority === null" class="chip chip--none">
    <span aria-hidden="true">—</span>
    <span class="sr-only">No priority</span>
  </span>
  <span v-else :class="['chip', `chip--p${priority}`]">P{{ priority }}</span>
</template>

<style scoped>
.chip {
  display: inline-block;
  font-family: var(--font-mono);
  font-size: var(--text-12);
  font-weight: 500;
  line-height: 1;
  padding: 5px 9px;
  border-radius: var(--radius-chip);
}

.chip--p0 {
  background: var(--chip-p0-bg);
  color: var(--chip-p0-text);
}

.chip--p1 {
  background: var(--chip-p1-bg);
  color: var(--chip-p1-text);
}

.chip--p2 {
  background: var(--chip-p2-bg);
  color: var(--chip-p2-text);
}

.chip--p3 {
  background: var(--chip-p3-bg);
  color: var(--chip-p3-text);
}

.chip--p4 {
  background: var(--chip-p4-bg);
  color: var(--chip-p4-text);
}

.chip--p5 {
  color: var(--chip-p5-text);
}

.chip--none {
  padding-inline: 11px;
  color: var(--chip-none-text);
  box-shadow: inset 0 0 0 1px var(--chip-none-outline);
}
</style>

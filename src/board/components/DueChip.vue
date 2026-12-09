<script setup lang="ts">
import { computed } from "vue";
import { dueChip } from "../lib/due";
import { MSG } from "../lib/messages";
import type { Task } from "../lib/model";
import { useBoardStore } from "../stores/board";

const props = defineProps<{ task: Task }>();
const store = useBoardStore();
// One "today" for every card: the store's, never a clock of the card's own.
const chip = computed(() => dueChip(props.task, store.today));
</script>

<template>
  <span v-if="chip" :class="['due', `due--${chip.kind}`]" :data-due-kind="chip.kind">
    <span v-if="chip.kind !== 'overdue'" class="sr-only">{{ MSG.due.srPrefix }}</span>{{ chip.text
    }}<span v-if="chip.kind === 'overdue'" class="sr-only">{{
      MSG.due.overdueSince(chip.date)
    }}</span>
  </span>
</template>

<style scoped>
.due {
  color: var(--color-text-muted);
}

/* The word "Overdue" carries the meaning; the colours only echo it. */
.due--overdue {
  padding: 3px 9px;
  border-radius: var(--radius-chip);
  background: var(--color-notice-bg);
  color: var(--color-notice-text);
  font-weight: 500;
}
</style>

<script setup lang="ts">
import { computed } from "vue";
import { MSG } from "../lib/messages";
import type { Status, Task } from "../lib/model";
import { effectiveProjectId } from "../lib/view";
import { useBoardStore } from "../stores/board";
import TaskCard from "./TaskCard.vue";

const props = defineProps<{ status: Status; tasks: Task[] }>();
const emit = defineEmits<{ open: [id: string] }>();

const store = useBoardStore();
const NAMES = { todo: "Todo", doing: "Doing", done: "Done" } as const;
const headingId = computed(() => `column-${props.status}`);

function projectName(t: Task): string | undefined {
  if (store.prefs.view !== "all") return undefined;
  return store.board.projects.get(effectiveProjectId(store.board, t))?.name;
}
</script>

<template>
  <section class="column" :aria-labelledby="headingId">
    <h2 :id="headingId">
      {{ NAMES[status] }}
      <span class="count">{{ tasks.length }}</span>
    </h2>
    <p v-if="tasks.length === 0" class="empty">{{ MSG.empty[status] }}</p>
    <TaskCard
      v-for="t in tasks"
      :key="t.id"
      :task="t"
      :project-name="projectName(t)"
      @open="emit('open', $event)"
    />
  </section>
</template>

<style scoped>
.column {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
  padding: 14px;
  border-radius: var(--radius-well);
  background: var(--column-bg);
}

h2 {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 4px 8px 6px;
  font-size: var(--text-19);
  font-weight: 700;
}

.count {
  padding: 3px 10px;
  border-radius: var(--radius-chip);
  background: var(--color-bg);
  font-family: var(--font-mono);
  font-size: var(--text-13);
  font-weight: 500;
  color: var(--color-text-muted);
}

.empty {
  padding: 10px 6px 14px;
  font-size: var(--text-13);
  line-height: 1.5;
  color: var(--color-text-muted);
}
</style>

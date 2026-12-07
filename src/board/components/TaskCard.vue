<script setup lang="ts">
import { computed } from "vue";
import { relativeDay } from "../lib/time";
import type { Task } from "../lib/model";
import PriorityChip from "./PriorityChip.vue";

const props = defineProps<{ task: Task; projectName?: string }>();
const emit = defineEmits<{ open: [id: string] }>();

const when = computed(() => {
  const t = props.task;
  const now = Date.now();
  if (t.status === "done") return `done ${relativeDay(t.completedAt ?? t.updatedAt, now)}`;
  if (t.status === "doing") return `started ${relativeDay(t.startedAt ?? t.createdAt, now)}`;
  return `added ${relativeDay(t.createdAt, now)}`;
});
</script>

<template>
  <article :class="['card', { 'card--done': task.status === 'done' }]">
    <button type="button" class="title" @click="emit('open', task.id)">{{ task.title }}</button>
    <div class="meta">
      <PriorityChip :priority="task.priority" />
      <span>{{ when }}</span>
      <span v-if="projectName" class="project">{{ projectName }}</span>
    </div>
  </article>
</template>

<style scoped>
.card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 16px;
  border-radius: var(--radius-card);
  background: var(--card-bg);
  line-height: 1.4;
  transition: background var(--motion) ease-out;
}

.card:hover {
  background: var(--color-card-hover);
}

.card--done,
.card--done:hover {
  background: var(--color-card-done);
}

.title {
  min-height: var(--touch);
  margin-block: -8px;
  padding: 8px 0;
  border: 0;
  background: transparent;
  font-size: var(--text-15);
  font-weight: 500;
  line-height: 1.4;
  text-align: left;
  overflow-wrap: anywhere;
  cursor: pointer;
}

.card--done .title {
  color: var(--color-text-muted);
  text-decoration: line-through;
  text-decoration-color: var(--color-secondary);
}

.meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 10px;
  font-size: var(--text-12);
  color: var(--color-text-muted);
}

.project {
  overflow-wrap: anywhere;
}

.project::before {
  content: "· ";
}
</style>

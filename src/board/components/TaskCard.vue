<script setup lang="ts">
import { computed, nextTick } from "vue";
import { relativeDay } from "../lib/time";
import type { Priority, Status, Task } from "../lib/model";
import { useBoardStore } from "../stores/board";
import ActionMenu from "./ActionMenu.vue";
import DueChip from "./DueChip.vue";
import PriorityChip from "./PriorityChip.vue";
import PriorityOptions from "./PriorityOptions.vue";

const props = defineProps<{ task: Task; projectName?: string }>();
const emit = defineEmits<{ open: [id: string] }>();

const store = useBoardStore();
const NAMES = { todo: "Todo", doing: "Doing", done: "Done" } as const;
const STATUSES: Status[] = ["todo", "doing", "done"];

async function moveTo(to: Status): Promise<void> {
  const id = props.task.id;
  store.moveTask(id, to);
  await nextTick();
  document
    .querySelector<HTMLElement>(`[data-task-id="${id}"] [aria-label="Task actions"]`)
    ?.focus();
}

const items = computed(() => [
  ...STATUSES.filter((s) => s !== props.task.status).map((s) => ({
    label: `Move to ${NAMES[s]}`,
    onSelect: () => void moveTo(s),
    disabled: !store.canEdit,
  })),
  { label: "Open", onSelect: () => emit("open", props.task.id) },
  {
    label: "Delete",
    onSelect: () => store.deleteTask(props.task.id),
    disabled: !store.canEdit,
  },
]);

function onPriority(e: Event): void {
  const el = e.target as HTMLSelectElement;
  store.editTask(props.task.id, {
    priority: el.value === "" ? null : (Number(el.value) as Priority),
  });
  // After a change that wasn't saved, the select shows the saved value again.
  el.value = String(props.task.priority ?? "");
}

function onDragStart(e: DragEvent): void {
  if (!e.dataTransfer) return;
  e.dataTransfer.setData("text/plain", props.task.id);
  e.dataTransfer.effectAllowed = "move";
}

const when = computed(() => {
  const t = props.task;
  const now = Date.now();
  if (t.status === "done") return `done ${relativeDay(t.completedAt ?? t.updatedAt, now)}`;
  if (t.status === "doing") return `started ${relativeDay(t.startedAt ?? t.createdAt, now)}`;
  return `added ${relativeDay(t.createdAt, now)}`;
});
</script>

<template>
  <article
    :class="['card', { 'card--done': task.status === 'done' }]"
    :data-task-id="task.id"
    :draggable="store.canEdit ? 'true' : undefined"
    @dragstart="onDragStart"
  >
    <div class="head">
      <button type="button" class="title" @click="emit('open', task.id)">{{ task.title }}</button>
      <ActionMenu label="Task actions" :items="items" />
    </div>
    <div class="meta">
      <span class="priority">
        <span aria-hidden="true"><PriorityChip :priority="task.priority" /></span>
        <select
          aria-label="Priority"
          :value="String(task.priority ?? '')"
          :disabled="!store.canEdit"
          @change="onPriority"
        >
          <PriorityOptions />
        </select>
      </span>
      <DueChip :task="task" />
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

.head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 4px;
  margin-right: -8px;
}

.title {
  flex: 1;
  min-width: 0;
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

.priority {
  position: relative;
  border-radius: var(--radius-chip);
}

.priority:focus-within {
  outline: 2px solid var(--color-focus);
  outline-offset: 2px;
}

/* The chip is what shows; an unseen select over it takes the click, on a touch-sized area that
   reaches into the card's own padding and the gaps around the chip. */
.priority select {
  position: absolute;
  inset: -4px -5px -18px -8px;
  width: calc(100% + 13px);
  height: calc(100% + 22px);
  /* 16px: iOS zooms the page in on a field with smaller text. */
  font-size: 16px;
  opacity: 0;
  cursor: pointer;
}

.priority select:disabled {
  cursor: not-allowed;
}

.project {
  overflow-wrap: anywhere;
}

.project::before {
  content: "· ";
}
</style>

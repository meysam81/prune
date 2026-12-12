<script setup lang="ts">
import { computed, ref } from "vue";
import type { Priority } from "../lib/model";
import { parseQuickAdd } from "../lib/quickadd";
import { useBoardStore } from "../stores/board";

const store = useBoardStore();
const title = ref("");
const picked = ref("");
const input = ref<HTMLInputElement | null>(null);

const priority = computed<Priority | null>(() =>
  picked.value === "" ? null : (Number(picked.value) as Priority),
);
const valid = computed(() => parseQuickAdd(title.value, priority.value) !== null);

function submit(): void {
  if (!valid.value) return;
  if (store.addTask(title.value, priority.value)) {
    title.value = "";
    picked.value = "";
  }
  input.value?.focus();
}

defineExpose({ focus: (options?: FocusOptions) => input.value?.focus(options) });
</script>

<template>
  <form class="quick" @submit.prevent="submit">
    <div class="bar">
      <label for="quick-title" class="sr-only">New task</label>
      <input
        id="quick-title"
        ref="input"
        v-model="title"
        type="text"
        placeholder="What needs doing?"
        autocomplete="off"
        :disabled="!store.canEdit"
      />
      <label for="quick-priority" class="sr-only">Priority</label>
      <select id="quick-priority" v-model="picked" :disabled="!store.canEdit">
        <option value="">No priority</option>
        <option value="0">P0 · highest</option>
        <option value="1">P1</option>
        <option value="2">P2</option>
        <option value="3">P3</option>
        <option value="4">P4</option>
        <option value="5">P5 · lowest</option>
      </select>
      <button type="submit" :disabled="!store.canEdit || !valid">Add task</button>
    </div>
    <p class="hint">
      Start with <code>p1</code> to set the priority as you type: <code>p1 call the bank</code>
    </p>
  </form>
</template>

<style scoped>
.quick {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.bar {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  padding: 8px;
  border-radius: var(--radius-group);
  background: var(--input-bg);
}

input {
  flex: 1 1 240px;
  min-width: 0;
  min-height: var(--touch);
  padding: 12px 16px;
  border: 0;
  background: transparent;
  font-size: var(--text-17);
}

select {
  min-height: var(--touch);
  padding: 10px 12px;
  border: 0;
  border-radius: var(--radius-control);
  background: var(--button-on-card-bg);
  font-family: var(--font-mono);
  font-size: max(14px, var(--text-field-min));
  font-weight: 500;
}

button {
  min-height: var(--touch);
  padding: 10px 22px;
  border: 0;
  border-radius: var(--radius-control);
  background: var(--button-primary-bg);
  color: var(--button-primary-text);
  font-size: var(--text-15);
  font-weight: 600;
  cursor: pointer;
  transition: background var(--motion) ease-out;
}

button:hover:not(:disabled) {
  background: var(--button-primary-bg-hover);
}

button:disabled,
input:disabled,
select:disabled {
  opacity: var(--opacity-disabled);
  cursor: not-allowed;
}

.hint {
  margin-left: 10px;
  font-size: var(--text-13);
  color: var(--color-text-muted);
}

code {
  font-family: var(--font-mono);
  color: var(--color-text);
}
</style>

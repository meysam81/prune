<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";
import Logo from "../components/Logo.vue";
import Banners from "./components/Banners.vue";
import BoardColumn from "./components/BoardColumn.vue";
import DataMenu from "./components/DataMenu.vue";
import ProjectPicker from "./components/ProjectPicker.vue";
import QuickAdd from "./components/QuickAdd.vue";
import TaskPanel from "./components/TaskPanel.vue";
import Toasts from "./components/Toasts.vue";
import { STATUSES } from "./lib/model";
import { useBoardStore } from "./stores/board";

const store = useBoardStore();
const quickAdd = ref<InstanceType<typeof QuickAdd> | null>(null);
const openTaskId = ref<string | null>(null);

const TEXT_FIELD = "input, textarea, select, [contenteditable]";

function onKeydown(e: KeyboardEvent): void {
  if (e.key !== "n" || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.target instanceof Element && e.target.closest(TEXT_FIELD)) return;
  e.preventDefault();
  quickAdd.value?.focus();
}

function onChecked(e: Event): void {
  store.setHideDone((e.target as HTMLInputElement).checked);
}

onMounted(() => {
  store.init();
  window.addEventListener("storage", store.onStorage);
  window.addEventListener("keydown", onKeydown);
});

onBeforeUnmount(() => {
  window.removeEventListener("storage", store.onStorage);
  window.removeEventListener("keydown", onKeydown);
});
</script>

<template>
  <main class="page-container board">
    <h1 class="sr-only">Board</h1>
    <header class="head">
      <Logo />
      <ProjectPicker />
    </header>
    <Banners />
    <QuickAdd ref="quickAdd" />
    <div class="toolbar">
      <p class="summary">
        {{ store.viewLabel }} · {{ store.openCount }} open · {{ store.doneThisWeekCount }} done this
        week
      </p>
      <div class="tools">
        <label class="hide">
          <input type="checkbox" :checked="store.prefs.hideDone" @change="onChecked" />
          Hide done
        </label>
        <DataMenu />
      </div>
    </div>
    <div :class="['columns', { 'columns--two': store.prefs.hideDone }]">
      <template v-for="s in STATUSES" :key="s">
        <BoardColumn
          v-if="s !== 'done' || !store.prefs.hideDone"
          :status="s"
          :tasks="store.columns[s]"
          @open="openTaskId = $event"
        />
      </template>
    </div>
    <TaskPanel :task-id="openTaskId" @close="openTaskId = null" />
    <Toasts @release="quickAdd?.focus({ preventScroll: true })" />
  </main>
</template>

<style scoped>
.board {
  display: flex;
  flex-direction: column;
  gap: 28px;
}

.head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px 28px;
}

.toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.summary {
  font-size: 14px;
  color: var(--color-text-muted);
}

.tools {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
}

.hide {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: var(--touch);
  font-size: 14px;
  cursor: pointer;
}

.hide input {
  width: 18px;
  height: 18px;
  margin: 0;
  accent-color: var(--color-secondary);
}

.columns {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--space-4);
  align-items: start;
}

@media (min-width: 768px) {
  .columns {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }

  .columns--two {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>

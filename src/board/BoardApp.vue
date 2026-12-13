<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";
import Banners from "./components/Banners.vue";
import BoardColumn from "./components/BoardColumn.vue";
import ConfirmDialog from "./components/ConfirmDialog.vue";
import DataMenu from "./components/DataMenu.vue";
import DueNotice from "./components/DueNotice.vue";
import ProjectPicker from "./components/ProjectPicker.vue";
import QuickAdd from "./components/QuickAdd.vue";
import TaskPanel from "./components/TaskPanel.vue";
import Toasts from "./components/Toasts.vue";
import SyncButtonImpl from "../sync/components/SyncButton.vue";
import { bootSync } from "../sync/boot";
import { STATUSES } from "./lib/model";
import { boardUrlOf, createUpdateCheck, servedBoardUrl } from "./lib/update";
import { useBoardStore } from "./stores/board";

const store = useBoardStore();
// Only the sync build (`PUBLIC_API_URL` set) reaches the sync code: with `__PRUNE_SYNC__`
// false these constants are null and the bundler drops every import behind them.
const SyncButton = __PRUNE_SYNC__ ? SyncButtonImpl : null;
const start = __PRUNE_SYNC__ ? bootSync : null;
const syncReady = ref(false);
let stopSync: (() => void) | null = null;
let stopDayClock: (() => void) | null = null;
const quickAdd = ref<InstanceType<typeof QuickAdd> | null>(null);
const openTaskId = ref<string | null>(null);
// A tab left open across a deploy: asked on wake, answered once (lib/update.ts).
const newBuild = createUpdateCheck({
  running: boardUrlOf(document),
  served: servedBoardUrl,
  now: Date.now,
});

const TEXT_FIELD = "input, textarea, select, [contenteditable]";

function onKeydown(e: KeyboardEvent): void {
  if (e.key !== "n" || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.target instanceof Element && e.target.closest(TEXT_FIELD)) return;
  e.preventDefault();
  quickAdd.value?.focus();
}

// `visibilitychange` alone is not sent on every resume (some Linux desktops), so three events.
function onWake(): void {
  if (document.visibilityState !== "visible") return;
  store.onVisible();
  void newBuild().then((ready) => {
    if (ready) store.offerUpdate();
  });
}

function onChecked(e: Event): void {
  store.setHideDone((e.target as HTMLInputElement).checked);
}

onMounted(() => {
  if (start) {
    // The sync build initialises the store with the corrected clock, then starts sync.
    stopSync = start();
    syncReady.value = true;
  } else store.init();
  window.addEventListener("storage", store.onStorage);
  stopDayClock = store.startDayClock();
  document.addEventListener("visibilitychange", onWake);
  window.addEventListener("pageshow", onWake);
  window.addEventListener("focus", onWake);
  // A laptop wakes before its network does: the update check that failed then runs again.
  window.addEventListener("online", onWake);
  window.addEventListener("keydown", onKeydown);
});

onBeforeUnmount(() => {
  stopSync?.();
  stopDayClock?.();
  document.removeEventListener("visibilitychange", onWake);
  window.removeEventListener("pageshow", onWake);
  window.removeEventListener("focus", onWake);
  window.removeEventListener("online", onWake);
  window.removeEventListener("storage", store.onStorage);
  window.removeEventListener("keydown", onKeydown);
});
</script>

<template>
  <div class="board">
    <h1 class="sr-only">Board</h1>
    <!-- The page header is static HTML: the logo is there before this island is. -->
    <Teleport to="#header-tools">
      <ProjectPicker />
      <SyncButton v-if="syncReady" />
    </Teleport>
    <Banners />
    <DueNotice />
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
    <ConfirmDialog />
  </div>
</template>

<style scoped>
.board {
  display: flex;
  flex-direction: column;
  gap: 28px;
}

.toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.summary {
  /* A long project name wraps instead of pushing the page sideways. */
  min-width: 0;
  font-size: 14px;
  color: var(--color-text-muted);
  overflow-wrap: anywhere;
}

/* Always at the right edge, wrapped or not: the Data menu opens leftwards from there. */
.tools {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 12px;
  margin-left: auto;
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

/* A phone: the tools take their own row, "Hide done" at its left. */
@media (max-width: 599px) {
  .tools {
    flex: 1 1 100%;
  }

  .hide {
    margin-right: auto;
  }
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

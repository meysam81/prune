<script setup lang="ts">
import { computed, ref } from "vue";
import { confirm } from "../lib/confirm";
import { saveFile } from "../lib/download";
import { LIMITS } from "../lib/model";
import { MSG } from "../lib/messages";
import { useSyncStore } from "../../sync/stores/sync";
import { useBoardStore } from "../stores/board";
import ActionMenu, { type MenuItem } from "./ActionMenu.vue";

const store = useBoardStore();
const sync = __PRUNE_SYNC__ ? useSyncStore() : null;
const fileInput = ref<HTMLInputElement | null>(null);
const menu = ref<InstanceType<typeof ActionMenu> | null>(null);

function exportJson(): void {
  const { filename, json } = store.exportData();
  saveFile(filename, json, "application/json");
}

async function onPick(e: Event): Promise<void> {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  // Reset first: the same file can then be picked again.
  input.value = "";
  if (!file) return;
  if (file.size > LIMITS.importBytes) return store.notify(MSG.importTooBig);
  let text: string;
  try {
    text = await file.text();
  } catch {
    return store.notify(MSG.importInvalid);
  }
  const error = store.importData(text, file.size);
  // A failed save already showed its own toast.
  if (error && error !== MSG.saveFailed) store.notify(error);
}

async function purge(): Promise<void> {
  const { tasks, projects } = store.pendingPurge;
  const yes = await confirm(MSG.confirmPurge(tasks, projects, sync?.isOn ?? false));
  if (yes) store.purgeDeleted();
  // The item that asked is gone with the menu: focus goes back to the menu's button.
  menu.value?.focus();
}

/** `setDesktopReminder` is the first thing this runs: the permission prompt belongs to the click. */
async function toggleReminders(): Promise<void> {
  const result = await store.setDesktopReminder(!store.desktopOn);
  if (result === "blocked") store.notify(MSG.due.remindBlocked);
  else if (result === "unsupported") store.notify(MSG.due.remindUnsupported);
}

const items = computed<MenuItem[]>(() => {
  const { tasks, projects } = store.pendingPurge;
  return [
    { label: "Export", onSelect: exportJson },
    { label: "Import", onSelect: () => fileInput.value?.click(), disabled: !store.canEdit },
    {
      label: MSG.emptyTrash,
      onSelect: () => void purge(),
      disabled: !store.canEdit || (tasks === 0 && projects === 0),
    },
    ...(store.desktopSupported
      ? [
          {
            label: store.desktopOn ? MSG.due.stopRemind : MSG.due.remindMe,
            onSelect: () => void toggleReminders(),
          },
        ]
      : []),
  ];
});
</script>

<template>
  <div class="data">
    <p v-if="store.exportReminder" class="pill">{{ store.exportReminder }}</p>
    <ActionMenu ref="menu" label="Data" visible-label :items="items">
      <template #footer>
        <p class="help">{{ MSG.safariHelp }}</p>
      </template>
    </ActionMenu>
    <input
      ref="fileInput"
      type="file"
      accept=".json,application/json"
      hidden
      tabindex="-1"
      @change="onPick"
    />
  </div>
</template>

<style scoped>
.data {
  display: flex;
  align-items: center;
  gap: 8px;
}

.pill {
  padding: 6px 12px;
  border-radius: var(--radius-chip);
  background: var(--color-notice-bg);
  color: var(--color-notice-text);
  font-size: var(--text-13);
}

.help {
  max-width: 260px;
  margin: 0;
  padding: 8px 14px 10px;
  font-size: var(--text-13);
  line-height: 1.5;
  opacity: 0.75;
  white-space: normal;
}
</style>

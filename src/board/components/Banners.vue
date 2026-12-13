<script setup lang="ts">
import { computed } from "vue";
import { saveFile } from "../lib/download";
import { MSG } from "../lib/messages";
import { reloadPage } from "../lib/update";
import TermsNoticeImpl from "../../sync/components/TermsNotice.vue";
import { useSyncStore } from "../../sync/stores/sync";
import { useBoardStore } from "../stores/board";

defineOptions({ name: "BoardBanners" });

const store = useBoardStore();
// The sync build only: with `__PRUNE_SYNC__` false this is null and the bundler drops the import.
const TermsNotice = __PRUNE_SYNC__ ? TermsNoticeImpl : null;
const sync = __PRUNE_SYNC__ ? useSyncStore() : null;

interface Banner {
  key: string;
  text: string;
  damagedKey?: string;
  download?: boolean;
  /** A newer build wrote this board: loading it is the way out. */
  reload?: boolean;
}

const READONLY_TEXT = { blocked: MSG.blocked, newer: MSG.newer, "copy-failed": MSG.copyFailed };

const banners = computed<Banner[]>(() => {
  const list: Banner[] = [];
  if (store.storageFull) list.push({ key: "full", text: MSG.storageFull });
  for (const key of store.damaged) list.push({ key, text: MSG.damaged, damagedKey: key });
  if (store.readonly) {
    const download = store.readonlyDownload() !== null;
    const reload = store.readonly.reason === "newer";
    list.push({ key: "readonly", text: READONLY_TEXT[store.readonly.reason], download, reload });
  }
  return list;
});

function downloadDamaged(key: string): void {
  const file = store.downloadDamaged(key);
  if (file) saveFile(file.filename, file.text, "application/json");
}

function downloadReadonly(): void {
  const file = store.readonlyDownload();
  if (file) saveFile(file.filename, file.text, "application/json");
}
</script>

<template>
  <TermsNotice
    v-if="TermsNotice"
    :sync-on="sync?.isOn ?? false"
    :status="sync?.status.kind ?? ''"
  />
  <div v-if="banners.length" class="banners">
    <div v-for="b in banners" :key="b.key" class="banner" role="alert">
      <div class="row">
        <svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true" focusable="false">
          <circle cx="10" cy="10" r="8" fill="none" stroke="currentColor" stroke-width="1.8" />
          <path d="M10 5.8v5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />
          <circle cx="10" cy="14" r="1.1" fill="currentColor" />
        </svg>
        <p>{{ b.text }}</p>
      </div>
      <div v-if="b.damagedKey" class="actions">
        <button type="button" class="btn primary" @click="downloadDamaged(b.damagedKey)">
          Download damaged data
        </button>
        <button
          type="button"
          class="btn danger"
          :disabled="!store.downloadedDamaged.has(b.damagedKey)"
          @click="store.deleteDamaged(b.damagedKey)"
        >
          Delete damaged copy
        </button>
      </div>
      <div v-else-if="b.download || b.reload" class="actions">
        <button v-if="b.reload" type="button" class="btn primary" @click="reloadPage">
          {{ MSG.reload }}
        </button>
        <button v-if="b.download" type="button" class="btn primary" @click="downloadReadonly">
          Download your data
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.banners {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.banner {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px 18px;
  border-radius: var(--radius-group);
  background: var(--color-notice-bg);
  color: var(--color-notice-text);
  font-size: var(--text-15);
  line-height: 1.5;
}

.row {
  display: flex;
  align-items: flex-start;
  gap: 12px;
}

.row svg {
  flex: none;
  margin-top: 3px;
}

.row p {
  margin: 0;
}

.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  padding-left: 32px;
}

.btn {
  min-height: var(--touch);
  padding: 10px 18px;
  border: 0;
  border-radius: var(--radius-control);
  font-size: var(--text-15);
  font-weight: 600;
  cursor: pointer;
}

.primary {
  background: var(--button-primary-bg);
  color: var(--button-primary-text);
}

.primary:hover {
  background: var(--button-primary-bg-hover);
}

.danger {
  background: var(--button-on-card-bg);
  color: var(--button-danger-text);
}

.btn:disabled {
  opacity: var(--opacity-disabled);
  cursor: default;
}
</style>

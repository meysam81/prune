<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { SYNC_MSG } from "../messages";
import { useSyncStore } from "../stores/sync";
import { announcement, statusLabel } from "../ui-logic";
import SyncDialog from "./SyncDialog.vue";

const sync = useSyncStore();
const dialog = ref<InstanceType<typeof SyncDialog> | null>(null);
const opener = ref<HTMLButtonElement | null>(null);

const label = computed(() => statusLabel(sync.status));
/** Paused, stopped and offline get a stronger look; the words carry the meaning. */
const attention = computed(() => ["paused", "stopped", "offline"].includes(sync.status.kind));

// The visible pill is not a live region (it flips on every edit); this hidden one says only what
// a user needs to hear.
const said = ref("");
let recovering = false;
watch(
  () => sync.status,
  (status) => {
    const next = announcement(status, recovering);
    recovering = next.recovering;
    said.value = next.text;
  },
  { immediate: true },
);
</script>

<template>
  <div class="sync">
    <button ref="opener" type="button" class="open" @click="dialog?.open()">
      {{ SYNC_MSG.button }}
    </button>
    <p class="pill" :class="{ 'pill--attention': attention }" data-testid="sync-status">
      <template v-if="label"
        ><span class="sr-only">{{ SYNC_MSG.status.label }}: </span>{{ label }}</template
      >
    </p>
    <span class="sr-only" role="status" aria-live="polite" data-testid="sync-announce">{{
      said
    }}</span>
    <SyncDialog ref="dialog" @close="opener?.focus()" />
  </div>
</template>

<style scoped>
.sync {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.open {
  min-height: var(--touch);
  padding: 10px 18px;
  border: 0;
  border-radius: var(--radius-control);
  background: var(--button-secondary-bg);
  color: var(--color-text);
  font-size: var(--text-15);
  font-weight: 600;
  cursor: pointer;
}

.pill {
  margin: 0;
  padding: 6px 12px;
  border-radius: var(--radius-chip);
  background: var(--color-well);
  color: var(--color-text-muted);
  font-size: var(--text-13);
}

/* A dot before the words: the status reads as a state, not as a button. */
.pill::before {
  content: "";
  display: inline-block;
  width: 7px;
  height: 7px;
  margin-right: 7px;
  border-radius: var(--radius-chip);
  background: var(--color-secondary);
  vertical-align: 1px;
}

.pill:empty {
  display: none;
}

.pill--attention {
  background: var(--color-notice-bg);
  color: var(--color-notice-text);
}

.pill--attention::before {
  background: currentColor;
}
</style>

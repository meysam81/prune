<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { browserKV, KEYS } from "../../board/lib/kv";
import notices from "../../notices.json";
import { noticeDue } from "../notice";

// Loaded only by the sync build (`Banners.vue`): a device that never syncs is never told.
defineOptions({ name: "TermsNotice" });

const props = defineProps<{ syncOn: boolean; status: string }>();
const changedOn = notices.termsChangedOn;
const seen = ref<string | null>(null);

function readSeen(): void {
  try {
    seen.value = browserKV(window.localStorage).get(KEYS.noticeSeen);
  } catch {
    // storage blocked: the notice shows until the page is closed
  }
}
readSeen();
// Turning sync on or joining records today's date as it finishes, after sync is already on:
// read it again whenever the status moves, or this device would be told about a change it
// has just been shown.
watch(() => [props.syncOn, props.status], readSeen);

// Another tab of this device dismissed it (or recorded the date): follow without a reload.
function onStorage(e: StorageEvent): void {
  if (e.key === null || e.key === KEYS.noticeSeen) readSeen();
}
onMounted(() => window.addEventListener("storage", onStorage));
onBeforeUnmount(() => window.removeEventListener("storage", onStorage));

const due = computed(() => noticeDue({ changedOn, seen: seen.value, syncOn: props.syncOn }));

function dismiss(): void {
  seen.value = changedOn;
  try {
    browserKV(window.localStorage).set(KEYS.noticeSeen, changedOn);
  } catch {
    // best effort: it shows again on the next visit
  }
}
</script>

<template>
  <section v-if="due" class="notice" aria-label="Notice about the terms">
    <p>
      The <a href="/terms/">terms</a> or the <a href="/privacy/">privacy page</a> changed on
      {{ changedOn }}. Read what changed.
    </p>
    <button type="button" class="btn" @click="dismiss">Dismiss</button>
  </section>
</template>

<style scoped>
.notice {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 12px;
  padding: 16px 18px;
  border-radius: var(--radius-group);
  background: var(--color-notice-bg);
  color: var(--color-notice-text);
  font-size: var(--text-15);
  line-height: 1.5;
}

p {
  margin: 0;
}

a {
  color: inherit;
  text-decoration: underline;
}

.btn {
  min-height: var(--touch);
  padding: 10px 18px;
  border: 0;
  border-radius: var(--radius-control);
  background: var(--button-primary-bg);
  color: var(--button-primary-text);
  font-size: var(--text-15);
  font-weight: 600;
  cursor: pointer;
}

.btn:hover {
  background: var(--button-primary-bg-hover);
}
</style>

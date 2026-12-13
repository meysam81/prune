<script setup lang="ts">
import { nextTick, ref, watch } from "vue";
import { useBoardStore } from "../stores/board";

defineOptions({ name: "ToastRegion" });

/** A toast that held keyboard focus closed: the board decides where focus goes next. */
const emit = defineEmits<{ release: [] }>();

const store = useBoardStore();
const region = ref<HTMLElement | null>(null);

// A pre-flush watcher still sees the old toasts in the DOM, so it can tell whether one held focus.
// Only keyboard focus is handed on (:focus-visible): a mouse or touch user is left where they are.
watch(
  () => store.toasts.map((t) => t.id),
  async (_, before) => {
    const el = document.activeElement;
    const held = !!el && !!region.value?.contains(el) && el.matches(":focus-visible");
    await nextTick();
    const fresh = store.toasts.find((t) => t.focus && !before.includes(t.id));
    if (fresh) {
      region.value?.querySelector<HTMLElement>(`[data-toast-id="${fresh.id}"] .action`)?.focus();
    } else if (held && !region.value?.contains(document.activeElement)) {
      emit("release");
    }
  },
);
</script>

<template>
  <div ref="region" class="toasts" aria-live="polite">
    <div v-for="t in store.toasts" :key="t.id" class="toast" :data-toast-id="t.id">
      <span>{{ t.text }}</span>
      <button v-if="t.action" type="button" class="action" @click="t.action.run()">
        {{ t.action.label }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.toasts {
  position: fixed;
  inset: auto 16px 16px;
  z-index: 10;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  pointer-events: none;
}

.toast {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: var(--touch);
  max-width: 100%;
  padding: 6px 6px 6px 18px;
  border-radius: var(--radius-card);
  background: var(--toast-bg);
  color: var(--color-inverse-text);
  pointer-events: auto;
  animation: fade-in var(--motion) ease-out;
}

.action {
  min-height: var(--touch);
  padding: 10px 14px;
  border: 0;
  border-radius: 10px;
  background: transparent;
  font-weight: 700;
  text-decoration: underline;
  text-underline-offset: 3px;
  cursor: pointer;
}

.action:focus-visible {
  outline: 2px solid var(--focus-on-inverse);
  outline-offset: -4px;
}

@keyframes fade-in {
  from {
    opacity: 0;
  }
}
</style>

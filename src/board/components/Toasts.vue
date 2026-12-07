<script setup lang="ts">
import { useBoardStore } from "../stores/board";

defineOptions({ name: "ToastRegion" });

const store = useBoardStore();
</script>

<template>
  <div class="toasts" aria-live="polite">
    <div v-for="t in store.toasts" :key="t.id" class="toast">
      <span>{{ t.text }}</span>
      <button v-if="t.undo" type="button" class="undo" @click="t.undo()">Undo</button>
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

.undo {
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

.undo:focus-visible {
  outline: 2px solid var(--focus-on-inverse);
  outline-offset: -4px;
}

@keyframes fade-in {
  from {
    opacity: 0;
  }
}
</style>

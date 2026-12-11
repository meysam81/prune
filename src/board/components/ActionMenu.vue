<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, watch } from "vue";

export interface MenuItem {
  label: string;
  onSelect: () => void;
  disabled?: boolean;
  /** A short note at the item's right edge, for the eye only (a count). */
  hint?: string;
  /** A hairline before this item: the start of a new group. */
  divider?: boolean;
}

defineProps<{ label: string; items: MenuItem[]; visibleLabel?: boolean }>();

const root = ref<HTMLElement | null>(null);
const button = ref<HTMLButtonElement | null>(null);
const list = ref<HTMLElement | null>(null);
const open = ref(false);

/** Room kept between an open list and the window's edge. */
const EDGE = 8;

/**
 * Shifts the open list sideways by however much it overhangs the window. The CSS keeps a list
 * opened from the content's right edge inside; a card in a left-hand column with large text
 * can still reach past the left edge, and this covers every trigger wherever it sits.
 */
function keepInside(): void {
  const el = list.value;
  if (!el) return;
  const r = el.getBoundingClientRect();
  const width = document.documentElement.clientWidth;
  const dx = Math.max(EDGE - r.left, 0) || Math.min(width - EDGE - r.right, 0);
  el.style.translate = dx === 0 ? "" : `${dx}px 0`;
}

function close(refocus = false): void {
  open.value = false;
  if (refocus) button.value?.focus();
}

function toggle(): void {
  open.value = !open.value;
}

function select(item: MenuItem): void {
  close();
  item.onSelect();
}

function onFocusOut(e: FocusEvent): void {
  const next = e.relatedTarget;
  if (next instanceof Node && !root.value?.contains(next)) close();
}

function onPointerDown(e: PointerEvent): void {
  if (e.target instanceof Node && !root.value?.contains(e.target)) close();
}

watch(open, async (isOpen) => {
  if (isOpen) {
    document.addEventListener("pointerdown", onPointerDown);
    await nextTick();
    keepInside();
    root.value?.querySelector<HTMLButtonElement>("[data-menu-item]:not(:disabled)")?.focus();
  } else {
    document.removeEventListener("pointerdown", onPointerDown);
  }
});

onBeforeUnmount(() => document.removeEventListener("pointerdown", onPointerDown));

/** Focus on the trigger: for a caller whose item opened something that has since closed. */
defineExpose({ focus: (): void => button.value?.focus() });
</script>

<template>
  <div ref="root" class="menu" @focusout="onFocusOut" @keydown.esc.stop="close(true)">
    <button
      ref="button"
      type="button"
      :class="['trigger', { 'trigger--text': visibleLabel }]"
      aria-haspopup="true"
      :aria-expanded="open"
      :aria-label="visibleLabel ? undefined : label"
      @click="toggle"
    >
      <template v-if="visibleLabel">{{ label }}</template>
      <svg v-else viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
        <circle cx="3" cy="8" r="1.5" fill="currentColor" />
        <circle cx="8" cy="8" r="1.5" fill="currentColor" />
        <circle cx="13" cy="8" r="1.5" fill="currentColor" />
      </svg>
    </button>
    <div v-if="open" ref="list" class="list">
      <template v-for="item in items" :key="item.label">
        <hr v-if="item.divider" class="rule" />
        <button
          type="button"
          class="item"
          data-menu-item
          :disabled="item.disabled"
          @click="select(item)"
        >
          {{ item.label }}
          <span v-if="item.hint" class="hint" aria-hidden="true">{{ item.hint }}</span>
        </button>
      </template>
    </div>
  </div>
</template>

<style scoped>
.menu {
  position: relative;
}

.trigger {
  display: flex;
  align-items: center;
  justify-content: center;
  width: var(--touch);
  height: var(--touch);
  border: 0;
  border-radius: var(--radius-chip);
  background: transparent;
  color: var(--color-text-muted);
  cursor: pointer;
}

.trigger--text {
  width: auto;
  padding: 10px 18px;
  border-radius: var(--radius-control);
  background: var(--button-secondary-bg);
  color: var(--color-text);
  font-size: var(--text-15);
  font-weight: 600;
}

.trigger:hover,
.trigger[aria-expanded="true"] {
  color: var(--color-text);
}

.list {
  position: absolute;
  top: 100%;
  right: 0;
  z-index: 5;
  display: flex;
  flex-direction: column;
  /*
   * As wide as its longest label, never wider than the page's content. A trigger at the
   * content's right edge (Data, a card's menu) therefore keeps its list inside the window
   * whatever the label length or text size.
   */
  width: max-content;
  min-width: 180px;
  max-width: calc(100vw - 2 * var(--space-5));
  padding: 6px;
  border-radius: var(--radius-card);
  background: var(--menu-bg);
  color: var(--menu-text);
  animation: fade-in var(--motion) ease-out;
}

.item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-5);
  min-height: var(--touch);
  padding: 10px 14px;
  border: 0;
  border-radius: 10px;
  background: transparent;
  color: inherit;
  font-size: var(--text-15);
  text-align: left;
  cursor: pointer;
}

.hint {
  font-family: var(--font-mono);
  font-size: var(--text-13);
  opacity: 0.75;
}

.rule {
  height: 1px;
  margin: 4px 10px;
  border: 0;
  background: currentColor;
  opacity: 0.16;
}

.item:hover:not(:disabled) {
  text-decoration: underline;
  text-underline-offset: 3px;
}

.item:disabled {
  opacity: 0.5;
  cursor: default;
}

.item:focus-visible {
  outline: 2px solid var(--focus-on-inverse);
  outline-offset: -4px;
}

@keyframes fade-in {
  from {
    opacity: 0;
  }
}

@media (prefers-reduced-motion: reduce) {
  .list {
    animation: none;
  }
}
</style>

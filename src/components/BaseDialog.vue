<script setup lang="ts">
import { onMounted, ref } from "vue";

/**
 * The one dialog shell: the modal `<dialog>`, its title and close button, the dimmed backdrop,
 * the fade, the phone full-screen layout, and the click-outside rule. It never closes itself:
 * the close button and a click outside emit `requestClose`, and the parent's own close path
 * runs (the task panel saves what was typed there). `class`, `role`, and the native `close`
 * and `keydown` listeners a parent sets fall through to the `<dialog>`.
 */
const props = withDefaults(
  defineProps<{
    title: string;
    headingId: string;
    /** `center` 480px, `wide` 520px, `side` the right-hand sheet, `confirm` a small card. */
    size: "center" | "wide" | "side" | "confirm";
    /** A click on the dimmed area asks to close. Off while losing the dialog loses work. */
    lightDismiss?: boolean;
    closeLabel?: string;
    closeButton?: boolean;
  }>(),
  { lightDismiss: true, closeLabel: "Close", closeButton: true },
);

const emit = defineEmits<{ requestClose: [] }>();

const el = ref<HTMLDialogElement | null>(null);

/**
 * A press and its click must both land on the dialog element itself and outside its box:
 * that is the dimmed area. A click on the dialog's own padding is inside the box; a text
 * selection dragged out of the dialog started inside it.
 */
let downOutside = false;

/**
 * The gesture that opened the dialog must not act on it. Its tail is the second click of a
 * double click, or a second tap that began as the dialog appeared: either would otherwise
 * land on a button nobody has read yet, or on the dimmed area and close what was just opened.
 */
const SETTLE_MS = 500;
let openedAt = Number.NEGATIVE_INFINITY;
let tailTap = false;
let swallowed = false;

const settling = (): boolean => performance.now() - openedAt < SETTLE_MS;

function outside(e: MouseEvent): boolean {
  const d = el.value;
  if (!d || e.target !== d) return false;
  const r = d.getBoundingClientRect();
  return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
}

function onPointerDown(e: PointerEvent): void {
  downOutside = outside(e);
  tailTap = e.pointerType === "touch" && settling();
}

/** Runs before any button inside, and before the click-outside rule: swallows the tail. */
function onClickCapture(e: MouseEvent): void {
  swallowed = tailTap || (e.detail > 1 && settling());
  tailTap = false;
  if (!swallowed) return;
  e.stopPropagation();
  e.preventDefault();
}

// A native listener, not `@click.capture`: Vue stamps an event in the first of its handlers to
// see it and skips any handler attached at or after that stamp, so a Vue handler here would,
// whenever the clock stands still (the tests hold it), silence every button in the dialog.
onMounted(() => el.value?.addEventListener("click", onClickCapture, { capture: true }));

function onClick(e: MouseEvent): void {
  if (!swallowed && props.lightDismiss && downOutside && outside(e)) emit("requestClose");
  downOutside = false;
}

defineExpose({
  showModal: (): void => {
    if (!el.value || el.value.open) return;
    openedAt = performance.now();
    el.value.showModal();
  },
  close: (): void => el.value?.close(),
  isOpen: (): boolean => el.value?.open ?? false,
});
</script>

<template>
  <dialog
    ref="el"
    :class="['dlg', `dlg--${size}`]"
    :aria-labelledby="headingId"
    @pointerdown="onPointerDown"
    @click="onClick"
  >
    <div class="head">
      <h2 :id="headingId">{{ title }}</h2>
      <button
        v-if="closeButton"
        type="button"
        class="close"
        :aria-label="closeLabel"
        @click="emit('requestClose')"
      >
        <svg viewBox="0 0 18 18" width="18" height="18" aria-hidden="true" focusable="false">
          <path
            d="M4.5 4.5l9 9M13.5 4.5l-9 9"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linecap="round"
          />
        </svg>
      </button>
    </div>
    <slot />
  </dialog>
</template>

<style scoped>
.dlg {
  position: fixed;
  inset: 0;
  width: 100%;
  height: 100%;
  /* Resets the UA's modal caps, so the dialog can fill a phone screen. */
  max-width: none;
  max-height: none;
  margin: 0;
  padding: 16px 20px 20px;
  border: 0;
  background: var(--card-bg);
  color: var(--color-text);
  overflow-y: auto;
}

.dlg[open] {
  display: flex;
  flex-direction: column;
  gap: 14px;
  animation: fade-in var(--motion) ease-out;
}

.dlg::backdrop {
  background: var(--color-scrim);
  animation: fade-in var(--motion) ease-out;
}

/* A question, not a screen: a card at every width. */
.dlg--confirm {
  width: min(400px, calc(100vw - 32px));
  height: fit-content;
  max-height: 85vh;
  margin: auto;
  padding: 20px;
  border-radius: var(--radius-well);
}

@media (min-width: 768px) {
  .dlg--center,
  .dlg--wide {
    height: fit-content;
    margin: auto;
    border-radius: var(--radius-well);
  }

  .dlg--center {
    width: 480px;
    max-height: 80vh;
  }

  .dlg--wide {
    width: 520px;
    max-height: 85vh;
  }

  .dlg--side {
    inset: 0 0 0 auto;
    width: 420px;
    border-radius: var(--radius-well) 0 0 var(--radius-well);
  }
}

.head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

h2 {
  /* A long unbroken name (a project's, in the confirmation) wraps inside the dialog. */
  min-width: 0;
  font-size: var(--text-19);
  font-weight: 700;
  overflow-wrap: anywhere;
}

.close {
  display: grid;
  place-items: center;
  flex: none;
  width: var(--touch);
  height: var(--touch);
  margin-right: -10px;
  border: 0;
  border-radius: var(--radius-control);
  background: transparent;
  color: var(--color-text-muted);
  cursor: pointer;
}

.close:hover {
  color: var(--color-text);
}

@keyframes fade-in {
  from {
    opacity: 0;
  }
}
</style>

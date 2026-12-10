<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { newKitSecret, formatKit } from "../crypto/kit";
import type { AltchaJob } from "../altcha/client";
import type { Bytes } from "../crypto/bytes";
import { SYNC_MSG as M } from "../messages";
import { useSyncStore, type Outcome } from "../stores/sync";
import {
  isSafariBrowser,
  statusLabel,
  pauseText,
  viewForStatus,
  type DialogView,
} from "../ui-logic";
import KitPanel from "./KitPanel.vue";

const emit = defineEmits<{ close: [] }>();

const sync = useSyncStore();
const dialog = ref<HTMLDialogElement | null>(null);
const heading = ref<HTMLElement | null>(null);
const goneFirst = ref<HTMLElement | null>(null);
const kitPanel = ref<InstanceType<typeof KitPanel> | null>(null);

const view = ref<DialogView>("intro");
const message = ref<{ text: string; ok: boolean } | null>(null);
const retryable = ref(false);

// Kit state: the secret stays here, the code is what the user sees.
let secret: Bytes | null = null;
let job: AltchaJob | null = null;
/** The job was handed to a flow; another attempt needs a new one (the kit stays). */
let spent = false;
const code = ref("");

const joinText = ref("");
const deleteText = ref("");
let switchAnswer: ((yes: boolean) => void) | null = null;

const safari = computed(
  () =>
    typeof navigator !== "undefined" &&
    isSafariBrowser(
      navigator.userAgent,
      (navigator as Navigator & { standalone?: boolean }).standalone === true,
    ),
);
const blocked = computed(() => sync.supported === false);
const status = computed(() => sync.status);
const pausedReason = computed(() => (status.value.kind === "paused" ? status.value.reason : null));

/** Views that only show state: they follow the status. Kit, join and switch are mid-flow. */
const FOLLOWS_STATUS: readonly DialogView[] = ["intro", "manage", "gone"];

// Another tab, a poll or "Sync now" can change the status under an open dialog.
watch(
  () => [sync.status, sync.marker] as const,
  () => {
    if (!dialog.value?.open || !FOLLOWS_STATUS.includes(view.value)) return;
    const next = viewForStatus(sync.status);
    if (next !== view.value) setView(next);
  },
);

const KIT_WATCH_MS = 1_000;
let kitWatch: ReturnType<typeof setInterval> | null = null;

/**
 * Another tab's turn-on is done: this tab's kit either opened that board (the tab resumed our
 * create) or can never work. Say which, and show the board.
 */
async function leaveKitIfTurnedOnElsewhere(): Promise<void> {
  if (view.value !== "kit") return;
  const out = await sync.turnedOnElsewhere(secret);
  if (out === null || view.value !== "kit") return;
  dropKit();
  show(out);
  setView("manage");
}

function stopKitWatch(): void {
  if (kitWatch !== null) clearInterval(kitWatch);
  kitWatch = null;
}

// A turn-on kit on screen while a marker exists means another tab is turning sync on. Its
// create ends without a storage event, so look again every second until it ends or fails
// (a failure clears the marker and the kit stays). A replace-kit view is not part of this.
watch(
  () => view.value === "kit" && sync.marker !== null,
  (watching) => {
    stopKitWatch();
    if (!watching) return;
    kitWatch = setInterval(() => void leaveKitIfTurnedOnElsewhere(), KIT_WATCH_MS);
    void leaveKitIfTurnedOnElsewhere();
  },
);
onBeforeUnmount(stopKitWatch);

// A view opens with focus on its heading; the gone view opens on its first action, the safe one.
function focusView(): void {
  const target = view.value === "gone" ? goneFirst.value : null;
  target?.focus();
  if (document.activeElement !== target) heading.value?.focus();
}

function setView(next: DialogView): void {
  view.value = next;
  void nextTick(focusView);
}

function show(out: Outcome): void {
  message.value = out.text === "" ? null : { text: out.text, ok: out.ok };
  retryable.value = out.retry === true;
}

function dropKit(): void {
  job?.cancel();
  job = null;
  spent = false;
  secret = null;
  code.value = "";
}

async function freshKit(): Promise<void> {
  job?.cancel();
  secret = await newKitSecret();
  code.value = await formatKit(secret);
  job = sync.newJob();
  spent = false;
}

async function toKit(next: "kit" | "rotation-kit"): Promise<void> {
  message.value = null;
  retryable.value = false;
  void sync.probe(); // a probe that stalled at open is tried again
  await freshKit();
  setView(next);
}

function reset(): void {
  dropKit();
  message.value = null;
  retryable.value = false;
  joinText.value = "";
  deleteText.value = "";
  switchAnswer?.(false);
  switchAnswer = null;
}

function open(): void {
  const el = dialog.value;
  if (!el || el.open) return;
  reset();
  view.value = viewForStatus(sync.status);
  el.showModal();
  void sync.probe();
  void nextTick(focusView);
}

function requestClose(): void {
  dialog.value?.close();
}

/** Every close ends here, Esc included. */
function onClose(): void {
  reset();
  // Nothing of a kit stays in the page after Esc: the next open starts from the status.
  view.value = viewForStatus(sync.status);
  emit("close");
}

/** The status changed under the dialog (another tab acted): show the view for it. */
function refreshView(): void {
  dropKit();
  setView(viewForStatus(sync.status));
}

function after(out: Outcome, onOk: () => void): void {
  show(out);
  if (out.ok) onOk();
  else if (out.refresh) refreshView();
}

async function submitKit(): Promise<void> {
  if (!secret) return;
  if (spent || !job) {
    job?.cancel();
    job = sync.newJob();
  }
  spent = true;
  const replacing = view.value === "rotation-kit";
  const out = replacing ? await sync.replaceKit(secret, job) : await sync.turnOn(secret, job);
  if (out.freshKit) {
    show(out);
    await freshKit();
    return;
  }
  if (!out.ok && !out.refresh) void nextTick(() => kitPanel.value?.focusInput());
  after(out, () => {
    dropKit();
    setView("manage");
  });
}

async function tryAgain(): Promise<void> {
  retryable.value = false;
  message.value = null;
  await submitKit();
}

async function submitJoin(): Promise<void> {
  const ask = () =>
    new Promise<boolean>((resolve) => {
      switchAnswer = resolve;
      setView("switch");
    });
  const out = await sync.join(joinText.value, ask);
  switchAnswer = null;
  if (view.value === "switch") setView("join");
  after(out, () => {
    joinText.value = "";
    setView("manage");
  });
}

function answerSwitch(yes: boolean): void {
  switchAnswer?.(yes);
  switchAnswer = null;
}

async function reupload(): Promise<void> {
  const j = sync.newJob();
  const out = await sync.reupload(j);
  if (!out.ok) j.cancel();
  after(out, () => setView("manage"));
}

async function turnOff(): Promise<void> {
  const out = await sync.turnOff();
  after(out, () => setView("intro"));
}

async function deleteBoard(): Promise<void> {
  const out = await sync.deleteBoard();
  deleteText.value = "";
  after(out, () => setView("intro"));
}

function toJoin(): void {
  message.value = null;
  void sync.probe();
  setView("join");
}

defineExpose({ open });
</script>

<template>
  <dialog ref="dialog" class="dlg" aria-labelledby="sync-heading" @close="onClose">
    <div class="head">
      <h2 id="sync-heading">{{ M.title }}</h2>
      <button type="button" class="close" :aria-label="M.close" @click="requestClose">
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

    <p v-if="blocked" class="notice" role="alert">{{ M.unsupported }}</p>

    <!-- intro -->
    <section v-if="view === 'intro'" class="view" aria-labelledby="sync-view-title">
      <h3 id="sync-view-title" ref="heading" tabindex="-1">{{ M.buttons.turnOn }}</h3>
      <p>{{ M.intro }}</p>
      <p>
        {{ M.privacy.before
        }}<a href="/privacy/" target="_blank" rel="noopener"
          >{{ M.privacy.link }}<span class="sr-only">{{ M.privacy.opensNew }}</span></a
        >{{ M.privacy.after }}
      </p>
      <p v-if="safari" class="notice">{{ M.safari }}</p>
      <div class="actions">
        <button
          type="button"
          class="action action--primary"
          :disabled="blocked || sync.busy"
          @click="toKit('kit')"
        >
          {{ M.buttons.turnOn }}
        </button>
        <button type="button" class="action" :disabled="blocked || sync.busy" @click="toJoin">
          {{ M.join.heading }}
        </button>
      </div>
    </section>

    <!-- kit (turn on) and rotation-kit (replace) -->
    <section
      v-else-if="view === 'kit' || view === 'rotation-kit'"
      class="view"
      aria-labelledby="sync-view-title"
    >
      <h3 id="sync-view-title" ref="heading" tabindex="-1">{{ M.kit.title }}</h3>
      <p v-if="view === 'rotation-kit'">{{ M.out.replaceIntro }}</p>
      <p v-if="safari" class="notice">{{ M.safari }}</p>
      <KitPanel :key="code" ref="kitPanel" :code="code" :busy="sync.busy" @continue="submitKit" />
      <div v-if="retryable" class="actions">
        <button type="button" class="action" :disabled="sync.busy" @click="tryAgain">
          {{ M.buttons.tryAgain }}
        </button>
      </div>
      <div class="actions">
        <button type="button" class="action" @click="setView(view === 'kit' ? 'intro' : 'manage')">
          {{ M.back }}
        </button>
      </div>
    </section>

    <!-- join -->
    <section v-else-if="view === 'join'" class="view" aria-labelledby="sync-view-title">
      <h3 id="sync-view-title" ref="heading" tabindex="-1">{{ M.join.heading }}</h3>
      <p v-if="status.kind === 'stopped'" class="notice">{{ M.status.stopped }}</p>
      <p v-else-if="pausedReason === 'replaced'" class="notice">{{ pauseText("replaced") }}</p>
      <form class="field" @submit.prevent="submitJoin">
        <label for="sync-join">{{ M.join.field }}</label>
        <div class="row">
          <input
            id="sync-join"
            v-model="joinText"
            type="text"
            autocomplete="off"
            autocapitalize="characters"
            spellcheck="false"
            :disabled="blocked"
          />
          <button
            type="submit"
            class="action action--primary"
            :disabled="blocked || sync.busy || joinText.trim() === ''"
          >
            {{ M.join.button }}
          </button>
        </div>
      </form>
      <div v-if="status.kind === 'off'" class="actions">
        <button type="button" class="action" @click="setView('intro')">{{ M.back }}</button>
      </div>
    </section>

    <!-- switch -->
    <section v-else-if="view === 'switch'" class="view" aria-labelledby="sync-view-title">
      <h3 id="sync-view-title" ref="heading" tabindex="-1">{{ M.switch.question }}</h3>
      <div class="actions">
        <button type="button" class="action action--primary" @click="answerSwitch(true)">
          {{ M.switch.confirm }}
        </button>
        <button type="button" class="action" @click="answerSwitch(false)">
          {{ M.switch.cancel }}
        </button>
      </div>
    </section>

    <!-- gone -->
    <section v-else-if="view === 'gone'" class="view" aria-labelledby="sync-view-title">
      <h3 id="sync-view-title" ref="heading" tabindex="-1">{{ pauseText("gone") }}</h3>
      <div class="actions">
        <button
          ref="goneFirst"
          type="button"
          class="action action--primary"
          :disabled="blocked || sync.busy"
          @click="toJoin"
        >
          {{ M.buttons.enterNewKit }}
        </button>
        <button type="button" class="action" :disabled="sync.busy" @click="turnOff">
          {{ M.buttons.turnOffHere }}
        </button>
      </div>
      <p>{{ M.gone.question }}</p>
      <div class="actions">
        <button type="button" class="action" :disabled="blocked || sync.busy" @click="reupload">
          {{ M.buttons.reupload }}
        </button>
      </div>
    </section>

    <!-- manage -->
    <section v-else class="view" aria-labelledby="sync-view-title">
      <h3 id="sync-view-title" ref="heading" tabindex="-1">{{ statusLabel(status) || M.title }}</h3>
      <div class="actions">
        <button type="button" class="action" :disabled="sync.busy" @click="sync.syncNow()">
          {{ M.buttons.syncNow }}
        </button>
        <button
          type="button"
          class="action"
          :disabled="blocked || sync.busy || status.kind === 'stopped'"
          @click="toKit('rotation-kit')"
        >
          {{ M.buttons.replaceKit }}
        </button>
        <button type="button" class="action" :disabled="sync.busy" @click="turnOff">
          {{ M.buttons.turnOff }}
        </button>
      </div>
      <form class="field delete" @submit.prevent="deleteBoard">
        <label for="sync-delete">{{ M.out.delete }}</label>
        <div class="row">
          <input
            id="sync-delete"
            v-model="deleteText"
            type="text"
            autocomplete="off"
            spellcheck="false"
            :aria-label="M.out.deleteField"
          />
          <button
            type="submit"
            class="action action--danger"
            :disabled="sync.busy || deleteText.trim().toLowerCase() !== 'delete'"
          >
            {{ M.buttons.deleteBoard }}
          </button>
        </div>
      </form>
    </section>

    <div class="live" aria-live="polite" aria-atomic="true">
      <p
        v-if="message"
        :class="['message', { 'message--error': !message.ok }]"
        data-testid="sync-message"
      >
        {{ message.text }}
      </p>
    </div>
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

@media (min-width: 768px) {
  .dlg {
    inset: 0;
    width: 520px;
    height: fit-content;
    max-height: 85vh;
    margin: auto;
    border-radius: var(--radius-well);
  }
}

.head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

h2 {
  font-size: var(--text-19);
  font-weight: 700;
}

h3 {
  font-size: var(--text-17);
  font-weight: 700;
}

h3:focus {
  outline: none;
}

.view {
  display: flex;
  flex-direction: column;
  gap: 12px;
  line-height: 1.5;
}

a {
  color: inherit;
  text-decoration: underline;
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

.notice {
  padding: 8px 12px;
  border-radius: var(--radius-control);
  background: var(--color-notice-bg);
  color: var(--color-notice-text);
  line-height: 1.5;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.row,
.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

label {
  font-size: var(--text-13);
  font-weight: 500;
  color: var(--color-text-muted);
}

input {
  flex: 1 1 160px;
  min-width: 0;
  min-height: var(--touch);
  padding: 10px 12px;
  border: 0;
  border-radius: var(--radius-control);
  background: var(--color-field);
  font-size: var(--text-15);
}

.action {
  min-height: var(--touch);
  padding: 10px 18px;
  border: 0;
  border-radius: var(--radius-control);
  background: var(--button-on-card-bg);
  color: var(--color-text);
  font-size: var(--text-15);
  font-weight: 600;
  cursor: pointer;
}

.action--primary {
  background: var(--button-primary-bg);
  color: var(--button-primary-text);
}

.action--danger {
  color: var(--button-danger-text);
}

.action:disabled,
input:disabled {
  opacity: var(--opacity-disabled);
  cursor: not-allowed;
}

.delete {
  margin-top: 8px;
}

.message {
  padding: 8px 12px;
  border-radius: var(--radius-control);
  background: var(--color-well);
  line-height: 1.5;
}

.message--error {
  border-left: 4px solid currentcolor;
  background: var(--color-notice-bg);
  color: var(--color-notice-text);
}

@keyframes fade-in {
  from {
    opacity: 0;
  }
}

@media (prefers-reduced-motion: reduce) {
  .dlg[open],
  .dlg::backdrop {
    animation: none;
  }
}
</style>

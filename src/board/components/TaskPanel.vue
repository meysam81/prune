<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { MSG } from "../lib/messages";
import { readDueInput } from "../lib/due";
import { INBOX_ID, LIMITS, type Priority, type Status, type Task } from "../lib/model";
import { titleValid } from "../lib/quickadd";
import { effectiveProjectId } from "../lib/view";
import { useBoardStore } from "../stores/board";

type TextField = "title" | "body";

const props = defineProps<{ taskId: string | null }>();
const emit = defineEmits<{ close: [] }>();

const store = useBoardStore();
const DEBOUNCE_MS = 300;
// A date field emits a complete date per keystroke while a year is typed (0002, 0020, 0202, 2027).
const DUE_DEBOUNCE_MS = 800;

const dialog = ref<HTMLDialogElement | null>(null);
const titleInput = ref<HTMLInputElement | null>(null);
const dueInput = ref<HTMLInputElement | null>(null);

/**
 * A complete, valid date typed and not saved yet. Its own state with its own commit: it never
 * goes through the title/notes path, and an empty or half-typed field never becomes a draft.
 */
const dueDraft = ref<{ value: string } | null>(null);
let dueTimer: ReturnType<typeof setTimeout> | undefined;

/** Typed text the field shows instead of the store's value. Local state, never a store record. */
const drafts = reactive(new Map<TextField, string>());
/** Drafts not saved yet: the debounce, the close or the next keystroke commits them. */
const pending = reactive(new Set<TextField>());
/** The task the drafts belong to; a draft whose save failed waits here for the panel to reopen. */
let draftsFor: string | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;

const task = computed<Task | undefined>(() =>
  props.taskId === null ? undefined : store.board.tasks.get(props.taskId),
);
const gone = computed(() => props.taskId !== null && task.value?.deletedAt !== null);
const locked = computed(() => gone.value || !store.canEdit);

const titleError = computed(() => {
  const d = drafts.get("title");
  return d !== undefined && !titleValid(d);
});

function shown(f: TextField): string {
  return drafts.get(f) ?? task.value?.[f] ?? "";
}

const DAY = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" });
const DAY_YEAR = new Intl.DateTimeFormat(undefined, {
  day: "numeric",
  month: "short",
  year: "numeric",
});

/** "4 Dec" in the board's locale; the year only when it isn't this year. */
function day(at: string | null): string {
  if (at === null) return "—";
  const d = new Date(at);
  return (d.getFullYear() === new Date().getFullYear() ? DAY : DAY_YEAR).format(d);
}

const dates = computed(() => {
  const t = task.value;
  if (!t) return "";
  return `Added ${day(t.createdAt)} · Started ${day(t.startedAt)} · Done ${day(t.completedAt)}`;
});

function live(id: string): Task | undefined {
  const t = store.board.tasks.get(id);
  return t && t.deletedAt === null ? t : undefined;
}

/** One field per patch, so an invalid title never holds back the notes. */
function commitPending(id: string): void {
  clearTimeout(timer);
  if (!live(id) || !store.canEdit) return;
  for (const f of pending) {
    const text = drafts.get(f) ?? "";
    if (f === "title" && !titleValid(text)) continue;
    const want = f === "title" ? text.trim() : text;
    if (live(id)?.[f] !== want)
      store.editTask(id, f === "title" ? { title: text } : { body: text });
    // The store is the proof: a save that failed (storage full) keeps the draft in the field.
    if (live(id)?.[f] !== want) continue;
    pending.delete(f);
    // The store trims titles: a draft ending in a space stays, so the next keystroke follows it.
    if (want === text) drafts.delete(f);
  }
}

/** Saves the date draft; no edit when the task already holds it (a no-op would move updatedAt). */
function commitDue(id: string): void {
  clearTimeout(dueTimer);
  const draft = dueDraft.value;
  if (draft === null || !live(id) || !store.canEdit) return;
  if (live(id)?.due !== draft.value) store.editTask(id, { due: draft.value });
  // The store is the proof: a save that failed keeps the draft in the field.
  if (live(id)?.due === draft.value) dueDraft.value = null;
}

function onDueInput(e: Event): void {
  const id = draftsFor;
  if (id === null) return;
  const read = readDueInput((e.target as HTMLInputElement).value);
  if (read.kind === "ignore") return;
  dueDraft.value = { value: read.due };
  clearTimeout(dueTimer);
  dueTimer = setTimeout(() => commitDue(id), DUE_DEBOUNCE_MS);
}

/** Leaving the field shows the saved date again: a half-typed value never stays on screen. */
function onDueBlur(e: Event): void {
  if (dueDraft.value === null) (e.target as HTMLInputElement).value = task.value?.due ?? "";
}

/** The only way to remove a date. */
function clearDue(): void {
  const id = draftsFor;
  if (id === null) return;
  clearTimeout(dueTimer);
  dueDraft.value = null;
  if (live(id)?.due != null) store.editTask(id, { due: null });
  // The button disables itself once the date is gone; focus would fall to the dialog.
  dueInput.value?.focus();
}

const dueValue = computed(() => dueDraft.value?.value ?? task.value?.due ?? "");
const canClear = computed(
  () => !locked.value && (task.value?.due != null || dueDraft.value !== null),
);

function onInput(f: TextField, e: Event): void {
  const id = draftsFor;
  if (id === null) return;
  drafts.set(f, (e.target as HTMLInputElement | HTMLTextAreaElement).value);
  pending.add(f);
  clearTimeout(timer);
  timer = setTimeout(() => commitPending(id), DEBOUNCE_MS);
}

// A saved draft kept only for its trailing space gives way when another tab changes the field.
watch(task, (t) => {
  for (const [f, text] of drafts) if (!pending.has(f) && t?.[f] !== text.trim()) drafts.delete(f);
});

watch(
  () => props.taskId,
  async (id) => {
    const el = dialog.value;
    if (!el) return;
    if (id === null) {
      if (el.open) el.close();
      return;
    }
    if (id !== draftsFor) {
      // One more try for a draft whose save failed, before another task's drafts take over.
      if (draftsFor !== null) {
        commitPending(draftsFor);
        commitDue(draftsFor);
      }
      drafts.clear();
      pending.clear();
      dueDraft.value = null;
      draftsFor = id;
    }
    if (!el.open) el.showModal();
    await nextTick();
    titleInput.value?.focus();
  },
);

/** Saves what can be saved now; an invalid title is skipped, as on close. */
function flush(): void {
  if (draftsFor === null) return;
  commitPending(draftsFor);
  commitDue(draftsFor);
}

/** Saves as the close is asked for: the dialog's `close` event comes a frame later. */
function requestClose(): void {
  flush();
  dialog.value?.close();
}

function onEscape(e: KeyboardEvent): void {
  if (!e.isComposing) flush();
}

// A reload, a closed tab or a phone switching apps can land inside the 300 ms debounce.
function onVisibility(): void {
  if (document.visibilityState === "hidden") flush();
}

onMounted(() => {
  window.addEventListener("pagehide", flush);
  document.addEventListener("visibilitychange", onVisibility);
});

onBeforeUnmount(() => {
  window.removeEventListener("pagehide", flush);
  document.removeEventListener("visibilitychange", onVisibility);
});

/** Every close ends here, a back gesture included; Esc, Close and Delete have saved already. */
function onClose(): void {
  const id = draftsFor;
  if (id === null) return;
  if (titleError.value) {
    drafts.delete("title");
    pending.delete("title");
  }
  commitPending(id);
  commitDue(id);
  for (const f of drafts.keys()) if (!pending.has(f)) drafts.delete(f);
  emit("close");
  // The menu's Open item is gone by now, so focus returns to the card itself.
  void nextTick(() =>
    document.querySelector<HTMLElement>(`[data-task-id="${CSS.escape(id)}"] button`)?.focus(),
  );
}

function remove(): void {
  const id = draftsFor;
  if (id === null) return;
  // Saved first, so Undo brings the task back with what was typed.
  commitPending(id);
  commitDue(id);
  store.deleteTask(id);
  if (!live(id)) dialog.value?.close();
}

/** After a change that wasn't saved, the select shows the saved value again. */
function settle(el: HTMLSelectElement, saved: string): void {
  el.value = saved;
}

const priorityValue = computed(() => String(task.value?.priority ?? ""));
const statusValue = computed(() => task.value?.status ?? "todo");
const projectValue = computed(() =>
  task.value ? effectiveProjectId(store.board, task.value) : INBOX_ID,
);

function onPriority(e: Event): void {
  const el = e.target as HTMLSelectElement;
  if (draftsFor === null) return;
  const priority = el.value === "" ? null : (Number(el.value) as Priority);
  store.editTask(draftsFor, { priority });
  settle(el, priorityValue.value);
}

function onStatus(e: Event): void {
  const el = e.target as HTMLSelectElement;
  if (draftsFor === null) return;
  store.moveTask(draftsFor, el.value as Status);
  settle(el, statusValue.value);
}

function onProject(e: Event): void {
  const el = e.target as HTMLSelectElement;
  if (draftsFor === null) return;
  store.editTask(draftsFor, { projectId: el.value });
  settle(el, projectValue.value);
}
</script>

<template>
  <dialog
    ref="dialog"
    class="panel"
    aria-labelledby="panel-heading"
    @keydown.esc="onEscape"
    @close="onClose"
  >
    <template v-if="taskId !== null">
      <div class="head">
        <h2 id="panel-heading">Task</h2>
        <button type="button" class="close" aria-label="Close" @click="requestClose">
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
      <p v-if="store.storageFull" class="notice" role="alert">{{ MSG.storageFull }}</p>
      <p v-if="gone" class="notice" role="alert">{{ MSG.deletedElsewhere }}</p>
      <div class="field">
        <label for="panel-title">Title</label>
        <input
          id="panel-title"
          ref="titleInput"
          type="text"
          autocomplete="off"
          :value="shown('title')"
          :disabled="locked"
          :aria-invalid="titleError || undefined"
          :aria-describedby="titleError ? 'panel-title-error' : undefined"
          @input="onInput('title', $event)"
        />
        <p v-if="titleError" id="panel-title-error" class="error">{{ MSG.titleInvalid }}</p>
      </div>
      <div class="pair">
        <div class="field">
          <label for="panel-priority">Priority</label>
          <select
            id="panel-priority"
            :value="priorityValue"
            :disabled="locked"
            @change="onPriority"
          >
            <option value="">No priority</option>
            <option value="0">P0 · highest</option>
            <option value="1">P1</option>
            <option value="2">P2</option>
            <option value="3">P3</option>
            <option value="4">P4</option>
            <option value="5">P5 · lowest</option>
          </select>
        </div>
        <div class="field">
          <label for="panel-status">Status</label>
          <select id="panel-status" :value="statusValue" :disabled="locked" @change="onStatus">
            <option value="todo">Todo</option>
            <option value="doing">Doing</option>
            <option value="done">Done</option>
          </select>
        </div>
      </div>
      <div class="field">
        <label for="panel-project">Project</label>
        <select id="panel-project" :value="projectValue" :disabled="locked" @change="onProject">
          <option :value="INBOX_ID">{{ MSG.inbox }}</option>
          <option v-for="p in store.liveProjects" :key="p.id" :value="p.id">{{ p.name }}</option>
        </select>
      </div>
      <div class="field">
        <label for="panel-due">{{ MSG.due.field }}</label>
        <div class="due-row">
          <input
            id="panel-due"
            ref="dueInput"
            type="date"
            min="0001-01-01"
            max="9999-12-31"
            :value="dueValue"
            :disabled="locked"
            @input="onDueInput"
            @blur="onDueBlur"
          />
          <button
            type="button"
            class="clear"
            :aria-label="MSG.due.clearLabel"
            :disabled="!canClear"
            @click="clearDue"
          >
            {{ MSG.due.clear }}
          </button>
        </div>
      </div>
      <div class="field">
        <label for="panel-body">Notes</label>
        <textarea
          id="panel-body"
          :value="shown('body')"
          :maxlength="LIMITS.body"
          :disabled="locked"
          @input="onInput('body', $event)"
        ></textarea>
      </div>
      <p class="dates">{{ dates }}</p>
      <div>
        <button type="button" class="delete" :disabled="locked" @click="remove">Delete task</button>
      </div>
    </template>
  </dialog>
</template>

<style scoped>
.panel {
  position: fixed;
  inset: 0;
  width: 100%;
  height: 100%;
  /* Resets the UA's modal caps, so the panel can fill a phone screen. */
  max-width: none;
  max-height: none;
  margin: 0;
  padding: 16px 20px 20px;
  border: 0;
  background: var(--card-bg);
  color: var(--color-text);
  overflow-y: auto;
}

.panel[open] {
  display: flex;
  flex-direction: column;
  gap: 14px;
  animation: fade-in var(--motion) ease-out;
}

.panel::backdrop {
  background: var(--color-scrim);
  animation: fade-in var(--motion) ease-out;
}

@media (min-width: 768px) {
  .panel {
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
  font-size: var(--text-19);
  font-weight: 700;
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

.pair {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

label {
  font-size: var(--text-13);
  font-weight: 500;
  color: var(--color-text-muted);
}

input,
select,
textarea {
  width: 100%;
  min-height: var(--touch);
  padding: 10px 12px;
  border: 0;
  border-radius: var(--radius-control);
  background: var(--color-field);
  font-size: var(--text-15);
}

textarea {
  min-height: 120px;
  line-height: 1.5;
  resize: vertical;
}

.due-row {
  display: flex;
  gap: 8px;
}

.clear {
  flex: none;
  min-height: var(--touch);
  padding: 10px 14px;
  border: 0;
  border-radius: var(--radius-control);
  background: var(--button-on-card-bg);
  color: var(--color-text);
  font-size: var(--text-15);
  font-weight: 600;
  cursor: pointer;
}

.error {
  font-size: var(--text-13);
  color: var(--color-notice-text);
}

.dates {
  font-family: var(--font-mono);
  font-size: var(--text-12);
  line-height: 1.7;
  color: var(--color-text-muted);
}

.delete {
  min-height: var(--touch);
  padding: 10px 18px;
  border: 0;
  border-radius: var(--radius-control);
  background: var(--button-on-card-bg);
  color: var(--button-danger-text);
  font-size: var(--text-15);
  font-weight: 600;
  cursor: pointer;
}

input:disabled,
select:disabled,
textarea:disabled,
.delete:disabled,
.clear:disabled {
  opacity: var(--opacity-disabled);
  cursor: not-allowed;
}

@keyframes fade-in {
  from {
    opacity: 0;
  }
}
</style>

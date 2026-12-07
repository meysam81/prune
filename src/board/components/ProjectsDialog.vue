<script setup lang="ts">
import { nextTick, reactive, ref } from "vue";
import { MSG } from "../lib/messages";
import { useBoardStore } from "../stores/board";

const emit = defineEmits<{ close: [] }>();

const store = useBoardStore();
const dialog = ref<HTMLDialogElement | null>(null);
const newInput = ref<HTMLInputElement | null>(null);

const newName = ref("");
const newError = ref<string | null>(null);
/** Typed rename text per project id. Local state, never a store record. */
const drafts = reactive(new Map<string, string>());
const errors = reactive(new Map<string, string>());

/** Only validation errors show inline: a failed save has been surfaced by the store already. */
function inline(error: string | null): string | null {
  return error === MSG.saveFailed ? null : error;
}

function open(): void {
  const el = dialog.value;
  if (!el || el.open) return;
  el.showModal();
  newInput.value?.focus();
}

function requestClose(): void {
  dialog.value?.close();
}

/** Every close ends here, Esc included: unsaved rename drafts are dropped. */
function onClose(): void {
  drafts.clear();
  errors.clear();
  newName.value = "";
  newError.value = null;
  emit("close");
}

function shown(id: string, name: string): string {
  return drafts.get(id) ?? name;
}

function onRenameInput(id: string, e: Event): void {
  drafts.set(id, (e.target as HTMLInputElement).value);
  errors.delete(id);
}

function commitRename(id: string, saved: string): void {
  // A blur during close must not save what Esc is dropping.
  if (!dialog.value?.open) return;
  const draft = drafts.get(id);
  if (draft === undefined) return;
  if (draft.trim() === saved) {
    drafts.delete(id);
    errors.delete(id);
    return;
  }
  const error = store.renameProject(id, draft);
  if (error === null) {
    drafts.delete(id);
    errors.delete(id);
    return;
  }
  const text = inline(error);
  if (text === null) errors.delete(id);
  else errors.set(id, text);
}

function add(): void {
  const error = store.addProject(newName.value);
  if (error === null) {
    requestClose();
    return;
  }
  newError.value = inline(error);
}

function remove(id: string, name: string): void {
  let n = 0;
  for (const t of store.board.tasks.values()) if (t.projectId === id && t.deletedAt === null) n++;
  if (!window.confirm(MSG.confirmDeleteProject(n, name))) return;
  store.deleteProject(id);
  drafts.delete(id);
  errors.delete(id);
  // The focused Delete button is gone: keep keyboard users inside the dialog.
  void nextTick(() => newInput.value?.focus());
}

defineExpose({ open });
</script>

<template>
  <dialog ref="dialog" class="dlg" aria-labelledby="projects-heading" @close="onClose">
    <div class="head">
      <h2 id="projects-heading">Projects</h2>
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
    <form class="field" @submit.prevent="add">
      <label for="projects-new">New project</label>
      <div class="row">
        <input
          id="projects-new"
          ref="newInput"
          v-model="newName"
          type="text"
          autocomplete="off"
          :disabled="!store.canEdit"
          :aria-invalid="newError !== null || undefined"
          :aria-describedby="newError !== null ? 'projects-new-error' : undefined"
          @input="newError = null"
        />
        <button type="submit" class="action" :disabled="!store.canEdit">Add</button>
      </div>
      <p v-if="newError !== null" id="projects-new-error" class="error">{{ newError }}</p>
    </form>
    <ul class="list">
      <li class="item item--inbox">{{ MSG.inbox }}</li>
      <li v-for="p in store.liveProjects" :key="p.id" class="item">
        <div class="field">
          <div class="row">
            <input
              type="text"
              autocomplete="off"
              :aria-label="`Rename ${p.name}`"
              :value="shown(p.id, p.name)"
              :disabled="!store.canEdit"
              :aria-invalid="errors.has(p.id) || undefined"
              :aria-describedby="errors.has(p.id) ? `rename-error-${p.id}` : undefined"
              @input="onRenameInput(p.id, $event)"
              @keydown.enter.prevent="commitRename(p.id, p.name)"
              @blur="commitRename(p.id, p.name)"
            />
            <button
              type="button"
              class="action action--danger"
              :disabled="!store.canEdit"
              @click="remove(p.id, p.name)"
            >
              Delete
            </button>
          </div>
          <p v-if="errors.has(p.id)" :id="`rename-error-${p.id}`" class="error">
            {{ errors.get(p.id) }}
          </p>
        </div>
      </li>
    </ul>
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
    width: 480px;
    height: auto;
    max-height: 80vh;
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

.row {
  display: flex;
  gap: 8px;
}

label {
  font-size: var(--text-13);
  font-weight: 500;
  color: var(--color-text-muted);
}

input {
  flex: 1 1 auto;
  width: 100%;
  min-width: 0;
  min-height: var(--touch);
  padding: 10px 12px;
  border: 0;
  border-radius: var(--radius-control);
  background: var(--color-field);
  font-size: var(--text-15);
}

.action {
  flex: none;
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

.action--danger {
  color: var(--button-danger-text);
}

.error {
  font-size: var(--text-13);
  color: var(--color-notice-text);
}

.list {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.item--inbox {
  display: flex;
  align-items: center;
  min-height: var(--touch);
  padding: 0 12px;
  font-size: var(--text-15);
  font-weight: 600;
  color: var(--color-text-muted);
}

input:disabled,
.action:disabled {
  opacity: var(--opacity-disabled);
  cursor: not-allowed;
}

@keyframes fade-in {
  from {
    opacity: 0;
  }
}
</style>

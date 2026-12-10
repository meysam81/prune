<script setup lang="ts">
import { nextTick, ref, shallowRef, watch } from "vue";
import BaseDialog from "../../components/BaseDialog.vue";
import { answer, pending, type ConfirmRequest } from "../lib/confirm";

const dialog = ref<InstanceType<typeof BaseDialog> | null>(null);
/** The request on screen: a close event answers this one, never a later one. */
const shown = shallowRef<ConfirmRequest | null>(null);
let yes = false;

watch(pending, async (request) => {
  if (request === null) {
    dialog.value?.close();
    return;
  }
  shown.value = request;
  await nextTick();
  dialog.value?.showModal();
});

function close(answerYes: boolean): void {
  yes = answerYes;
  dialog.value?.close();
}

/**
 * Every close ends here, Esc included, and only here is the question answered: by then the
 * dialog is gone and focus is back where it was, so the caller can move it or close its own.
 */
function onClose(): void {
  answer(yes, shown.value);
  yes = false;
}
</script>

<template>
  <BaseDialog
    ref="dialog"
    role="alertdialog"
    size="confirm"
    heading-id="confirm-heading"
    aria-describedby="confirm-body"
    :title="shown?.title ?? ''"
    :close-button="false"
    @request-close="close(false)"
    @close="onClose"
  >
    <p id="confirm-body" class="body">{{ shown?.body }}</p>
    <div class="actions">
      <button type="button" class="action" @click="close(false)">Cancel</button>
      <button type="button" class="action action--danger" @click="close(true)">
        {{ shown?.action }}
      </button>
    </div>
  </BaseDialog>
</template>

<style scoped>
.body {
  line-height: 1.5;
  color: var(--color-text-muted);
}

.actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 6px;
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

.action--danger {
  color: var(--button-danger-text);
}
</style>

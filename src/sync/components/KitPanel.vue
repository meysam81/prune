<script setup lang="ts">
import { computed, ref } from "vue";
import { saveFile } from "../../board/lib/download";
import { SYNC_MSG } from "../messages";
import { thirdGroupMatches, thirdGroupWrong } from "../ui-logic";

const props = defineProps<{ code: string; busy: boolean }>();
const emit = defineEmits<{ continue: [] }>();

const typed = ref("");
const input = ref<HTMLInputElement | null>(null);
const matches = computed(() => thirdGroupMatches(props.code, typed.value));
const groups = computed(() => props.code.split("-"));
const wrong = computed(() => thirdGroupWrong(props.code, typed.value));

function download(): void {
  const { fileHint, fileHint2 } = SYNC_MSG.kit;
  saveFile("prune-recovery-kit.txt", `${props.code}\n${fileHint}\n${fileHint2}\n`, "text/plain");
}

function print(): void {
  window.print();
}

function submit(): void {
  if (matches.value && !props.busy) emit("continue");
}

defineExpose({ focusInput: () => input.value?.focus() });
</script>

<template>
  <div class="kit">
    <section class="kit-sheet" aria-labelledby="kit-title">
      <h3 id="kit-title" class="sheet-title">{{ SYNC_MSG.kit.printHeading }}</h3>
      <p class="sheet-body">{{ SYNC_MSG.kit.body }}</p>
      <p class="code" data-testid="kit-code">
        <span v-for="(group, i) in groups" :key="i" class="group">{{
          i < groups.length - 1 ? `${group}-` : group
        }}</span>
      </p>
    </section>
    <div class="actions">
      <button type="button" class="action" @click="print">
        {{ SYNC_MSG.kit.print }}
      </button>
      <button type="button" class="action" @click="download">{{ SYNC_MSG.kit.download }}</button>
    </div>
    <form class="field" @submit.prevent="submit">
      <label for="kit-third">{{ SYNC_MSG.kit.confirm }}</label>
      <div class="row">
        <input
          id="kit-third"
          ref="input"
          v-model="typed"
          type="text"
          autocomplete="off"
          autocapitalize="characters"
          spellcheck="false"
          :placeholder="SYNC_MSG.kit.thirdGroup"
          :aria-label="`${SYNC_MSG.kit.thirdGroup}. ${SYNC_MSG.kit.confirm}`"
          :aria-invalid="wrong || undefined"
          :aria-describedby="wrong ? 'kit-third-error' : undefined"
        />
        <button type="submit" class="action action--primary" :disabled="!matches || busy">
          {{ SYNC_MSG.kit.continue }}
        </button>
      </div>
      <p v-if="wrong" id="kit-third-error" class="error">{{ SYNC_MSG.kit.mismatch }}</p>
    </form>
  </div>
</template>

<style scoped>
.kit {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

/* On screen the view's own heading says it; the sheet's title is for the printout. */
.sheet-title {
  display: none;
}

.sheet-body {
  margin-top: 6px;
  color: var(--color-text-muted);
  line-height: 1.5;
}

.code {
  margin-top: 12px;
  padding: 14px 12px;
  border-radius: var(--radius-control);
  background: var(--color-field);
  font-family: var(--font-mono);
  font-size: var(--text-17);
  font-weight: 500;
  letter-spacing: 0.04em;
  user-select: all;
}

/* A line breaks only between groups; the hyphen stays with the group before it. */
.group {
  display: inline-block;
  white-space: nowrap;
}

.actions,
.row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

label {
  font-size: var(--text-13);
  font-weight: 500;
  color: var(--color-text-muted);
}

input {
  flex: 1 1 140px;
  min-width: 0;
  min-height: var(--touch);
  padding: 10px 12px;
  border: 0;
  border-radius: var(--radius-control);
  background: var(--color-field);
  font-family: var(--font-mono);
  font-size: max(var(--text-15), var(--text-field-min));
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

.action:disabled {
  opacity: var(--opacity-disabled);
  cursor: not-allowed;
}

.error {
  font-size: var(--text-13);
  color: var(--color-notice-text);
}
</style>

<style>
/* Printing the kit: hide the page, show only the sheet. `:has` keeps this inert elsewhere. */
@media print {
  body:has(.kit-sheet) .kit-sheet .sheet-title {
    display: block;
    font-weight: 700;
  }

  body:has(.kit-sheet) * {
    visibility: hidden;
  }

  body:has(.kit-sheet) .kit-sheet,
  body:has(.kit-sheet) .kit-sheet * {
    visibility: visible;
  }

  body:has(.kit-sheet) .kit-sheet {
    position: fixed;
    inset: 0 auto auto 0;
    width: 100%;
    padding: 24px;
  }
}
</style>

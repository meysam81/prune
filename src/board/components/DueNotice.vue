<script setup lang="ts">
import { MSG } from "../lib/messages";
import { useBoardStore } from "../stores/board";

const store = useBoardStore();
</script>

<template>
  <div v-if="store.dueNotice" class="due-notice" role="status">
    <p>{{ store.dueNotice }}</p>
    <button type="button" class="dismiss" @click="store.dismissDueNotice()">
      {{ MSG.due.dismiss }}
    </button>
  </div>
</template>

<style scoped>
.due-notice {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 18px;
  border-radius: var(--radius-group);
  background: var(--color-notice-bg);
  color: var(--color-notice-text);
  font-size: var(--text-15);
  line-height: 1.5;
}

p {
  margin: 0;
}

.dismiss {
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
</style>

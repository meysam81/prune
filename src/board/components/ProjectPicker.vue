<script setup lang="ts">
import { INBOX_ID } from "../lib/model";
import { MSG } from "../lib/messages";
import { useBoardStore } from "../stores/board";

const store = useBoardStore();

function change(e: Event): void {
  store.setView((e.target as HTMLSelectElement).value);
}
</script>

<template>
  <div class="picker">
    <label for="project-picker">Project</label>
    <select id="project-picker" :value="store.prefs.view" @change="change">
      <option value="all">{{ MSG.allProjects }}</option>
      <option :value="INBOX_ID">{{ MSG.inbox }}</option>
      <option v-for="p in store.liveProjects" :key="p.id" :value="p.id">{{ p.name }}</option>
    </select>
  </div>
</template>

<style scoped>
.picker {
  display: flex;
  align-items: center;
  gap: 10px;
}

label {
  font-size: var(--text-13);
  font-weight: 500;
  color: var(--color-text-muted);
}

select {
  min-height: var(--touch);
  max-width: 240px;
  padding: 10px 14px;
  border: 0;
  border-radius: var(--radius-control);
  background: var(--input-bg);
  font-size: var(--text-15);
  font-weight: 600;
}
</style>

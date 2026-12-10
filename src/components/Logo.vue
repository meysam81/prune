<script setup lang="ts">
import { SITE } from "../../shared/site";

/** `mark`: the small mark alone, for the footer. */
defineProps<{ mark?: boolean }>();
</script>

<template>
  <span class="logo">
    <svg
      class="mark"
      :width="mark ? 18 : 28"
      :height="mark ? 18 : 28"
      viewBox="0 0 28 28"
      aria-hidden="true"
    >
      <path class="stem" d="M14 25V13" stroke-width="2.2" stroke-linecap="round" fill="none" />
      <path class="leaf-left" d="M14 14C14 8 9.5 4.5 4 4.5c0 5.5 4 9.5 10 9.5z" />
      <path class="leaf-right" d="M14 17c0-5 3.8-8.5 9.5-8.5 0 5-3.8 8.5-9.5 8.5z" />
    </svg>
    <span v-if="!mark" class="wordmark">{{ SITE.name }}</span>
  </span>
</template>

<style scoped>
.logo {
  display: inline-flex;
  align-items: center;
  gap: 10px;
}

.mark {
  flex: none;
}

.stem {
  stroke: var(--color-secondary);
}

.leaf-left {
  fill: var(--color-secondary);
}

.leaf-right {
  fill: var(--color-accent);
}

.wordmark {
  font-size: var(--text-28);
  font-weight: 700;
  letter-spacing: -0.02em;
}
</style>

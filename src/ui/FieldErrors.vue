<script setup lang="ts">
/** Error messages under a field; `id` is referenced by the input's aria-describedby. */
defineProps<{ id: string; msgs: string[] }>();
</script>

<template>
  <div v-if="msgs.length" :id="id" class="field-error">
    <div v-for="m in msgs" :key="m">{{ m }}</div>
  </div>
</template>

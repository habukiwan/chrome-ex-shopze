<script setup lang="ts">
import { computed, ref } from 'vue';
import type { LookupOption } from '../../shared/api/products';
import { t, loc } from '../../ui/i18n';

/** Searchable checkbox list of lookup items, with select all / none. */
const props = defineProps<{ items: LookupOption[]; modelValue: number[] }>();
const emit = defineEmits<{ (e: 'update:modelValue', v: number[]): void }>();
const q = ref('');

/** Loaded items plus any selected id that is not in the list (so it can always be seen and unticked). */
const allItems = computed<LookupOption[]>(() => {
  const known = new Set(props.items.map((i) => i.id));
  const missing = props.modelValue.filter((id) => !known.has(id)).map((id) => ({ id, label: { en: `#${id}`, ar: `#${id}` } }));
  return [...missing, ...props.items];
});
const dupLabels = computed(() => {
  const seen = new Map<string, number>();
  for (const i of allItems.value) seen.set(loc(i.label), (seen.get(loc(i.label)) ?? 0) + 1);
  return seen;
});
const shown = computed(() => {
  const s = q.value.trim().toLowerCase();
  return s ? allItems.value.filter((i) => `${i.label.en} ${i.label.ar} ${i.id}`.toLowerCase().includes(s)) : allItems.value;
});

function toggle(id: number) {
  const v = props.modelValue.includes(id) ? props.modelValue.filter((x) => x !== id) : [...props.modelValue, id];
  emit('update:modelValue', v);
}
function selectAll() {
  emit('update:modelValue', [...new Set([...props.modelValue, ...shown.value.map((i) => i.id)])]);
}
function selectNone() {
  const hide = new Set(shown.value.map((i) => i.id));
  emit('update:modelValue', props.modelValue.filter((x) => !hide.has(x)));
}
</script>

<template>
  <div class="stack" style="margin-top: 6px">
    <div class="row">
      <input v-model="q" type="search" :placeholder="t('search')" :aria-label="t('search')" style="max-width: 240px" />
      <button type="button" class="link small" @click="selectAll">{{ t('selectAll') }}</button>
      <button type="button" class="link small" @click="selectNone">{{ t('selectNone') }}</button>
      <span class="muted small">{{ t('nSelected', { n: modelValue.length }) }}</span>
    </div>
    <div class="checks">
      <label v-for="c in shown" :key="c.id">
        <input type="checkbox" :checked="modelValue.includes(c.id)" @change="toggle(c.id)" />
        {{ loc(c.label) }}<span v-if="(dupLabels.get(loc(c.label)) ?? 0) > 1" class="muted small"> #{{ c.id }}</span>
      </label>
      <span v-if="!shown.length" class="muted small">{{ q.trim() ? t('noMatch', { q: q.trim() }) : t('noItems') }}</span>
    </div>
  </div>
</template>

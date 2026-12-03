<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import type { LookupOption } from '../../shared/api/products';
import { t, loc } from '../../ui/i18n';

/**
 * Dropdown like the merchant dashboard's MultiSelectChips / brand select:
 *  - multiple: selected items as removable chips inside the field; the list opens below with search and ✓.
 *  - single:   the selected label inside the field; `extra` adds fixed choices on top (e.g. "No change", "None").
 * Values: multiple → number[]; single → string ('<id>' or an `extra` value).
 */
const props = withDefaults(
  defineProps<{
    items: LookupOption[];
    modelValue: number[] | string;
    multiple?: boolean;
    extra?: { value: string; label: string }[];
    placeholder?: string;
    loading?: boolean;
    disabled?: boolean;
    invalid?: boolean;
    id?: string;
    ariaLabel?: string;
    ariaLabelledby?: string;
    ariaDescribedby?: string;
  }>(),
  { multiple: false, extra: () => [], placeholder: '', loading: false, disabled: false, invalid: false },
);
const emit = defineEmits<{ (e: 'update:modelValue', v: number[] | string): void }>();

const root = ref<HTMLElement | null>(null);
const field = ref<HTMLElement | null>(null);
const search = ref<HTMLInputElement | null>(null);
const open = ref(false);
const q = ref('');
const active = ref(0);
const uid = `ls-${Math.random().toString(36).slice(2, 8)}`;

const selectedIds = computed<number[]>(() => (props.multiple && Array.isArray(props.modelValue) ? props.modelValue : []));
const singleValue = computed(() => (props.multiple ? '' : String(props.modelValue ?? '')));

/** Loaded items plus selected ids missing from the list (still visible / removable). */
const allItems = computed<LookupOption[]>(() => {
  const known = new Set(props.items.map((i) => i.id));
  const wanted = props.multiple ? selectedIds.value : /^\d+$/.test(singleValue.value) ? [Number(singleValue.value)] : [];
  const missing = wanted.filter((id) => !known.has(id)).map((id) => ({ id, label: { en: `#${id}`, ar: `#${id}` } }));
  return [...missing, ...props.items];
});
const labelOf = (id: number) => {
  const it = allItems.value.find((i) => i.id === id);
  return it ? loc(it.label) : `#${id}`;
};

type Row = { key: string; label: string; selected: boolean; extra: boolean };
const rows = computed<Row[]>(() => {
  const s = q.value.trim().toLowerCase();
  const extras: Row[] = props.multiple
    ? []
    : props.extra.map((e) => ({ key: e.value, label: e.label, selected: singleValue.value === e.value, extra: true }));
  const items: Row[] = allItems.value
    .filter((i) => !s || `${i.label.en} ${i.label.ar} ${i.id}`.toLowerCase().includes(s))
    .map((i) => ({
      key: String(i.id),
      label: loc(i.label),
      selected: props.multiple ? selectedIds.value.includes(i.id) : singleValue.value === String(i.id),
      extra: false,
    }));
  return s ? items : [...extras, ...items];
});

const singleLabel = computed(() => {
  const ex = props.extra.find((e) => e.value === singleValue.value);
  if (ex) return ex.label;
  return /^\d+$/.test(singleValue.value) ? labelOf(Number(singleValue.value)) : '';
});

function onDocDown(e: MouseEvent) {
  if (root.value && !root.value.contains(e.target as Node)) close();
}
async function openMenu() {
  if (props.disabled || open.value) return;
  open.value = true;
  q.value = '';
  active.value = Math.max(0, rows.value.findIndex((r) => r.selected));
  document.addEventListener('mousedown', onDocDown);
  await nextTick();
  search.value?.focus();
}
function close(refocus = false) {
  if (!open.value) return;
  open.value = false;
  document.removeEventListener('mousedown', onDocDown);
  if (refocus) field.value?.focus();
}
onBeforeUnmount(() => document.removeEventListener('mousedown', onDocDown));
watch(q, () => (active.value = 0));

function pick(r: Row | undefined) {
  if (!r) return;
  if (props.multiple) {
    const id = Number(r.key);
    const cur = selectedIds.value;
    emit('update:modelValue', cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]);
  } else {
    emit('update:modelValue', r.key);
    close(true);
  }
}
function remove(id: number) {
  emit('update:modelValue', selectedIds.value.filter((x) => x !== id));
}
function move(d: number) {
  if (!rows.value.length) return;
  active.value = (active.value + d + rows.value.length) % rows.value.length;
  nextTick(() => root.value?.querySelector<HTMLElement>(`#${uid}-o${active.value}`)?.scrollIntoView({ block: 'nearest' }));
}
function onFieldKey(e: KeyboardEvent) {
  if (['Enter', ' ', 'ArrowDown'].includes(e.key)) {
    e.preventDefault();
    openMenu();
  } else if (e.key === 'Backspace' && props.multiple && selectedIds.value.length) {
    remove(selectedIds.value[selectedIds.value.length - 1]);
  }
}
function onSearchKey(e: KeyboardEvent) {
  if (e.key === 'ArrowDown') (e.preventDefault(), move(1));
  else if (e.key === 'ArrowUp') (e.preventDefault(), move(-1));
  else if (e.key === 'Enter') (e.preventDefault(), pick(rows.value[active.value]));
  else if (e.key === 'Escape') (e.preventDefault(), e.stopPropagation(), close(true));
  else if (e.key === 'Tab') close();
}
</script>

<template>
  <div ref="root" class="ls" :class="{ open, invalid, disabled }">
    <div
      :id="id"
      ref="field"
      class="ls-field"
      role="combobox"
      tabindex="0"
      :aria-expanded="open"
      aria-haspopup="listbox"
      :aria-controls="`${uid}-list`"
      :aria-label="ariaLabel"
      :aria-labelledby="ariaLabelledby"
      :aria-describedby="ariaDescribedby"
      :aria-invalid="invalid || undefined"
      :aria-disabled="disabled || undefined"
      @click="open ? close() : openMenu()"
      @keydown="onFieldKey"
    >
      <template v-if="multiple">
        <span v-for="id in selectedIds" :key="id" class="ls-chip" @click.stop>
          <bdi>{{ labelOf(id) }}</bdi>
          <button type="button" class="ls-x" :disabled="disabled" :aria-label="t('removeX', { x: labelOf(id) })" @click.stop="remove(id)">×</button>
        </span>
        <span v-if="!selectedIds.length" class="ls-placeholder">{{ placeholder || t('choose') }}</span>
      </template>
      <span v-else :class="singleLabel ? 'ls-value' : 'ls-placeholder'"><bdi>{{ singleLabel || placeholder || t('choose') }}</bdi></span>
      <span class="ls-caret" aria-hidden="true">▾</span>
    </div>

    <div v-if="open" class="ls-menu">
      <input
        ref="search"
        v-model="q"
        type="search"
        class="ls-search"
        :placeholder="t('search')"
        :aria-label="t('search')"
        :aria-controls="`${uid}-list`"
        :aria-activedescendant="rows.length ? `${uid}-o${active}` : undefined"
        @keydown="onSearchKey"
      />
      <ul :id="`${uid}-list`" class="ls-list" role="listbox" :aria-multiselectable="multiple || undefined">
        <li
          v-for="(r, i) in rows"
          :id="`${uid}-o${i}`"
          :key="r.key"
          role="option"
          :aria-selected="r.selected"
          :class="{ active: i === active, selected: r.selected, extra: r.extra }"
          @mousedown.prevent="pick(r)"
          @mousemove="active = i"
        >
          <span class="ls-check" aria-hidden="true">{{ r.selected ? '✓' : '' }}</span>
          <bdi>{{ r.label }}</bdi>
        </li>
        <li v-if="loading" class="ls-empty">{{ t('loading') }}</li>
        <li v-else-if="!rows.length" class="ls-empty">{{ q.trim() ? t('noMatch', { q: q.trim() }) : t('noItems') }}</li>
      </ul>
      <div v-if="multiple" class="ls-foot">
        <span class="muted small">{{ t('nSelected', { n: selectedIds.length }) }}</span>
        <button type="button" class="link small" @mousedown.prevent="close(true)">{{ t('done') }}</button>
      </div>
    </div>
  </div>
</template>

<style>
.ls { position: relative; min-inline-size: 0; }
.ls-field {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-block-size: 44px;
  padding-block: 6px;
  padding-inline: 12px 32px;
  border: 1px solid var(--input-border, var(--border));
  border-radius: 8px;
  background: var(--surface);
  cursor: pointer;
  position: relative;
}
.ls-field:focus-visible, .ls.open .ls-field { outline: 2px solid var(--primary); outline-offset: 0; border-color: var(--primary); }
.ls.invalid .ls-field { border-color: var(--danger); }
.ls.disabled .ls-field { opacity: .55; cursor: not-allowed; }
.ls-caret { position: absolute; inset-inline-end: 12px; inset-block-start: 50%; transform: translateY(-50%); color: var(--muted); font-size: 12px; }
.ls-placeholder { color: var(--muted); }
.ls-value { color: var(--text); }
.ls-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border: 1px solid var(--primary);
  border-radius: 6px;
  background: var(--surface);
  color: var(--primary);
  font-size: 12px;
  font-weight: 500;
  unicode-bidi: plaintext;
}
.ls-x { border: 0; background: none; padding: 0 2px; color: inherit; line-height: 1; min-inline-size: 20px; min-block-size: 20px; cursor: pointer; }
.ls-x:hover { color: var(--danger); }
.ls-menu {
  position: absolute;
  z-index: 30;
  inset-inline: 0;
  inset-block-start: calc(100% + 4px);
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 8px;
  box-shadow: 0 8px 24px rgb(0 0 0 / .12);
  padding: 6px;
}
.ls-search { inline-size: 100%; margin-block-end: 6px; }
.ls-list { list-style: none; margin: 0; padding: 0; max-block-size: 240px; overflow-y: auto; }
.ls-list li { display: flex; align-items: center; gap: 8px; padding: 7px 8px; border-radius: 6px; cursor: pointer; }
.ls-list li.active { background: var(--primary-soft); }
.ls-list li.selected { color: var(--primary); font-weight: 600; }
.ls-list li.extra { color: var(--muted); }
.ls-list li.extra.selected { color: var(--primary); }
.ls-check { inline-size: 14px; flex: none; text-align: center; }
.ls-empty { color: var(--muted); cursor: default !important; }
.ls-foot { display: flex; justify-content: space-between; align-items: center; padding: 6px 4px 0; border-block-start: 1px solid var(--border); margin-block-start: 6px; }
</style>

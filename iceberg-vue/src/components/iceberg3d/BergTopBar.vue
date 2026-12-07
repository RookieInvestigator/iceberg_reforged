<script setup lang="ts">
/**
 * 3D 冰山 · 顶栏。
 *
 * 左：返回 + 标题；中：搜索框（复用全站搜索逻辑，见 lib/iceberg/searchIndex）；右：随机词条 / 重置视角。
 * 没有底板：信息靠留白与透明度分层；搜索下拉是唯一的浮层（站点 --v2-surface 毛玻璃）。
 */
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { ArrowLeft, RotateCcw, Search, Shuffle, X } from '@lucide/vue'
import type { BergSuggestRow } from '../../lib/iceberg3d/bergSearch'
import { useI18n } from '../../lib/useI18n'
import MirrorText from '../ui/MirrorText.vue'

const props = defineProps<{
  query: string
  suggest: BergSuggestRow[]
  suggestOpen: boolean
  /** 命中数；null = 没有搜索 */
  hitCount: number | null
  total: number
}>()

const emit = defineEmits<{
  'update:query': [value: string]
  'update:suggestOpen': [open: boolean]
  pick: [id: string]
  random: []
  reset: []
}>()

const { t } = useI18n()

const inputRef = ref<HTMLInputElement>()
const activeIndex = ref(-1)

const hasQuery = computed(() => props.query.trim().length > 0)

watch(
  () => props.suggest,
  () => {
    activeIndex.value = -1
  },
)

function onInput(e: Event) {
  emit('update:query', (e.target as HTMLInputElement).value)
  emit('update:suggestOpen', true)
}

function clear() {
  emit('update:query', '')
  emit('update:suggestOpen', false)
  inputRef.value?.focus()
}

function pick(id: string) {
  emit('update:suggestOpen', false)
  emit('pick', id)
}

function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    if (props.suggestOpen || hasQuery.value) {
      e.preventDefault()
      e.stopPropagation()
      clear()
    }
    return
  }
  if (!props.suggestOpen || !props.suggest.length) return
  if (e.key === 'ArrowDown') {
    e.preventDefault()
    activeIndex.value = (activeIndex.value + 1) % props.suggest.length
  } else if (e.key === 'ArrowUp') {
    e.preventDefault()
    activeIndex.value = (activeIndex.value - 1 + props.suggest.length) % props.suggest.length
  } else if (e.key === 'Enter' && activeIndex.value >= 0) {
    e.preventDefault()
    pick(props.suggest[activeIndex.value].id)
  }
}

function onFocus() {
  if (hasQuery.value) emit('update:suggestOpen', true)
}

/** 失焦后收起下拉：延后一拍，让下拉项的点击先落地 */
let blurTimer = 0
function onBlur() {
  window.clearTimeout(blurTimer)
  blurTimer = window.setTimeout(() => emit('update:suggestOpen', false), 140)
}
onBeforeUnmount(() => window.clearTimeout(blurTimer))

function focusSearch() {
  inputRef.value?.focus()
  inputRef.value?.select()
}

defineExpose({ focusSearch })
</script>

<template>
  <header class="berg-top">
    <div class="berg-id">
      <router-link to="/home" class="berg-link">
        <ArrowLeft :size="14" :stroke-width="2" aria-hidden="true" />
        <span>{{ t('backToHome') }}</span>
      </router-link>
      <h1 class="berg-title">{{ t('homeCta2Title') }}</h1>
    </div>

    <div class="berg-search" role="search">
      <Search :size="14" :stroke-width="2" class="berg-search-ico" aria-hidden="true" />
      <input
        ref="inputRef"
        class="berg-search-input"
        type="search"
        :value="query"
        :placeholder="t('wordsSearch')"
        :aria-label="t('wordsSearch')"
        autocomplete="off"
        spellcheck="false"
        @input="onInput"
        @keydown="onKeydown"
        @focus="onFocus"
        @blur="onBlur"
      />
      <button
        v-if="hasQuery"
        type="button"
        class="berg-search-clear"
        :aria-label="t('clearAll')"
        @click="clear"
      >
        <X :size="13" :stroke-width="2" />
      </button>

      <div v-if="suggestOpen && hasQuery" class="berg-suggest" role="listbox">
        <p v-if="!suggest.length" class="berg-suggest-empty">{{ t('wordsNoMatch') }}</p>
        <button
          v-for="(row, i) in suggest"
          :key="row.id"
          type="button"
          role="option"
          class="berg-suggest-row"
          :class="{ 'is-active': i === activeIndex }"
          :aria-selected="i === activeIndex"
          @mousedown.prevent="pick(row.id)"
          @mouseenter="activeIndex = i"
        >
          <span class="berg-suggest-dot" :style="{ background: row.color }" aria-hidden="true" />
          <span class="berg-suggest-text">
            <span class="berg-suggest-title"><MirrorText :text="row.title" /></span>
            <span v-if="row.category" class="berg-suggest-cat">{{ row.category }}</span>
          </span>
        </button>
      </div>
    </div>

    <div class="berg-actions">
      <span v-if="hitCount !== null" class="berg-count" aria-live="polite">
        <b>{{ hitCount }}</b> / {{ total }}
      </span>
      <button type="button" class="berg-btn" :title="t('randomEntry')" :aria-label="t('randomEntry')" @click="emit('random')">
        <Shuffle :size="15" :stroke-width="1.9" aria-hidden="true" />
      </button>
      <button type="button" class="berg-btn" :title="t('wordsFit')" :aria-label="t('wordsFit')" @click="emit('reset')">
        <RotateCcw :size="15" :stroke-width="1.9" aria-hidden="true" />
      </button>
    </div>
  </header>
</template>

<style scoped>
.berg-top {
  position: absolute;
  inset: 0 0 auto 0;
  z-index: 20;
  display: grid;
  grid-template-columns: 1fr auto 1fr;
  align-items: center;
  gap: 1rem;
  padding:
    calc(0.9rem + env(safe-area-inset-top, 0px))
    calc(1.1rem + env(safe-area-inset-right, 0px))
    0
    calc(1.1rem + env(safe-area-inset-left, 0px));
  pointer-events: none;
}

.berg-top > * {
  pointer-events: auto;
}

.berg-id {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 0.35rem;
  min-width: 0;
}

.berg-link {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
  color: var(--white-45);
  font-size: var(--font-xs);
  text-decoration: none;
  transition: color 0.16s var(--ease-out);
}

.berg-link:hover {
  color: var(--white-90);
}

.berg-title {
  margin: 0;
  font-size: var(--font-sm);
  font-weight: 500;
  letter-spacing: 0.14em;
  color: var(--white-72);
  white-space: nowrap;
}

/* ── 搜索 ── */
.berg-search {
  position: relative;
  display: flex;
  align-items: center;
  gap: 0.4rem;
  width: min(22rem, 42vw);
  height: 2.25rem;
  padding: 0 0.7rem;
  border: 1px solid var(--white-10);
  border-radius: 999px;
  background: var(--white-04);
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
  transition: border-color 0.18s var(--ease-out), background-color 0.18s var(--ease-out);
}

.berg-search:focus-within {
  border-color: color-mix(in srgb, var(--color-accent) 55%, transparent);
  background: var(--white-06);
}

.berg-search-ico {
  flex: none;
  color: var(--white-38);
}

.berg-search-input {
  flex: 1 1 auto;
  min-width: 0;
  border: none;
  background: transparent;
  color: var(--white-92);
  font-family: inherit;
  font-size: var(--font-xs);
  outline: none;
}

.berg-search-input::placeholder {
  color: var(--white-32);
}

.berg-search-input::-webkit-search-cancel-button {
  display: none;
}

.berg-search-clear {
  flex: none;
  display: grid;
  place-items: center;
  width: 1.25rem;
  height: 1.25rem;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: transparent;
  color: var(--white-38);
  cursor: pointer;
  transition: color 0.14s var(--ease-out);
}

.berg-search-clear:hover {
  color: var(--white-90);
}

.berg-suggest {
  position: absolute;
  top: calc(100% + 0.4rem);
  left: 0;
  right: 0;
  max-height: 22rem;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 0.3rem;
  border: 1px solid var(--white-10);
  border-radius: var(--radius-md);
  background: var(--v2-surface);
  backdrop-filter: blur(var(--v2-blur));
  -webkit-backdrop-filter: blur(var(--v2-blur));
  box-shadow: var(--v2-shadow-sm);
}

.berg-suggest-empty {
  margin: 0;
  padding: 0.7rem 0.6rem;
  color: var(--white-38);
  font-size: var(--font-xs);
  text-align: center;
}

.berg-suggest-row {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  width: 100%;
  padding: 0.42rem 0.55rem;
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.berg-suggest-row.is-active {
  background: var(--white-07);
}

.berg-suggest-dot {
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 50%;
}

.berg-suggest-text {
  display: flex;
  flex-direction: column;
  gap: 0.1rem;
  min-width: 0;
}

.berg-suggest-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--white-88);
  font-size: var(--font-xs);
}

.berg-suggest-cat {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--white-35);
  font-size: var(--font-micro);
}

/* ── 右侧动作 ── */
.berg-actions {
  justify-self: end;
  display: flex;
  align-items: center;
  gap: 0.25rem;
}

.berg-count {
  margin-right: 0.5rem;
  color: var(--white-38);
  font-size: var(--font-tiny);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.berg-count b {
  color: var(--white-85);
  font-weight: 500;
}

.berg-btn {
  display: grid;
  place-items: center;
  width: 2.25rem;
  height: 2.25rem;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 50%;
  background: transparent;
  color: var(--white-52);
  cursor: pointer;
  transition: color 0.16s var(--ease-out), background-color 0.16s var(--ease-out);
}

.berg-btn:hover {
  color: var(--white-95);
  background: var(--white-06);
}

@media (max-width: 720px) {
  .berg-top {
    grid-template-columns: auto 1fr auto;
    gap: 0.5rem;
    padding-left: calc(0.75rem + env(safe-area-inset-left, 0px));
    padding-right: calc(0.75rem + env(safe-area-inset-right, 0px));
  }

  .berg-title,
  .berg-link span {
    display: none;
  }

  .berg-search {
    width: auto;
    min-width: 0;
  }

  .berg-count {
    display: none;
  }
}
</style>

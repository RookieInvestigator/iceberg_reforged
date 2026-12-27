<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useEventListener, useMediaQuery } from '@vueuse/core'
import { ChevronDown, ChevronUp, Search, SlidersHorizontal, X } from '@lucide/vue'
import { useI18n } from '../../lib/useI18n'
import { isInNavHotZone, navShouldShowOnPointer, navShouldShowOnScroll } from '../../lib/navVisibility'
import { tierDisplayName, totalTiersText } from '../../lib/iceberg/tierDisplay'
import { searchTerms } from '../../lib/iceberg/searchIndex'
import { bodySnippet } from '../../lib/v3/search'
import { findTierAtY } from '../../lib/v4/soaLayout'
import {
  searchQuery, activeCategories, activeTags, hiddenCategories, hiddenTags,
  specialFilter, favFilter, v4UnreadOnly, searchFuzzyMode, searchMode, scatterMode,
  colorblindMode, showScrollProgress, hasActiveFilterAtom,
  toggleCategory, toggleTag, hideCategory, hideTag, resetFilters,
} from '../../lib/v4/store'
import { V4_CTX_KEY, type V4SuggestRow } from '../../lib/v4/keys'
import MirrorText from '../ui/MirrorText.vue'
import V4FilterPanel from './V4FilterPanel.vue'

const _ctx = inject(V4_CTX_KEY)
if (!_ctx) throw new Error('[V4CommandBar] 缺少 V4_CTX_KEY')
const ctx = _ctx

const { t } = useI18n()

const ds = computed(() => ctx.dataset.value)
const query = searchQuery
const cats = activeCategories
const tags = activeTags
const hideCats = hiddenCategories
const hideTags = hiddenTags
const special = specialFilter
const favOnly = favFilter
const unreadOnly = v4UnreadOnly
const fuzzy = searchFuzzyMode
const scope = searchMode
const scatter = scatterMode
const cb = colorblindMode
const showProg = showScrollProgress
const hasActive = hasActiveFilterAtom
const setSearchQuery = searchQuery.set
const setSpecialFilter = specialFilter.set
const setFavFilter = favFilter.set
const setUnreadOnly = v4UnreadOnly.set
const setSearchFuzzyMode = searchFuzzyMode.set
const setSearchMode = searchMode.set
const catShapes = ctx.catShapes

const sentinelRef = ref<HTMLElement | null>(null)
const wrapRef = ref<HTMLElement | null>(null)
const inputRef = ref<HTMLInputElement | null>(null)
const progressEl = ref<HTMLElement | null>(null)

const tierOpen = ref(false)
const panelOpen = ref(false)
const stuck = ref(false)
const barVisible = ref(true)
const curTier = ref('')
const atTop = ref(true)
const searchFocus = ref(false)
const suggestOpen = ref(false)
const suggestIdx = ref(0)

const coarse = useMediaQuery('(hover: none)')
const isNarrow = useMediaQuery('(max-width: 767px)')
const kbdHint = typeof navigator !== 'undefined' && /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent)
  ? '⌘F'
  : 'Ctrl+F'

let hotY = -1
let lastY = 0
let closedFromOutside = false
let scrollTick = false
let docScrollRange = 0
let wallTopDoc = 0
let sentinelObs: IntersectionObserver | null = null
let metricsRaf = 0

const activeFilterCount = computed(() => {
  let n = 0
  if (query.value.trim()) n++
  n += cats.value.length + tags.value.length + hideCats.value.length + hideTags.value.length
  if (special.value !== 'all') n++
  if (favOnly.value) n++
  if (unreadOnly.value) n++
  return n
})

const countText = computed(() => {
  const n = ctx.isFiltered.value ? ctx.filter.value.total : null
  if (!hasActive.value || n === null) return ''
  const total = ds.value.items.length
  const allFuzzy = ctx.search.fuzzy.value && ctx.search.exactCount.value === 0
  if (ctx.activeMatchIdx.value >= 0 && n > 0) {
    return `${ctx.activeMatchIdx.value + 1}/${n}`
  }
  return `${allFuzzy ? '≈' : ''}${n}/${total}`
})

const canStepMatch = computed(() => hasActive.value && ctx.filter.value.total > 0)

const curTierText = computed(() => {
  if (scatter.value) return t('scatterMode').split(/[（(]/)[0].trim()
  if (atTop.value) return totalTiersText(ds.value.tierOrder.length)
  return curTier.value ? tierDisplayName(curTier.value) : t('entries')
})

const draft = ctx.search.draftQuery

let composing = false

function onSearchInput(e: Event) {
  const v = (e.target as HTMLInputElement).value
  if (composing) return
  draft.value = v
  suggestIdx.value = 0
  suggestOpen.value = v.trim().length > 0
}

function clearDraftOrFilter() {
  ctx.search.clearSearch()
  suggestOpen.value = false
  suggestIdx.value = 0
  inputRef.value?.focus()
}

function commitToWall() {
  ctx.search.commitDraft()
  suggestOpen.value = false
  inputRef.value?.blur()
}

function onCompositionStart() { composing = true }
function onCompositionEnd(e: CompositionEvent) {
  composing = false
  onSearchInput(e)
}
function onSearchFocus() {
  searchFocus.value = true
  barVisible.value = true
  ctx.search.prewarm?.()
  if (draft.value.trim()) suggestOpen.value = true
}
function onSearchBlur() {
  searchFocus.value = false
}

const terms = computed(() => searchTerms(draft.value))
const suggestSettled = computed(() => !draft.value.trim() || ctx.search.draftHitsQuery.value === draft.value)
const suggestFuzzy = computed(() => ctx.search.draftFuzzy.value && (ctx.search.draftHits.value?.length ?? 0) > 0)
const suggestMixed = computed(() => suggestFuzzy.value && ctx.search.draftExactCount.value > 0)
const suggestTotal = computed(() => ctx.search.draftHits.value?.length ?? 0)
const suggestMatchesCommitted = computed(() =>
  draft.value.trim().length > 0 && draft.value.trim() === query.value.trim(),
)
const suggestSwitchToFuzzy = computed(() =>
  fuzzy.value === 'exact'
  && !!draft.value.trim()
  && ctx.search.draftHitsQuery.value === draft.value
  && (ctx.search.draftHits.value?.length ?? 0) === 0,
)

const rows = computed<V4SuggestRow[]>(() => {
  const ids = ctx.search.draftHits.value
  if (!ids?.length || !terms.value.length) return []
  const out: V4SuggestRow[] = []
  for (const id of ids) {
    const it = ds.value.byId.get(id)
    if (!it) continue
    out.push({
      id: it.id,
      title: it.title,
      category: it.category,
      snippet: ctx.search.snippetFor?.(it.id, draft.value) || bodySnippet(it, draft.value),
    })
    if (out.length >= 6) break
  }
  return out
})

watch(rows, (list) => {
  if (suggestIdx.value >= list.length) suggestIdx.value = 0
})

interface HighlightPart {
  text: string
  hit: boolean
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

const highlightRe = computed(() => {
  const uniq = Array.from(new Set(terms.value.map((t) => t.trim()).filter(Boolean)))
    .sort((a, b) => b.length - a.length)
  if (!uniq.length) return null
  return new RegExp(`(${uniq.map(escapeRegExp).join('|')})`, 'gi')
})

function splitHighlight(text: string): HighlightPart[] {
  const re = highlightRe.value
  if (!text || !re) return [{ text, hit: false }]
  const out: HighlightPart[] = []
  let last = 0
  re.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) out.push({ text: text.slice(last, m.index), hit: false })
    out.push({ text: m[0], hit: true })
    last = m.index + m[0].length
    if (m[0].length === 0) break
  }
  if (last < text.length) out.push({ text: text.slice(last), hit: false })
  return out.length ? out : [{ text, hit: false }]
}

function chooseRow(row: V4SuggestRow | undefined) {
  suggestOpen.value = false
  if (!row?.id) return
  ctx.openEntryDialog(row.id)
  inputRef.value?.blur()
}

function switchToFuzzy() {
  searchFuzzyMode.set('fuzzy')
}

function onSearchKey(e: KeyboardEvent) {
  if (e.isComposing || composing || e.keyCode === 229) return
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault()
    if (!suggestOpen.value) { suggestOpen.value = true; return }
    const n = rows.value.length
    if (!n) return
    suggestIdx.value = e.key === 'ArrowDown'
      ? (suggestIdx.value + 1) % n
      : (suggestIdx.value - 1 + n) % n
  } else if (e.key === 'Enter') {
    if (e.repeat) return
    e.preventDefault()
    if (e.shiftKey || !rows.value.length || !suggestOpen.value) {
      commitToWall()
      return
    }
    chooseRow(rows.value[suggestIdx.value] || rows.value[0])
  } else if (e.key === 'Escape') {
    if (e.repeat) return
    e.preventDefault()
    e.stopPropagation()
    closeDropdowns()
    inputRef.value?.blur()
  }
}

function onMouseMove(e: MouseEvent) {
  hotY = e.clientY
  if (!stuck.value && barVisible.value) return
  const decision = navShouldShowOnPointer({
    inHotZone: isInNavHotZone(e.clientY),
    coarsePointer: coarse.value,
    forceVisible: panelOpen.value || tierOpen.value || searchFocus.value || suggestOpen.value,
    alwaysVisible: !stuck.value,
  })
  const next = decision === 'show'
  if (barVisible.value !== next) barVisible.value = next
}

function updateScrollMetrics() {
  if (metricsRaf) return
  metricsRaf = requestAnimationFrame(() => {
    metricsRaf = 0
    docScrollRange = Math.max(0, document.documentElement.scrollHeight - window.innerHeight)
    const wallEl = document.getElementById('v4-strata')
    if (wallEl) {
      wallTopDoc = wallEl.getBoundingClientRect().top + window.scrollY
    }
  })
}

function syncTierByBinarySearch(scrollY: number) {
  if (scatter.value) return
  const bands = ctx.tierBands.value
  if (!bands.length) return
  const localY = scrollY + 120 - wallTopDoc
  if (scrollY < 400 && localY < (bands[0]?.top ?? 0) + 120) {
    if (!atTop.value) atTop.value = true
    if (curTier.value !== '') curTier.value = ''
    return
  }
  const hit = findTierAtY(bands, Math.max(0, localY))
  if (hit && hit !== '__scatter__') {
    if (atTop.value) atTop.value = false
    if (curTier.value !== hit) curTier.value = hit
  }
}

function requestScrollFrame() {
  if (scrollTick) return
  scrollTick = true
  requestAnimationFrame(() => {
    scrollTick = false
    const y = window.scrollY
    const dy = y - lastY
    lastY = y
    const decision = navShouldShowOnScroll({
      y,
      dy,
      inHotZone: isInNavHotZone(hotY),
      coarsePointer: coarse.value,
      forceVisible: panelOpen.value || tierOpen.value || searchFocus.value || suggestOpen.value,
      alwaysVisible: !stuck.value,
    })
    if (decision === 'show' && !barVisible.value) barVisible.value = true
    else if (decision === 'hide' && barVisible.value) barVisible.value = false

    syncTierByBinarySearch(y)

    const p = docScrollRange > 0 ? Math.min(1, Math.max(0, y / docScrollRange)) : 0
    if (progressEl.value) progressEl.value.style.transform = `scaleX(${p})`
  })
}

function onDocDown(e: MouseEvent) {
  let closed = false
  const target = e.target as Element | null
  if (target?.closest('.v4-filter-sheet, .v4-filter-backdrop')) {
    closedFromOutside = false
    return
  }
  if (wrapRef.value && !wrapRef.value.contains(e.target as Node)) {
    tierOpen.value = false
    suggestOpen.value = false
    if (panelOpen.value) {
      panelOpen.value = false
      closed = true
    }
  }
  closedFromOutside = closed
}

function togglePanel(source: 'fab' | 'bar' = 'bar') {
  if (panelOpen.value) {
    panelOpen.value = false
    return
  }
  if (source === 'fab' && closedFromOutside) {
    closedFromOutside = false
    return
  }
  closedFromOutside = false
  barVisible.value = true
  tierOpen.value = false
  suggestOpen.value = false
  panelOpen.value = true
}

function focusSearch() {
  panelOpen.value = false
  tierOpen.value = false
  searchFocus.value = true
  barVisible.value = true
  ctx.search.prewarm?.()
  if (draft.value.trim()) suggestOpen.value = true
  const doFocus = () => {
    const el = inputRef.value
    if (!el) return
    el.focus({ preventScroll: true })
    if (el.value) el.select()
  }
  void nextTick(() => {
    doFocus()
    requestAnimationFrame(() => {
      if (document.activeElement !== inputRef.value) doFocus()
    })
  })
}

function selectTier(name: string) {
  tierOpen.value = false
  ctx.jumpTier(name)
}

const specialLabel = computed(() => {
  switch (special.value) {
    case 'hasLink': return t('hasLink')
    case 'hasDesc': return t('hasDesc')
    case 'isNew': return t('isNew')
    case 'noLinkNoDesc': return t('needComplete')
    default: return ''
  }
})

watch(scatter, (on) => {
  if (on) tierOpen.value = false
})
watch(() => ctx.tierBands.value, () => {
  updateScrollMetrics()
  syncTierByBinarySearch(window.scrollY)
})
watch(scatter, () => syncTierByBinarySearch(window.scrollY))

useEventListener(window, 'scroll', requestScrollFrame, { passive: true })
useEventListener(window, 'resize', updateScrollMetrics, { passive: true })
useEventListener(window, 'mousemove', onMouseMove, { passive: true })
useEventListener(document, 'mousedown', onDocDown)

onMounted(() => {
  updateScrollMetrics()
  if (sentinelRef.value && typeof IntersectionObserver === 'function') {
    sentinelObs = new IntersectionObserver(
      (entries) => {
        const entry = entries[0]
        if (!entry) return
        const isStuck = !entry.isIntersecting && entry.boundingClientRect.top <= 12
        if (isStuck && !stuck.value) {
          tierOpen.value = false
          if (!isNarrow.value) panelOpen.value = false
        }
        if (stuck.value !== isStuck) stuck.value = isStuck
      },
      { rootMargin: '-12px 0px 0px 0px', threshold: 0 },
    )
    sentinelObs.observe(sentinelRef.value)
  }
  requestScrollFrame()
})

onBeforeUnmount(() => {
  if (metricsRaf) cancelAnimationFrame(metricsRaf)
  sentinelObs?.disconnect()
  sentinelObs = null
})

function closeDropdowns(): boolean {
  let did = false
  if (panelOpen.value) { panelOpen.value = false; did = true }
  if (tierOpen.value) { tierOpen.value = false; did = true }
  if (suggestOpen.value) { suggestOpen.value = false; did = true }
  return did
}

defineExpose({ togglePanel, focusSearch, closeDropdowns, panelOpen })
</script>

<template>
  <div ref="sentinelRef" class="v4-nav-sentinel" aria-hidden="true" />
  <div
    ref="wrapRef"
    class="v4-navwrap"
    :class="{ 'is-stuck': stuck, 'is-hidden': !barVisible, 'is-panel-open': panelOpen }"
  >
    <nav class="v4-nav" :aria-label="t('filter')">
      <div class="v4-nav-tier">
        <button
          type="button"
          class="v4-nav-tool v4-nav-tierbtn"
          :class="{ 'is-open': tierOpen }"
          :disabled="!!scatter"
          :aria-expanded="tierOpen"
          @click.stop="tierOpen = !tierOpen; if (tierOpen) { panelOpen = false; suggestOpen = false }"
        >
          <span class="v4-nav-tierlabel">{{ curTierText }}</span>
          <ChevronDown v-if="!scatter" :size="13" :stroke-width="2" class="v4-nav-chev" aria-hidden="true" />
        </button>
        <transition name="v4-tier-fade">
          <div v-if="tierOpen && !scatter" class="v4-nav-tierlist no-scrollbar">
            <button
              v-for="name in ds.tierOrder"
              :key="name"
              type="button"
              class="v4-nav-tieritem"
              :class="{ on: !atTop && name === curTier }"
              @click="selectTier(name)"
            >
              <span>{{ tierDisplayName(name) }}</span>
              <span class="v4-nav-tiern">{{ ctx.filter.value.tierMatchCounts.get(name) ?? 0 }}</span>
            </button>
          </div>
        </transition>
      </div>

      <span class="v4-nav-sep" aria-hidden="true" />

      <div class="v4-nav-search">
        <Search :size="15" :stroke-width="2" class="shrink-0 opacity-45" aria-hidden="true" />
        <input
          ref="inputRef"
          class="v4-nav-input"
          type="text"
          role="combobox"
          :value="draft"
          :aria-expanded="suggestOpen && draft.trim().length > 0"
          aria-controls="v4-suggest"
          :aria-activedescendant="suggestOpen && suggestIdx >= 0 ? 'v4-opt-' + suggestIdx : undefined"
          :placeholder="t('search')"
          autocomplete="off"
          spellcheck="false"
          :aria-label="t('search')"
          @input="onSearchInput"
          @compositionstart="onCompositionStart"
          @compositionend="onCompositionEnd"
          @focus="onSearchFocus"
          @blur="onSearchBlur"
          @keydown="onSearchKey"
        />
        <button
          v-if="draft || query"
          type="button"
          class="v4-nav-clear"
          :title="t('v4CmdClearSearch')"
          :aria-label="t('v4CmdClearSearch')"
          @mousedown.prevent
          @click="clearDraftOrFilter"
        >
          <X :size="13" :stroke-width="2.2" aria-hidden="true" />
        </button>
        <span v-if="countText" class="v4-nav-count" aria-live="polite">{{ countText }}</span>
        <div class="v4-search-modes v4-nav-hide-sm" @mousedown.prevent>
          <button
            type="button"
            class="v4-mode-chip"
            :class="{ 'is-alt': scope === 'title' }"
            :aria-pressed="scope === 'full'"
            @click="setSearchMode(scope === 'full' ? 'title' : 'full')"
          >{{ scope === 'full' ? t('searchFullText') : t('searchTitleOnly') }}</button>
          <button
            type="button"
            class="v4-mode-chip"
            :class="{ 'is-alt': fuzzy === 'exact' }"
            :aria-pressed="fuzzy === 'fuzzy'"
            @click="setSearchFuzzyMode(fuzzy === 'fuzzy' ? 'exact' : 'fuzzy')"
          >{{ fuzzy === 'fuzzy' ? t('searchFuzzy') : t('searchExact') }}</button>
        </div>
        <div v-if="canStepMatch" class="v4-nav-stepper" role="group" :aria-label="t('v4CmdStepGroupAria')">
          <button
            type="button"
            class="v4-step-btn"
            :title="t('v4CmdPrevMatch')"
            :aria-label="t('v4CmdPrevMatch')"
            @click="ctx.stepMatch(-1)"
          >
            <ChevronUp :size="13" :stroke-width="2.2" aria-hidden="true" />
          </button>
          <button
            type="button"
            class="v4-step-btn"
            :title="t('v4CmdNextMatch')"
            :aria-label="t('v4CmdNextMatch')"
            @click="ctx.stepMatch(1)"
          >
            <ChevronDown :size="13" :stroke-width="2.2" aria-hidden="true" />
          </button>
        </div>
        <span v-else-if="!draft && !coarse" class="v4-nav-kbd" aria-hidden="true">{{ kbdHint }}</span>

        <transition name="v4-tier-fade">
          <div
            v-if="suggestOpen && draft.trim()"
            id="v4-suggest"
            class="v4-nav-suggest no-scrollbar"
            :class="{ 'is-pending': !suggestSettled }"
            role="listbox"
          >
            <div class="v4-sug-modes-sm" @mousedown.prevent>
              <button
                type="button"
                class="v4-mode-chip"
                :class="{ 'is-alt': scope === 'title' }"
                :aria-pressed="scope === 'full'"
                @click="setSearchMode(scope === 'full' ? 'title' : 'full')"
              >{{ scope === 'full' ? t('searchFullText') : t('searchTitleOnly') }}</button>
              <button
                type="button"
                class="v4-mode-chip"
                :class="{ 'is-alt': fuzzy === 'exact' }"
                :aria-pressed="fuzzy === 'fuzzy'"
                @click="setSearchFuzzyMode(fuzzy === 'fuzzy' ? 'exact' : 'fuzzy')"
              >{{ fuzzy === 'fuzzy' ? t('searchFuzzy') : t('searchExact') }}</button>
            </div>
            <p v-if="suggestFuzzy && rows.length" class="v4-sughint">
              {{ suggestMixed ? t('searchFuzzyMixedHint') : t('searchFuzzyHint') }}
            </p>
            <button
              v-for="(row, i) in rows"
              :id="'v4-opt-' + i"
              :key="row.id"
              type="button"
              class="v4-sugrow"
              :class="{ on: i === suggestIdx }"
              role="option"
              :aria-selected="i === suggestIdx"
              @mousedown.prevent
              @click="chooseRow(row)"
              @mousemove="suggestIdx = i"
            >
              <span class="v4-sugtitle">
                <template v-for="(seg, si) in splitHighlight(row.title)" :key="si">
                  <mark v-if="seg.hit" class="v4-sughl"><MirrorText :text="seg.text" /></mark>
                  <MirrorText v-else :text="seg.text" />
                </template>
              </span>
              <span class="v4-sugcat">{{ row.category }}</span>
              <span v-if="row.snippet" class="v4-sugsnip">
                <template v-for="(seg, si) in splitHighlight(row.snippet)" :key="si">
                  <mark v-if="seg.hit" class="v4-sughl">{{ seg.text }}</mark>
                  <template v-else>{{ seg.text }}</template>
                </template>
              </span>
            </button>

            <button v-if="suggestSwitchToFuzzy" type="button" class="v4-sugswitch" @mousedown.prevent @click="switchToFuzzy">
              <span>{{ t('searchTryFuzzy') }}</span>
              <span class="v4-sugswitch-go" aria-hidden="true">→</span>
            </button>
            <p v-else-if="!rows.length && suggestSettled" class="v4-sugempty">{{ t('noResults') }}</p>

            <div v-if="suggestSettled && suggestTotal > 0" class="v4-sugfoot">
              <button
                type="button"
                class="v4-sugapply"
                :class="{ 'is-active': suggestMatchesCommitted }"
                @mousedown.prevent
                @click="commitToWall"
              >
                <span>{{ suggestMatchesCommitted ? t('v4CmdAppliedToWall') : t('v4CmdApplyToWall').replace('{count}', String(suggestTotal)) }}</span>
                <span v-if="!coarse" class="v4-sugapply-k" aria-hidden="true">Shift+Enter</span>
              </button>
            </div>
          </div>
        </transition>
      </div>

      <div class="v4-nav-tools">
        <button
          type="button"
          class="v4-nav-tool v4-nav-filterbtn"
          :class="{ on: panelOpen, 'has-active': hasActive, 'has-badge': activeFilterCount > 0 }"
          :aria-expanded="panelOpen"
          :aria-label="t('filter')"
          @click="togglePanel('bar')"
        >
          <SlidersHorizontal :size="14" :stroke-width="2" class="shrink-0" aria-hidden="true" />
          <span class="v4-nav-filterlabel">{{ t('filter') }}</span>
          <span v-if="activeFilterCount > 0" class="v4-nav-badge">{{ activeFilterCount }}</span>
        </button>
      </div>

      <span v-show="showProg" ref="progressEl" class="v4-nav-progress" aria-hidden="true" />

      <!-- 筛选面板根节点是 Teleport，不能包在 Transition 里；入场动画由面板自身 CSS 提供 -->
      <V4FilterPanel v-if="panelOpen" @close="panelOpen = false" />
    </nav>

    <transition name="v4-expand">
      <div v-if="hasActive && !panelOpen && !suggestOpen" class="v4-bar-active">
        <button v-if="query" type="button" class="v4-chip" @click="setSearchQuery('')">
          <span class="truncate max-w-[120px]">“{{ query }}”</span>
          <span class="v4-chip-x" aria-hidden="true">×</span>
        </button>
        <button v-for="cat in cats" :key="cat" type="button" class="v4-chip" @click="toggleCategory(cat)">
          <span
            v-if="cb"
            class="v4-cmark"
            :class="'cm-' + (catShapes.get(cat) ?? 0)"
            :style="{ '--mark-color': ds.categoryColors[cat] || ds.defaultColor }"
            aria-hidden="true"
          />
          <span v-else class="v4-chip-dot" :style="{ backgroundColor: ds.categoryColors[cat] || ds.defaultColor }" />
          <span>{{ cat }}</span><span class="v4-chip-x" aria-hidden="true">×</span>
        </button>
        <button v-for="tag in tags" :key="tag" type="button" class="v4-chip" @click="toggleTag(tag)">
          <span class="opacity-60">{{ tag }}</span><span>{{ ds.tagMap[tag] || tag }}</span>
          <span class="v4-chip-x" aria-hidden="true">×</span>
        </button>
        <button v-if="specialLabel" type="button" class="v4-chip" @click="setSpecialFilter('all')">
          <span>{{ specialLabel }}</span><span class="v4-chip-x" aria-hidden="true">×</span>
        </button>
        <button v-if="favOnly" type="button" class="v4-chip" @click="setFavFilter(false)">
          <span>★ {{ t('favorite') }}</span><span class="v4-chip-x" aria-hidden="true">×</span>
        </button>
        <button v-if="unreadOnly" type="button" class="v4-chip" @click="setUnreadOnly(false)">
          <span>{{ t('v4CmdUnread') }}</span><span class="v4-chip-x" aria-hidden="true">×</span>
        </button>
        <span
          v-if="(query || cats.length || tags.length || specialLabel || favOnly || unreadOnly) && (hideCats.length || hideTags.length)"
          class="v4-chip-sep"
          aria-hidden="true"
        />
        <button v-for="cat in hideCats" :key="'h' + cat" type="button" class="v4-chip v4-chip-off" @click="hideCategory(cat)">
          <span class="v4-chip-ban" aria-hidden="true">{{ t('v4fpExclude') }}</span>
          <span
            v-if="cb"
            class="v4-cmark opacity-45"
            :class="'cm-' + (catShapes.get(cat) ?? 0)"
            :style="{ '--mark-color': ds.categoryColors[cat] || ds.defaultColor }"
            aria-hidden="true"
          />
          <span v-else class="v4-chip-dot opacity-35" :style="{ backgroundColor: ds.categoryColors[cat] || ds.defaultColor }" />
          <span class="v4-chip-strike">{{ cat }}</span><span class="v4-chip-x" aria-hidden="true">×</span>
        </button>
        <button v-for="tag in hideTags" :key="'h' + tag" type="button" class="v4-chip v4-chip-off" @click="hideTag(tag)">
          <span class="v4-chip-ban" aria-hidden="true">{{ t('v4fpExclude') }}</span>
          <span class="v4-chip-strike">{{ ds.tagMap[tag] || tag }}</span>
          <span class="v4-chip-x" aria-hidden="true">×</span>
        </button>
        <button type="button" class="v4-chip v4-chip-clear" @click="resetFilters()">{{ t('clearAll') }}</button>
      </div>
    </transition>
  </div>
</template>

<style scoped>
.v4-nav-filterbtn {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.35rem;
}
.v4-nav-filterbtn::before {
  content: '';
  position: absolute;
  inset: -4px;
}
</style>

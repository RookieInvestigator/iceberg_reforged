<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useMediaQuery } from '@vueuse/core'
import { BookmarkPlus, Check, ChevronDown, Copy, Search, Shuffle, Trash2, X } from '@lucide/vue'
import { useI18n } from '../../lib/useI18n'
import { lockOverlay } from '../../lib/overlayLock'
import { tierDisplayName } from '../../lib/iceberg/tierDisplay'
import { V4_CTX_KEY } from '../../lib/v4/keys'
import { matchTagQuery } from '../../lib/v4/bitsetFilter'
import {
  activeCategories, activeTags, tagFilterMode, hiddenCategories, hiddenTags,
  specialFilter, favFilter, v4UnreadOnly, v4FilterPickMode, v4FilterOnlyMatched,
  v4FilterPresets, BUILTIN_FILTER_PRESETS, saveFilterPreset, deleteFilterPreset,
  applyFilterPreset, formatFilterMarkdown, hasActiveFilterAtom, resetFilters,
  searchMode, searchFuzzyMode, colorblindMode, readSet,
  toggleCategory, toggleTag, hideCategory, hideTag,
  type V4FilterPreset,
} from '../../lib/v4/store'

const emit = defineEmits<{ close: [] }>()

const _ctx = inject(V4_CTX_KEY)
if (!_ctx) throw new Error('[V4FilterPanel] 缺少 V4_CTX_KEY')
const ctx = _ctx

const { t } = useI18n()
const isMobileSheet = useMediaQuery('(max-width: 767px)')

const cats = activeCategories
const tags = activeTags
const tagMode = tagFilterMode
const hideCats = hiddenCategories
const hideTags = hiddenTags
const special = specialFilter
const favOnly = favFilter
const unreadOnly = v4UnreadOnly
const pickMode = v4FilterPickMode
const onlyMatched = v4FilterOnlyMatched
const presets = v4FilterPresets
const sMode = searchMode
const fMode = searchFuzzyMode
const cb = colorblindMode
const hasActive = hasActiveFilterAtom
const setTagFilterMode = tagFilterMode.set
const setSpecialFilter = specialFilter.set
const setFavFilter = favFilter.set
const setUnreadOnly = v4UnreadOnly.set
const setPickMode = v4FilterPickMode.set
const setOnlyMatched = v4FilterOnlyMatched.set
const setSearchMode = searchMode.set
const setSearchFuzzyMode = searchFuzzyMode.set

const tagQuery = ref('')
const savingPreset = ref(false)
const presetName = ref('')
const presetErr = ref('')
const presetInputRef = ref<HTMLInputElement | null>(null)
const copiedMd = ref(false)
const showTierDist = ref(false)
const showPresets = ref(false)
let copiedTimer = 0

const ds = computed(() => ctx.dataset.value)
const liveCatCounts = computed(() => ctx.filter.value.catCounts)
const liveTagCounts = computed(() => ctx.filter.value.tagCounts)
const totalItems = computed(() => ds.value.items.length)
const matchedTotal = computed(() => (ctx.isFiltered.value ? ctx.filter.value.total : ds.value.items.length))

const reads = readSet
const readTotal = computed(() => {
  const items = ds.value.items
  const set = reads.value
  let n = 0
  for (let i = 0; i < items.length; i++) {
    if (set.has(items[i].id)) n++
  }
  return n
})
const unreadTotal = computed(() => Math.max(0, totalItems.value - readTotal.value))

function openRandomUnread() {
  const items = ds.value.items
  const set = reads.value
  const vis = ctx.filter.value.visible
  const filteredPool: string[] = []
  const allPool: string[] = []
  for (let i = 0; i < items.length; i++) {
    const id = items[i].id
    if (set.has(id)) continue
    allPool.push(id)
    if (!vis || vis.has(id)) filteredPool.push(id)
  }
  const pool = filteredPool.length > 0 ? filteredPool : allPool
  if (!pool.length) {
    ctx.toast(t('v4fpAllReadToast'))
    return
  }
  const pick = pool[Math.floor(Math.random() * pool.length)]
  if (isMobileSheet.value) emit('close')
  ctx.openEntryDialog(pick)
}

const catShapes = ctx.catShapes
const catSet = computed(() => new Set(cats.value))
const hideCatSet = computed(() => new Set(hideCats.value))
const tagSet = computed(() => new Set(tags.value))
const hideTagSet = computed(() => new Set(hideTags.value))

/** 分类列表：保持固定顺序不因点击筛选重排；开启「仅看命中」时原地隐藏零命中未选项 */
const catList = computed(() => {
  const raw = Object.entries(ds.value.categoryColors)
  if (!onlyMatched.value) return raw
  return raw.filter(([name]) =>
    catSet.value.has(name) || hideCatSet.value.has(name) || (liveCatCounts.value[name] ?? 0) > 0,
  )
})

const matchedTagSet = computed(() => {
  const q = tagQuery.value.trim()
  if (!q) return new Set<string>()
  return matchTagQuery(ctx.bitsetIndex.value, q)
})

/** 标签列表：保持固定顺序不因点击筛选重排；开启「仅看命中」时原地隐藏非命中未选项 */
const tagList = computed(() => {
  const raw = Object.entries(ds.value.tagMap).filter(([e]) => (ds.value.facetTags[e] || 0) > 0)
  if (!onlyMatched.value) return raw
  const hasQ = tagQuery.value.trim().length > 0
  const mSet = matchedTagSet.value
  return raw.filter(([emoji]) =>
    tagSet.value.has(emoji)
    || hideTagSet.value.has(emoji)
    || (hasQ ? mSet.has(emoji) : (liveTagCounts.value[emoji] ?? 0) > 0),
  )
})

const tierBars = computed(() => {
  const order = ds.value.tierOrder
  const matchMap = ctx.filter.value.tierMatchCounts
  const rows = order.map((tier) => {
    const total = ds.value.tiers[tier]?.length ?? 0
    const count = matchMap.get(tier) ?? 0
    const pct = total > 0 ? Math.min(100, Math.round((count / total) * 100)) : 0
    return {
      tier,
      label: tierDisplayName(tier),
      count,
      total,
      pct,
    }
  })
  return rows
})

function onPickCategory(cat: string) {
  if (pickMode.value === 'exclude') {
    if (catSet.value.has(cat)) toggleCategory(cat)
    hideCategory(cat)
  } else {
    if (hideCatSet.value.has(cat)) hideCategory(cat)
    toggleCategory(cat)
  }
}

function onPickTag(emoji: string) {
  if (pickMode.value === 'exclude') {
    if (tagSet.value.has(emoji)) toggleTag(emoji)
    hideTag(emoji)
  } else {
    if (hideTagSet.value.has(emoji)) hideTag(emoji)
    toggleTag(emoji)
  }
}

function onTagSearchKey(e: KeyboardEvent) {
  if (e.key === 'Escape' && tagQuery.value) {
    e.stopPropagation()
    tagQuery.value = ''
    return
  }
  if (e.key === 'Enter' && tagQuery.value.trim()) {
    e.preventDefault()
    const matches = Array.from(matchedTagSet.value)
    if (matches.length === 1) {
      onPickTag(matches[0])
      tagQuery.value = ''
      return
    }
    const q = tagQuery.value.trim().toLowerCase()
    const exact = tagList.value.find(([emoji, name]) => emoji === q || name.toLowerCase() === q)
    if (exact) {
      onPickTag(exact[0])
      tagQuery.value = ''
    }
  }
}

function catCls(name: string): string {
  if (hideCatSet.value.has(name)) return 'is-off'
  if (catSet.value.has(name)) return 'is-on'
  return (liveCatCounts.value[name] ?? 0) === 0 ? 'is-zero' : ''
}

function tagCls(emoji: string): string {
  if (hideTagSet.value.has(emoji)) return 'is-off'
  if (tagSet.value.has(emoji)) return 'is-on'
  return (liveTagCounts.value[emoji] ?? 0) === 0 ? 'is-zero' : ''
}

const specialPills: Array<{ key: string; labelKey: string }> = [
  { key: 'hasLink', labelKey: 'hasLink' },
  { key: 'hasDesc', labelKey: 'hasDesc' },
  { key: 'isNew', labelKey: 'isNew' },
  { key: 'noLinkNoDesc', labelKey: 'needComplete' },
]

function onJumpTierFromHistogram(tier: string) {
  ctx.jumpTier(tier)
  if (isMobileSheet.value) emit('close')
}

function startSavePreset() {
  if (!hasActive.value) return
  presetErr.value = ''
  presetName.value = ''
  savingPreset.value = true
  nextTick(() => presetInputRef.value?.focus())
}

function cancelSavePreset() {
  savingPreset.value = false
  presetErr.value = ''
  presetName.value = ''
}

function confirmSavePreset() {
  const res = saveFilterPreset(presetName.value)
  if (!res.ok) {
    presetErr.value = res.error
    return
  }
  savingPreset.value = false
  presetName.value = ''
  presetErr.value = ''
  ctx.toast(t('v4PresetSavedToast').replace('{name}', res.preset.name))
}

function onUsePreset(p: V4FilterPreset) {
  applyFilterPreset(p)
  ctx.toast(t('v4PresetAppliedToast').replace('{name}', p.labelKey ? t(p.labelKey) : p.name))
}

async function exportMarkdown() {
  const ids = ctx.filter.value.visibleOrder
  if (!ids.length) {
    ctx.toast(t('v4ExportEmptyToast'))
    return
  }
  const md = formatFilterMarkdown(ds.value, ids)
  try {
    await navigator.clipboard.writeText(md)
    copiedMd.value = true
    window.clearTimeout(copiedTimer)
    copiedTimer = window.setTimeout(() => { copiedMd.value = false }, 1800)
    ctx.toast(t('v4ExportCopiedToast').replace('{count}', String(ids.length)))
  } catch {
    const ta = document.createElement('textarea')
    ta.value = md
    ta.style.position = 'fixed'
    ta.style.opacity = '0'
    document.body.appendChild(ta)
    ta.select()
    const ok = document.execCommand('copy')
    ta.remove()
    ctx.toast(ok ? t('v4ExportCopiedToast').replace('{count}', String(ids.length)) : t('v4ExportCopyFailToast'))
  }
}

// ── 移动端底部抽屉锁定滚动与下拉关闭手势 ──
const sheetRef = ref<HTMLElement | null>(null)
let unlockOverlay: (() => void) | null = null
let dragStartY = 0
let dragOffsetY = 0
let dragActive = false
let dragRaf = 0

function syncLock() {
  if (isMobileSheet.value) {
    if (!unlockOverlay) unlockOverlay = lockOverlay()
  } else if (unlockOverlay) {
    unlockOverlay()
    unlockOverlay = null
  }
}

watch(isMobileSheet, syncLock)

function onSheetTouchStart(e: TouchEvent, fromHead = false) {
  if (!isMobileSheet.value || e.touches.length !== 1) return
  if (fromHead) {
    const target = e.target as HTMLElement | null
    if (target?.closest('button, input, a, [role="button"]')) return
  }
  dragActive = true
  dragStartY = e.touches[0].clientY
  dragOffsetY = 0
}
function onSheetTouchMove(e: TouchEvent) {
  if (!dragActive || !isMobileSheet.value || e.touches.length !== 1) return
  dragOffsetY = Math.max(0, e.touches[0].clientY - dragStartY)
  if (dragOffsetY <= 6) return
  if (!dragRaf && sheetRef.value) {
    dragRaf = requestAnimationFrame(() => {
      dragRaf = 0
      if (!sheetRef.value || !dragActive) return
      sheetRef.value.style.transition = 'none'
      sheetRef.value.style.transform = `translate3d(0, ${dragOffsetY}px, 0)`
    })
  }
}
function onSheetTouchEnd() {
  if (!dragActive) return
  dragActive = false
  if (dragRaf) {
    cancelAnimationFrame(dragRaf)
    dragRaf = 0
  }
  if (!isMobileSheet.value) return
  if (sheetRef.value) {
    sheetRef.value.style.transition = ''
    sheetRef.value.style.transform = ''
  }
  if (dragOffsetY > 72) emit('close')
  dragOffsetY = 0
}

onMounted(syncLock)
onBeforeUnmount(() => {
  window.clearTimeout(copiedTimer)
  if (dragRaf) cancelAnimationFrame(dragRaf)
  if (unlockOverlay) {
    unlockOverlay()
    unlockOverlay = null
  }
})
</script>

<template>
  <Teleport to="body" :disabled="!isMobileSheet">
    <div class="v4fp-root" :class="{ 'is-sheet-mode': isMobileSheet }">
      <div
        v-if="isMobileSheet"
        class="v4-filter-backdrop"
        aria-hidden="true"
        @click="emit('close')"
      />
      <div
        ref="sheetRef"
        class="v4-nav-panel no-scrollbar"
        :class="{ 'v4-filter-sheet': isMobileSheet, 'is-exclude-mode': pickMode === 'exclude' }"
        role="dialog"
        :aria-modal="isMobileSheet || undefined"
        :aria-label="t('filter')"
      >
      <!-- 移动端拖拽抓手（与 V4EntryDialog 复用） -->
      <div
        v-if="isMobileSheet"
        class="v4-sheet-handle-wrap"
        @touchstart.passive="onSheetTouchStart"
        @touchmove.passive="onSheetTouchMove"
        @touchend="onSheetTouchEnd"
        @touchcancel="onSheetTouchEnd"
      >
        <div class="sheet-handle" />
      </div>

      <!-- 简洁单行顶栏 -->
      <header
        class="v4fp-head"
        @touchstart.passive="onSheetTouchStart($event, true)"
        @touchmove.passive="onSheetTouchMove"
        @touchend="onSheetTouchEnd"
        @touchcancel="onSheetTouchEnd"
      >
        <div class="v4fp-title-wrap">
          <h2 class="v4fp-title">{{ t('filter') }}</h2>
          <span class="v4fp-ratio">
            <span class="v4fp-ratio-n">{{ matchedTotal }}</span> / {{ totalItems }}
          </span>
        </div>

        <div class="v4fp-head-ctrl">
          <template v-if="!isMobileSheet">
            <div class="v4-seg" role="group" :aria-label="t('v4fpPickModeAria')">
              <button
                type="button"
                class="v4-seg-btn is-accent"
                :class="{ 'is-on': pickMode === 'include' }"
                :aria-pressed="pickMode === 'include'"
                @click="setPickMode('include')"
              >{{ t('v4fpInclude') }}</button>
              <button
                type="button"
                class="v4-seg-btn is-danger"
                :class="{ 'is-on': pickMode === 'exclude' }"
                :aria-pressed="pickMode === 'exclude'"
                @click="setPickMode('exclude')"
              >{{ t('v4fpExclude') }}</button>
            </div>

            <button
              type="button"
              class="v4-ctrl-btn"
              :class="{ 'is-on': onlyMatched }"
              :aria-pressed="onlyMatched"
              @click="setOnlyMatched(!onlyMatched)"
            >{{ t('v4fpOnlyMatched') }}</button>

            <button
              v-if="hasActive"
              type="button"
              class="v4fp-link-clear"
              @click="resetFilters()"
            >{{ t('clearAll') }}</button>
          </template>

          <button
            v-else
            type="button"
            class="v4-icon-btn"
            :aria-label="t('close')"
            @click="emit('close')"
          >
            <X :size="20" :stroke-width="2" />
          </button>
        </div>
      </header>

      <div class="v4fp-scroll no-scrollbar">
        <!-- 移动端单行模式栏 -->
        <div v-if="isMobileSheet" class="v4fp-toolbar">
          <div class="v4-seg" role="group" :aria-label="t('v4fpPickModeAria')">
            <button
              type="button"
              class="v4-seg-btn is-accent"
              :class="{ 'is-on': pickMode === 'include' }"
              :aria-pressed="pickMode === 'include'"
              @click="setPickMode('include')"
            >{{ t('v4fpInclude') }}</button>
            <button
              type="button"
              class="v4-seg-btn is-danger"
              :class="{ 'is-on': pickMode === 'exclude' }"
              :aria-pressed="pickMode === 'exclude'"
              @click="setPickMode('exclude')"
            >{{ t('v4fpExclude') }}</button>
          </div>

          <button
            type="button"
            class="v4-ctrl-btn"
            :class="{ 'is-on': onlyMatched }"
            :aria-pressed="onlyMatched"
            @click="setOnlyMatched(!onlyMatched)"
          >{{ t('v4fpOnlyMatched') }}</button>
        </div>

        <!-- 分类 -->
        <section class="v4-bar-group">
          <div class="v4-bar-hrow">
            <h3 class="v4-sec-title">{{ t('categories') }}</h3>
            <span v-if="pickMode === 'exclude'" class="v4fp-mode-hint">{{ t('v4fpExcludeModeHint') }}</span>
            <span v-else class="v4fp-mode-hint v4fp-mode-hint-desk">{{ t('v4fpRightClickExclude') }}</span>
          </div>
          <div class="v4-bar-grid">
            <button
              v-for="[cat, color] in catList"
              :key="cat"
              type="button"
              class="v4-ctrl-btn v4-bar-pill"
              :class="catCls(cat)"
              :title="cat"
              :aria-pressed="cats.includes(cat)"
              @click="onPickCategory(cat)"
              @contextmenu.prevent="hideCategory(cat)"
            >
              <span
                v-if="cb"
                class="v4-cmark"
                :class="'cm-' + (catShapes.get(cat) ?? 0)"
                :style="{ '--mark-color': color }"
                aria-hidden="true"
              />
              <span v-else class="v4-bar-cdot" :style="{ backgroundColor: color }" />
              <span>{{ cat }}</span>
              <span class="v4-bar-n">{{ liveCatCounts[cat] ?? 0 }}</span>
            </button>
          </div>
        </section>

        <!-- 标签 -->
        <section class="v4-bar-group">
          <div class="v4-bar-hrow">
            <div class="v4-bar-hrow-left">
              <h3 class="v4-sec-title">{{ t('tags') }}</h3>
            </div>
            <div class="v4-bar-hrow-right">
              <div class="v4-tag-search">
                <Search :size="12" :stroke-width="2" class="shrink-0 opacity-50" aria-hidden="true" />
                <input
                  v-model="tagQuery"
                  type="text"
                  class="v4-tag-search-input"
                  :placeholder="t('filterTagSearchPlaceholder')"
                  :aria-label="t('filterTagSearchPlaceholder')"
                  autocomplete="off"
                  spellcheck="false"
                  @keydown="onTagSearchKey"
                />
                <button
                  v-if="tagQuery"
                  type="button"
                  class="v4-tag-search-clear"
                  :aria-label="t('clearAll')"
                  @click="tagQuery = ''"
                >×</button>
              </div>
              <div class="v4-seg" role="group" :aria-label="t('v4fpTagLogicTitle')">
                <button
                  type="button"
                  class="v4-seg-btn"
                  :class="{ 'is-on': tagMode === 'OR' }"
                  :aria-pressed="tagMode === 'OR'"
                  @click="setTagFilterMode('OR')"
                >OR</button>
                <button
                  type="button"
                  class="v4-seg-btn"
                  :class="{ 'is-on': tagMode === 'AND' }"
                  :aria-pressed="tagMode === 'AND'"
                  @click="setTagFilterMode('AND')"
                >AND</button>
              </div>
            </div>
          </div>
          <div class="v4-bar-grid">
            <button
              v-for="[emoji, name] in tagList"
              :key="emoji"
              type="button"
              class="v4-ctrl-btn v4-bar-pill"
              :class="[tagCls(emoji), { 'is-match': matchedTagSet.has(emoji) }]"
              :title="name"
              :aria-pressed="tags.includes(emoji)"
              @click="onPickTag(emoji)"
              @contextmenu.prevent="hideTag(emoji)"
            >
              <span>{{ emoji }}</span><span>{{ name }}</span>
              <span class="v4-bar-n">{{ liveTagCounts[emoji] ?? 0 }}</span>
            </button>
          </div>
        </section>

        <!-- 特殊筛选（合并阅读进度提示与随机未读，去除重复控件） -->
        <section class="v4-bar-group">
          <div class="v4-bar-hrow">
            <h3 class="v4-sec-title">{{ t('special') }}</h3>
            <div v-if="totalItems > 0" class="v4fp-inline-meta">
              <span class="v4fp-read-stat">{{ readTotal }}/{{ totalItems }}</span>
              <button
                type="button"
                class="v4fp-inline-act"
                :disabled="unreadTotal === 0"
                :title="t('v4fpRandomUnreadTitle')"
                @click="openRandomUnread"
              >
                <Shuffle :size="11" :stroke-width="2" aria-hidden="true" />
                <span>{{ t('v4fpRandomUnread') }}</span>
              </button>
            </div>
          </div>
          <div class="v4-bar-grid">
            <button
              v-for="p in specialPills"
              :key="p.key"
              type="button"
              class="v4-ctrl-btn v4-bar-pill"
              :class="{ 'is-on': special === p.key }"
              @click="setSpecialFilter(special === p.key ? 'all' : p.key)"
            >{{ t(p.labelKey) }}</button>
            <button
              type="button"
              class="v4-ctrl-btn v4-bar-pill"
              :class="{ 'is-on': favOnly }"
              @click="setFavFilter(!favOnly)"
            >{{ favOnly ? '★ ' + t('unfavorite') : '☆ ' + t('favorite') }}</button>
            <button
              type="button"
              class="v4-ctrl-btn v4-bar-pill"
              :class="{ 'is-on': unreadOnly }"
              @click="setUnreadOnly(!unreadOnly)"
            >{{ t('v4fpUnreadOnly') }}</button>
          </div>
        </section>

        <!-- 移动端搜索模式（与 V4Settings 同款分段控件） -->
        <section class="v4-bar-group v4-bar-group-sm">
          <h3 class="v4-sec-title">{{ t('search') }}</h3>
          <div class="v4fp-search-pair">
            <div class="v4-seg">
              <button
                type="button"
                class="v4-seg-btn"
                :class="{ 'is-on': sMode === 'full' }"
                :aria-pressed="sMode === 'full'"
                @click="setSearchMode('full')"
              >{{ t('searchFullText') }}</button>
              <button
                type="button"
                class="v4-seg-btn"
                :class="{ 'is-on': sMode === 'title' }"
                :aria-pressed="sMode === 'title'"
                @click="setSearchMode('title')"
              >{{ t('searchTitleOnly') }}</button>
            </div>
            <div class="v4-seg">
              <button
                type="button"
                class="v4-seg-btn"
                :class="{ 'is-on': fMode === 'fuzzy' }"
                :aria-pressed="fMode === 'fuzzy'"
                @click="setSearchFuzzyMode('fuzzy')"
              >{{ t('searchFuzzy') }}</button>
              <button
                type="button"
                class="v4-seg-btn"
                :class="{ 'is-on': fMode === 'exact' }"
                :aria-pressed="fMode === 'exact'"
                @click="setSearchFuzzyMode('exact')"
              >{{ t('searchExact') }}</button>
            </div>
          </div>
        </section>

        <!-- 可折叠：层级命中分布直方图 -->
        <section v-if="tierBars.length" class="v4fp-acc">
          <button
            type="button"
            class="v4fp-acc-trigger"
            :class="{ 'is-open': showTierDist }"
            :aria-expanded="showTierDist"
            @click="showTierDist = !showTierDist"
          >
            <span class="v4-sec-title">{{ t('v4fpTierDist') }}</span>
            <span class="v4fp-acc-meta">
              <span>{{ t('v4fpClickToJump') }}</span>
              <ChevronDown :size="14" :stroke-width="2" class="v4fp-acc-chev" aria-hidden="true" />
            </span>
          </button>
          <div v-if="showTierDist" class="v4fp-hist">
            <button
              v-for="row in tierBars"
              :key="row.tier"
              type="button"
              class="v4fp-hist-row"
              :class="{ 'is-zero': row.count === 0 }"
              :title="t('v4fpTierRowTitle').replace('{label}', row.label).replace('{count}', String(row.count)).replace('{total}', String(row.total))"
              @click="onJumpTierFromHistogram(row.tier)"
            >
              <span class="v4fp-hist-name">{{ row.label }}</span>
              <span class="v4-progress-track" aria-hidden="true">
                <span class="v4-progress-fill" :style="{ transform: `scaleX(${row.pct / 100})` }" />
              </span>
              <span class="v4fp-hist-n">{{ row.count }}</span>
            </button>
          </div>
        </section>

        <!-- 可折叠：快捷方案与导出 -->
        <section class="v4fp-acc">
          <button
            type="button"
            class="v4fp-acc-trigger"
            :class="{ 'is-open': showPresets }"
            :aria-expanded="showPresets"
            @click="showPresets = !showPresets"
          >
            <span class="v4-sec-title">{{ t('v4fpQuickPresets') }}</span>
            <span class="v4fp-acc-meta">
              <span v-if="presets.length">{{ presets.length }}</span>
              <ChevronDown :size="14" :stroke-width="2" class="v4fp-acc-chev" aria-hidden="true" />
            </span>
          </button>

          <template v-if="showPresets">
            <div class="v4fp-preset-row">
              <button
                v-for="bp in BUILTIN_FILTER_PRESETS"
                :key="bp.id"
                type="button"
                class="v4-ctrl-btn"
                @click="onUsePreset(bp)"
              >{{ bp.labelKey ? t(bp.labelKey) : bp.name }}</button>
              <div v-for="cp in presets" :key="cp.id" class="v4fp-preset-custom">
                <button
                  type="button"
                  class="v4-ctrl-btn"
                  @click="onUsePreset(cp)"
                >{{ cp.name }}</button>
                <button
                  type="button"
                  class="v4fp-preset-del"
                  :title="t('v4PresetDeleteAria').replace('{name}', cp.name)"
                  :aria-label="t('v4PresetDeleteAria').replace('{name}', cp.name)"
                  @click="deleteFilterPreset(cp.id)"
                >
                  <Trash2 :size="11" :stroke-width="2" aria-hidden="true" />
                </button>
              </div>
            </div>

            <div class="v4fp-actions-row">
              <template v-if="savingPreset">
                <form class="v4fp-save-form" @submit.prevent="confirmSavePreset">
                  <input
                    ref="presetInputRef"
                    v-model="presetName"
                    type="text"
                    maxlength="20"
                    class="v4fp-save-input"
                    :placeholder="t('v4PresetNamePlaceholder')"
                    :aria-label="t('v4PresetNameAria')"
                    @keydown.esc.stop="cancelSavePreset"
                  />
                  <button type="submit" class="v4-ctrl-btn is-primary">{{ t('save') }}</button>
                  <button type="button" class="v4-ctrl-btn" @click="cancelSavePreset">{{ t('cancel') }}</button>
                </form>
                <span v-if="presetErr" class="v4fp-save-err">{{ presetErr }}</span>
              </template>
              <template v-else>
                <button
                  type="button"
                  class="v4-ctrl-btn"
                  :disabled="!hasActive"
                  :title="hasActive ? t('v4PresetSaveTitle') : t('v4PresetNeedFilterTitle')"
                  @click="startSavePreset"
                >
                  <BookmarkPlus :size="13" :stroke-width="2" aria-hidden="true" />
                  <span>{{ t('v4PresetSaveCurrent') }}</span>
                </button>
                <button
                  type="button"
                  class="v4-ctrl-btn"
                  :disabled="matchedTotal === 0"
                  @click="exportMarkdown"
                >
                  <Check v-if="copiedMd" :size="13" :stroke-width="2.2" aria-hidden="true" />
                  <Copy v-else :size="13" :stroke-width="2" aria-hidden="true" />
                  <span>{{ copiedMd ? t('copied') : t('v4PresetExportList') }}</span>
                </button>
              </template>
            </div>
          </template>
        </section>
      </div>

      <!-- 移动端底部固定确认栏 -->
      <footer v-if="isMobileSheet" class="v4fp-sheet-foot">
        <button
          type="button"
          class="v4-ctrl-btn v4fp-sheet-clear"
          :disabled="!hasActive"
          @click="resetFilters()"
        >{{ t('clearAll') }}</button>
        <button
          type="button"
          class="v4-ctrl-btn is-primary v4fp-sheet-apply"
          @click="emit('close')"
        >{{ t('v4fpViewResults').replace('{count}', String(matchedTotal)) }}</button>
      </footer>
      </div>
    </div>
  </Teleport>
</template>

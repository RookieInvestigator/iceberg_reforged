<script setup lang="ts">
import { computed, inject, onBeforeUnmount, onMounted, ref } from 'vue'
import BaseModal from '../modals/BaseModal.vue'
import PWAInstallButton from '../ui/PWAInstallButton.vue'
import { useI18n } from '../../lib/useI18n'
import { lang as langAtom } from '../../lib/i18nStore'
import { V4_CTX_KEY } from '../../lib/v4/keys'
import {
  fontSize, floatMode, filterMode, showRandomBtn, v4BgMode, setV4BgMode, sortMode,
  showReadMark, showNewMark, showTrail, immersiveMode, scatterMode, v2DetailSurface,
  quoteStyle, searchEngine, searchMode, searchFuzzyMode,
  colorblindMode, showFavMark, showEntryTags, showScrollProgress, reducedMotion,
  v4RenderPreset, showPerfHud, showMinimap, v4SettingsScope, v4ShowTooltip, v4RandomMode,
  showWallVignette, showWallBlur, v4UnreadOnly, readItems, readSet, v4AlwaysPlayIntro,
  applySimpleMode, applyStandardMode, applyUltraMode, resetV4Settings,
  flushPersistedWrites, cancelPersistedWrites,
  v4Density, v4Align, favCount, readCount,
} from '../../lib/v4/store'
import {
  CLARITY_PRESETS,
  applyClarityPreset,
  matchClarityPreset,
  openV4TunerAt,
  v4Tuning,
  type V4ClarityPresetId,
} from '../../lib/v4/tuning'

const emit = defineEmits<{ close: []; toast: [msg: string] }>()
const isDev = import.meta.env.DEV
const { t } = useI18n()
const ctx = inject(V4_CTX_KEY, null)

const scope = v4SettingsScope
const isFull = computed(() => scope.value === 'full')

const fs = fontSize
const fm = floatMode
const flm = filterMode
const tooltipOn = v4ShowTooltip
const sr = showRandomBtn
const srd = showReadMark
const snw = showNewMark
const strl = showTrail
const dbg = v4BgMode
const lang = langAtom
const srt = sortMode
const sct = scatterMode
const imv = immersiveMode
const v2ds = v2DetailSurface
const qs = quoteStyle
const se = searchEngine
const sm = searchMode
const sfm = searchFuzzyMode
const dens = v4Density
const al = v4Align
const cb = colorblindMode
const favMark = showFavMark
const entryTags = showEntryTags
const progBar = showScrollProgress
const redMotion = reducedMotion
const preset = v4RenderPreset
const perfHud = showPerfHud
const minimap = showMinimap
const randMode = v4RandomMode
const wallVignette = showWallVignette
const wallBlur = showWallBlur
const alwaysIntro = v4AlwaysPlayIntro
const tuningCfg = v4Tuning
const activeClarity = computed(() => matchClarityPreset(tuningCfg.value))
const favN = favCount
const readN = readCount
const reads = readSet
const unreadOnly = v4UnreadOnly
const totalItems = computed(() => ctx?.dataset.value.items.length ?? 0)
const readTotal = computed(() => {
  const items = ctx?.dataset.value.items
  if (!items?.length) return readN.value
  const set = reads.value
  let n = 0
  for (let i = 0; i < items.length; i++) {
    if (set.has(items[i].id)) n++
  }
  return n
})
const unreadTotal = computed(() => Math.max(0, totalItems.value - readTotal.value))
const readRatio = computed(() => (totalItems.value > 0 ? Math.min(1, readTotal.value / totalItems.value) : 0))
const readPctText = computed(() => {
  if (totalItems.value <= 0) return '0%'
  const pct = (readTotal.value / totalItems.value) * 100
  if (pct > 0 && pct < 1) return `${pct.toFixed(1)}%`
  return `${Math.round(pct)}%`
})
const confirmingClearRead = ref(false)
const confirmingClearAll = ref(false)
let clearReadTimer = 0
let clearAllTimer = 0

onBeforeUnmount(() => {
  window.clearTimeout(clearReadTimer)
  window.clearTimeout(clearAllTimer)
})

function onResetReadProgress() {
  if (readN.value === 0) return
  if (!confirmingClearRead.value) {
    confirmingClearRead.value = true
    window.clearTimeout(clearReadTimer)
    clearReadTimer = window.setTimeout(() => { confirmingClearRead.value = false }, 3000)
    return
  }
  confirmingClearRead.value = false
  window.clearTimeout(clearReadTimer)
  readItems.set([])
  if (unreadOnly.value) v4UnreadOnly.set(false)
  emit('toast', t('v4SetClearedReadToast'))
}

const activePreset = computed<'simple' | 'standard' | 'ultra' | 'custom'>(() => {
  if (preset.value === 'ultra') return 'ultra'
  if (
    dbg.value === 'black'
    && fm.value === 'none'
    && flm.value === 'dim'
    && !imv.value
    && !srd.value
    && !snw.value
    && !sr.value
  ) {
    return 'simple'
  }
  if (preset.value === 'standard') return 'standard'
  return 'custom'
})

const setScope = v4SettingsScope.set
const setFontSize = fontSize.set
const setV4Density = v4Density.set
const setV4Align = v4Align.set
const setSortMode = sortMode.set
const setShowTooltip = v4ShowTooltip.set
const setShowRandomBtn = showRandomBtn.set
const setFilterMode = filterMode.set
const setSearchMode = searchMode.set
const setSearchFuzzyMode = searchFuzzyMode.set
const setSearchEngine = searchEngine.set
const setV2DetailSurface = v2DetailSurface.set
const setQuoteStyle = quoteStyle.set
const setColorblindMode = colorblindMode.set
const setReducedMotion = reducedMotion.set
const setShowTrail = showTrail.set
const setLang = langAtom.set
const setBgMode = setV4BgMode
const setShowPerfHud = showPerfHud.set
const setShowMinimap = showMinimap.set
const setV4RandomMode = v4RandomMode.set
const setShowWallVignette = showWallVignette.set
const setShowWallBlur = showWallBlur.set
const setAlwaysPlayIntro = v4AlwaysPlayIntro.set

function onSelectPreset(mode: 'simple' | 'standard' | 'ultra') {
  if (mode === 'simple') {
    v4RenderPreset.set('standard')
    applySimpleMode()
  } else if (mode === 'ultra') {
    applyUltraMode()
  } else {
    applyStandardMode()
  }
}

function onSelectClarity(id: V4ClarityPresetId) {
  applyClarityPreset(id)
}

function openClarityTuner() {
  emit('close')
  openV4TunerAt('clarity')
}

function onCaptureSnapshot() {
  void ctx?.captureSnapshot()
}

const fsOpts = ['xs', 'sm', 'md', 'lg', 'xl'] as const
const sortOpts = computed(() => [
  { key: 'default', label: t('sortDefault') },
  { key: 'title-asc', label: t('sortTitleAsc') },
  { key: 'title-desc', label: t('sortTitleDesc') },
  { key: 'category', label: t('sortCategory') },
] as const)

const isMobile = ref(false)
const showImport = ref(false)
const importText = ref('')

const perf = computed(() => (isDev ? (ctx?.perfStats.value ?? null) : null))

onMounted(() => {
  isMobile.value = window.innerWidth < 1024
})

function onResetDefaults() {
  resetV4Settings()
  emit('toast', t('settingsResetToast'))
}

function exportData() {
  flushPersistedWrites()
  const data: Record<string, string> = {}
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i)
    if (k && k.startsWith('iceberg-')) data[k] = localStorage.getItem(k) ?? ''
  }
  navigator.clipboard.writeText(JSON.stringify(data))
    .then(() => emit('toast', t('dataExport')))
    .catch(() => emit('toast', t('copyFailed')))
}

function doImport() {
  try {
    const data = JSON.parse(importText.value)
    for (const [k, v] of Object.entries(data)) {
      if (k.startsWith('iceberg-') && typeof v === 'string') localStorage.setItem(k, v)
    }
    location.reload()
  } catch {
    emit('toast', t('jsonInvalid'))
  }
}

function clearData() {
  if (!confirmingClearAll.value) {
    confirmingClearAll.value = true
    window.clearTimeout(clearAllTimer)
    clearAllTimer = window.setTimeout(() => { confirmingClearAll.value = false }, 3000)
    return
  }
  confirmingClearAll.value = false
  window.clearTimeout(clearAllTimer)
  cancelPersistedWrites()
  const keys: string[] = []
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i)
    if (k) keys.push(k)
  }
  keys.filter((k) => k.startsWith('iceberg-')).forEach((k) => localStorage.removeItem(k))
  location.reload()
}

function toggleUnreadShortcut() {
  v4UnreadOnly.set(!unreadOnly.value)
}

const wallMarkToggles = computed(() => [
  { key: 'new', label: t('v4MarkNew'), on: snw.value, toggle: () => showNewMark.set(!snw.value) },
  { key: 'read', label: t('v4MarkRead'), on: srd.value, toggle: () => showReadMark.set(!srd.value) },
  { key: 'favMark', label: t('v4MarkFav'), on: favMark.value, toggle: () => showFavMark.set(!favMark.value) },
  { key: 'entryTags', label: t('v4MarkCatEmoji'), on: entryTags.value, toggle: () => showEntryTags.set(!entryTags.value) },
])

const wallEffectToggles = computed(() => [
  { key: 'scatter', label: t('v4EffScatter'), on: sct.value, toggle: () => scatterMode.set(!sct.value) },
  { key: 'float', label: t('v4EffFloat'), on: fm.value !== 'none', toggle: () => floatMode.set(fm.value === 'none' ? 'static' : 'none') },
  { key: 'vignette', label: t('v4EffVignette'), on: wallVignette.value, toggle: () => setShowWallVignette(!wallVignette.value) },
  { key: 'blur', label: t('v4EffBlur'), on: wallBlur.value, toggle: () => setShowWallBlur(!wallBlur.value) },
  { key: 'minimap', label: t('v4EffMinimap'), on: minimap.value, toggle: () => setShowMinimap(!minimap.value) },
  { key: 'progress', label: t('v4EffProgress'), on: progBar.value, toggle: () => showScrollProgress.set(!progBar.value) },
  { key: 'immersive', label: t('v4EffImmersive'), on: imv.value, toggle: () => immersiveMode.set(!imv.value) },
])
</script>

<template>
  <BaseModal :title="t('settings')" size="lg" :showFooter="true" :mobileSheet="true" @close="emit('close')">
    <div class="v4s">
      <!-- 顶部栏：简易 / 完整 切换 + 预设 -->
      <div class="v4s-top">
        <div class="v4s-top-row">
          <div class="v4-seg v4s-seg--scope" role="tablist" :aria-label="t('v4SetScopeAria')">
            <button
              type="button"
              role="tab"
              :aria-selected="!isFull"
              class="v4-seg-btn"
              :class="{ 'is-on': !isFull }"
              @click="setScope('basic')"
            >{{ t('v4SetScopeBasic') }}</button>
            <button
              type="button"
              role="tab"
              :aria-selected="isFull"
              class="v4-seg-btn"
              :class="{ 'is-on': isFull }"
              @click="setScope('full')"
            >{{ t('v4SetScopeFull') }}</button>
          </div>
          <button type="button" class="v4s-reset-link" @click="onResetDefaults">{{ t('settingsResetDefaults') }}</button>
        </div>

        <div class="v4s-preset-row">
          <span class="v4s-preset-label">{{ t('v4SetPresetLabel') }}</span>
          <div class="v4-seg v4s-seg--preset" role="group" :aria-label="t('v4SetPresetAria')">
            <button
              type="button"
              class="v4-seg-btn is-accent"
              :class="{ 'is-on': activePreset === 'simple' }"
              @click="onSelectPreset('simple')"
            >{{ t('v4SetPresetSimple') }}</button>
            <button
              type="button"
              class="v4-seg-btn is-accent"
              :class="{ 'is-on': activePreset === 'standard' }"
              @click="onSelectPreset('standard')"
            >{{ t('v4SetPresetStandard') }}</button>
            <button
              type="button"
              class="v4-seg-btn is-accent"
              :class="{ 'is-on': activePreset === 'ultra' }"
              @click="onSelectPreset('ultra')"
            >{{ t('v4SetPresetUltra') }}</button>
          </div>
        </div>
      </div>

      <!-- 1. 浏览与阅读 -->
      <section class="v4s-sec">
        <header v-if="isFull" class="v4s-sec-head">
          <h3 class="v4-sec-title">{{ t('v4SetSecBrowse') }}</h3>
        </header>

        <div class="v4s-list">
          <div class="v4s-row">
            <div class="v4s-row-meta">
              <span class="v4s-row-label">{{ t('v4SetTooltipTitle') }}</span>
              <span class="v4s-row-desc">{{ isMobile ? t('v4SetTooltipMobileDesc') : t('v4SetTooltipDeskDesc') }}</span>
            </div>
            <button
              type="button"
              class="v4s-mini-switch"
              :class="{ 'is-on': tooltipOn }"
              :aria-pressed="tooltipOn"
              @click="setShowTooltip(!tooltipOn)"
            >
              <span>{{ tooltipOn ? t('enabled') : t('disabled') }}</span>
              <span class="v4s-switch v4s-switch--sm" aria-hidden="true"><span class="v4s-switch-knob" /></span>
            </button>
          </div>

          <div class="v4s-row">
            <div class="v4s-row-meta">
              <span class="v4s-row-label">{{ t('randomBtn') }}</span>
              <span class="v4s-row-desc">{{ sr ? t('v4SetRandomOpenDesc') : t('v4SetRandomHiddenDesc') }}</span>
            </div>
            <button
              type="button"
              class="v4s-mini-switch"
              :class="{ 'is-on': sr }"
              :aria-pressed="sr"
              @click="setShowRandomBtn(!sr)"
            >
              <span>{{ sr ? t('enabled') : t('disabled') }}</span>
              <span class="v4s-switch v4s-switch--sm" aria-hidden="true"><span class="v4s-switch-knob" /></span>
            </button>
          </div>

          <div v-if="sr" class="v4s-row">
            <div class="v4s-row-meta">
              <span class="v4s-row-label">{{ t('v4SetRandomStyleLabel') }}</span>
              <span class="v4s-row-desc">{{ randMode === 'quick' ? t('v4SetRandomQuickDesc') : t('v4SetRandomShowDesc') }}</span>
            </div>
            <div class="v4-seg v4s-seg--binary">
              <button type="button" class="v4-seg-btn" :class="{ 'is-on': randMode === 'show' }" @click="setV4RandomMode('show')">{{ t('v4SetRandomShow') }}</button>
              <button type="button" class="v4-seg-btn" :class="{ 'is-on': randMode === 'quick' }" @click="setV4RandomMode('quick')">{{ t('v4SetRandomQuick') }}</button>
            </div>
          </div>

          <div class="v4s-row">
            <div class="v4s-row-meta">
              <span class="v4s-row-label">{{ t('v4SetSurfaceTitle') }}</span>
            </div>
            <div class="v4-seg v4s-seg--binary">
              <button type="button" class="v4-seg-btn" :class="{ 'is-on': v2ds === 'dark' }" @click="setV2DetailSurface('dark')">{{ t('v2SurfaceDark') }}</button>
              <button type="button" class="v4-seg-btn" :class="{ 'is-on': v2ds === 'light' }" @click="setV2DetailSurface('light')">{{ t('v2SurfaceLight') }}</button>
            </div>
          </div>

          <template v-if="isFull">
            <div class="v4s-row">
              <div class="v4s-row-meta">
                <span class="v4s-row-label">{{ t('quoteStyle') }}</span>
              </div>
              <div class="v4-seg v4s-seg--binary">
                <button type="button" class="v4-seg-btn" :class="{ 'is-on': qs === 'corner' }" @click="setQuoteStyle('corner')">{{ t('quoteCorner') }}</button>
                <button type="button" class="v4-seg-btn" :class="{ 'is-on': qs === 'curly' }" @click="setQuoteStyle('curly')">{{ t('quoteCurly') }}</button>
              </div>
            </div>

            <div class="v4s-row is-stack-sm">
              <div class="v4s-row-meta">
                <span class="v4s-row-label">{{ t('searchEngine') }}</span>
              </div>
              <div class="v4-seg">
                <button type="button" class="v4-seg-btn" :class="{ 'is-on': se === 'baidu' }" @click="setSearchEngine('baidu')">{{ t('searchEngineBaidu') }}</button>
                <button type="button" class="v4-seg-btn" :class="{ 'is-on': se === 'google' }" @click="setSearchEngine('google')">Google</button>
                <button type="button" class="v4-seg-btn" :class="{ 'is-on': se === 'bing' }" @click="setSearchEngine('bing')">Bing</button>
              </div>
            </div>

            <div class="v4s-row">
              <div class="v4s-row-meta">
                <span class="v4s-row-label">{{ t('trailNav') }}</span>
                <span class="v4s-row-desc">{{ t('v4SetTrailDesc') }}</span>
              </div>
              <button
                type="button"
                class="v4s-mini-switch"
                :class="{ 'is-on': strl }"
                :aria-pressed="strl"
                @click="setShowTrail(!strl)"
              >
                <span>{{ strl ? t('enabled') : t('disabled') }}</span>
                <span class="v4s-switch v4s-switch--sm" aria-hidden="true"><span class="v4s-switch-knob" /></span>
              </button>
            </div>
          </template>
        </div>
      </section>

      <!-- 2. 词条墙外观 -->
      <section class="v4s-sec">
        <header v-if="isFull" class="v4s-sec-head">
          <h3 class="v4-sec-title">{{ t('v4SetSecAppearance') }}</h3>
        </header>

        <div class="v4s-list">
          <div class="v4s-row is-stack-sm">
            <div class="v4s-row-meta">
              <span class="v4s-row-label">{{ t('v4SetBgLabel') }}</span>
              <span v-if="isDev && dbg === '3d'" class="v4s-row-desc">{{ t('v4SetBg3dDesc') }}</span>
            </div>
            <div class="v4-seg">
              <button type="button" class="v4-seg-btn" :class="{ 'is-on': dbg === 'black' }" @click="setBgMode('black')">{{ t('v4BgBlack') }}</button>
              <button type="button" class="v4-seg-btn" :class="{ 'is-on': dbg === 'static' }" @click="setBgMode('static')">{{ t('bgStatic') }}</button>
              <button type="button" class="v4-seg-btn" :class="{ 'is-on': dbg === 'liquid' }" @click="setBgMode('liquid')">{{ t('bgLiquid') }}</button>
              <button v-if="isDev" type="button" class="v4-seg-btn" :class="{ 'is-on': dbg === 'ascii' }" @click="setBgMode('ascii')">{{ t('v4BgAscii') }}</button>
              <button v-if="isDev" type="button" class="v4-seg-btn" :class="{ 'is-on': dbg === '3d' }" @click="setBgMode('3d')">{{ t('v4Bg3d') }}</button>
            </div>
          </div>

          <div class="v4s-row is-stack-sm">
            <div class="v4s-row-meta">
              <span class="v4s-row-label">{{ t('fontSize') }}</span>
            </div>
            <div class="v4-seg">
              <button
                v-for="o in fsOpts"
                :key="o"
                type="button"
                class="v4-seg-btn"
                :class="{ 'is-on': fs === o }"
                @click="setFontSize(o)"
              >{{ t('font' + o.charAt(0).toUpperCase() + o.slice(1)) }}</button>
            </div>
          </div>

          <template v-if="isFull">
            <div class="v4s-row is-stack-sm">
              <div class="v4s-row-meta">
                <span class="v4s-row-label">{{ t('v4SetClarityLabel') }}</span>
                <button v-if="isDev" type="button" class="v4s-inline-link" @click="openClarityTuner">
                  {{ activeClarity ? '打开调参台 →' : '已自定义参数 →' }}
                </button>
              </div>
              <div class="v4-seg">
                <button
                  v-for="cp in CLARITY_PRESETS"
                  :key="cp.id"
                  type="button"
                  class="v4-seg-btn"
                  :class="{ 'is-on': activeClarity === cp.id }"
                  @click="onSelectClarity(cp.id)"
                >{{ t(cp.labelKey) }}</button>
              </div>
            </div>

            <div class="v4s-row is-stack-sm">
              <div class="v4s-row-meta">
                <span class="v4s-row-label">{{ t('v4SetDensityAlignLabel') }}</span>
              </div>
              <div class="v4s-pair">
                <div class="v4-seg">
                  <button type="button" class="v4-seg-btn" :class="{ 'is-on': dens === 'airy' }" @click="setV4Density('airy')">{{ t('densityAiry') }}</button>
                  <button type="button" class="v4-seg-btn" :class="{ 'is-on': dens === 'compact' }" @click="setV4Density('compact')">{{ t('densityCompact') }}</button>
                </div>
                <div class="v4-seg">
                  <button type="button" class="v4-seg-btn" :class="{ 'is-on': al === 'center' }" @click="setV4Align('center')">{{ t('alignCenter') }}</button>
                  <button type="button" class="v4-seg-btn" :class="{ 'is-on': al === 'left' }" @click="setV4Align('left')">{{ t('alignLeft') }}</button>
                </div>
              </div>
            </div>

            <div class="v4s-row is-stack-sm">
              <div class="v4s-row-meta">
                <span class="v4s-row-label">{{ t('sortMode') }}</span>
              </div>
              <div class="v4-seg">
                <button
                  v-for="o in sortOpts"
                  :key="o.key"
                  type="button"
                  class="v4-seg-btn"
                  :class="{ 'is-on': srt === o.key }"
                  @click="setSortMode(o.key)"
                >{{ o.label }}</button>
              </div>
            </div>
          </template>
        </div>

        <template v-if="isFull">
          <div class="v4s-subblock">
            <span class="v4s-sublabel">{{ t('v4SetMarksSub') }}</span>
            <div class="v4s-chip-wrap">
              <button
                v-for="tg in wallMarkToggles"
                :key="tg.key"
                type="button"
                class="v4-ctrl-btn"
                :class="{ 'is-on': tg.on }"
                :aria-pressed="tg.on"
                @click="tg.toggle()"
              >{{ tg.label }}</button>
            </div>
          </div>

          <div class="v4s-subblock">
            <span class="v4s-sublabel">{{ t('v4SetEffectsSub') }}</span>
            <div class="v4s-chip-wrap">
              <button
                v-for="tg in wallEffectToggles"
                :key="tg.key"
                type="button"
                class="v4-ctrl-btn"
                :class="{ 'is-on': tg.on }"
                :aria-pressed="tg.on"
                @click="tg.toggle()"
              >{{ tg.label }}</button>
            </div>
          </div>
        </template>
      </section>

      <!-- 3. 搜索与筛选（仅完整设置） -->
      <section v-if="isFull" class="v4s-sec">
        <header class="v4s-sec-head">
          <h3 class="v4-sec-title">{{ t('v4SetSecFilter') }}</h3>
        </header>

        <div class="v4s-list">
          <div class="v4s-row">
            <div class="v4s-row-meta">
              <span class="v4s-row-label">{{ t('v4SetUnmatchedLabel') }}</span>
            </div>
            <div class="v4-seg v4s-seg--binary">
              <button type="button" class="v4-seg-btn" :class="{ 'is-on': flm === 'dim' }" @click="setFilterMode('dim')">{{ t('v4SetUnmatchedDim') }}</button>
              <button type="button" class="v4-seg-btn" :class="{ 'is-on': flm === 'hide' }" @click="setFilterMode('hide')">{{ t('filterHide') }}</button>
            </div>
          </div>

          <div class="v4s-row">
            <div class="v4s-row-meta">
              <span class="v4s-row-label">{{ t('v4SetSearchScopeLabel') }}</span>
            </div>
            <div class="v4-seg v4s-seg--binary">
              <button type="button" class="v4-seg-btn" :class="{ 'is-on': sm === 'full' }" @click="setSearchMode('full')">{{ t('searchFullText') }}</button>
              <button type="button" class="v4-seg-btn" :class="{ 'is-on': sm === 'title' }" @click="setSearchMode('title')">{{ t('searchTitleOnly') }}</button>
            </div>
          </div>

          <div class="v4s-row">
            <div class="v4s-row-meta">
              <span class="v4s-row-label">{{ t('v4SetSearchMatchLabel') }}</span>
            </div>
            <div class="v4-seg v4s-seg--binary">
              <button type="button" class="v4-seg-btn" :class="{ 'is-on': sfm === 'fuzzy' }" @click="setSearchFuzzyMode('fuzzy')">{{ t('searchFuzzy') }}</button>
              <button type="button" class="v4-seg-btn" :class="{ 'is-on': sfm === 'exact' }" @click="setSearchFuzzyMode('exact')">{{ t('searchExact') }}</button>
            </div>
          </div>
        </div>
      </section>

      <!-- 4. 通用与数据 -->
      <section class="v4s-sec">
        <header v-if="isFull" class="v4s-sec-head">
          <h3 class="v4-sec-title">{{ t('v4SetSecData') }}</h3>
        </header>

        <div class="v4s-progress" role="region" :aria-label="t('v4SetProgressRegionAria')">
          <div class="v4s-progress-head">
            <span class="v4s-row-label">{{ t('v4SetProgressTitle') }}</span>
            <span class="v4s-sec-sub">
              {{ t('statRead') }} <b>{{ readTotal }}</b><template v-if="totalItems > 0"> / {{ totalItems }} ({{ readPctText }})</template>
              · {{ t('statFavorites') }} <b>{{ favN }}</b>
            </span>
          </div>
          <div v-if="totalItems > 0" class="v4-progress-track" aria-hidden="true">
            <div class="v4-progress-fill" :style="{ transform: `scaleX(${readRatio})` }" />
          </div>
          <div class="v4s-progress-acts">
            <button
              v-if="totalItems > 0"
              type="button"
              class="v4-ctrl-btn"
              :class="{ 'is-on': unreadOnly }"
              :aria-pressed="unreadOnly"
              @click="toggleUnreadShortcut"
            >{{ unreadOnly ? t('v4SetShowAll') : t('v4SetUnreadOnlyCount').replace('{count}', String(unreadTotal)) }}</button>
            <button
              type="button"
              class="v4-ctrl-btn"
              :class="{ 'is-danger is-confirming': confirmingClearRead }"
              :disabled="readN === 0"
              @click="onResetReadProgress"
            >{{ confirmingClearRead ? t('v4SetConfirmClear') : t('v4SetClearRead') }}</button>
          </div>
        </div>

        <div class="v4s-list">
          <div class="v4s-row">
            <div class="v4s-row-meta">
              <span class="v4s-row-label">{{ t('v4SetLangLabel') }}</span>
            </div>
            <div class="v4-seg">
              <button type="button" class="v4-seg-btn" :class="{ 'is-on': lang === 'zh' }" @click="setLang('zh')">中文</button>
              <button type="button" class="v4-seg-btn" :class="{ 'is-on': lang === 'en' }" @click="setLang('en')">EN</button>
              <button type="button" class="v4-seg-btn" :class="{ 'is-on': lang === 'ja' }" @click="setLang('ja')">日本語</button>
            </div>
          </div>

          <template v-if="isFull">
            <div class="v4s-row">
              <div class="v4s-row-meta">
                <span class="v4s-row-label">{{ t('v4SetColorblindLabel') }}</span>
                <span class="v4s-row-desc">{{ t('v4SetColorblindDesc') }}</span>
              </div>
              <button
                type="button"
                class="v4s-mini-switch"
                :class="{ 'is-on': cb }"
                :aria-pressed="cb"
                @click="setColorblindMode(!cb)"
              >
                <span>{{ cb ? t('enabled') : t('disabled') }}</span>
                <span class="v4s-switch v4s-switch--sm" aria-hidden="true"><span class="v4s-switch-knob" /></span>
              </button>
            </div>

            <div class="v4s-row">
              <div class="v4s-row-meta">
                <span class="v4s-row-label">{{ t('reducedMotion') }}</span>
                <span class="v4s-row-desc">{{ t('v4SetMotionDesc') }}</span>
              </div>
              <button
                type="button"
                class="v4s-mini-switch"
                :class="{ 'is-on': redMotion }"
                :aria-pressed="redMotion"
                @click="setReducedMotion(!redMotion)"
              >
                <span>{{ redMotion ? t('enabled') : t('disabled') }}</span>
                <span class="v4s-switch v4s-switch--sm" aria-hidden="true"><span class="v4s-switch-knob" /></span>
              </button>
            </div>

            <div class="v4s-row">
              <div class="v4s-row-meta">
                <span class="v4s-row-label">{{ t('v4SetAlwaysIntroLabel') }}</span>
                <span class="v4s-row-desc">{{ t('v4SetAlwaysIntroDesc') }}</span>
              </div>
              <button
                type="button"
                class="v4s-mini-switch"
                :class="{ 'is-on': alwaysIntro }"
                :aria-pressed="alwaysIntro"
                @click="setAlwaysPlayIntro(!alwaysIntro)"
              >
                <span>{{ alwaysIntro ? t('enabled') : t('disabled') }}</span>
                <span class="v4s-switch v4s-switch--sm" aria-hidden="true"><span class="v4s-switch-knob" /></span>
              </button>
            </div>
          </template>
        </div>

        <div class="v4s-data-bar">
          <button type="button" class="v4-ctrl-btn v4s-data-btn" @click="exportData">{{ t('dataExport') }}</button>
          <button type="button" class="v4-ctrl-btn v4s-data-btn" @click="showImport = !showImport">{{ t('dataImport') }}</button>
          <button type="button" class="v4-ctrl-btn is-danger v4s-data-btn" @click="clearData">
            {{ confirmingClearAll ? t('v4SetConfirmClearShort') : t('dataClear') }}
          </button>
        </div>

        <div v-if="showImport" class="v4s-import">
          <textarea
            v-model="importText"
            :placeholder="t('pasteJsonHint')"
            class="v4s-import-ta"
          />
          <button type="button" class="v4-ctrl-btn is-primary v4s-data-confirm" @click="doImport">{{ t('confirmImport') }}</button>
        </div>

        <PWAInstallButton variant="block" />
      </section>

      <!-- 简易模式底部入口 -->
      <button v-if="!isFull" type="button" class="v4-ctrl-btn v4s-expand-btn" @click="setScope('full')">
        {{ t('v4SetExpandFull') }}
      </button>

      <!-- 开发者工具（仅完整设置 + DEV 可见） -->
      <section v-if="isDev && isFull" class="v4s-sec">
        <header class="v4s-sec-head">
          <h3 class="v4-sec-title">开发者工具</h3>
          <span v-if="perf" class="v4s-perf">
            {{ perf.backend.toUpperCase() }} · {{ perf.fps }} fps · {{ Math.round(perf.renderScale * 100) }}% · {{ perf.visibleGlyphs }}/{{ perf.totalGlyphs }}
          </span>
        </header>
        <div class="v4s-chip-wrap">
          <button
            type="button"
            class="v4-ctrl-btn"
            :class="{ 'is-on': perfHud }"
            :aria-pressed="perfHud"
            @click="setShowPerfHud(!perfHud)"
          >性能监测浮窗</button>
          <button type="button" class="v4-ctrl-btn" @click="onCaptureSnapshot">导出视口截图</button>
          <button type="button" class="v4-ctrl-btn" @click="openClarityTuner">渲染调参台</button>
        </div>
      </section>
    </div>

    <template #footer-hint>
      {{ t('settingsRefreshHint') }}
    </template>
  </BaseModal>
</template>

<style scoped>
.v4s {
  display: flex;
  flex-direction: column;
  gap: 0.9rem;
  contain: layout style;
}

/* ── 顶部栏：深度切换 + 预设 ── */
.v4s-top {
  display: flex;
  flex-direction: column;
  gap: 0.55rem;
  padding-bottom: 0.72rem;
  border-bottom: 1px solid var(--white-06);
}
.v4s-top-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.65rem;
}
.v4s-preset-row {
  display: flex;
  align-items: center;
  gap: 0.65rem;
}
.v4s-preset-label {
  font-size: var(--font-micro);
  font-weight: 500;
  color: var(--white-42);
  flex: none;
}
.v4s-reset-link {
  appearance: none;
  border: none;
  background: transparent;
  padding: 0.2rem 0.25rem;
  font-family: inherit;
  font-size: var(--font-xs);
  color: var(--white-45);
  cursor: pointer;
  transition: color 140ms ease;
}
.v4s-reset-link:hover {
  color: var(--white-88);
  text-decoration: underline;
  text-underline-offset: 3px;
}

/* ── 分区（纯发丝分割，零嵌套框） ── */
.v4s-sec {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}
.v4s-sec + .v4s-sec {
  padding-top: 0.85rem;
  border-top: 1px solid var(--white-06);
}
.v4s-sec-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.65rem;
  flex-wrap: wrap;
}
.v4s-sec-sub {
  margin: 0;
  font-size: var(--font-micro);
  color: var(--white-42);
}
.v4s-sec-sub b {
  color: var(--white-82);
  font-variant-numeric: tabular-nums;
}
.v4s-perf {
  font-size: var(--font-micro);
  color: var(--white-42);
  font-variant-numeric: tabular-nums;
}

/* ── 扁平列表行 ── */
.v4s-list {
  display: flex;
  flex-direction: column;
}
.v4s-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.65rem 1rem;
  padding: 0.48rem 0;
  border-bottom: 1px solid var(--white-04);
}
.v4s-row:last-child {
  border-bottom: none;
  padding-bottom: 0;
}
.v4s-row-meta {
  display: flex;
  flex-direction: column;
  gap: 0.1rem;
  min-width: 0;
  flex: 1 1 auto;
}
.v4s-row-label {
  font-size: var(--font-xs);
  font-weight: 500;
  color: var(--white-84);
  line-height: 1.35;
}
.v4s-row-desc {
  font-size: var(--font-micro);
  color: var(--white-38);
  line-height: 1.4;
}
.v4s-inline-link {
  appearance: none;
  border: none;
  background: transparent;
  padding: 0;
  font-family: inherit;
  font-size: var(--font-micro);
  color: var(--color-accent-soft);
  text-align: left;
  cursor: pointer;
}
.v4s-inline-link:hover {
  text-decoration: underline;
}

/* ── 分段控件布局微调（视觉样式复用全局 .v4-seg / .v4-seg-btn） ── */
.v4s-seg--scope {
  min-width: 176px;
}
.v4s-seg--preset {
  flex: 1 1 auto;
  max-width: 280px;
}
.v4s-seg--binary {
  min-width: 6.2rem;
}
.v4s-seg--binary > .v4-seg-btn {
  flex: 1 1 0;
}
.v4s-seg--scope .v4-seg-btn.is-on {
  background: var(--white-16);
  color: #fff;
}
.v4s-pair {
  display: inline-flex;
  align-items: center;
  gap: 0.4rem;
  flex: none;
  flex-wrap: wrap;
}

/* ── 紧凑滑动开关 ── */
.v4s-switch {
  position: relative;
  flex: none;
  width: 34px;
  height: 20px;
  border-radius: 999px;
  background: var(--white-14);
  transition: background-color 160ms ease;
}
.v4s-switch-knob {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: #fff;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.3);
  transition: transform 160ms cubic-bezier(0.22, 1, 0.36, 1);
}
.is-on > .v4s-switch--sm {
  background: var(--color-accent);
}
.is-on > .v4s-switch--sm .v4s-switch-knob {
  transform: translate3d(14px, 0, 0);
}
.v4s-mini-switch {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 0.42rem;
  border: none;
  background: transparent;
  padding: 0.15rem 0;
  font-family: inherit;
  font-size: var(--font-micro);
  color: var(--white-42);
  cursor: pointer;
  flex: none;
}
.v4s-mini-switch.is-on {
  color: var(--white-82);
}

/* ── 子分组轻量按钮组（直接复用全局 .v4-ctrl-btn） ── */
.v4s-subblock {
  display: flex;
  flex-direction: column;
  gap: 0.38rem;
  padding-top: 0.25rem;
}
.v4s-sublabel {
  font-size: var(--font-micro);
  font-weight: 500;
  color: var(--white-40);
}
.v4s-chip-wrap {
  display: flex;
  flex-wrap: wrap;
  gap: 0.34rem;
}

/* ── 简易模式底部入口 ── */
.v4s-expand-btn {
  width: 100%;
  border-style: dashed;
  min-height: 32px;
}

/* ── 扁平阅读进度 & 数据栏 ── */
.v4s-progress {
  display: flex;
  flex-direction: column;
  gap: 0.42rem;
  padding-bottom: 0.55rem;
  border-bottom: 1px solid var(--white-04);
}
.v4s-progress-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.55rem;
  flex-wrap: wrap;
}
.v4s-progress-acts {
  display: flex;
  align-items: center;
  gap: 0.38rem;
  flex-wrap: wrap;
}
.v4s-progress-acts .v4-ctrl-btn.is-confirming {
  color: var(--color-danger);
  border-color: color-mix(in srgb, var(--color-danger) 55%, transparent);
  background: var(--color-danger-wash);
}
.v4s-data-bar {
  display: flex;
  gap: 0.42rem;
  padding-top: 0.25rem;
}
.v4s-data-btn {
  flex: 1;
}
.v4s-data-confirm {
  width: 100%;
  min-height: 32px;
}
.v4s-import {
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
}
.v4s-import-ta {
  width: 100%;
  height: 4.2rem;
  padding: 0.5rem 0.65rem;
  border-radius: 7px;
  border: 1px solid var(--white-10);
  background: var(--white-04);
  color: var(--white-82);
  font-size: var(--font-xs);
  font-family: ui-monospace, monospace;
  resize: none;
}

@media (max-width: 640px) {
  .v4s-row.is-stack-sm {
    flex-direction: column;
    align-items: stretch;
  }
  .v4s-seg--scope {
    min-width: 0;
    flex: 1 1 auto;
  }
  .v4s-seg--preset {
    max-width: none;
  }
  .v4s-pair {
    width: 100%;
  }
  .v4s-pair .v4-seg {
    flex: 1 1 auto;
  }
  .v4s .v4-seg-btn {
    min-height: 28px;
    padding: 0.24rem 0.48rem;
  }
  .v4s .v4-ctrl-btn {
    min-height: 30px;
    padding: 0.26rem 0.54rem;
  }
}
</style>

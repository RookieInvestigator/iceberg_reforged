<script setup lang="ts">
import {
  computed, defineAsyncComponent, nextTick, onActivated, onBeforeUnmount,
  onDeactivated, onMounted, provide, ref, shallowRef, watch,
} from 'vue'
import { useRoute, useRouter } from 'vue-router'

import { formatUnixDate } from '../../lib/data'
import { prefersReducedMotion } from '../../lib/motion'
import { overlayActive } from '../../lib/overlayLock'
import { toPlainText } from '../../lib/richText'
import { applySeoMeta, resolveRouteSeo, SITE_NAME } from '../../lib/seo'
import { useI18n } from '../../lib/useI18n'
import { FILTER_VISIBLE_KEY, TRAIL_KEY } from '../../lib/injectionKeys'
import { type EntryView } from '../../lib/iceberg/entryView'
import { pickLinks } from '../../lib/iceberg/entryLinks'
import { decodeTrail, encodeTrail, useTrail } from '../../lib/iceberg/useTrail'
import { useV4Data, resolveV4Id } from '../../lib/v4/dataSource'
import { buildCategoryShapeMap } from '../../lib/v3/wall'
import { isTierShardLoaded } from '../../lib/dataLoader'
import { createV3EntryViewFactory, createV3TooltipView, pickRandom } from '../../lib/v3/entryView'
import { applyV3UrlState, snapshotV3UrlState, writeV3UrlParams } from '../../lib/v3/urlState'
import { useV4Search } from '../../lib/v4/search'
import { useV4BitsetFilter } from '../../lib/v4/bitsetFilter'
import { V4_CTX_KEY, type V4AnchorTarget, type V4Context, type V4Dataset, type V4PerfStats, type V4TierBand } from '../../lib/v4/keys'
import type { V4ItemBox } from '../../lib/v4/soaLayout'
import {
  fontSize, floatMode, filterMode, immersiveMode, bgMode,
  scatterMode, showTrail, FONT_SCALE_MAP, v4Density, v4Align,
  colorblindMode, showFavMark, showEntryTags, v4RenderPreset, v4AlwaysPlayIntro,
  showMinimap, v4ShowTooltip, v4RandomMode, showWallVignette, showWallBlur,
  searchQuery, activeCategories, activeTags,
  hiddenCategories, hiddenTags, specialFilter, favFilter,
  tagFilterMode, searchMode, searchFuzzyMode, sortMode,
  resetFilters, markRead,
} from '../../lib/v4/store'

import V4Bg from '../../components/v4/V4Bg.vue'
import V4Masthead from '../../components/v4/V4Masthead.vue'
import V4CommandBar from '../../components/v4/V4CommandBar.vue'
import V4Wall from '../../components/v4/V4Wall.vue'
import V4HoverCard from '../../components/v4/V4HoverCard.vue'
import V4EntryDialog from '../../components/v4/V4EntryDialog.vue'
import V4FloatingButtons from '../../components/v4/V4FloatingButtons.vue'
import V4RandomReveal, { type V4RevealState } from '../../components/v4/V4RandomReveal.vue'
import V4Colophon from '../../components/v4/V4Colophon.vue'
import V4IntroCurtain from '../../components/v4/V4IntroCurtain.vue'
import '../../styles/v4.css'

const OnThisDayModal = defineAsyncComponent(() => import('../../components/calendar/OnThisDayModal.vue'))
const V4Settings = defineAsyncComponent(() => import('../../components/v4/V4Settings.vue'))
const V4Shortcuts = defineAsyncComponent(() => import('../../components/v4/V4Shortcuts.vue'))
const V4PerfHud = defineAsyncComponent(() => import('../../components/v4/V4PerfHud.vue'))
const V4Tuner = defineAsyncComponent(() => import('../../components/v4/V4Tuner.vue'))

const V4_INTRO_SEEN_KEY = 'v4-intro-seen'
const V4_INTRO_SKIP_PARAMS = ['item', 'entry', 'q', 'cat', 'tag', 'tier', 'sort', 'fav', 'special', 'mode']
let memoryIntroSeen = false

function readIntroSeen(): boolean {
  if (memoryIntroSeen) return true
  try {
    return window.sessionStorage.getItem(V4_INTRO_SEEN_KEY) === '1'
  } catch {
    return false
  }
}

function writeIntroSeen() {
  memoryIntroSeen = true
  try {
    window.sessionStorage.setItem(V4_INTRO_SEEN_KEY, '1')
  } catch {
    // 隐私模式或禁用存储时仅使用内存标记
  }
}

function shouldShowV4Intro(): boolean {
  if (typeof window === 'undefined') return false
  const url = new URL(window.location.href)
  if (url.hash && url.hash.replace(/^#/, '').trim()) return false
  for (const key of V4_INTRO_SKIP_PARAMS) {
    if (url.searchParams.has(key) && url.searchParams.get(key) !== '') return false
  }
  if (v4AlwaysPlayIntro.get()) return true
  if (readIntroSeen()) return false
  return true
}

const introPhase = ref<'hidden' | 'idle' | 'flying'>(shouldShowV4Intro() ? 'idle' : 'hidden')
const introRevealing = ref(false)
let introRevealTimer = 0

function onIntroEnter() {
  if (introPhase.value !== 'idle') return
  writeIntroSeen()
  introPhase.value = 'flying'
}

function onIntroLanded() {
  // 同一帧卸载开场层并显示真实页首标题（二者共用 V4TitleMark，零闪烁无缝成为页首标题）
  syncMastParallaxNow()
  introPhase.value = 'hidden'
  if (prefersReducedMotion()) {
    introRevealing.value = false
    return
  }
  introRevealing.value = true
  window.clearTimeout(introRevealTimer)
  introRevealTimer = window.setTimeout(() => {
    introRevealing.value = false
  }, 940)
}

const isDev = import.meta.env.DEV
const { t } = useI18n()
const route = useRoute()
const router = useRouter()

const {
  dataset: rawDataset,
  loaded,
  loading,
  loadError,
  initPromise,
  detailVersion,
  retryLoad: retryDataLoad,
  prefetchTier,
  ensureItemHydrated,
  isItemHydrating,
  isItemShardReady,
} = useV4Data()

const dataset = rawDataset as unknown as typeof rawDataset & { value: V4Dataset }
const catShapes = computed(() => buildCategoryShapeMap(dataset.value.categoryColors))
const search = useV4Search(() => dataset.value.items)
const { result: filterResult, isFiltered, bitsetIndex } = useV4BitsetFilter(
  () => dataset.value,
  () => search.hits.value,
  (id) => resolveV4Id(rawDataset.value, id),
)

const tierBands = shallowRef<V4TierBand[]>([])
const perfStats = shallowRef<V4PerfStats>({
  backend: 'webgl2',
  fps: 60,
  renderScale: 1,
  visibleGlyphs: 0,
  totalGlyphs: 0,
  atlasStage: 'loading',
  atlasProgress: 0,
  filterMs: 0,
})

watch(() => bitsetIndex.value.lastFilterMs, (ms) => {
  perfStats.value = { ...perfStats.value, filterMs: Number(ms.toFixed(2)) }
})

const filterVisibleRef = shallowRef<Set<string> | null>(null)
watch(() => filterResult.value.visible, (v) => { filterVisibleRef.value = v }, { immediate: true })
provide(FILTER_VISIBLE_KEY, filterVisibleRef)

const showOnThisDay = ref(false)
const { trail, push: trailPush, reset: trailReset, surface: trailSurface } = useTrail()
provide(TRAIL_KEY, { trail })
const trailOn = showTrail

const fs = fontSize
const fltMode = floatMode
const tooltipOn = v4ShowTooltip
const fltFilterMode = filterMode
const immersive = immersiveMode
const bg = bgMode
const density = v4Density
const align = v4Align
const cb = colorblindMode
const favMark = showFavMark
const entryTags = showEntryTags
const preset = v4RenderPreset
const setSearchFuzzyMode = searchFuzzyMode.set

interface WallApi {
  flush: () => void
  markRead: (id: string) => void
  markFav: (id: string) => void
  setTooltipActive: (id: string | null) => void
  getEl: (id: string) => HTMLElement | null
  getAnchorRect: (id: string) => V4AnchorTarget | null
  getWall: () => { ids: string[]; order: string[]; scatter: boolean }
  setPaused: (p: boolean) => void
  pingItem: (id: string, mode?: 'locate' | 'show') => void
  highlightItem: (id: string | null) => void
  pickVisibleIds: (count: number, excludeId?: string) => string[]
  captureViewportPng: () => Promise<boolean>
}
interface CmdBarApi {
  togglePanel: (source?: 'fab' | 'bar') => void
  focusSearch: () => void
  closeDropdowns: () => boolean
}
interface HoverCardApi {
  rootEl: HTMLElement | null
  reposition: () => void
}

const wallRef = ref<WallApi | null>(null)
const cmdBarRef = ref<CmdBarApi | null>(null)
const hoverCardRef = ref<HoverCardApi | null>(null)

async function whenReady(): Promise<boolean> {
  await initPromise
  return loaded.value
}

function navOrder(): string[] {
  const w = wallRef.value?.getWall()
  const vis = filterResult.value.visible
  if (w && w.order.length === dataset.value.items.length) {
    return vis ? w.order.filter((id) => vis.has(id)) : w.order
  }
  return filterResult.value.visibleOrder
}

const viewFactory = computed(() => createV3EntryViewFactory(rawDataset.value, navOrder))

const activeView = ref<EntryView | null>(null)
const settingsOpen = ref(false)
const shortcutsOpen = ref(false)
const toastMsg = ref('')
const activeMatchIdx = ref(-1)
let toastTimer = 0
let deepLinkTimer = 0
let randomTipTimer = 0
let revealFadeTimer = 0
let locateHighlightTimer = 0
let randomSeq = 0
let cancelPendingScroll: (() => void) | null = null
let cancelPendingLocate: (() => void) | null = null
let unmounted = false
let isDeactivated = false
const wallVignetteOn = showWallVignette
const wallBlurOn = showWallBlur
const scrollDepth = ref(0)
let depthRaf = 0

type FooterGateState = 'locked' | 'armed' | 'unlocked'
const footerGate = ref<FooterGateState>('locked')
const footerOpen = ref(false)
let gateArmTimer = 0
let gateMaxTimer = 0
let touchFloorStartY = 0
let touchStartedAtFloor = false

function resetFooterGateTimers() {
  window.clearTimeout(gateArmTimer)
  window.clearTimeout(gateMaxTimer)
}

function isScrollableFloor(): boolean {
  if (!loaded.value || filterResult.value.total === 0) return false
  const maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight)
  return maxScroll >= 100
}

function isNearFloor(margin = 28): boolean {
  const maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight)
  return maxScroll - window.scrollY <= margin
}

function armFooterGate() {
  resetFooterGateTimers()
  if (!footerOpen.value && isNearFloor(36)) {
    footerGate.value = 'armed'
  }
}

function openFooter(scrollInto = true) {
  resetFooterGateTimers()
  const wasClosed = !footerOpen.value
  footerGate.value = 'unlocked'
  footerOpen.value = true
  if (scrollInto) {
    nextTick(() => {
      requestAnimationFrame(() => {
        if (unmounted) return
        const target = Math.max(0, document.documentElement.scrollHeight - window.innerHeight)
        window.scrollTo({
          top: target,
          behavior: prefersReducedMotion() ? 'auto' : 'smooth',
        })
      })
    })
  } else if (wasClosed) {
    nextTick(() => scheduleDepthSync())
  }
}

function syncFooterGateOnScroll() {
  // 内容较短无法滚动时直接显示页脚，不卡在门槛状态
  if (!isScrollableFloor()) {
    if (!footerOpen.value && loaded.value) {
      footerOpen.value = true
      footerGate.value = 'unlocked'
    }
    return
  }

  if (footerOpen.value) {
    // 只有向上滚离页脚、且页脚入口已滚出视口底部下方足够距离时才悄悄收起并重新布防，完全无视跳动
    const gateEl = document.getElementById('v4-footer-gate')
    if (gateEl && gateEl.getBoundingClientRect().top > window.innerHeight + 180) {
      footerOpen.value = false
      footerGate.value = 'locked'
      resetFooterGateTimers()
    }
    return
  }

  if (isNearFloor(28)) {
    if (footerGate.value === 'locked') {
      // 刚抵达最下面词条处：等待短暂停顿（防惯性余波立刻触发），随后亮起“再往下滚 · 展开页脚”
      window.clearTimeout(gateArmTimer)
      gateArmTimer = window.setTimeout(armFooterGate, 180)
      if (!gateMaxTimer) {
        gateMaxTimer = window.setTimeout(armFooterGate, 480)
      }
    }
  } else if (footerGate.value !== 'locked') {
    resetFooterGateTimers()
    footerGate.value = 'locked'
  }
}

function onWallWheel(e: WheelEvent) {
  if (introPhase.value !== 'hidden') return
  if (footerOpen.value || e.ctrlKey || e.metaKey || activeView.value || settingsOpen.value || shortcutsOpen.value || showOnThisDay.value) return
  if (e.deltaY <= 0) return
  const target = e.target as Element | null
  if (target?.closest('.v4-tuner, .v4-nav-panel, .v4-hovercard')) return

  if (!isScrollableFloor()) return
  if (!isNearFloor(32)) return

  if (footerGate.value === 'armed') {
    e.preventDefault()
    openFooter(true)
    return
  }

  // 仍在吸收惯性余波（locked）：重置空闲计时，等惯性彻底停稳后亮起 armed 提示
  window.clearTimeout(gateArmTimer)
  gateArmTimer = window.setTimeout(armFooterGate, 160)
}

function onWallTouchStart(e: TouchEvent) {
  touchStartedAtFloor = false
  if (footerOpen.value || e.touches.length !== 1) return
  if (isScrollableFloor() && isNearFloor(32) && footerGate.value === 'armed') {
    touchStartedAtFloor = true
    touchFloorStartY = e.touches[0].clientY
  }
}

function onWallTouchMove(e: TouchEvent) {
  if (!touchStartedAtFloor || footerOpen.value || e.touches.length !== 1) return
  const pullUp = touchFloorStartY - e.touches[0].clientY
  if (pullUp >= 18) {
    touchStartedAtFloor = false
    openFooter(true)
  }
}

function onWallTouchEnd() {
  touchStartedAtFloor = false
}

function updateScrollDepthNow() {
  if (typeof window === 'undefined' || unmounted) return
  const captureEl = document.getElementById('v4-capture')
  const gateEl = document.getElementById('v4-footer-gate')
  let max = Math.max(0, document.documentElement.scrollHeight - window.innerHeight)
  if (captureEl && gateEl) {
    const captureRect = captureEl.getBoundingClientRect()
    const gateRect = gateEl.getBoundingClientRect()
    const docOffset = captureRect.top + window.scrollY
    const stableH = Math.max(window.innerHeight, Math.round(gateRect.bottom - captureRect.top + 48))
    max = Math.max(0, docOffset + stableH - window.innerHeight)
  }
  const raw = max > 0 ? Math.max(0, Math.min(1, window.scrollY / max)) : 0
  const eased = Math.round(Math.pow(raw, 0.88) * 500) / 500
  if (scrollDepth.value !== eased) scrollDepth.value = eased
}

let mastParallaxRaf = 0

function syncMastParallaxNow() {
  if (typeof window === 'undefined' || unmounted) return
  const rootEl = document.getElementById('v4-capture')
  if (!rootEl) return
  if (prefersReducedMotion()) {
    rootEl.style.setProperty('--v4-mast-p', '0')
    return
  }
  const span = Math.max(420, Math.min(640, window.innerHeight * 0.64))
  const raw = Math.max(0, Math.min(1, window.scrollY / span))
  const eased = raw * raw * (3 - 2 * raw)
  rootEl.style.setProperty('--v4-mast-p', eased.toFixed(4))
}

function scheduleDepthSync() {
  if (!mastParallaxRaf) {
    mastParallaxRaf = requestAnimationFrame(() => {
      mastParallaxRaf = 0
      syncMastParallaxNow()
    })
  }
  if (depthRaf || (!wallVignetteOn.value && !wallBlurOn.value)) return
  depthRaf = requestAnimationFrame(() => {
    depthRaf = 0
    updateScrollDepthNow()
  })
}

function toast(msg: string) {
  toastMsg.value = msg
  window.clearTimeout(toastTimer)
  toastTimer = window.setTimeout(() => { toastMsg.value = '' }, 1800)
}

function switchToV3() {
  void router.push({ path: '/', query: route.query, hash: route.hash })
}

function syncUrl(clearItem = true) {
  if (typeof window === 'undefined' || unmounted || isDeactivated) return
  if (!/^\/v4\/?$/.test(route.path)) return
  const url = new URL(window.location.href)
  if (clearItem) {
    url.searchParams.delete('entry')
    url.searchParams.delete('item')
  }
  const ids = trail.value.map((n) => n.id)
  const code = trailOn.value ? encodeTrail(ids) : ''
  if (code) url.searchParams.set('trail', code)
  else url.searchParams.delete('trail')
  writeV3UrlParams(url.searchParams, snapshotV3UrlState())
  const hash = ids.length ? `#${ids[ids.length - 1]}` : ''
  const next = url.pathname + url.search + hash
  if (window.location.pathname + window.location.search + window.location.hash !== next) {
    window.history.replaceState(window.history.state, '', next)
  }
}

watch(trailOn, () => {
  if (trail.value.length) syncUrl(true)
})

let dialogOpenSeq = 0
let deferredOpenTimer = 0
let seoRaf = 0

async function openEntryDialog(id: string, fromId?: string | null) {
  randomSeq++
  cancelPendingScroll?.()
  cancelPendingLocate?.()
  window.clearTimeout(randomTipTimer)
  clearLocateHighlight()
  const seq = ++dialogOpenSeq
  if (!loaded.value) {
    if (!(await whenReady()) || seq !== dialogOpenSeq || unmounted) return
  }
  const resolved = resolveV4Id(rawDataset.value, id)
  const item = dataset.value.byId.get(resolved)
  const alreadyLoaded = Boolean(item && (isItemShardReady(resolved) || isTierShardLoaded(item.tierIndex)))
  const hydration = alreadyLoaded ? null : ensureItemHydrated(resolved)
  const v = viewFactory.value(resolved)
  if (!v) { toast(t('noResults')); return }
  if (hoverView.value) hideHover()
  if (fromId) {
    const top = trail.value[trail.value.length - 1]
    if (top && top.id === fromId) trailPush({ id: v.id, title: v.title })
    else {
      const idx = trail.value.findIndex((n) => n.id === fromId)
      const base = idx >= 0 ? trail.value.slice(0, idx + 1) : []
      trail.value = [...base, { id: v.id, title: v.title }]
    }
  } else {
    trailReset({ id: v.id, title: v.title })
  }
  // 立即呈现弹窗，把 URL 同步与已读状态上传延后至下一帧，彻底消除点击卡顿
  activeView.value = {
    ...v,
    depth: Math.max(0, trail.value.findIndex((n) => n.id === v.id)),
  }

  window.clearTimeout(deferredOpenTimer)
  deferredOpenTimer = window.setTimeout(() => {
    if (unmounted) return
    syncUrl()
    markRead(v.id)
    wallRef.value?.markRead(v.id)
  }, 0)

  if (hydration) {
    await hydration
    if (seq !== dialogOpenSeq || unmounted) return
    if (activeView.value?.id !== resolved) return
    const refreshed = viewFactory.value(resolved)
    if (refreshed) {
      activeView.value = {
        ...refreshed,
        depth: Math.max(0, trail.value.findIndex((n) => n.id === refreshed.id)),
      }
    }
  }
}

function closeEntry() {
  activeView.value = null
  trailSurface()
  window.clearTimeout(deferredOpenTimer)
  deferredOpenTimer = window.setTimeout(() => {
    if (!unmounted) syncUrl()
  }, 0)
}

watch(activeView, (view) => {
  if (seoRaf) cancelAnimationFrame(seoRaf)
  seoRaf = requestAnimationFrame(() => {
    seoRaf = 0
    if (unmounted) return
    if (!view) {
      applySeoMeta(resolveRouteSeo('/v4'))
      return
    }
    const plain = toPlainText(view.desc || '').trim()
    applySeoMeta({
      title: `${view.title} · ${SITE_NAME}`,
      description: plain || `${view.title}（${view.tier} · ${view.category}），收录于中文兔子洞冰山图档案。`,
      canonicalPath: '/v4',
    })
  })
})

// 若分片在弹窗打开后完成补丁，同步刷新当前打开视图
watch(detailVersion, () => {
  const cur = activeView.value
  if (cur && !cur.desc) {
    const refreshed = viewFactory.value(cur.id)
    if (refreshed && (refreshed.desc || refreshed.link)) {
      activeView.value = { ...refreshed, depth: cur.depth }
    }
  }
})

// ── Tooltip 悬浮卡片（使用虚拟锚点 rect，零多余 DOM） ──
const hoverView = ref<EntryView | null>(null)
const hoverAnchor = ref<V4AnchorTarget | null>(null)
let hoverTimer = 0
let hoverId = ''
let hoverSeq = 0
let scrollBusy = false
let scrollBusyTimer = 0

async function showHover(id: string) {
  if (window.innerWidth < 1024 || !tooltipOn.value) return
  const seq = ++hoverSeq
  if (!loaded.value) {
    if (!(await whenReady()) || seq !== hoverSeq || unmounted || !tooltipOn.value) return
  }
  if (hoverId !== id) return
  const resolved = resolveV4Id(rawDataset.value, id)
  const item = dataset.value.byId.get(resolved)
  const alreadyLoaded = Boolean(item && (isItemShardReady(resolved) || isTierShardLoaded(item.tierIndex)))
  const hydration = alreadyLoaded ? null : ensureItemHydrated(resolved)
  const v = createV3TooltipView(rawDataset.value, resolved)
  if (!v) return
  hoverAnchor.value = wallRef.value?.getAnchorRect(resolved) ?? null
  hoverView.value = v
  wallRef.value?.setTooltipActive(resolved)

  if (hydration) {
    await hydration
    if (seq !== hoverSeq || unmounted || hoverId !== id || hoverView.value?.id !== resolved) return
    const refreshed = createV3TooltipView(rawDataset.value, resolved)
    if (refreshed) hoverView.value = refreshed
  }
}

function hideHover() {
  window.clearTimeout(hoverTimer)
  hoverTimer = 0
  hoverId = ''
  hoverView.value = null
  hoverAnchor.value = null
  wallRef.value?.setTooltipActive(null)
}

function onWallHover(id: string, box: V4ItemBox) {
  if (locateHighlightTimer) {
    window.clearTimeout(locateHighlightTimer)
    locateHighlightTimer = 0
  }
  // 悬停即提前预取该层级分片，点击时零等待
  if (box?.item) prefetchTier(box.item.tierIndex)
  if (window.innerWidth < 1024 || !tooltipOn.value || scrollBusy) return
  window.clearTimeout(hoverTimer)
  hoverId = id
  hoverTimer = window.setTimeout(() => { void showHover(id) }, 180)
}

function onWallHoverLeave() {
  window.clearTimeout(hoverTimer)
  hoverTimer = window.setTimeout(() => {
    hideHover()
  }, 120)
}

function onCardEnter() {
  window.clearTimeout(hoverTimer)
}

function onCardLeave() {
  window.clearTimeout(hoverTimer)
  hoverTimer = window.setTimeout(() => hideHover(), 100)
}

function onScrollForHover() {
  scheduleDepthSync()
  syncFooterGateOnScroll()
  if (hoverView.value) hideHover()
  scrollBusy = true
  window.clearTimeout(scrollBusyTimer)
  scrollBusyTimer = window.setTimeout(() => { scrollBusy = false }, 140)
}

function openEntry(id: string, opts?: { fromId?: string | null; preferHover?: boolean }) {
  if (opts?.preferHover && tooltipOn.value && window.innerWidth >= 1024) {
    const resolved = resolveV4Id(rawDataset.value, id)
    const anchor = wallRef.value?.getAnchorRect(resolved)
    if (anchor) {
      const r = anchor.getBoundingClientRect()
      if (r.top < 80 || r.bottom > window.innerHeight - 60) {
        window.scrollTo({ top: Math.max(0, r.top + window.scrollY - window.innerHeight * 0.4), behavior: 'auto' })
      }
    }
    hoverId = resolved
    wallRef.value?.highlightItem(resolved)
    void showHover(resolved)
    return
  }
  void openEntryDialog(id, opts?.fromId)
}

function waitForScrollTo(targetY: number, seq: number): Promise<boolean> {
  return new Promise((resolve) => {
    const maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight)
    const clampedY = Math.max(0, Math.min(maxScroll, Math.round(targetY)))
    if (Math.abs(window.scrollY - clampedY) <= 4 || prefersReducedMotion()) {
      window.scrollTo({ top: clampedY, behavior: 'auto' })
      resolve(seq === randomSeq && !unmounted)
      return
    }

    let settled = false
    let raf = 0
    let timer = 0
    let lastY = window.scrollY
    let stillFrames = 0
    let startedMoving = false

    const finish = (ok: boolean) => {
      if (settled) return
      settled = true
      if (raf) cancelAnimationFrame(raf)
      window.clearTimeout(timer)
      window.removeEventListener('wheel', onAbort)
      window.removeEventListener('touchstart', onAbort)
      window.removeEventListener('scrollend', onScrollEnd)
      if (cancelPendingScroll === abortFn) cancelPendingScroll = null
      resolve(ok && seq === randomSeq && !unmounted)
    }

    const abortFn = () => finish(false)
    const onAbort = () => finish(false)
    const onScrollEnd = () => {
      finish(Math.abs(window.scrollY - clampedY) <= 20)
    }

    cancelPendingScroll?.()
    cancelPendingScroll = abortFn

    window.addEventListener('wheel', onAbort, { passive: true, once: true })
    window.addEventListener('touchstart', onAbort, { passive: true, once: true })
    window.addEventListener('scrollend', onScrollEnd, { passive: true })
    window.scrollTo({ top: clampedY, behavior: 'smooth' })

    const check = () => {
      if (settled || seq !== randomSeq || unmounted) { finish(false); return }
      const curY = window.scrollY
      const dist = Math.abs(curY - clampedY)
      if (Math.abs(curY - lastY) > 0.5) startedMoving = true

      if (dist <= 3) {
        finish(true)
        return
      }
      if (startedMoving && Math.abs(curY - lastY) < 0.4) {
        stillFrames++
        if (stillFrames >= 4) {
          finish(dist <= 24)
          return
        }
      } else {
        stillFrames = 0
      }
      lastY = curY
      raf = requestAnimationFrame(check)
    }
    raf = requestAnimationFrame(check)
    timer = window.setTimeout(() => {
      if (Math.abs(window.scrollY - clampedY) > 12) {
        window.scrollTo({ top: clampedY, behavior: 'auto' })
      }
      finish(true)
    }, 2800)
  })
}

const EMPTY_REVEAL: V4RevealState = {
  phase: 'idle',
  direction: 'stay',
  spotRect: null,
  accentColor: '#ff8c3a',
  tier: '',
  category: '',
}
const revealState = ref<V4RevealState>({ ...EMPTY_REVEAL })
let pendingRevealId = ''

function abortReveal() {
  randomSeq++
  cancelPendingScroll?.()
  window.clearTimeout(randomTipTimer)
  window.clearTimeout(revealFadeTimer)
  revealFadeTimer = 0
  pendingRevealId = ''
  revealState.value = { ...EMPTY_REVEAL }
  clearLocateHighlight()
}

function confirmReveal() {
  const id = pendingRevealId
  if (!id) { abortReveal(); return }
  randomSeq++
  cancelPendingScroll?.()
  window.clearTimeout(randomTipTimer)
  window.clearTimeout(revealFadeTimer)
  revealFadeTimer = 0
  pendingRevealId = ''
  revealState.value = { ...EMPTY_REVEAL }
  clearLocateHighlight()
  void openEntryDialog(id)
}

function waitRandomBeat(ms: number, seq: number): Promise<boolean> {
  return new Promise((resolve) => {
    window.clearTimeout(randomTipTimer)
    randomTipTimer = window.setTimeout(() => {
      resolve(seq === randomSeq && !unmounted)
    }, ms)
  })
}

async function doRandom(overrideMode?: 'quick' | 'show') {
  if (!loaded.value && !(await whenReady())) return
  const order = navOrder()
  const target = pickRandom(filterResult.value.matched, order, activeView.value?.id)
  if (!target) { toast(t('noResults')); return }

  const seq = ++randomSeq
  cancelPendingScroll?.()
  cancelPendingLocate?.()
  window.clearTimeout(randomTipTimer)
  window.clearTimeout(revealFadeTimer)
  revealFadeTimer = 0
  pendingRevealId = ''
  revealState.value = { ...EMPTY_REVEAL }
  clearLocateHighlight()
  hideHover()

  const resolved = resolveV4Id(rawDataset.value, target)
  const mode = overrideMode ?? v4RandomMode.get()

  // 预加载目标词条详情分片，防止定位或直开后正文还在请求
  void ensureItemHydrated(resolved)

  // 快速随机：不滚动背景词条墙，直接打开（或在弹窗内原地切换）目标词条
  if (mode === 'quick') {
    void openEntryDialog(resolved)
    return
  }

  const reduced = prefersReducedMotion() || preset.value === 'ultra'
  if (activeView.value) {
    closeEntry()
    if (!(await waitRandomBeat(reduced ? 40 : 140, seq))) return
  }

  const anchor = wallRef.value?.getAnchorRect(resolved)
  const targetY = anchor
    ? Math.max(0, anchor.getBoundingClientRect().top + window.scrollY - window.innerHeight * 0.42)
    : window.scrollY

  // 减弱动效 / 极致性能：直接定位并简洁开启
  if (reduced) {
    const arrived = await waitForScrollTo(targetY, seq)
    if (!arrived || seq !== randomSeq || unmounted) return
    wallRef.value?.highlightItem(resolved)
    if (!(await waitRandomBeat(120, seq))) {
      if (seq === randomSeq) wallRef.value?.highlightItem(null)
      return
    }
    wallRef.value?.highlightItem(null)
    void openEntryDialog(resolved)
    return
  }

  // 阶段 1：无遮挡平滑滚动，顶部轻量航标指示方向与目标层级
  const targetItem = dataset.value.byId.get(resolved)
  const accentColor = targetItem?.categoryColor || '#ff8c3a'
  const deltaY = targetY - window.scrollY
  const direction: 'up' | 'down' | 'stay' = Math.abs(deltaY) < 48 ? 'stay' : deltaY > 0 ? 'down' : 'up'

  if (direction !== 'stay') {
    revealState.value = {
      ...EMPTY_REVEAL,
      phase: 'travel',
      direction,
      accentColor,
      tier: targetItem?.tier || '',
      category: targetItem?.category || '',
    }
  }

  const arrived = await waitForScrollTo(targetY, seq)
  if (!arrived || seq !== randomSeq || unmounted) {
    if (seq === randomSeq) {
      revealState.value = { ...EMPTY_REVEAL }
      wallRef.value?.highlightItem(null)
    }
    return
  }

  // 等一帧确保滚动最终停稳，再读取目标词条的真实视口矩形
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
  if (seq !== randomSeq || unmounted) return

  const freshAnchor = wallRef.value?.getAnchorRect(resolved)
  const rect = freshAnchor?.getBoundingClientRect()
  if (!rect || rect.width < 2 || rect.height < 2) {
    revealState.value = { ...EMPTY_REVEAL }
    void openEntryDialog(resolved)
    return
  }

  // 阶段 2：柔和光学径向聚焦 + 极简编辑级高亮轮廓与底线
  pendingRevealId = resolved
  wallRef.value?.highlightItem(resolved)
  revealState.value = {
    ...EMPTY_REVEAL,
    phase: 'focus',
    direction,
    spotRect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
    accentColor,
    tier: targetItem?.tier || '',
    category: targetItem?.category || '',
  }

  if (!(await waitRandomBeat(680, seq))) {
    if (seq === randomSeq) {
      pendingRevealId = ''
      revealState.value = { ...EMPTY_REVEAL }
      wallRef.value?.highlightItem(null)
    }
    return
  }

  // 阶段 3：柔光溶出并自然打开详情弹窗（独立计时卸载遮罩，不依赖未递增的 randomSeq）
  pendingRevealId = ''
  revealState.value = { ...revealState.value, phase: 'fade' }
  wallRef.value?.highlightItem(null)
  void openEntryDialog(resolved)
  window.clearTimeout(revealFadeTimer)
  revealFadeTimer = window.setTimeout(() => {
    revealFadeTimer = 0
    if (!unmounted && revealState.value.phase === 'fade') {
      revealState.value = { ...EMPTY_REVEAL }
    }
  }, 240)
}

function jumpTier(name: string) {
  const band = tierBands.value.find((b) => b.name === name)
  if (!band) return
  const wallEl = document.getElementById('v4-strata')
  const topDoc = wallEl ? wallEl.getBoundingClientRect().top + window.scrollY : 0
  window.scrollTo({
    top: Math.max(0, topDoc + band.top - 72),
    behavior: prefersReducedMotion() ? 'auto' : 'smooth',
  })
}

function clearLocateHighlight() {
  window.clearTimeout(locateHighlightTimer)
  locateHighlightTimer = 0
  wallRef.value?.highlightItem(null)
}

function focusWallItem(id: string) {
  const resolved = resolveV4Id(rawDataset.value, id)
  wallRef.value?.flush()
  const anchor = wallRef.value?.getAnchorRect(resolved)
  if (!anchor) return
  const targetY = Math.max(0, anchor.getBoundingClientRect().top + window.scrollY - window.innerHeight * 0.38)
  window.scrollTo({
    top: targetY,
    behavior: prefersReducedMotion() ? 'auto' : 'smooth',
  })
  clearLocateHighlight()
  wallRef.value?.highlightItem(resolved)
  wallRef.value?.pingItem(resolved, 'locate')
  locateHighlightTimer = window.setTimeout(() => {
    locateHighlightTimer = 0
    if (!unmounted) wallRef.value?.highlightItem(null)
  }, 1200)
}

function locateEntry(id: string) {
  if (!id) return
  cancelPendingLocate?.()
  clearLocateHighlight()
  const resolved = resolveV4Id(rawDataset.value, id)
  if (activeView.value) closeEntry()

  const runLocate = () => {
    if (unmounted || isDeactivated) return
    requestAnimationFrame(() => {
      if (!unmounted && !isDeactivated) focusWallItem(resolved)
    })
  }

  if (!overlayActive.get()) {
    nextTick(runLocate)
    return
  }

  let settled = false
  let safetyTimer = 0
  let unlisten: (() => void) | null = null
  const cleanup = () => {
    if (settled) return
    settled = true
    window.clearTimeout(safetyTimer)
    unlisten?.()
    unlisten = null
    if (cancelPendingLocate === cleanup) cancelPendingLocate = null
  }
  cancelPendingLocate = cleanup
  unlisten = overlayActive.listen((active) => {
    if (!active) {
      cleanup()
      runLocate()
    }
  })
  safetyTimer = window.setTimeout(() => {
    cleanup()
    runLocate()
  }, 320)
}

function stepMatch(dir: 1 | -1) {
  if (!isFiltered.value || filterResult.value.total === 0) return
  const order = navOrder()
  const matched = filterResult.value.matched
  const targets = matched ? order.filter((id) => matched.has(id)) : order
  if (!targets.length) return
  let next = activeMatchIdx.value + dir
  if (next < 0) next = targets.length - 1
  else if (next >= targets.length) next = 0
  activeMatchIdx.value = next
  focusWallItem(targets[next])
}

watch(() => filterResult.value.visibleOrder, () => {
  activeMatchIdx.value = -1
})

async function scrollToBottom() {
  if (!loaded.value) await whenReady()
  if (unmounted) return
  wallRef.value?.flush()
  await nextTick()
  openFooter(true)
}

function readDeepLink() {
  if (typeof window === 'undefined' || !loaded.value) return
  const url = new URL(window.location.href)
  const rawHash = url.hash.replace(/^#/, '')
  const rawItem = url.searchParams.get('item') || url.searchParams.get('entry') || ''
  const targetId = rawHash || rawItem
  if (!targetId) return

  const rawTrail = url.searchParams.get('trail')
  if (rawTrail) {
    const decoded = decodeTrail(rawTrail)
    if (decoded.length) {
      trail.value = decoded.map((id) => {
        const res = resolveV4Id(rawDataset.value, id)
        return { id: res, title: dataset.value.byId.get(res)?.title || res }
      })
    }
  }

  window.clearTimeout(deepLinkTimer)
  deepLinkTimer = window.setTimeout(() => {
    if (!unmounted) {
      void openEntryDialog(targetId)
    }
  }, 60)
}

function onOpenModalSignal(e: Event) {
  const raw = (e as CustomEvent).detail
  if (typeof raw !== 'string' || !raw) return
  wallRef.value?.flush()
  void openEntryDialog(raw)
}

function onGlobalKey(e: KeyboardEvent) {
  if (introPhase.value !== 'hidden') return
  const tag = document.activeElement?.tagName
  const typing = tag === 'INPUT' || tag === 'TEXTAREA'

  const mod = e.metaKey || e.ctrlKey
  const keyLower = e.key.toLowerCase()
  const isK = keyLower === 'k' || e.code === 'KeyK'
  const isF = keyLower === 'f' || e.code === 'KeyF'
  if (mod && !e.shiftKey && !e.altKey && isK) {
    e.preventDefault()
    e.stopPropagation()
    cmdBarRef.value?.focusSearch()
    return
  }
  if (mod && !e.shiftKey && !e.altKey && isF) {
    const hasModal = !!(activeView.value || settingsOpen.value || shortcutsOpen.value || showOnThisDay.value)
      || !!document.querySelector('.modal-overlay')
    if (!hasModal) {
      e.preventDefault()
      e.stopPropagation()
      cmdBarRef.value?.focusSearch()
      return
    }
  }

  if (e.key === 'Escape') {
    if (shortcutsOpen.value || settingsOpen.value || showOnThisDay.value || activeView.value) return
    if (revealState.value.phase !== 'idle') { abortReveal(); return }
    randomSeq++
    cancelPendingScroll?.()
    cancelPendingLocate?.()
    window.clearTimeout(randomTipTimer)
    clearLocateHighlight()
    if (cmdBarRef.value?.closeDropdowns()) return
    if (typing && document.activeElement instanceof HTMLElement) {
      document.activeElement.blur()
    }
    return
  }

  if (typing) return
  if (e.key === '?') { e.preventDefault(); shortcutsOpen.value = !shortcutsOpen.value; return }
  if (e.key === '/') { e.preventDefault(); cmdBarRef.value?.focusSearch(); return }

  if (settingsOpen.value || shortcutsOpen.value || showOnThisDay.value) return
  if (!e.ctrlKey && !e.metaKey && !e.altKey) {
    const k = e.key.toLowerCase()
    // 弹窗打开时也允许使用 R / Shift+R 抽选随机词条
    if (k === 'r') { e.preventDefault(); void doRandom(e.shiftKey ? 'quick' : undefined); return }
    if (activeView.value) return
    if (k === 'f') { e.preventDefault(); cmdBarRef.value?.togglePanel('bar') }
    else if (k === 'm') {
      e.preventDefault()
      const next = !showMinimap.get()
      showMinimap.set(next)
      toast(next ? t('v4MinimapShownToast') : t('v4MinimapHiddenToast'))
    }
    else if (k === 'n' && isFiltered.value && filterResult.value.total > 0) {
      e.preventDefault()
      stepMatch(e.shiftKey ? -1 : 1)
    }
  }
}

watch(tooltipOn, (on) => {
  if (typeof document !== 'undefined') document.documentElement.setAttribute('data-detail', 'modal')
  if (!on) hideHover()
}, { immediate: true })

watch(fs, (v) => {
  if (typeof document !== 'undefined') {
    document.documentElement.style.setProperty('--item-font-size', FONT_SCALE_MAP[v] || '1rem')
  }
}, { immediate: true })

watch(() => route.query.item, (v) => {
  if (v) readDeepLink()
})

watch([loaded, () => filterResult.value.total, wallVignetteOn, wallBlurOn], () => {
  nextTick(() => {
    scheduleDepthSync()
    syncFooterGateOnScroll()
  })
})

const buildDate = computed(() => formatUnixDate(dataset.value.generatedAt))

const rootClass = computed(() => ({
  'is-compact': density.value === 'compact',
  'is-left': align.value === 'left',
  'no-float': fltMode.value === 'none',
  'is-immersive': immersive.value,
  'is-colorblind': cb.value,
  'no-fav-mark': !favMark.value,
  'no-entry-tags': !entryTags.value,
  'is-ultra': preset.value === 'ultra',
  'is-intro-active': introPhase.value !== 'hidden',
  'is-intro-flying': introPhase.value === 'flying',
  'is-intro-revealing': introRevealing.value,
}))

async function retryLoad(): Promise<boolean> {
  const ok = await retryDataLoad()
  if (ok && !unmounted) {
    applyV3UrlState(window.location.search, rawDataset.value)
  }
  return ok
}

// 防止 pickLinks 未被 tree-shake 时产生未使用警告
void pickLinks

const ctx: V4Context = {
  dataset: dataset as unknown as V4Context['dataset'],
  loading,
  loadError,
  retryLoad,
  buildDate,
  filter: filterResult,
  isFiltered,
  search,
  trail,
  activeView,
  tierBands,
  perfStats,
  catShapes,
  bitsetIndex,
  detailVersion,
  openEntry,
  openEntryDialog,
  closeEntry,
  pickAndShowRandom: (mode) => { void doRandom(mode) },
  jumpTier,
  scrollToBottom,
  toggleFilterPanel: (source) => cmdBarRef.value?.togglePanel(source),
  openSettings: () => { settingsOpen.value = true },
  openShortcuts: () => { shortcutsOpen.value = true },
  openOnThisDay: () => { showOnThisDay.value = true },
  prefetchTier,
  ensureItemHydrated,
  isItemHydrating,
  captureSnapshot: async () => {
    const ok = await wallRef.value?.captureViewportPng()
    toast(ok ? t('v4SnapshotOkToast') : t('v4SnapshotFailToast'))
  },
  pingItem: (id: string) => {
    wallRef.value?.pingItem(resolveV4Id(rawDataset.value, id))
  },
  locateEntry,
  stepMatch,
  activeMatchIdx,
  toast,
  switchToV3,
}
provide(V4_CTX_KEY, ctx)

const unbindUrlAtoms: Array<() => void> = []

function bindGlobalListeners() {
  window.removeEventListener('keydown', onGlobalKey, true)
  window.removeEventListener('scroll', onScrollForHover)
  window.removeEventListener('resize', scheduleDepthSync)
  window.removeEventListener('wheel', onWallWheel)
  window.removeEventListener('touchstart', onWallTouchStart)
  window.removeEventListener('touchmove', onWallTouchMove)
  window.removeEventListener('touchend', onWallTouchEnd)
  document.removeEventListener('open-item-modal', onOpenModalSignal)
  window.addEventListener('keydown', onGlobalKey, true)
  window.addEventListener('scroll', onScrollForHover, { passive: true })
  window.addEventListener('resize', scheduleDepthSync, { passive: true })
  window.addEventListener('wheel', onWallWheel, { passive: false })
  window.addEventListener('touchstart', onWallTouchStart, { passive: true })
  window.addEventListener('touchmove', onWallTouchMove, { passive: true })
  window.addEventListener('touchend', onWallTouchEnd, { passive: true })
  document.addEventListener('open-item-modal', onOpenModalSignal)
}

function unbindGlobalListeners() {
  window.removeEventListener('keydown', onGlobalKey, true)
  window.removeEventListener('scroll', onScrollForHover)
  window.removeEventListener('resize', scheduleDepthSync)
  window.removeEventListener('wheel', onWallWheel)
  window.removeEventListener('touchstart', onWallTouchStart)
  window.removeEventListener('touchmove', onWallTouchMove)
  window.removeEventListener('touchend', onWallTouchEnd)
  document.removeEventListener('open-item-modal', onOpenModalSignal)
}

let readyDispatched = false
let readySafetyTimer = 0

function releaseBootShield() {
  if (readyDispatched || unmounted) return
  readyDispatched = true
  window.clearTimeout(readySafetyTimer)
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      if (!unmounted) document.dispatchEvent(new CustomEvent('vue-ready'))
    })
  })
}

watch(
  [loaded, loadError, () => perfStats.value.atlasStage],
  ([isLoaded, isErr, stage]) => {
    if (readyDispatched) return
    if (isErr) {
      releaseBootShield()
      return
    }
    if (!isLoaded) {
      document.dispatchEvent(new CustomEvent('shield-status', { detail: { label: t('v4BootLoadingArchive') } }))
      return
    }
    if (stage === 'loading') {
      document.dispatchEvent(new CustomEvent('shield-status', { detail: { label: t('v4BootDrawingWall') } }))
      window.clearTimeout(readySafetyTimer)
      readySafetyTimer = window.setTimeout(releaseBootShield, 850)
      return
    }
    releaseBootShield()
  },
)

onMounted(async () => {
  bindGlobalListeners()
  scheduleDepthSync()
  if (introPhase.value !== 'hidden') {
    window.scrollTo(0, 0)
    releaseBootShield()
  } else if (!loaded.value || perfStats.value.atlasStage === 'loading') {
    document.dispatchEvent(new CustomEvent('shield-hold', {
      detail: { label: loaded.value ? t('v4BootDrawingWall') : t('v4BootLoadingArchive') },
    }))
    readySafetyTimer = window.setTimeout(releaseBootShield, loaded.value ? 850 : 3200)
  } else {
    releaseBootShield()
  }
  if (!(await whenReady()) || unmounted) return

  applyV3UrlState(window.location.search, rawDataset.value)
  for (const atom of [
    searchQuery, activeCategories, activeTags, hiddenCategories, hiddenTags,
    specialFilter, favFilter, tagFilterMode, searchMode, searchFuzzyMode, sortMode, scatterMode,
  ]) {
    unbindUrlAtoms.push(atom.listen(() => syncUrl(false)))
  }

  requestAnimationFrame(() => { readDeepLink() })
})

onActivated(() => {
  isDeactivated = false
  bindGlobalListeners()
  wallRef.value?.setPaused(false)
})

onDeactivated(() => {
  isDeactivated = true
  // 离开词条墙（如从详情里的标签/类别跳转 Handbook）时关闭详情弹窗，
  // 否则 KeepAlive 保留的 V4EntryDialog 会一直持有 overlay 滚动锁，导致目标页无法滚动
  if (activeView.value) closeEntry()
  unbindGlobalListeners()
  hideHover()
  abortReveal()
  cancelPendingLocate?.()
  wallRef.value?.setPaused(true)
  if (introPhase.value !== 'hidden') {
    writeIntroSeen()
    introPhase.value = 'hidden'
  }
  introRevealing.value = false
  window.clearTimeout(introRevealTimer)
})

onBeforeUnmount(() => {
  unmounted = true
  randomSeq++
  cancelPendingScroll?.()
  cancelPendingLocate?.()
  resetFooterGateTimers()
  while (unbindUrlAtoms.length) unbindUrlAtoms.pop()?.()
  window.clearTimeout(toastTimer)
  window.clearTimeout(hoverTimer)
  window.clearTimeout(scrollBusyTimer)
  window.clearTimeout(deepLinkTimer)
  window.clearTimeout(randomTipTimer)
  window.clearTimeout(revealFadeTimer)
  window.clearTimeout(locateHighlightTimer)
  window.clearTimeout(deferredOpenTimer)
  window.clearTimeout(readySafetyTimer)
  window.clearTimeout(introRevealTimer)
  if (seoRaf) cancelAnimationFrame(seoRaf)
  if (depthRaf) cancelAnimationFrame(depthRaf)
  if (mastParallaxRaf) cancelAnimationFrame(mastParallaxRaf)
  unbindGlobalListeners()
})
</script>

<template>
  <div id="v4-capture" class="v4-root" :class="rootClass" :style="{ '--v4-depth': scrollDepth }">
    <V4Bg />

    <div v-if="wallBlurOn" class="v4-wall-blur" aria-hidden="true" />
    <div v-if="wallVignetteOn" class="v4-wall-vignette" aria-hidden="true" />

    <div class="v4-content">
      <V4Masthead />

      <a href="#v4-colophon" class="v4-skip" @click="openFooter(false)">{{ t('skipWall') }}</a>

      <V4CommandBar ref="cmdBarRef" />

      <main id="v4-strata-wrap">
        <V4Wall
          ref="wallRef"
          @hover="onWallHover"
          @hover-leave="onWallHoverLeave"
          @open="(id) => openEntry(id)"
          @locate-clear="clearLocateHighlight"
        />

        <div v-if="!loading && !loadError && fltFilterMode !== 'dim' && isFiltered && filterResult.total === 0" class="v4-empty">
          <p class="v4-empty-msg">{{ t('noResults') }}</p>
          <div class="v4-empty-actions">
            <button
              v-if="searchQuery.trim() && searchFuzzyMode === 'exact'"
              type="button"
              class="v4-empty-btn v4-empty-btn--accent"
              @click="setSearchFuzzyMode('fuzzy')"
            >{{ t('searchTryFuzzy') }}</button>
            <button type="button" class="v4-empty-btn" @click="resetFilters()">{{ t('clearAll') }}</button>
          </div>
        </div>
      </main>

      <V4Colophon :footerGate="footerGate" :open="footerOpen" @unlock-footer="openFooter(true)" />
    </div>

    <V4HoverCard
      ref="hoverCardRef"
      :view="hoverView"
      :anchorTarget="hoverAnchor"
      @enter="onCardEnter"
      @leave="onCardLeave"
    />

    <V4RandomReveal
      :state="revealState"
      @abort="abortReveal"
      @confirm="confirmReveal"
    />

    <V4EntryDialog />

    <V4FloatingButtons />

    <V4PerfHud v-if="isDev && introPhase === 'hidden'" />

    <V4Tuner v-if="isDev && introPhase === 'hidden'" />

    <V4Settings v-if="settingsOpen" @close="settingsOpen = false" @toast="toast" />
    <V4Shortcuts v-if="shortcutsOpen" @close="shortcutsOpen = false" />
    <OnThisDayModal v-if="showOnThisDay" @close="showOnThisDay = false" />

    <Transition name="v4-toast">
      <div v-if="toastMsg" class="v4-toast" role="status" aria-live="polite">{{ toastMsg }}</div>
    </Transition>

    <V4IntroCurtain
      v-if="introPhase !== 'hidden'"
      :phase="introPhase === 'flying' ? 'flying' : 'idle'"
      @enter="onIntroEnter"
      @landed="onIntroLanded"
    />
  </div>
</template>

<style scoped>
.v4-toast {
  position: fixed;
  left: 50%;
  bottom: 2rem;
  z-index: var(--v4-z-toast, 100010);
  transform: translate(-50%, 0);
  padding: 0.55rem 1rem;
  border: 1px solid var(--white-12);
  border-radius: var(--v4-r-md);
  background: rgba(10, 12, 16, 0.94);
  color: var(--white-85);
  font-size: var(--font-xs);
  letter-spacing: 0.06em;
  box-shadow: var(--v4-shadow-lg);
  pointer-events: none;
}
.v4-toast-enter-active {
  transition: opacity var(--v4-t-fast, 140ms) var(--v4-ease, ease-out),
    transform var(--v4-t-fast, 140ms) var(--v4-ease, ease-out);
}
.v4-toast-leave-active {
  transition: opacity var(--v4-t-fast, 140ms) ease-in,
    transform var(--v4-t-fast, 140ms) ease-in;
}
.v4-toast-enter-from,
.v4-toast-leave-to {
  opacity: 0;
  transform: translate(-50%, 6px);
}
</style>

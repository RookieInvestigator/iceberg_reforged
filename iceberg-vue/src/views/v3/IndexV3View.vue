<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onActivated, onBeforeUnmount, onDeactivated, onMounted, provide, ref, shallowRef, watch } from 'vue'
import { useRoute } from 'vue-router'
import { useEventListener } from '@vueuse/core'

import { formatUnixDate } from '../../lib/data'
import { prefersReducedMotion } from '../../lib/motion'
import { toPlainText } from '../../lib/richText'
import { applySeoMeta, resolveRouteSeo, SITE_NAME } from '../../lib/seo'
import { useI18n } from '../../lib/useI18n'
import { FILTER_VISIBLE_KEY, TRAIL_KEY } from '../../lib/injectionKeys'
import { resolvePresenter, type EntryView } from '../../lib/iceberg/entryView'
import { pickLinks } from '../../lib/iceberg/entryLinks'
import { decodeTrail, encodeTrail, useTrail } from '../../lib/iceberg/useTrail'
import { resolveV3Id, useV3Data } from '../../lib/v3/dataSource'
import { isTierShardLoaded } from '../../lib/dataLoader'
import { useV3Search } from '../../lib/v3/search'
import { useV3Filter } from '../../lib/v3/filter'
import { createV3EntryViewFactory, createV3TooltipView, pickRandom } from '../../lib/v3/entryView'
import { applyV3UrlState, snapshotV3UrlState, writeV3UrlParams } from '../../lib/v3/urlState'
import { V3_CTX_KEY, type V3Context } from '../../lib/v3/keys'
import {
  fontSize, floatMode, detailMode, filterMode, immersiveMode, bgMode,
  scatterMode, showTrail, FONT_SCALE_MAP, v3Density, v3Align,
  colorblindMode, showFavMark, showEntryTags,
  searchQuery, activeCategories, activeTags,
  hiddenCategories, hiddenTags, specialFilter, favFilter,
  tagFilterMode, searchMode, searchFuzzyMode, sortMode,
  resetFilters, markRead,
} from '../../lib/v3/store'

import IcebergBg from '../../components/layout/IcebergBg.vue'
import V3Masthead from '../../components/v3/V3Masthead.vue'
import V3CommandBar from '../../components/v3/V3CommandBar.vue'
import V3Wall from '../../components/v3/V3Wall.vue'
import V3HoverCard from '../../components/v3/V3HoverCard.vue'
import V3EntryDialog from '../../components/v3/V3EntryDialog.vue'
import V3FloatingButtons from '../../components/v3/V3FloatingButtons.vue'
import V3Colophon from '../../components/v3/V3Colophon.vue'
import '../../styles/v3.css'

const OnThisDayModal = defineAsyncComponent(() => import('../../components/calendar/OnThisDayModal.vue'))
const V3Settings = defineAsyncComponent(() => import('../../components/v3/V3Settings.vue'))
const V3Shortcuts = defineAsyncComponent(() => import('../../components/v3/V3Shortcuts.vue'))

const { t } = useI18n()
const route = useRoute()

const {
  dataset,
  itemsRef,
  loaded,
  loading,
  loadError,
  initPromise,
  retryLoad: retryDataLoad,
  prefetchTier,
  ensureItemHydrated,
  isItemHydrating,
} = useV3Data()
const search = useV3Search(() => itemsRef.value)
const { result: filterResult, isFiltered } = useV3Filter(
  () => itemsRef.value,
  () => search.resultSet.value,
  (id) => resolveV3Id(dataset.value, id),
)

// 供 ExportModal 消费当前筛选可见集
const filterVisibleRef = shallowRef<Set<string> | null>(null)
watch(() => filterResult.value.visible, (v) => { filterVisibleRef.value = v }, { immediate: true })
provide(FILTER_VISIBLE_KEY, filterVisibleRef)

const showOnThisDay = ref(false)

const { trail, push: trailPush, reset: trailReset, surface: trailSurface } = useTrail()
provide(TRAIL_KEY, { trail })
const trailOn = showTrail

const fs = fontSize
const fltMode = floatMode
const detailModeVal = detailMode
const fltFilterMode = filterMode
const immersive = immersiveMode
const bg = bgMode
const density = v3Density
const align = v3Align
const cb = colorblindMode
const favMark = showFavMark
const entryTags = showEntryTags

interface WallApi {
  flush: () => void
  markRead: (id: string) => void
  markFav: (id: string) => void
  setTooltipActive: (id: string | null) => void
  getEl: (id: string) => HTMLElement | null
  getWall: () => { ids: string[]; order: string[]; scatter: boolean } | null
}
interface CmdBarApi {
  togglePanel: (source?: 'fab' | 'bar') => void
  focusSearch: () => void
  closeDropdowns: () => boolean
}
interface HoverCardApi {
  rootEl: HTMLElement | null
}

const wallRef = ref<WallApi | null>(null)
const cmdBarRef = ref<CmdBarApi | null>(null)
const hoverCardRef = ref<HoverCardApi | null>(null)

/** 等数据索引就绪；失败时返回 false（错误态由 loadError + 重试按钮承担），调用方直接退出。 */
async function whenReady(): Promise<boolean> {
  await initPromise
  return loaded.value
}

function navOrder(): string[] {
  const w = wallRef.value?.getWall()
  const vis = filterResult.value.visible
  // 以墙的完整渲染顺序为准（order 覆盖尚未挂载的层），避免渐进挂载期间导航顺序与墙不一致；
  // 墙未就绪或被搜索/筛选收窄时回退可见序
  if (w && w.order.length === dataset.value.items.length) {
    return vis ? w.order.filter((id) => vis.has(id)) : w.order
  }
  return filterResult.value.visibleOrder
}

const viewFactory = computed(() => createV3EntryViewFactory(dataset.value, navOrder))

const activeView = ref<EntryView | null>(null)
const settingsOpen = ref(false)
const shortcutsOpen = ref(false)
const toastMsg = ref('')
let toastTimer = 0
let deepLinkTimer = 0
let randomTipTimer = 0

function toast(msg: string) {
  toastMsg.value = msg
  window.clearTimeout(toastTimer)
  toastTimer = window.setTimeout(() => { toastMsg.value = '' }, 1800)
}

function syncUrl(clearItem = true) {
  if (typeof window === 'undefined') return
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
    window.history.replaceState(null, '', next)
  }
}

watch(trailOn, () => {
  if (trail.value.length) syncUrl(true)
})

let dialogOpenSeq = 0

async function openEntryDialog(id: string, fromId?: string | null) {
  const seq = ++dialogOpenSeq
  if (!loaded.value) {
    if (!(await whenReady()) || seq !== dialogOpenSeq || unmounted) return
  }
  const resolved = resolveV3Id(dataset.value, id)
  const item = dataset.value.byId.get(resolved)
  const alreadyLoaded = Boolean(item && isTierShardLoaded(item.tierIndex))
  const hydration = ensureItemHydrated(resolved)
  const v = viewFactory.value(resolved)
  if (!v) { toast(t('noResults')); return }
  hideHover()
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
  syncUrl()
  markRead(v.id)
  wallRef.value?.markRead(v.id)
  activeView.value = {
    ...v,
    depth: Math.max(0, trail.value.findIndex((n) => n.id === v.id)),
  }

  if (!alreadyLoaded) {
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
  syncUrl()
}

watch(activeView, (view) => {
  if (!view) {
    applySeoMeta(resolveRouteSeo('/'))
    return
  }
  const plain = toPlainText(view.desc || '').trim()
  applySeoMeta({
    title: `${view.title} · ${SITE_NAME}`,
    description: plain || `${view.title}（${view.tier} · ${view.category}），收录于中文兔子洞冰山图档案。`,
    canonicalPath: '/',
  })
})

// ── Tooltip 悬浮卡片控制（桌面 tooltip 模式：200ms 延迟 / 滚动节流 / 移入卡片保活） ──
const hoverView = ref<EntryView | null>(null)
const hoverAnchorEl = ref<HTMLElement | null>(null)
let hoverTimer = 0
let hoverEntryEl: HTMLElement | null = null
let scrollBusy = false
let scrollBusyTimer = 0

let hoverSeq = 0

async function showHover(el: HTMLElement, id: string) {
  if (window.innerWidth < 1024 || detailModeVal.value === 'modal') return
  const seq = ++hoverSeq
  if (!loaded.value) {
    if (!(await whenReady()) || seq !== hoverSeq || unmounted || detailModeVal.value === 'modal') return
  }
  if (hoverEntryEl !== el) return
  const resolved = resolveV3Id(dataset.value, id)
  const item = dataset.value.byId.get(resolved)
  const alreadyLoaded = Boolean(item && isTierShardLoaded(item.tierIndex))
  const hydration = ensureItemHydrated(resolved)
  const v = createV3TooltipView(dataset.value, resolved)
  if (!v) return
  hoverAnchorEl.value = el
  hoverView.value = v
  wallRef.value?.setTooltipActive(resolved)

  if (!alreadyLoaded) {
    await hydration
    if (seq !== hoverSeq || unmounted || detailModeVal.value === 'modal') return
    if (hoverAnchorEl.value !== el || hoverView.value?.id !== resolved) return
    const refreshed = createV3TooltipView(dataset.value, resolved)
    if (refreshed) hoverView.value = refreshed
  }
}

function hideHover() {
  hoverSeq++
  if (hoverTimer) {
    window.clearTimeout(hoverTimer)
    hoverTimer = 0
  }
  if (!hoverEntryEl && !hoverAnchorEl.value && !hoverView.value) return
  hoverEntryEl = null
  hoverAnchorEl.value = null
  hoverView.value = null
  wallRef.value?.setTooltipActive(null)
}

function onCardEnter() {
  hoverEntryEl = null
}

function onCardLeave() {
  hideHover()
}

function onScrollOrResize() {
  scrollBusy = true
  hideHover()
  window.clearTimeout(scrollBusyTimer)
  scrollBusyTimer = window.setTimeout(() => { scrollBusy = false }, 300)
}
useEventListener(window, 'scroll', onScrollOrResize, { passive: true })
useEventListener(window, 'resize', onScrollOrResize, { passive: true })

async function openEntry(
  rawId: string,
  opts: { fromId?: string | null; preferHover?: boolean } = {},
) {
  if (!(await whenReady()) || unmounted) return
  const id = resolveV3Id(dataset.value, rawId)
  if (!id) return
  const item = dataset.value.byId.get(id)
  if (!item) { toast(t('noResults')); return }

  const presenter = resolvePresenter({ viewport: window.innerWidth, detailMode: detailModeVal.value })
  if (presenter === 'modal' || presenter === 'sheet' || opts.fromId) {
    void openEntryDialog(id, opts.fromId)
    return
  }

  // 桌面 tooltip 模式：若为随机/深链定位，提前预取分片并滚动到词条后展示悬浮卡
  if (opts.preferHover) {
    prefetchTier(item.tierIndex)
    await settleWall(id)
    if (unmounted) return
    const el = await waitForEntryEl(id)
    if (!el) { void openEntryDialog(id); return }
    await scrollToElement(el, 'center')
    if (unmounted) return
    window.clearTimeout(randomTipTimer)
    randomTipTimer = window.setTimeout(() => {
      hoverEntryEl = el
      void showHover(el, id)
    }, 600)
    return
  }

  // 点击/键盘激活词条本体：确保详情分片水合后读取主链接
  await ensureItemHydrated(id)
  if (unmounted) return
  const hydrated = dataset.value.byId.get(id) || item
  const mainUrl = pickLinks(hydrated.link, dataset.value.references.get(hydrated.id)).main?.url
  markRead(hydrated.id)
  wallRef.value?.markRead(hydrated.id)
  if (mainUrl) window.open(mainUrl, '_blank', 'noopener')
}

// ── 词条墙事件委托（#v3-strata） ──
let strataEl: HTMLElement | null = null
function entryElFrom(e: Event): HTMLElement | null {
  return (e.target as HTMLElement | null)?.closest<HTMLElement>('.v3-entry[data-id]') ?? null
}
function onWallClick(e: Event) {
  const el = entryElFrom(e)
  if (!el?.dataset.id) return
  void openEntry(el.dataset.id)
}
function onWallMouseOver(e: MouseEvent) {
  if (scrollBusy || detailModeVal.value === 'modal' || window.innerWidth < 1024) return
  const el = entryElFrom(e)
  if (!el?.dataset.id) { hideHover(); return }
  if (el === hoverEntryEl) return
  hoverEntryEl = el
  window.clearTimeout(hoverTimer)
  const id = el.dataset.id
  const entryItem = dataset.value.byId.get(resolveV3Id(dataset.value, id))
  if (entryItem) prefetchTier(entryItem.tierIndex)
  hoverTimer = window.setTimeout(() => { void showHover(el, id) }, 200)
}
function onWallMouseLeave(e: MouseEvent) {
  if (detailModeVal.value === 'modal') return
  window.clearTimeout(hoverTimer)
  hoverEntryEl = null
  const to = e.relatedTarget as HTMLElement | null
  const tipEl = hoverCardRef.value?.rootEl
  if (to && tipEl && (to === tipEl || tipEl.contains(to))) return
  if (!to || !to.closest('#v3-strata')) hideHover()
}
function onWallKeyDown(e: KeyboardEvent) {
  if (e.key !== 'Enter' && e.key !== ' ') return
  const el = entryElFrom(e)
  if (!el?.dataset.id) return
  e.preventDefault()
  openEntry(el.dataset.id)
}

function flushWall() {
  wallRef.value?.flush()
}

// ── 可靠滚动：渐进挂载 / 分片水合 / content-visibility 估算都会在滚动后继续改变布局，
//    因此统一走「先挂载并水合 → 等布局落定 → 滚动 → 逐帧校正到落点稳定」的流程。 ──
function nextFrame(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => resolve())
    else window.setTimeout(resolve, 16)
  })
}

/** 让墙挂载全部层并等布局落定；hydrateId 存在时先水合其所在分片，避免节点高度变化导致落点偏移。 */
async function settleWall(hydrateId?: string) {
  flushWall()
  if (hydrateId) await ensureItemHydrated(hydrateId)
  await nextTick()
  await nextFrame()
}

/** 头部遮挡补偿沿用 CSS 里的 scroll-margin-top（.v3-tier 为 90px），避免在 JS 里重复写死高度。 */
function scrollMarginTopOf(el: HTMLElement): number {
  const raw = window.getComputedStyle(el).scrollMarginTop
  const n = Number.parseFloat(raw)
  return Number.isFinite(n) ? n : 0
}

function measureScrollTop(el: HTMLElement, block: 'start' | 'center'): number {
  const rect = el.getBoundingClientRect()
  const top = window.scrollY + rect.top
  if (block === 'center') return top - Math.max(0, (window.innerHeight - rect.height) / 2)
  return top - scrollMarginTopOf(el)
}

async function scrollToElement(el: HTMLElement, block: 'start' | 'center') {
  const behavior: ScrollBehavior = prefersReducedMotion() ? 'auto' : 'smooth'
  let last = measureScrollTop(el, block)
  window.scrollTo({ top: last, behavior })
  // 落点用「文档绝对偏移」衡量，与平滑动画进度无关；布局变化时重新瞄准，连续两帧稳定即收敛
  let stable = 0
  for (let pass = 0; pass < 60 && stable < 2; pass++) {
    await nextFrame()
    const top = measureScrollTop(el, block)
    if (Math.abs(top - last) <= 1) { stable++; continue }
    stable = 0
    last = top
    window.scrollTo({ top, behavior })
  }
}

async function waitForEntryEl(id: string): Promise<HTMLElement | null> {
  for (let tries = 0; tries < 6; tries++) {
    const el = wallRef.value?.getEl(id)
    if (el && el.isConnected) return el
    await nextFrame()
  }
  return null
}

function doRandom() {
  const pool = filterResult.value.matched
  if (pool && pool.size === 0) {
    toast(t('noResults'))
    return
  }
  const id = pickRandom(pool, navOrder(), activeView.value?.id)
  if (!id) {
    toast(t('noResults'))
    return
  }
  openEntry(id, { preferHover: true })
}

async function jumpTier(name: string) {
  if (!(await whenReady()) || unmounted) return
  // 目标层先挂载并水合，否则分片未加载 / DOM 未更新时测量出的落点会偏上
  await settleWall(dataset.value.tiers[name]?.[0]?.id)
  if (unmounted) return
  const el = document.querySelector<HTMLElement>(`.v3-tier[data-tier="${CSS.escape(name)}"]`)
  if (el) await scrollToElement(el, 'start')
}

async function readDeepLink() {
  if (!(await whenReady()) || unmounted) return
  const qs = new URLSearchParams(window.location.search)
  const restoredIds = trailOn.value
    ? decodeTrail(qs.get('trail')).map((id) => resolveV3Id(dataset.value, id)).filter((id) => dataset.value.byId.has(id))
    : []
  if (restoredIds.length > 0) {
    flushWall()
    trail.value = restoredIds.map((id) => {
      const it = dataset.value.byId.get(id)!
      return { id: it.id, title: it.title }
    })
    const last = restoredIds[restoredIds.length - 1]
    const from = restoredIds.length > 1 ? restoredIds[restoredIds.length - 2] : undefined
    deepLinkTimer = window.setTimeout(() => { void openEntryDialog(last, from) }, 200)
    return
  } else if (qs.has('trail')) {
    syncUrl()
  }

  const queryId = typeof route.query.item === 'string'
    ? route.query.item
    : (typeof route.query.entry === 'string' ? route.query.entry : '')
  const rawHash = window.location.hash.slice(1)
  const targetRaw = queryId || (/^[a-f0-9]{8}$/i.test(rawHash) ? rawHash : '')
  if (!targetRaw) return

  const resolved = resolveV3Id(dataset.value, targetRaw)
  if (!dataset.value.byId.has(resolved)) {
    window.history.replaceState(null, '', window.location.pathname + window.location.search)
    return
  }
  flushWall()
  deepLinkTimer = window.setTimeout(() => { void openEntry(resolved, { preferHover: true }) }, 250)
}

function onOpenModalSignal(e: Event) {
  const raw = (e as CustomEvent).detail
  if (typeof raw !== 'string' || !raw) return
  flushWall()
  void openEntryDialog(raw)
}

// ── 全局快捷键协调器（不干扰表单输入，不穿透已打开的详情弹窗） ──
function onGlobalKey(e: KeyboardEvent) {
  const tag = document.activeElement?.tagName
  const typing = tag === 'INPUT' || tag === 'TEXTAREA'

  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault()
    cmdBarRef.value?.focusSearch()
    return
  }

  if (e.key === 'Escape') {
    if (shortcutsOpen.value || settingsOpen.value || showOnThisDay.value || activeView.value) return
    if (cmdBarRef.value?.closeDropdowns()) return
    if (typing && document.activeElement instanceof HTMLElement) {
      document.activeElement.blur()
    }
    return
  }

  if (typing) return
  if (e.key === '?') { e.preventDefault(); shortcutsOpen.value = !shortcutsOpen.value; return }
  if (e.key === '/') { e.preventDefault(); cmdBarRef.value?.focusSearch(); return }

  if (activeView.value || settingsOpen.value || shortcutsOpen.value || showOnThisDay.value) return
  if (!e.ctrlKey && !e.metaKey && !e.altKey) {
    const k = e.key.toLowerCase()
    if (k === 'r') { e.preventDefault(); doRandom() }
    else if (k === 'f') { e.preventDefault(); cmdBarRef.value?.togglePanel('bar') }
  }
}

watch(detailModeVal, (m) => {
  if (typeof document !== 'undefined') document.documentElement.setAttribute('data-detail', m)
  if (m === 'modal') hideHover()
}, { immediate: true })

// 减弱动效的 `data-motion` 属性由 lib/motion.ts 全局维护（系统偏好 ∪ 站点开关），此处不再重复写入

watch(fs, (v) => {
  if (typeof document !== 'undefined') {
    document.documentElement.style.setProperty('--item-font-size', FONT_SCALE_MAP[v] || '1rem')
  }
}, { immediate: true })

watch(() => route.query.item, (v) => {
  if (v) readDeepLink()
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
}))

async function retryLoad(): Promise<boolean> {
  const ok = await retryDataLoad()
  if (ok && !unmounted) {
    applyV3UrlState(window.location.search, dataset.value)
  }
  return ok
}

/** 「到底部」：渐进挂载未完成时页面高度只有前几层，必须先让墙挂载全部层再滚动，并在高度继续增长时校正。 */
async function scrollToBottom(): Promise<void> {
  if (!loaded.value) await whenReady()
  if (unmounted) return
  await settleWall()
  if (unmounted) return
  const behavior: ScrollBehavior = prefersReducedMotion() ? 'auto' : 'smooth'
  const doc = document.documentElement
  let last = doc.scrollHeight
  window.scrollTo({ top: last, behavior })
  // 底部层级渲染 / 分片水合会继续改变文档高度，逐帧校正直到高度稳定
  let stable = 0
  for (let pass = 0; pass < 60 && stable < 2; pass++) {
    await nextFrame()
    const height = doc.scrollHeight
    if (Math.abs(height - last) <= 1) { stable++; continue }
    stable = 0
    last = height
    window.scrollTo({ top: height, behavior })
  }
}

const ctx: V3Context = {
  dataset,
  loading,
  loadError,
  retryLoad,
  buildDate,
  filter: filterResult,
  isFiltered,
  search,
  trail,
  activeView,
  openEntry,
  openEntryDialog,
  closeEntry,
  pickAndShowRandom: doRandom,
  jumpTier,
  toggleFilterPanel: (source) => cmdBarRef.value?.togglePanel(source),
  openSettings: () => { settingsOpen.value = true },
  openShortcuts: () => { shortcutsOpen.value = true },
  openOnThisDay: () => { showOnThisDay.value = true },
  prefetchTier,
  ensureItemHydrated,
  isItemHydrating,
  toast,
  scrollToBottom,
}
provide(V3_CTX_KEY, ctx)

const unbindUrlAtoms: Array<() => void> = []
let unmounted = false

// 鍏ㄥ眬涓庤瘝鏉″浜嬩欢濮旀墭锛氳窡闅?keep-alive 鐨勬縺娲?澶辨椿缁戝畾锛岄伩鍏嶅け娲诲悗浠嶅鐞嗘寜閿紙浼氫笌鍏跺畠瑙嗗浘鍙犲姞鎴愩€屽弻鍑汇€嶏級
function bindGlobalListeners() {
  // 鍏堟憳鍐嶆寕锛氬嵆浣块噸澶嶈皟鐢ㄤ篃涓嶄細鍙犲姞鐩戝惉
  window.removeEventListener('keydown', onGlobalKey)
  document.removeEventListener('open-item-modal', onOpenModalSignal)
  window.addEventListener('keydown', onGlobalKey)
  document.addEventListener('open-item-modal', onOpenModalSignal)

  strataEl = document.getElementById('v3-strata')
  if (strataEl) {
    strataEl.removeEventListener('click', onWallClick)
    strataEl.removeEventListener('mouseover', onWallMouseOver)
    strataEl.removeEventListener('mouseleave', onWallMouseLeave)
    strataEl.removeEventListener('keydown', onWallKeyDown)
    strataEl.addEventListener('click', onWallClick)
    strataEl.addEventListener('mouseover', onWallMouseOver)
    strataEl.addEventListener('mouseleave', onWallMouseLeave)
    strataEl.addEventListener('keydown', onWallKeyDown)
  }
}

function unbindGlobalListeners() {
  window.removeEventListener('keydown', onGlobalKey)
  document.removeEventListener('open-item-modal', onOpenModalSignal)
  if (strataEl) {
    strataEl.removeEventListener('click', onWallClick)
    strataEl.removeEventListener('mouseover', onWallMouseOver)
    strataEl.removeEventListener('mouseleave', onWallMouseLeave)
    strataEl.removeEventListener('keydown', onWallKeyDown)
    strataEl = null
  }
}

onMounted(async () => {
  bindGlobalListeners()

  if (!(await whenReady()) || unmounted) return

  applyV3UrlState(window.location.search, dataset.value)
  for (const atom of [
    searchQuery, activeCategories, activeTags, hiddenCategories, hiddenTags,
    specialFilter, favFilter, tagFilterMode, searchMode, searchFuzzyMode, sortMode, scatterMode,
  ]) {
    unbindUrlAtoms.push(atom.listen(() => syncUrl(false)))
  }

  requestAnimationFrame(() => { void readDeepLink() })
  document.dispatchEvent(new CustomEvent('vue-ready'))
})

onActivated(() => {
  bindGlobalListeners()
})

onDeactivated(() => {
  unbindGlobalListeners()
})

onBeforeUnmount(() => {
  unmounted = true
  while (unbindUrlAtoms.length) unbindUrlAtoms.pop()?.()
  window.clearTimeout(toastTimer)
  window.clearTimeout(hoverTimer)
  window.clearTimeout(scrollBusyTimer)
  window.clearTimeout(deepLinkTimer)
  window.clearTimeout(randomTipTimer)
  unbindGlobalListeners()
})
</script>

<template>
  <div id="v3-capture" class="v3-root" :class="rootClass">
    <IcebergBg v-if="bg !== 'black'" />

    <div class="v3-content">
      <V3Masthead />

      <a href="#v3-colophon" class="v3-skip">{{ t('skipWall') }}</a>

      <V3CommandBar ref="cmdBarRef" />

      <main id="v3-strata-wrap">
        <V3Wall ref="wallRef" />

        <div v-if="!loading && !loadError && fltFilterMode !== 'dim' && isFiltered && filterResult.total === 0" class="v3-empty">
          {{ t('noResults') }}
          <button type="button" class="v3-nav-tool" style="margin-left: 0.75rem" @click="resetFilters()">{{ t('clearAll') }}</button>
        </div>
      </main>

      <V3Colophon />
    </div>

    <V3HoverCard
      ref="hoverCardRef"
      :view="hoverView"
      :anchorEl="hoverAnchorEl"
      @enter="onCardEnter"
      @leave="onCardLeave"
    />

    <V3EntryDialog />

    <V3FloatingButtons />

    <V3Settings v-if="settingsOpen" @close="settingsOpen = false" @toast="toast" />
    <V3Shortcuts v-if="shortcutsOpen" @close="shortcutsOpen = false" />
    <OnThisDayModal v-if="showOnThisDay" @close="showOnThisDay = false" />

    <Transition name="v3-toast">
      <div v-if="toastMsg" class="v3-toast" role="status" aria-live="polite">{{ toastMsg }}</div>
    </Transition>
  </div>
</template>

<style scoped>
.v3-toast {
  position: fixed;
  left: 50%;
  bottom: 2rem;
  z-index: var(--v3-z-toast, 100010);
  transform: translate(-50%, 0);
  padding: 0.55rem 1rem;
  border: 1px solid var(--white-12);
  border-radius: var(--v3-r-md);
  background: rgba(10, 12, 16, 0.94);
  color: var(--white-85);
  font-size: var(--font-xs);
  letter-spacing: 0.06em;
  box-shadow: var(--v3-shadow-lg);
  pointer-events: none;
}
.v3-toast-enter-active {
  transition: opacity var(--v3-t-fast, 140ms) var(--v3-ease, ease-out),
    transform var(--v3-t-fast, 140ms) var(--v3-ease, ease-out);
}
.v3-toast-leave-active {
  transition: opacity var(--v3-t-fast, 140ms) ease-in,
    transform var(--v3-t-fast, 140ms) ease-in;
}
.v3-toast-enter-from,
.v3-toast-leave-to {
  opacity: 0;
  transform: translate(-50%, 6px);
}
</style>
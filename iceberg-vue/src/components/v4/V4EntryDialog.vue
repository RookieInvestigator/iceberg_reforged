<script setup lang="ts">
import {
  computed, defineAsyncComponent, inject, nextTick, onBeforeUnmount, onMounted,
  provide, ref, toRef, watch,
} from 'vue'
import { useRoute } from 'vue-router'
import { useMediaQuery } from '@vueuse/core'
import {
  Calendar, Check, ChevronLeft, ChevronRight, CircleDashed, Copy, ExternalLink,
  Heart, LocateFixed, MessageCircle, MoreHorizontal, PenLine, Search, Shuffle, Star, TriangleAlert, X, Zap,
} from '@lucide/vue'
import { isSafeHttpUrl } from '../../lib/data'
import { contributorLabel } from '../../lib/iceberg/appendix'
import { pickLinks } from '../../lib/iceberg/entryLinks'
import { extraBadges } from '../../lib/iceberg/extraCategories'
import { handbookLink, termTip } from '../../lib/handbook'
import { linkDisplay } from '../../lib/sourceLabel'
import { buildSearchUrl, normalizeSearchEngine } from '../../lib/searchEngine'
import { lockOverlay } from '../../lib/overlayLock'
import { useI18n } from '../../lib/useI18n'
import { useEntryInteractions } from '../../lib/useEntryInteractions'
import { useSwipeNav } from '../../lib/useSwipeNav'
import { ENTRY_IA_KEY } from '../../lib/injectionKeys'
import {
  formatEventFullDate, getOnThisDayByItemMap, pickPrimaryItemEvent, toMMDD,
} from '../../lib/onThisDay'
import { parseCSV } from '../../lib/csv'
import otdCsvRaw from '../../data/on-this-day.csv?raw'
import { searchEngine, v2DetailSurface, v4RandomMode } from '../../lib/v4/store'
import { V4_CTX_KEY } from '../../lib/v4/keys'
import MirrorText from '../ui/MirrorText.vue'
import TipBubble from '../ui/TipBubble.vue'
import V4RichText from './V4RichText.vue'
import type { FeedbackSource } from '../modals/FeedbackModal.vue'

const CommentPanel = defineAsyncComponent(() => import('../items/CommentPanel.vue'))
const FeedbackModal = defineAsyncComponent(() => import('../modals/FeedbackModal.vue'))

// 模块级单例缓存：避免每次打开/切换词条重复解析 CSV
let cachedOtdMap: ReturnType<typeof getOnThisDayByItemMap> | null = null
function getOtdMap() {
  if (!cachedOtdMap) cachedOtdMap = getOnThisDayByItemMap(otdCsvRaw, parseCSV)
  return cachedOtdMap
}

const _ctx = inject(V4_CTX_KEY)
if (!_ctx) throw new Error('[V4EntryDialog] 缺少 V4_CTX_KEY')
const ctx = _ctx

const route = useRoute()
const { t, lang } = useI18n()
const surf = v2DetailSurface
const engine = searchEngine
const randMode = v4RandomMode
const isMobile = useMediaQuery('(max-width: 1023px)')
const view = computed(() => ctx.activeView.value)

const shown = ref(false)
const cachedView = ref(view.value)
const activeItem = computed(() => view.value ?? cachedView.value)
const hydrating = computed(() => {
  void ctx.detailVersion.value
  return Boolean(activeItem.value?.id && !activeItem.value.desc && ctx.isItemHydrating(activeItem.value.id))
})

const dlgRef = ref<HTMLElement | null>(null)
const bodyRef = ref<HTMLElement | null>(null)
const commentSectionEl = ref<HTMLElement | null>(null)
const moreWrapRef = ref<HTMLElement | null>(null)
const moreOpen = ref(false)
const feedbackOpen = ref(false)

const itemId = toRef(() => activeItem.value?.id)
const ia = useEntryInteractions(itemId, commentSectionEl)
provide(ENTRY_IA_KEY, ia)
const {
  favs, copied, titleCopied, liked, likeCount, commentCount, updatingLike,
  commentsOpen, supabaseReady, toggleItemLike, toggleFav, copyShareLink, copyTitle, openComments,
} = ia

const handbookFrom = computed(() => (route.path.startsWith('/stars') ? '/stars' : '/v4'))
const searchHref = computed(() =>
  activeItem.value ? buildSearchUrl(normalizeSearchEngine(engine.value), activeItem.value.title) : '#',
)

// 直接消费 V4 dataset Map，零多余 inject 与 Teleport 气泡开销
const secondaryCategories = computed(() => {
  const it = activeItem.value
  if (!it) return []
  const ds = ctx.dataset.value
  return extraBadges(it, ds.categoryColors, ds.defaultColor || '#FFFFFF')
})

const displayLinks = computed(() => {
  const it = activeItem.value
  if (!it) return []
  const refs = ctx.dataset.value.references.get(it.id) || it.references
  const picked = pickLinks(it.link, refs)
  const out: Array<{ url: string; name: string; host: string; showHost: boolean }> = []
  const seen = new Set<string>()
  const push = (label: string | undefined, rawUrl: string | undefined) => {
    const url = (rawUrl || '').trim()
    if (!url || !isSafeHttpUrl(url) || seen.has(url)) return
    seen.add(url)
    out.push({ url, ...linkDisplay(label, url) })
  }
  if (picked.main) push(picked.main.label, picked.main.url)
  for (const r of picked.refs) push(r.label, r.url)
  return out
})

const readings = computed(() => {
  const it = activeItem.value
  return it ? (ctx.dataset.value.reading.get(it.id) || []) : []
})

const marks = computed(() => {
  const it = activeItem.value
  if (!it) return []
  const ds = ctx.dataset.value
  const out: Array<{ key: string; kind: 'warn' | 'need' | 'who'; text: string }> = []
  const extra = ds.extra.get(it.id) || []
  const warn = extra.find((r) => r.flag === 'warn')
  const need = extra.find((r) => r.flag === 'need')
  if (warn) out.push({ key: 'warn', kind: 'warn', text: warn.note || t('markWarn') })
  if (need) out.push({ key: 'need', kind: 'need', text: need.note || t('markNeed') })
  const who = contributorLabel(ds.contributors.get(it.id))
  if (who) out.push({ key: 'who', kind: 'who', text: t('contributedBy').replace('{name}', who) })
  return out
})

const otdMark = computed(() => {
  const it = activeItem.value
  if (!it) return null
  const hit = pickPrimaryItemEvent(getOtdMap().get(it.id), toMMDD(new Date()))
  if (!hit) return null
  const { event, isToday } = hit
  return {
    isToday,
    text: formatEventFullDate(event.date, event.year, lang.value),
    to: { path: '/on-this-day', query: { date: event.date } },
  }
})

const isFav = computed(() => Boolean(activeItem.value && favs.value.includes(activeItem.value.id)))

const feedbackSource = computed<FeedbackSource>(() => {
  const it = activeItem.value
  return {
    id: it?.id || '',
    title: it?.title || '',
    desc: it?.desc || '',
    category: it?.category || '',
    tags: it?.tags,
    link: it?.link,
  }
})

// 轻量溢出渐隐提示（仅在滚动/切换完成后的 rAF 测量，绝不阻塞弹窗首帧）
const canScroll = ref(false)
const atBottom = ref(false)
let overflowRaf = 0

function measureOverflow() {
  overflowRaf = 0
  const el = bodyRef.value
  if (!el) return
  canScroll.value = el.scrollHeight > el.clientHeight + 2
  atBottom.value = el.scrollTop + el.clientHeight >= el.scrollHeight - 4
}

function scheduleOverflowMeasure() {
  if (overflowRaf) return
  overflowRaf = requestAnimationFrame(measureOverflow)
}

function prefetchAdjacent(cur: typeof view.value) {
  if (!cur) return
  const byId = ctx.dataset.value.byId
  if (cur.prevId) {
    const p = byId.get(cur.prevId)
    if (p) ctx.prefetchTier(p.tierIndex)
  }
  if (cur.nextId) {
    const n = byId.get(cur.nextId)
    if (n) ctx.prefetchTier(n.tierIndex)
  }
}

watch(() => [activeItem.value?.id, commentsOpen.value] as const, ([id], prev) => {
  const switched = !!prev && id !== prev[0]
  if (switched) {
    feedbackOpen.value = false
    moreOpen.value = false
    void nextTick(() => {
      if (bodyRef.value) bodyRef.value.scrollTop = 0
      scheduleOverflowMeasure()
    })
  } else {
    void nextTick(scheduleOverflowMeasure)
  }
  prefetchAdjacent(view.value)
})

watch(isMobile, (mobile) => {
  if (!mobile) moreOpen.value = false
})

watch(feedbackOpen, (open) => {
  if (open) moreOpen.value = false
})

function onShellPointerDown(e: PointerEvent) {
  if (!moreOpen.value) return
  const target = e.target as Node | null
  if (moreWrapRef.value && target && !moreWrapRef.value.contains(target)) {
    moreOpen.value = false
  }
}

function getFocusable(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(
    'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
  ))
}

let unlockOverlay: (() => void) | null = null
let previousFocus: HTMLElement | null = null
let previousFocusVisible = false
let suppressFocusRestore = false
let closeFallbackTimer = 0
let openOverflowTimer = 0

function acquireOpenState() {
  window.clearTimeout(closeFallbackTimer)
  closeFallbackTimer = 0
  if (!unlockOverlay) {
    const prev = document.activeElement instanceof HTMLElement ? document.activeElement : null
    previousFocus = prev
    previousFocusVisible = Boolean(prev?.matches?.(':focus-visible'))
    suppressFocusRestore = false
    unlockOverlay = lockOverlay()
  }
  shown.value = true
  void nextTick(() => {
    const el = dlgRef.value
    if (!el) return
    el.style.transition = ''
    el.style.transform = ''
    if (!el.contains(document.activeElement)) {
      el.focus({ preventScroll: true })
    }
    // 等动画启动后再测 scrollHeight，避免首帧强制回流
    window.clearTimeout(openOverflowTimer)
    openOverflowTimer = window.setTimeout(scheduleOverflowMeasure, 160)
  })
}

function finalizeClose() {
  window.clearTimeout(closeFallbackTimer)
  window.clearTimeout(openOverflowTimer)
  closeFallbackTimer = 0
  openOverflowTimer = 0
  if (shown.value) return
  cachedView.value = null
  feedbackOpen.value = false
  moreOpen.value = false
  if (unlockOverlay) {
    const unlock = unlockOverlay
    unlockOverlay = null
    unlock()
  }
  if (dlgRef.value) {
    dlgRef.value.style.transition = ''
    dlgRef.value.style.transform = ''
  }
  const restoreTarget = previousFocus
  const shouldRestore = !suppressFocusRestore
    && restoreTarget
    && (!restoreTarget.classList.contains('v4-proxy-btn') || previousFocusVisible)
  suppressFocusRestore = false
  previousFocusVisible = false
  previousFocus = null
  if (shouldRestore) {
    try {
      restoreTarget.focus({ preventScroll: true })
    } catch {
      // 忽略已销毁的焦点来源
    }
  }
}

function onLocateClick(id: string) {
  moreOpen.value = false
  suppressFocusRestore = true
  ctx.locateEntry(id)
}

function openCommentsFromMore() {
  moreOpen.value = false
  openComments()
}

function copyLinkFromMore(id: string) {
  copyShareLink(id)
  moreOpen.value = false
}

function openFeedbackFromMore() {
  moreOpen.value = false
  feedbackOpen.value = true
}

watch(view, (next) => {
  if (next) {
    cachedView.value = next
    acquireOpenState()
  } else if (shown.value) {
    shown.value = false
    moreOpen.value = false
    window.clearTimeout(closeFallbackTimer)
    closeFallbackTimer = window.setTimeout(finalizeClose, 260)
  }
}, { immediate: true })

function onDocKeydown(e: KeyboardEvent) {
  if (!shown.value) return
  if (feedbackOpen.value || document.querySelector('.modal-overlay')) return
  if (e.key === 'Escape') {
    e.preventDefault()
    if (moreOpen.value) {
      moreOpen.value = false
      return
    }
    ctx.closeEntry()
    return
  }
  if (e.key !== 'Tab') return
  const panel = dlgRef.value
  if (!panel) return
  const focusable = getFocusable(panel)
  if (focusable.length === 0) {
    e.preventDefault()
    panel.focus()
    return
  }
  const first = focusable[0]
  const last = focusable[focusable.length - 1]
  const active = document.activeElement
  if (e.shiftKey) {
    if (active === first || !panel.contains(active)) {
      e.preventDefault()
      last.focus()
    }
  } else if (active === last || !panel.contains(active)) {
    e.preventDefault()
    first.focus()
  }
}

onMounted(() => {
  document.addEventListener('keydown', onDocKeydown)
})

onBeforeUnmount(() => {
  window.clearTimeout(closeFallbackTimer)
  window.clearTimeout(openOverflowTimer)
  if (overflowRaf) cancelAnimationFrame(overflowRaf)
  document.removeEventListener('keydown', onDocKeydown)
  if (unlockOverlay) {
    unlockOverlay()
    unlockOverlay = null
  }
  previousFocus = null
})

const swipePrevHint = ref<HTMLElement | null>(null)
const swipeNextHint = ref<HTMLElement | null>(null)
const { swipeEl } = useSwipeNav({
  prevId: () => view.value?.prevId ?? null,
  nextId: () => view.value?.nextId ?? null,
  onNavigate: (id) => ctx.openEntryDialog(id, view.value?.id),
  prevHint: swipePrevHint,
  nextHint: swipeNextHint,
})

let dragStartY = 0
let dragPanY = 0
let dragActive = false
let dragTick = false
function onHandleTouchStart(e: TouchEvent, fromHead = false) {
  if (!isMobile.value || e.touches.length !== 1) return
  if (fromHead) {
    const target = e.target as HTMLElement | null
    if (target?.closest('a, .v4-dlg-search-btn, .v4-dlg-close')) return
  }
  dragActive = true
  dragStartY = e.touches[0].clientY
  dragPanY = 0
  dragTick = false
}
function onHandleTouchMove(e: TouchEvent) {
  if (!dragActive || e.touches.length !== 1) return
  dragPanY = Math.max(0, e.touches[0].clientY - dragStartY)
  if (dragPanY > 6 && !dragTick) {
    dragTick = true
    requestAnimationFrame(() => {
      if (dragActive && dlgRef.value) {
        dlgRef.value.style.transition = 'none'
        dlgRef.value.style.transform = `translate3d(0, ${dragPanY}px, 0)`
      }
      dragTick = false
    })
  }
}
function onHandleTouchEnd() {
  if (!dragActive) return
  dragActive = false
  const el = dlgRef.value
  if (el) {
    el.style.transition = ''
    el.style.transform = ''
  }
  const pan = dragPanY
  dragPanY = 0
  dragTick = false
  if (pan > 76) ctx.closeEntry()
}
function onHandleTouchCancel() {
  dragActive = false
  dragPanY = 0
  dragTick = false
  if (dlgRef.value) {
    dlgRef.value.style.transition = ''
    dlgRef.value.style.transform = ''
  }
}

function onDialogKeydown(e: KeyboardEvent) {
  const cur = view.value
  if (!cur) return
  const tag = (e.target as HTMLElement | null)?.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA') return
  if (e.key === 'ArrowLeft' && cur.prevId) {
    e.preventDefault()
    e.stopPropagation()
    ctx.openEntryDialog(cur.prevId, cur.id)
  } else if (e.key === 'ArrowRight' && cur.nextId) {
    e.preventDefault()
    e.stopPropagation()
    ctx.openEntryDialog(cur.nextId, cur.id)
  } else if (e.key.toLowerCase() === 'f' && !e.ctrlKey && !e.metaKey && !e.altKey) {
    e.preventDefault()
    e.stopPropagation()
    toggleFav(cur.id)
  }
}
let overlayPressFromSelf = false
function onOverlayPointerDown(e: PointerEvent) {
  overlayPressFromSelf = e.target === e.currentTarget
}
function onOverlayClick(e: MouseEvent) {
  const fromSelf = overlayPressFromSelf
  overlayPressFromSelf = false
  if (fromSelf && e.target === e.currentTarget) {
    ctx.closeEntry()
  }
}
</script>

<template>
  <Transition name="v4-dlg" @after-leave="finalizeClose">
    <div
      v-if="shown && activeItem"
      class="v4-dlg-overlay"
      @pointerdown.capture="onOverlayPointerDown"
      @click.self="onOverlayClick"
      @touchmove.self.prevent
    >
      <div
        ref="dlgRef"
        class="v4-dialog"
        :class="{ 'surface-light': surf === 'light' }"
        role="dialog"
        aria-modal="true"
        aria-labelledby="v4-dlg-title"
        tabindex="-1"
        @click.stop
        @keydown="onDialogKeydown"
      >
        <div class="v4-dlg-shell" @pointerdown.capture="onShellPointerDown">
          <div
            class="v4-sheet-handle-wrap"
            @touchstart.passive="onHandleTouchStart"
            @touchmove.passive="onHandleTouchMove"
            @touchend="onHandleTouchEnd"
            @touchcancel="onHandleTouchCancel"
          >
            <div class="sheet-handle" />
          </div>

          <header
            class="v4-dlg-head"
            @touchstart.passive="onHandleTouchStart($event, true)"
            @touchmove.passive="onHandleTouchMove"
            @touchend="onHandleTouchEnd"
            @touchcancel="onHandleTouchCancel"
          >
            <button
              type="button"
              class="v4-dlg-title-btn"
              :aria-label="titleCopied ? t('titleCopied') : t('copyTitle')"
              :title="titleCopied ? t('titleCopied') : t('copyTitle')"
              @click="copyTitle(activeItem.title)"
            >
              <h2 id="v4-dlg-title" class="v2-entry-title v4-dlg-title">
                <MirrorText :text="titleCopied ? t('titleCopied') : activeItem.title" />
              </h2>
            </button>

            <div class="v4-dlg-head-actions">
              <a
                :href="searchHref"
                target="_blank"
                rel="noopener"
                class="v4-icon-btn v4-dlg-search-btn"
                :class="{ 'is-touch': isMobile }"
                :title="t('searchThisEntry')"
                :aria-label="t('searchThisEntry')"
              >
                <Search :size="16" :stroke-width="2" />
              </a>
              <button type="button" class="v4-icon-btn v4-dlg-close" :aria-label="t('close')" @click="ctx.closeEntry()">
                <X :size="18" :stroke-width="2" />
              </button>
            </div>
          </header>

          <div class="v4-dlg-main">
            <div ref="swipePrevHint" class="v4-swipe-hint v4-swipe-hint--prev" aria-hidden="true">
              <ChevronRight :size="22" :stroke-width="1.8" />
            </div>
            <div ref="swipeNextHint" class="v4-swipe-hint v4-swipe-hint--next" aria-hidden="true">
              <ChevronLeft :size="22" :stroke-width="1.8" />
            </div>

            <div ref="swipeEl" class="v4-dlg-swipe">
              <div ref="bodyRef" class="v4-dlg-body no-scrollbar" @scroll.passive="scheduleOverflowMeasure">
                <div :key="activeItem.id" class="v4e-body">
                  <!-- 元信息行（静态去胶囊化排版，纯文本 + · 分隔符；悬停使用 TipBubble） -->
                  <div class="v4e-meta-row">
                    <span v-if="activeItem.tier" class="v4e-meta-tier">{{ activeItem.tier }}</span>

                    <template v-if="activeItem.category">
                      <span v-if="activeItem.tier" class="v4e-meta-sep" aria-hidden="true">·</span>
                      <TipBubble :text="termTip(activeItem.category)">
                        <router-link
                          :to="handbookLink('criteria', activeItem.category, handbookFrom)"
                          class="v4e-meta-link v4e-meta-cat"
                          :style="{ '--cat': activeItem.categoryColor || ctx.dataset.value.defaultColor }"
                        >
                          <span class="v4e-cat-dot" aria-hidden="true" />
                          <span>{{ activeItem.category }}</span>
                        </router-link>
                      </TipBubble>
                    </template>

                    <template v-for="extra in secondaryCategories" :key="extra.category">
                      <span class="v4e-meta-sep" aria-hidden="true">·</span>
                      <TipBubble :text="termTip(extra.category)">
                        <router-link
                          :to="handbookLink('criteria', extra.category, handbookFrom)"
                          class="v4e-meta-link v4e-meta-cat"
                          :style="{ '--cat': extra.color }"
                        >
                          <span class="v4e-cat-dot" aria-hidden="true" />
                          <span>{{ extra.category }}</span>
                        </router-link>
                      </TipBubble>
                    </template>

                    <template v-if="activeItem.tags?.length">
                      <span class="v4e-meta-sep" aria-hidden="true">·</span>
                      <span class="v4e-meta-tags">
                        <TipBubble v-for="tag in activeItem.tags" :key="tag" :text="termTip(tag)">
                          <router-link
                            :to="handbookLink('criteria', tag, handbookFrom)"
                            class="v4e-meta-link v4e-meta-tag"
                          >#{{ tag }}</router-link>
                        </TipBubble>
                      </span>
                    </template>

                    <span v-if="marks.length || otdMark" class="v4e-marks" :aria-label="t('corrections')" role="group">
                      <TipBubble v-for="m in marks" :key="m.key" :text="m.text">
                        <span
                          class="v4e-mark"
                          :class="m.kind"
                          tabindex="0"
                          :aria-label="m.text"
                        >
                          <TriangleAlert v-if="m.kind === 'warn'" :size="12" :stroke-width="2.2" />
                          <CircleDashed v-else-if="m.kind === 'need'" :size="12" :stroke-width="2.2" />
                          <PenLine v-else :size="12" :stroke-width="2.2" />
                        </span>
                      </TipBubble>
                      <TipBubble v-if="otdMark" :text="otdMark.text">
                        <router-link
                          :to="otdMark.to"
                          class="v4e-mark otd"
                          :class="{ 'is-today': otdMark.isToday }"
                          :aria-label="otdMark.text"
                        >
                          <Calendar :size="12" :stroke-width="2.2" />
                        </router-link>
                      </TipBubble>
                    </span>
                  </div>

                  <!-- 正文 -->
                  <div class="v4e-desc">
                    <V4RichText v-if="activeItem.desc" :text="activeItem.desc" />
                    <p v-else-if="hydrating" class="v4e-loading" role="status" aria-live="polite">
                      {{ t('loadingEntryDesc') }}
                    </p>
                    <p v-else class="v4e-empty">
                      {{ t('noDescription') }}
                    </p>
                  </div>

                  <!-- 参考链接 -->
                  <section v-if="displayLinks.length" class="v4e-sec">
                    <h3 class="v4e-sec-title">{{ t('referenceLinks') }}</h3>
                    <ul class="v4e-list">
                      <li v-for="lnk in displayLinks" :key="lnk.url">
                        <a :href="lnk.url" target="_blank" rel="noopener noreferrer" class="v4e-link">
                          <ExternalLink :size="12" :stroke-width="2" class="v4e-link-ico" aria-hidden="true" />
                          <span>{{ lnk.name }}</span>
                          <span v-if="lnk.showHost" class="v4e-link-host">{{ lnk.host }}</span>
                        </a>
                      </li>
                    </ul>
                  </section>

                  <!-- 延伸阅读 -->
                  <section v-if="readings.length" class="v4e-sec">
                    <h3 class="v4e-sec-title">{{ t('readingSection') }}</h3>
                    <ul class="v4e-list">
                      <li v-for="(book, bi) in readings" :key="`${book.title}-${bi}`" class="v4e-reading-item">
                        <div class="v4e-reading-head">
                          <a
                            v-if="book.url && isSafeHttpUrl(book.url)"
                            :href="book.url"
                            target="_blank"
                            rel="noopener noreferrer"
                            class="v4e-reading-title is-link"
                          >
                            <span>{{ book.title }}</span>
                            <ExternalLink :size="11" :stroke-width="2" aria-hidden="true" />
                          </a>
                          <span v-else class="v4e-reading-title">{{ book.title }}</span>
                          <span v-if="book.by" class="v4e-reading-meta">{{ book.by }}</span>
                          <span v-if="book.at" class="v4e-reading-meta">({{ book.at }})</span>
                          <span v-if="book.recommender" class="v4e-reading-rec">{{ book.recommender }} {{ t('readingRecommender') }}</span>
                        </div>
                        <p v-if="book.note" class="v4e-reading-note">{{ book.note }}</p>
                      </li>
                    </ul>
                  </section>

                  <!-- 相关与推荐词条 -->
                  <section v-if="activeItem.related?.length || activeItem.recommended?.length" class="v4e-sec">
                    <div v-if="activeItem.related?.length" class="v4e-rel-row">
                      <span class="v4e-rel-label">{{ t('relatedItem') }}</span>
                      <div class="v4e-rel-list">
                        <template v-for="(rel, ri) in activeItem.related" :key="rel.id">
                          <span v-if="ri > 0" class="v4e-rel-sep" aria-hidden="true">·</span>
                          <button
                            type="button"
                            class="v4e-rel-link"
                            @click="ctx.openEntryDialog(rel.id, activeItem.id)"
                          >
                            <MirrorText :text="rel.title" />
                          </button>
                        </template>
                      </div>
                    </div>

                    <div v-if="activeItem.recommended?.length" class="v4e-rel-row">
                      <span class="v4e-rel-label">{{ t('recommendedItem') }}</span>
                      <div class="v4e-rel-list">
                        <template v-for="(rec, ri) in activeItem.recommended" :key="rec.id">
                          <span v-if="ri > 0" class="v4e-rel-sep" aria-hidden="true">·</span>
                          <button
                            type="button"
                            class="v4e-rel-link"
                            @click="ctx.openEntryDialog(rec.id, activeItem.id)"
                          >
                            <MirrorText :text="rec.title" />
                          </button>
                        </template>
                      </div>
                    </div>
                  </section>

                  <!-- 评论区（按需异步加载） -->
                  <div v-if="commentsOpen" ref="commentSectionEl" class="v4e-comments">
                    <CommentPanel :itemId="activeItem.id" :opened="commentsOpen" />
                  </div>
                </div>
              </div>
            </div>
            <div v-show="canScroll && !atBottom" class="v4-dlg-fade" aria-hidden="true" />
          </div>

          <footer class="v4-dlg-foot v2-dock">
            <div v-if="!isMobile" class="v4act-bar">
              <div class="v4act-group">
                <button
                  type="button"
                  class="v4act-btn"
                  :class="{ 'is-fav': isFav }"
                  :aria-pressed="isFav"
                  :title="isFav ? t('unfavorite') : t('favorite')"
                  :aria-label="isFav ? t('unfavorite') : t('favorite')"
                  @click="toggleFav(activeItem.id)"
                >
                  <Star :size="16" :stroke-width="1.9" :fill="isFav ? 'currentColor' : 'none'" />
                </button>

                <button
                  v-if="supabaseReady"
                  type="button"
                  class="v4act-btn"
                  :class="{ 'is-active': commentsOpen }"
                  :aria-expanded="commentsOpen"
                  :title="t('commentsTitle')"
                  :aria-label="t('commentsTitle')"
                  @click="openComments()"
                >
                  <MessageCircle :size="16" :stroke-width="1.9" />
                  <span v-if="commentCount > 0" class="v4act-n tabular-nums">{{ commentCount }}</span>
                </button>

                <button
                  v-if="supabaseReady"
                  type="button"
                  class="v4act-btn"
                  :class="{ 'is-liked': liked }"
                  :disabled="updatingLike"
                  :aria-pressed="liked"
                  :title="liked ? t('unlike') : t('like')"
                  :aria-label="liked ? t('unlike') : t('like')"
                  @click="toggleItemLike()"
                >
                  <Heart :size="16" :stroke-width="1.9" :fill="liked ? 'currentColor' : 'none'" />
                  <span v-if="likeCount > 0" class="v4act-n tabular-nums">{{ likeCount }}</span>
                </button>

                <button
                  type="button"
                  class="v4act-btn"
                  :class="{ 'is-active': copied }"
                  :title="copied ? t('linkCopied') : t('copyLink')"
                  :aria-label="copied ? t('linkCopied') : t('copyLink')"
                  @click="copyShareLink(activeItem.id)"
                >
                  <Check v-if="copied" :size="15" :stroke-width="2.1" />
                  <Copy v-else :size="15" :stroke-width="1.9" />
                </button>

                <button
                  type="button"
                  class="v4act-btn"
                  :title="t('v4DlgLocate')"
                  :aria-label="t('v4DlgLocate')"
                  @click="onLocateClick(activeItem.id)"
                >
                  <LocateFixed :size="15" :stroke-width="1.9" />
                </button>

                <button
                  type="button"
                  class="v4act-btn"
                  :title="t('feedback')"
                  :aria-label="t('feedback')"
                  @click="feedbackOpen = true"
                >
                  <PenLine :size="15" :stroke-width="1.9" />
                </button>
              </div>

              <div class="v4act-nav">
                <button
                  type="button"
                  class="v4act-btn"
                  :title="randMode === 'quick' ? t('v4FabRandQuickTitle') : t('v4DlgRandTitle')"
                  :aria-label="t('randomEntry')"
                  @click="ctx.pickAndShowRandom()"
                >
                  <Zap v-if="randMode === 'quick'" :size="15" :stroke-width="2" />
                  <Shuffle v-else :size="15" :stroke-width="1.9" />
                </button>
                <span class="v4act-sep" aria-hidden="true" />
                <button
                  type="button"
                  class="v4act-btn"
                  :disabled="!activeItem.prevId"
                  :title="t('prevEntry')"
                  :aria-label="t('prevEntry')"
                  @click="activeItem.prevId && ctx.openEntryDialog(activeItem.prevId, activeItem.id)"
                >
                  <ChevronLeft :size="17" :stroke-width="2" />
                </button>
                <button
                  type="button"
                  class="v4act-btn"
                  :disabled="!activeItem.nextId"
                  :title="t('nextEntry')"
                  :aria-label="t('nextEntry')"
                  @click="activeItem.nextId && ctx.openEntryDialog(activeItem.nextId, activeItem.id)"
                >
                  <ChevronRight :size="17" :stroke-width="2" />
                </button>
              </div>
            </div>

            <div v-else class="v4act-bar is-sheet">
              <div class="v4act-sheet-left">
                <div ref="moreWrapRef" class="v4act-more-wrap">
                  <Transition name="v4-tier-fade">
                    <div
                      v-if="moreOpen"
                      class="v4act-more-pop"
                      role="menu"
                      :aria-label="t('v4DlgMoreActions')"
                    >
                      <button
                        type="button"
                        role="menuitem"
                        class="v4act-pop-item"
                        :class="{ 'is-fav': isFav }"
                        :aria-pressed="isFav"
                        @click="toggleFav(activeItem.id)"
                      >
                        <Star :size="15" :stroke-width="1.9" :fill="isFav ? 'currentColor' : 'none'" />
                        <span class="v4act-pop-label">{{ isFav ? t('unfavorite') : t('favorite') }}</span>
                      </button>

                      <button
                        v-if="supabaseReady"
                        type="button"
                        role="menuitem"
                        class="v4act-pop-item"
                        :class="{ 'is-active': commentsOpen }"
                        @click="openCommentsFromMore"
                      >
                        <MessageCircle :size="15" :stroke-width="1.9" />
                        <span class="v4act-pop-label">{{ t('commentsTitle') }}</span>
                        <span v-if="commentCount > 0" class="v4act-pop-n tabular-nums">{{ commentCount }}</span>
                      </button>

                      <button
                        v-if="supabaseReady"
                        type="button"
                        role="menuitem"
                        class="v4act-pop-item"
                        :class="{ 'is-liked': liked }"
                        :disabled="updatingLike"
                        :aria-pressed="liked"
                        @click="toggleItemLike()"
                      >
                        <Heart :size="15" :stroke-width="1.9" :fill="liked ? 'currentColor' : 'none'" />
                        <span class="v4act-pop-label">{{ liked ? t('unlike') : t('like') }}</span>
                        <span v-if="likeCount > 0" class="v4act-pop-n tabular-nums">{{ likeCount }}</span>
                      </button>

                      <button
                        type="button"
                        role="menuitem"
                        class="v4act-pop-item"
                        :class="{ 'is-active': copied }"
                        @click="copyLinkFromMore(activeItem.id)"
                      >
                        <Check v-if="copied" :size="15" :stroke-width="2.1" />
                        <Copy v-else :size="15" :stroke-width="1.9" />
                        <span class="v4act-pop-label">{{ copied ? t('linkCopied') : t('copyLink') }}</span>
                      </button>

                      <button
                        type="button"
                        role="menuitem"
                        class="v4act-pop-item"
                        @click="openFeedbackFromMore"
                      >
                        <PenLine :size="15" :stroke-width="1.9" />
                        <span class="v4act-pop-label">{{ t('feedback') }}</span>
                      </button>
                    </div>
                  </Transition>

                  <button
                    type="button"
                    class="v4act-btn v4act-more-btn"
                    :class="{ 'is-active': moreOpen, 'has-mark': isFav || liked || commentsOpen || commentCount > 0 }"
                    :aria-expanded="moreOpen"
                    aria-haspopup="menu"
                    :title="t('v4DlgMoreActions')"
                    :aria-label="t('v4DlgMoreActions')"
                    @click="moreOpen = !moreOpen"
                  >
                    <MoreHorizontal :size="18" :stroke-width="2" />
                    <span v-if="isFav || liked || commentsOpen || commentCount > 0" class="v4act-more-dot" aria-hidden="true" />
                  </button>
                </div>

                <button
                  type="button"
                  class="v4act-btn"
                  :title="t('v4DlgLocate')"
                  :aria-label="t('v4DlgLocate')"
                  @click="onLocateClick(activeItem.id)"
                >
                  <LocateFixed :size="17" :stroke-width="1.9" />
                </button>
              </div>

              <div class="v4act-sheet-right">
                <button
                  type="button"
                  class="v4-ctrl-btn v4act-rand-sheet"
                  :title="randMode === 'quick' ? t('v4FabRandQuickTitle') : t('v4DlgRandTitle')"
                  :aria-label="t('randomEntry')"
                  @click="ctx.pickAndShowRandom()"
                >
                  <Zap v-if="randMode === 'quick'" :size="16" :stroke-width="2" />
                  <Shuffle v-else :size="16" :stroke-width="1.9" />
                </button>

                <div class="v4-seg v4act-step-seg" role="group" :aria-label="`${t('prevEntry')} / ${t('nextEntry')}`">
                  <button
                    type="button"
                    class="v4-seg-btn v4act-seg-step"
                    :disabled="!activeItem.prevId"
                    :title="t('prevEntry')"
                    :aria-label="t('prevEntry')"
                    @click="activeItem.prevId && ctx.openEntryDialog(activeItem.prevId, activeItem.id)"
                  >
                    <ChevronLeft :size="18" :stroke-width="2.1" />
                  </button>
                  <span class="v4act-seg-div" aria-hidden="true" />
                  <button
                    type="button"
                    class="v4-seg-btn v4act-seg-step"
                    :disabled="!activeItem.nextId"
                    :title="t('nextEntry')"
                    :aria-label="t('nextEntry')"
                    @click="activeItem.nextId && ctx.openEntryDialog(activeItem.nextId, activeItem.id)"
                  >
                    <ChevronRight :size="18" :stroke-width="2.1" />
                  </button>
                </div>
              </div>
            </div>
          </footer>
        </div>

        <FeedbackModal v-if="feedbackOpen" :item="feedbackSource" @close="feedbackOpen = false" />
      </div>
    </div>
  </Transition>
</template>

<style scoped>
.v4-dlg-shell {
  position: relative;
  display: flex;
  flex-direction: column;
  min-height: 0;
  height: 100%;
  background: var(--color-modal-bg);
  color: var(--color-text-primary);
  contain: layout style;
}
.v4-dlg-head {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.72rem 1.25rem 0.62rem;
  border-bottom: 1px solid var(--white-06);
  flex-shrink: 0;
}
.v4-dlg-title-btn {
  flex: 1;
  min-width: 0;
  padding: 0.05rem 0;
  background: transparent;
  border: none;
  text-align: left;
  color: var(--color-text-primary);
  cursor: pointer;
  transition: opacity 120ms ease-out;
}
.v4-dlg-title-btn:hover { opacity: 0.78; }
.v4-dlg-title { margin: 0; line-height: 1.3; font-feature-settings: 'palt' 1; overflow-wrap: anywhere; }
.v4-dlg-head-actions { display: flex; align-items: center; gap: 0.2rem; flex: none; }
.v4-dlg-search-btn.is-touch { width: 40px; height: 40px; }
.v4-dlg-main { position: relative; flex: 1; min-height: 0; display: flex; flex-direction: column; }
.v4-dlg-swipe {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  touch-action: pan-y;
  overscroll-behavior-x: contain;
}
.v4-dlg-body {
  flex: 1;
  min-height: 0;
  overflow-x: hidden;
  overflow-y: auto;
  overscroll-behavior: contain;
  -webkit-overflow-scrolling: touch;
  padding: 0.75rem 1.25rem 1.05rem;
}
.v4-dlg-fade {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 34px;
  z-index: 2;
  pointer-events: none;
  background: linear-gradient(to top, var(--color-modal-bg) 0%, transparent 100%);
}
.v4-swipe-hint {
  position: absolute;
  top: 50%;
  margin-top: -17px;
  z-index: 3;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  color: var(--white-92);
  opacity: 0;
  pointer-events: none;
  transition: opacity 120ms linear;
}
.v4-swipe-hint--prev { left: 8px; }
.v4-swipe-hint--next { right: 8px; }

/* ── 词条正文（1:1 对齐 V3/V4 外观，零 Teleport 气泡开销） ── */
.v4e-body {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
  min-width: 0;
  animation: v4e-in 120ms ease-out;
}
@keyframes v4e-in {
  from { opacity: 0.55; }
  to { opacity: 1; }
}
.v4e-meta-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.25rem 0.42rem;
  font-size: var(--font-tiny);
  line-height: 1.45;
  color: var(--white-55);
}
.v4e-meta-tier {
  font-variant-numeric: tabular-nums;
  color: var(--white-55);
  letter-spacing: 0.02em;
}
.v4e-meta-sep {
  color: var(--white-25);
  user-select: none;
}
.v4e-meta-link {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
  color: inherit;
  text-decoration: none;
  transition: color 120ms ease;
}
.v4e-meta-link:hover,
.v4e-meta-link:focus-visible {
  color: var(--color-accent-soft, #ff9a3c);
  text-decoration: underline;
  text-underline-offset: 3px;
}
.v4e-meta-cat {
  color: color-mix(in srgb, var(--cat) 86%, #fff);
  font-weight: 500;
}
.v4-dialog.surface-light .v4e-meta-cat {
  color: color-mix(in srgb, var(--cat) 62%, #14161a);
}
.v4e-cat-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--cat, var(--white-50));
  box-shadow: 0 0 0 0.5px color-mix(in srgb, var(--color-text-primary) 24%, transparent);
  flex: none;
}
.v4e-meta-tags {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.2rem 0.45rem;
}
.v4e-meta-tag { color: var(--white-50); }
.v4e-marks { display: inline-flex; align-items: center; gap: 2px; margin-left: 2px; }
.v4e-mark {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border: 1px solid transparent;
  border-radius: 4px;
  color: var(--white-45);
  text-decoration: none;
}
.v4e-mark.warn { color: color-mix(in srgb, var(--color-danger) 78%, var(--white-55)); }
.v4e-mark.need { color: color-mix(in srgb, var(--color-fav) 78%, var(--white-55)); }
.v4e-mark.otd.is-today {
  color: var(--color-accent-bright);
  background: color-mix(in srgb, var(--color-accent) 20%, transparent);
  border-color: color-mix(in srgb, var(--color-accent) 65%, transparent);
}
.v4e-desc {
  width: 100%;
  padding: 0.15rem 0 0.25rem;
  font-size: 0.9375rem;
  line-height: 1.75;
  color: var(--color-text-primary);
  overflow-wrap: break-word;
}
.v4e-loading { margin: 0; font-size: var(--font-sm); color: var(--white-45); }
.v4e-empty { margin: 0; font-size: var(--font-sm); color: var(--white-35); font-style: italic; }
.v4e-sec {
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
  padding-top: 0.55rem;
  border-top: 1px solid var(--white-05);
}
.v4e-sec-title {
  margin: 0;
  font-size: var(--font-tiny);
  font-weight: 500;
  letter-spacing: 0.06em;
  color: var(--white-38);
}
.v4e-list {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
}
.v4e-link {
  display: inline-flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 0.3rem;
  font-size: var(--font-xs);
  color: var(--white-70);
  text-decoration: none;
  transition: color 120ms ease;
}
.v4e-link:hover { color: var(--color-accent-soft); }
.v4e-link-ico { flex: none; align-self: center; opacity: 0.6; }
.v4e-link-host { font-size: var(--font-tiny); color: var(--white-32); }
.v4e-reading-item { display: flex; flex-direction: column; gap: 0.15rem; }
.v4e-reading-head { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0.3rem; font-size: var(--font-xs); color: var(--white-75); }
.v4e-reading-title { font-weight: 600; }
.v4e-reading-title.is-link { display: inline-flex; align-items: center; gap: 0.2rem; color: var(--white-85); text-decoration: none; }
.v4e-reading-title.is-link:hover { color: var(--color-accent-soft); }
.v4e-reading-meta { font-size: var(--font-tiny); color: var(--white-42); }
.v4e-reading-rec { font-size: var(--font-tiny); color: var(--color-accent-soft); }
.v4e-reading-note { margin: 0; font-size: var(--font-tiny); line-height: 1.5; color: var(--white-50); }
.v4e-rel-row { display: flex; align-items: baseline; flex-wrap: wrap; gap: 0.2rem 0.55rem; font-size: var(--font-xs); line-height: 1.55; }
.v4e-rel-label { flex: none; font-size: var(--font-tiny); color: var(--white-38); letter-spacing: 0.04em; }
.v4e-rel-list { display: inline-flex; flex-wrap: wrap; align-items: baseline; gap: 0.1rem 0.38rem; min-width: 0; }
.v4e-rel-sep { color: var(--white-22); user-select: none; }
.v4e-rel-link {
  padding: 0;
  border: none;
  background: transparent;
  color: var(--white-72);
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: color 120ms ease;
}
.v4e-rel-link:hover,
.v4e-rel-link:focus-visible {
  color: var(--color-accent-soft);
  text-decoration: underline;
  text-underline-offset: 3px;
}
.v4e-comments { padding-top: 0.6rem; border-top: 1px solid var(--white-05); }

/* ── 底部动作栏 ── */
.v4act-bar { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; }
.v4act-group, .v4act-nav { display: inline-flex; align-items: center; gap: 0.2rem; }
.v4act-sep { width: 1px; height: 14px; margin: 0 0.15rem; background: var(--white-10); flex: none; }
.v4act-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.28rem;
  min-width: 34px;
  height: 34px;
  padding: 0 0.45rem;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: var(--white-55);
  font-size: var(--font-tiny);
  font-family: inherit;
  cursor: pointer;
  touch-action: manipulation;
  transition: color 120ms ease, background-color 120ms ease, transform 100ms ease;
}
.v4act-btn:hover:not(:disabled) { color: var(--white-92); background: var(--white-06); }
.v4act-btn:active:not(:disabled) { transform: scale(0.93); }
.v4act-btn:disabled { opacity: 0.25; cursor: default; }
.v4act-btn.is-fav { color: var(--color-fav); }
.v4act-btn.is-liked { color: var(--color-danger); }
.v4act-btn.is-active { color: var(--color-accent-soft); }
.v4act-n { line-height: 1; font-size: var(--font-tiny); }

/* 移动端精简单行：左侧折叠社交菜单 + 定位，右侧随机 + 极简上下条分段步进器 */
.v4act-bar.is-sheet {
  flex-direction: row;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
}
.v4act-sheet-left,
.v4act-sheet-right {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
}
.v4act-bar.is-sheet .v4act-btn {
  width: 38px;
  height: 38px;
  min-width: 38px;
  padding: 0;
}
.v4act-more-wrap {
  position: relative;
  display: inline-flex;
}
.v4act-more-btn {
  position: relative;
}
.v4act-more-btn.is-active {
  background: var(--white-08);
  color: var(--white-95);
}
.v4act-more-dot {
  position: absolute;
  top: 7px;
  right: 7px;
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--color-accent-bright, #ff9a3c);
}
.v4act-more-pop {
  position: absolute;
  left: 0;
  bottom: calc(100% + 8px);
  z-index: 20;
  min-width: 9.2rem;
  padding: 5px;
  border: 1px solid var(--white-12);
  border-radius: 12px;
  background: var(--color-modal-bg, #111111);
  box-shadow: 0 14px 36px rgba(0, 0, 0, 0.58);
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.v4act-pop-item {
  appearance: none;
  display: flex;
  align-items: center;
  gap: 0.55rem;
  width: 100%;
  padding: 0.55rem 0.65rem;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: var(--white-75);
  font-family: inherit;
  font-size: var(--font-xs);
  font-weight: 500;
  text-align: left;
  white-space: nowrap;
  cursor: pointer;
  touch-action: manipulation;
  transition: background-color 120ms ease, color 120ms ease;
}
.v4act-pop-item:hover:not(:disabled) {
  background: var(--white-06);
  color: var(--white-95);
}
.v4act-pop-item:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}
.v4act-pop-item.is-fav { color: var(--color-fav); }
.v4act-pop-item.is-liked { color: var(--color-danger); }
.v4act-pop-item.is-active { color: var(--color-accent-soft); }
.v4act-pop-label { flex: 1; }
.v4act-pop-n {
  font-size: var(--font-micro);
  color: var(--white-45);
}
.v4act-rand-sheet {
  flex: none;
  width: 38px;
  height: 38px;
  padding: 0;
}
.v4act-step-seg {
  height: 38px;
  padding: 2px;
  gap: 0;
}
.v4act-seg-step {
  flex: none;
  width: 42px;
  height: 34px;
  padding: 0;
}
.v4act-seg-step:disabled {
  opacity: 0.28;
  cursor: default;
}
.v4act-seg-div {
  width: 1px;
  height: 16px;
  background: var(--white-08);
  flex: none;
}

@media (max-width: 1023px) {
  .v4-sheet-handle-wrap { display: flex; }
  .v4-dlg-close { display: none; }
  .v4-dlg-head {
    align-items: center;
    padding: 0.15rem 1rem 0.45rem;
    border-bottom-color: var(--white-05);
  }
  .v4-dlg-title-btn { padding: 0.25rem 0; }
  .v4-dlg-head-actions { margin-right: -6px; }
  .v4-dlg-body { padding: 0.625rem 1rem 0.9rem; }
  .v4-dlg-foot { padding: 0.45rem 0.85rem max(0.55rem, env(safe-area-inset-bottom, 0px)); }
}
@media (prefers-reduced-motion: reduce) {
  .v4e-body { animation: none; }
}
</style>

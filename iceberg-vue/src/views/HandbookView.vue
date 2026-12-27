<script setup lang="ts">
// 术语表 — 页首标签切换 + 分类/标签分离 + 关键词搜索 + A-Z 快速跳转 + 术语互链 + 代表词条示例
import { computed, nextTick, onActivated, onDeactivated, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ArrowLeft, ArrowUp, ArrowUpRight, Search, X } from '@lucide/vue'
import type { IcebergMeta } from '../lib/data'
import { formatUnixDate } from '../lib/data'
import { activeCategories, activeTags, searchQuery } from '../lib/filterStore'
import { HANDBOOK_TABS, linkifyHandbookTerms, parseSections, stripMdEm, type HandbookTab, type HandbookTermTarget } from '../lib/handbook'
import { prefersReducedMotion } from '../lib/motion'
import RichText from '../components/ui/RichText.vue'
// 术语表只用到分类色 / 标签表 / 生成时间 / 词条总数 —— 走轻量 meta.json（~3.5KB）与精简示例表（~16KB），
// 不导入 iceberg.json（否则会拉下 ~1MB 的全量词条数据 chunk）
import meta from '../data/meta.json'
import handbookExamplesRaw from '../data/handbook-examples.json'
import rawMd from '../data/handbook.md?raw'
import { getFirstInitial } from '../lib/pinyin'
import { useI18n } from '../lib/useI18n'
import FlowBackground from '../components/layout/FlowBackground.vue'

interface HandbookExampleRef { id: string; title: string }
interface HandbookExamplesPayload {
  counts: Record<string, number>
  examples: Record<string, HandbookExampleRef[]>
}

const { t } = useI18n()
const data = meta as IcebergMeta
const examplesPayload = handbookExamplesRaw as HandbookExamplesPayload
const buildDate = formatUnixDate(data.generatedAt)

const LETTER_ORDER = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ#'.split('')

interface GlossaryEntry {
  name: string
  desc: string
  plainDesc: string
  initial: string
  color?: string
  emoji?: string
  kind?: 'category' | 'tag'
  count?: number
  examples?: HandbookExampleRef[]
}
interface TabDef { key: HandbookTab; heading: string; labelKey: string; source?: 'criteria' }

// handbook.md 的二级标题即标签页；后续新增板块（组织、事件等）时在 md 加一节并在此注册
// tab 主键以 lib/handbook.ts 为单一事实源（徽章深链共用），source 标记分类/标签所在页
const TABS: TabDef[] = HANDBOOK_TABS.map((tab) =>
  tab.key === 'criteria' ? { ...tab, source: 'criteria' as const } : { ...tab },
)

const sections = parseSections(rawMd)

// 分类 / 标签从当前数据集自动生成，md 描述缺失时回退「待补充」，保证与冰山图实际分类标签一致
function buildEntries(def: TabDef): GlossaryEntry[] {
  const mdEntries = sections.get(def.heading) || {}
  const fallback = t('handbookPending')
  // 只留真的写过解释的词条：md 里还没有正文的（正文就是「待补充」占位）不展示。
  const PLACEHOLDER = /^(?:待补充|待补|To be added|未記入)[。.！!]?$/iu
  const hasBody = (desc: string) => {
    const d = (desc || '').trim()
    return !!d && d !== fallback && !PLACEHOLDER.test(d)
  }
  if (def.source === 'criteria') {
    const cats: GlossaryEntry[] = Object.entries(data.categoryColors).map(([name, color]) => {
      const desc = mdEntries[name] || fallback
      return {
        name,
        desc,
        plainDesc: stripMdEm(desc),
        initial: getFirstInitial(name),
        color,
        kind: 'category',
        count: examplesPayload.counts[name],
        examples: examplesPayload.examples[name] || [],
      }
    })
    const tags: GlossaryEntry[] = Object.entries(data.tagMap).map(([emoji, name]) => {
      const desc = mdEntries[name] || fallback
      return {
        name,
        desc,
        plainDesc: stripMdEm(desc),
        initial: getFirstInitial(name),
        emoji,
        kind: 'tag',
        count: examplesPayload.counts[name],
        examples: examplesPayload.examples[name] || [],
      }
    })
    return [...cats, ...tags]
      .filter((e) => hasBody(e.desc))
      .sort((a, b) => a.initial.localeCompare(b.initial) || a.name.localeCompare(b.name, 'zh-CN'))
  }
  return Object.entries(mdEntries)
    .filter(([, desc]) => hasBody(desc))
    .map(([name, desc]) => ({
      name,
      desc,
      plainDesc: stripMdEm(desc),
      initial: getFirstInitial(name),
    }))
    .sort((a, b) => a.initial.localeCompare(b.initial) || a.name.localeCompare(b.name, 'zh-CN'))
}

const tabs = computed(() => TABS.map(def => ({
  ...def,
  label: t(def.labelKey),
  entries: buildEntries(def),
})))

const allTermTargets = computed<HandbookTermTarget[]>(() => {
  const out: HandbookTermTarget[] = []
  for (const tab of tabs.value) {
    for (const e of tab.entries) {
      out.push({ name: e.name, tab: tab.key })
    }
  }
  return out
})

const linkedDescCache = computed(() => {
  const map = new Map<string, string>()
  const targets = allTermTargets.value
  for (const tab of tabs.value) {
    for (const e of tab.entries) {
      map.set(`${tab.key}:${e.name}`, linkifyHandbookTerms(e.desc, e.name, targets))
    }
  }
  return map
})

function linkedDescOf(tabKey: HandbookTab, e: GlossaryEntry): string {
  return linkedDescCache.value.get(`${tabKey}:${e.name}`) ?? e.desc
}

type CriteriaKind = 'all' | 'category' | 'tag'
const activeKey = ref<HandbookTab>(TABS[0].key)
const criteriaKind = ref<CriteriaKind>('all')
const keyword = ref('')

const activeTab = computed(() => tabs.value.find(tab => tab.key === activeKey.value) || tabs.value[0])

const criteriaCounts = computed(() => {
  const criteriaEntries = tabs.value.find((tab) => tab.key === 'criteria')?.entries || []
  let category = 0
  let tag = 0
  for (const e of criteriaEntries) {
    if (e.kind === 'category') category++
    else if (e.kind === 'tag') tag++
  }
  return { all: criteriaEntries.length, category, tag }
})

const trimmedKeyword = computed(() => keyword.value.trim().toLowerCase())

function matchesKeyword(e: GlossaryEntry, q: string): boolean {
  if (!q) return true
  return e.name.toLowerCase().includes(q)
    || e.plainDesc.toLowerCase().includes(q)
    || (!!e.emoji && e.emoji.includes(q))
    || (!!e.examples && e.examples.some((ex) => ex.title.toLowerCase().includes(q)))
}

const tabMatchCountMap = computed(() => {
  const q = trimmedKeyword.value
  const map = new Map<HandbookTab, number>()
  for (const tab of tabs.value) {
    if (!q) {
      map.set(tab.key, tab.entries.length)
      continue
    }
    map.set(tab.key, tab.entries.filter((e) => matchesKeyword(e, q)).length)
  }
  return map
})

const otherTabMatches = computed(() => {
  if (!trimmedKeyword.value) return []
  return tabs.value
    .filter((tab) => tab.key !== activeKey.value)
    .map((tab) => ({ key: tab.key, label: tab.label, count: tabMatchCountMap.value.get(tab.key) || 0 }))
    .filter((item) => item.count > 0)
})

const filteredEntries = computed(() => {
  let list = activeTab.value?.entries || []
  if (activeKey.value === 'criteria' && criteriaKind.value !== 'all') {
    list = list.filter((e) => e.kind === criteriaKind.value)
  }
  const q = trimmedKeyword.value
  if (q) list = list.filter((e) => matchesKeyword(e, q))
  return list
})

const groups = computed(() => {
  const map = new Map<string, GlossaryEntry[]>()
  for (const entry of filteredEntries.value) {
    const list = map.get(entry.initial) || []
    list.push(entry)
    map.set(entry.initial, list)
  }
  return [...map.entries()].sort((a, b) => LETTER_ORDER.indexOf(a[0]) - LETTER_ORDER.indexOf(b[0]))
})

// A-Z 快速跳转：仅在多字母分组且条目数足够多时展示，避免少条目板块/搜索结果出现空置字母条
const activeLetter = ref('')
const letters = computed(() => LETTER_ORDER.map(letter => ({
  letter,
  active: groups.value.some(([l]) => l === letter),
})))
const showAzStrip = computed(() => groups.value.length > 1 && filteredEntries.value.length > 4)

const isFiltering = computed(() =>
  (activeKey.value === 'criteria' && criteriaKind.value !== 'all') || trimmedKeyword.value.length > 0,
)

const statsText = computed(() => {
  if (isFiltering.value) {
    return t('handbookFilteredStats')
      .replace('{total}', String(activeTab.value?.entries.length || 0))
      .replace('{shown}', String(filteredEntries.value.length))
  }
  return t('handbookStats')
    .replace('{total}', String(data.total))
    .replace('{shown}', String(activeTab.value?.entries.length || 0))
})

const route = useRoute()
const router = useRouter()

let urlSyncTimer = 0
let suppressRouteApply = false

function buildUrlQuery(opts?: { keepTerm?: boolean }): Record<string, string> {
  const q: Record<string, string> = {}
  if (activeKey.value !== 'criteria') q.tab = activeKey.value
  if (activeKey.value === 'criteria' && criteriaKind.value !== 'all') q.kind = criteriaKind.value
  const search = keyword.value.trim()
  if (search) q.q = search
  if (typeof route.query.from === 'string' && route.query.from.startsWith('/')) q.from = route.query.from
  if (opts?.keepTerm && typeof route.query.term === 'string' && route.query.term) {
    q.tab = activeKey.value
    q.term = route.query.term
  }
  return q
}

function queriesEqual(a: Record<string, unknown>, b: Record<string, string>): boolean {
  const normA = Object.entries(a)
    .filter(([, v]) => typeof v === 'string' && v.length > 0)
    .sort(([k1], [k2]) => k1.localeCompare(k2))
  const normB = Object.entries(b)
    .filter(([, v]) => v.length > 0)
    .sort(([k1], [k2]) => k1.localeCompare(k2))
  if (normA.length !== normB.length) return false
  return normA.every(([k, v], i) => normB[i][0] === k && normB[i][1] === v)
}

function syncUrl(opts?: { keepTerm?: boolean }) {
  window.clearTimeout(urlSyncTimer)
  const nextQuery = buildUrlQuery(opts)
  if (queriesEqual(route.query, nextQuery)) return
  suppressRouteApply = true
  void router.replace({ path: '/handbook', query: nextQuery }).finally(() => {
    suppressRouteApply = false
  })
}

function scheduleUrlSync() {
  window.clearTimeout(urlSyncTimer)
  urlSyncTimer = window.setTimeout(() => syncUrl(), 160)
}

const hbNavRef = ref<HTMLElement | null>(null)
const searchInputRef = ref<HTMLInputElement | null>(null)

function selectTab(key: HandbookTab) {
  activeKey.value = key
  activeLetter.value = ''
  termEls.clear()
  syncUrl()
  nextTick(() => window.scrollTo({ top: 0, behavior: 'auto' }))
}

function selectCriteriaKind(kind: CriteriaKind) {
  criteriaKind.value = kind
  activeLetter.value = ''
  syncUrl()
}

function clearSearch() {
  keyword.value = ''
  activeLetter.value = ''
  syncUrl()
}

function onSearchKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    if (keyword.value) {
      e.preventDefault()
      clearSearch()
    } else {
      searchInputRef.value?.blur()
    }
  }
}

function onGlobalKeydown(e: KeyboardEvent) {
  if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return
  const tag = document.activeElement?.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || (document.activeElement as HTMLElement | null)?.isContentEditable) return
  e.preventDefault()
  searchInputRef.value?.focus()
}

function scrollBelowNav(el: HTMLElement, behavior: ScrollBehavior = 'smooth') {
  const navBottom = hbNavRef.value?.getBoundingClientRect().bottom ?? 120
  const targetTop = window.scrollY + el.getBoundingClientRect().top - Math.max(navBottom, 48) - 18
  window.scrollTo({ top: Math.max(0, targetTop), behavior: prefersReducedMotion() ? 'auto' : behavior })
}

// A-Z 字母条：按钮引用表（滚动联动时用它把当前字母滚进可视区）
const azStrip = ref<HTMLElement | null>(null)
const letterEls = new Map<string, HTMLElement>()
const bindLetterEl = (letter: string) => (el: unknown) => {
  if (el instanceof HTMLElement) letterEls.set(letter, el)
  else letterEls.delete(letter)
}

let clickLock = 0
function scrollToLetter(letter: string) {
  activeLetter.value = letter
  clickLock = performance.now() + 600 // 平滑滚动期间不让联动抢走高亮
  const el = document.getElementById(`hb-letter-${letter}`)
  if (el) scrollBelowNav(el, 'smooth')
}

/** 当前视口顶部所在的首字母（吸顶导航下沿为准） */
function currentLetter(): string {
  const limit = (hbNavRef.value?.getBoundingClientRect().bottom ?? 120) + 20
  let current = ''
  for (const [letter] of groups.value) {
    const el = document.getElementById(`hb-letter-${letter}`)
    if (!el) continue
    if (el.getBoundingClientRect().top <= limit) current = letter
    else break
  }
  return current || groups.value[0]?.[0] || ''
}

/** 窄屏下把当前字母滚进可视区（内容放得下时不做任何事） */
function revealLetter(letter: string) {
  const strip = azStrip.value
  const btn = letterEls.get(letter)
  if (!strip || !btn || strip.scrollWidth <= strip.clientWidth) return
  const b = btn.getBoundingClientRect()
  const s = strip.getBoundingClientRect()
  if (b.left < s.left + 8 || b.right > s.right - 8) {
    strip.scrollTo({
      left: strip.scrollLeft + (b.left - s.left) - (s.width - b.width) / 2,
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
    })
  }
}

// 导航变形：未贴住时透明，贴住后浮成卡片（与冰山图筛选栏同一语义，但保持常驻不自动隐身）
const stuck = ref(false)
const showBackTop = ref(false)
let spyRaf = 0

function scrollToTop() {
  window.scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'auto' : 'smooth' })
}

function updateScrollProgress() {
  const nav = hbNavRef.value
  if (!nav) return
  const max = document.documentElement.scrollHeight - window.innerHeight
  const progress = max > 0 ? Math.min(1, Math.max(0, window.scrollY / max)) : 0
  nav.style.setProperty('--hb-progress', progress.toFixed(4))
}

function onSpyScroll() {
  if (spyRaf) return
  spyRaf = requestAnimationFrame(() => {
    spyRaf = 0
    stuck.value = (hbNavRef.value?.getBoundingClientRect().top ?? 999) <= 16
    showBackTop.value = window.scrollY > 400
    updateScrollProgress()
    if (performance.now() < clickLock) return
    const letter = currentLetter()
    if (letter && letter !== activeLetter.value) {
      activeLetter.value = letter
      revealLetter(letter)
    }
  })
}

function onTabKeydown(e: KeyboardEvent, index: number) {
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
  e.preventDefault()
  const delta = e.key === 'ArrowRight' ? 1 : -1
  const next = tabs.value[(index + delta + tabs.value.length) % tabs.value.length]
  selectTab(next.key)
  nextTick(() => document.getElementById(`hb-tab-${next.key}`)?.focus())
}

// L1：徽章深链 / 术语互链（?tab=&term=&kind=&q=）定位高亮与 URL 状态同步
const termEls = new Map<string, HTMLElement>()
const bindTermEl = (name: string) => (el: unknown) => {
  if (el instanceof HTMLElement) termEls.set(name, el)
  else termEls.delete(name)
}
const flash = ref('')
let flashTimer = 0
async function applyRouteState() {
  if (suppressRouteApply) return
  const q = route.query
  const validTab = typeof q.tab === 'string' ? HANDBOOK_TABS.find((t) => t.key === q.tab)?.key : undefined
  const targetTab = validTab ?? 'criteria'
  if (targetTab !== activeKey.value) {
    activeKey.value = targetTab
    activeLetter.value = ''
    termEls.clear()
  }

  const rawKind = typeof q.kind === 'string' ? q.kind : 'all'
  const nextKind: CriteriaKind = rawKind === 'category' || rawKind === 'tag' ? rawKind : 'all'
  if (nextKind !== criteriaKind.value) criteriaKind.value = nextKind

  const nextKeyword = typeof q.q === 'string' ? q.q : ''
  if (nextKeyword !== keyword.value) keyword.value = nextKeyword

  const term = typeof q.term === 'string' ? q.term : ''
  if (!term) return

  // 若目标词条被当前筛选或搜索挡住，放开筛选以确保深链与互链必达
  if (!filteredEntries.value.some((e) => e.name === term)) {
    criteriaKind.value = 'all'
    keyword.value = ''
  }
  await nextTick()
  const el = termEls.get(term)
  if (!el) return
  scrollBelowNav(el, 'smooth')
  flash.value = term
  window.clearTimeout(flashTimer)
  flashTimer = window.setTimeout(() => {
    if (flash.value === term) flash.value = ''
  }, 2000)
}
onMounted(() => {
  void applyRouteState()
  window.addEventListener('scroll', onSpyScroll, { passive: true })
  window.addEventListener('keydown', onGlobalKeydown)
  onSpyScroll()
})
onActivated(() => {
  // 键盘监听跟随激活生命周期：先移除再添加，保证同一时刻只有一个监听（keep-alive 首次挂载时 onActivated 也会触发）
  window.removeEventListener('keydown', onGlobalKeydown)
  window.addEventListener('keydown', onGlobalKeydown)
})
onDeactivated(() => {
  window.removeEventListener('keydown', onGlobalKeydown)
})
onUnmounted(() => {
  window.removeEventListener('scroll', onSpyScroll)
  window.removeEventListener('keydown', onGlobalKeydown)
  if (spyRaf) cancelAnimationFrame(spyRaf)
  if (flashTimer) window.clearTimeout(flashTimer)
  if (urlSyncTimer) window.clearTimeout(urlSyncTimer)
})
watch(() => route.query, () => { void applyRouteState() })
watch(groups, () => nextTick(onSpyScroll))

// L2：反向联动 —— 术语表（仅分类/标签页）设筛选后跳回冰山图。
function viewInIceberg(e: GlossaryEntry) {
  const from = typeof route.query.from === 'string' && route.query.from.startsWith('/') ? route.query.from : '/'
  if (e.color) activeCategories.set([e.name])
  else activeTags.set([e.emoji || e.name])
  searchQuery.set('')
  router.push(from)
}

function exampleItemRoute(id: string) {
  return { path: '/', query: { item: id } }
}
</script>

<template>
  <div class="min-h-screen">
    <!-- 橙蓝黑流体背景：固定铺满视口，纯装饰不拦截交互 -->
    <FlowBackground />

    <div class="relative z-10 mx-auto max-w-[1040px] px-4 pt-8 pb-16 sm:px-8 sm:pt-12 sm:pb-24">
      <header class="mb-8">
        <router-link to="/home" class="hb-back">
          <ArrowLeft :size="14" :stroke-width="2" aria-hidden="true" />
          <span>{{ t('backToHome') }}</span>
        </router-link>
        <h1 class="h1-display hb-title">{{ t('handbookTitle') }}</h1>
        <p class="max-w-2xl text-sm leading-[1.75] text-white-55 sm:text-base">{{ t('handbookIntro') }}</p>
      </header>

      <!-- 快速筛选跳转栏：毛玻璃圆角工具条，滚动时吸顶常驻 -->
      <div class="h-6" aria-hidden="true"></div>
      <nav ref="hbNavRef" class="hb-nav sticky top-3 z-20" :class="{ stuck }" :aria-label="t('handbookTitle')">
        <div class="hb-surface">
          <div class="hb-tabs" role="tablist">
            <button v-for="(tab, i) in tabs" :key="tab.key" :id="`hb-tab-${tab.key}`" type="button"
              role="tab" :aria-selected="activeKey === tab.key" :aria-controls="`hb-panel-${tab.key}`"
              class="hb-tab" :class="{ on: activeKey === tab.key }"
              @click="selectTab(tab.key)" @keydown="onTabKeydown($event, i)">
              <span class="hb-tab-label">{{ tab.label }}</span>
              <span class="hb-tab-count">{{ tabMatchCountMap.get(tab.key) ?? tab.entries.length }}</span>
            </button>
          </div>

          <!-- 页内筛选行：分类/标签分离（仅划定标准）+ 关键词检索 -->
          <div class="hb-controls">
            <div v-if="activeKey === 'criteria'" class="hb-kind-group" role="group" :aria-label="t('filter')">
              <button type="button" class="hb-kind-btn" :class="{ on: criteriaKind === 'all' }" @click="selectCriteriaKind('all')">
                <span>{{ t('handbookFilterAll') }}</span>
                <span class="hb-kind-count">{{ criteriaCounts.all }}</span>
              </button>
              <button type="button" class="hb-kind-btn" :class="{ on: criteriaKind === 'category' }" @click="selectCriteriaKind('category')">
                <span>{{ t('handbookFilterCategories') }}</span>
                <span class="hb-kind-count">{{ criteriaCounts.category }}</span>
              </button>
              <button type="button" class="hb-kind-btn" :class="{ on: criteriaKind === 'tag' }" @click="selectCriteriaKind('tag')">
                <span>{{ t('handbookFilterTags') }}</span>
                <span class="hb-kind-count">{{ criteriaCounts.tag }}</span>
              </button>
            </div>

            <div class="hb-search-wrap" :class="{ 'ml-auto': activeKey === 'criteria', 'w-full': activeKey !== 'criteria' }">
              <Search :size="13" :stroke-width="2" class="hb-search-icon" aria-hidden="true" />
              <input
                ref="searchInputRef"
                v-model="keyword"
                type="text"
                inputmode="search"
                :placeholder="t('handbookSearchPlaceholder')"
                :aria-label="t('handbookSearchPlaceholder')"
                class="hb-search-input"
                @input="scheduleUrlSync"
                @keydown="onSearchKeydown"
              />
              <button
                v-if="keyword"
                type="button"
                class="hb-search-clear"
                :aria-label="t('clearAll')"
                @click="clearSearch"
              >
                <X :size="12" :stroke-width="2" />
              </button>
            </div>
          </div>

          <div v-if="showAzStrip" ref="azStrip" class="hb-az" aria-label="A-Z 快速跳转">
            <div class="hb-az-inner">
              <button v-for="l in letters" :key="l.letter" :ref="bindLetterEl(l.letter)" type="button" :disabled="!l.active"
                :aria-current="activeLetter === l.letter ? 'true' : undefined"
                class="hb-az-letter" :class="{ on: activeLetter === l.letter }"
                @click="scrollToLetter(l.letter)">{{ l.letter }}</button>
            </div>
          </div>
          <div class="hb-progress" aria-hidden="true"></div>
        </div>
      </nav>

      <div v-if="activeTab" :id="`hb-panel-${activeTab.key}`" :key="activeTab.key"
        role="tabpanel" :aria-labelledby="`hb-tab-${activeTab.key}`" class="pt-8">
        <template v-if="groups.length">
          <section v-for="[letter, entries] in groups" :key="letter" class="mb-10 last:mb-0">
            <h2 :id="`hb-letter-${letter}`"
              class="hb-letter-heading mb-2 border-b border-white-08 pb-2 text-xl font-black tracking-[0.1em] text-white-60">
              {{ letter }}<span class="ml-2 align-middle text-tiny font-normal tracking-normal tabular-nums text-white-30">{{ entries.length }}</span>
            </h2>

            <!-- 词条百科式排版：只留标题与解释，不用卡片框住每个词条 -->
            <article v-for="e in entries" :key="e.name" :ref="bindTermEl(e.name)" class="hb-term" :class="{ 'hb-flash': flash === e.name }">
              <h3 class="mb-1.5 flex flex-wrap items-baseline gap-2 text-base font-bold leading-[1.4] text-white-88">
                <!-- 引导槽：emoji 与色点共用同一固定宽度（w-6），保证名字列在整张列表里对齐 -->
                <span v-if="e.emoji" class="inline-flex w-6 shrink-0 items-center justify-center self-center text-base leading-none" aria-hidden="true">{{ e.emoji }}</span>
                <span v-else-if="e.color" class="inline-flex w-6 shrink-0 items-center justify-center self-center" aria-hidden="true">
                  <span class="h-2.5 w-2.5 rounded-full" :style="{ backgroundColor: e.color }"></span>
                </span>
                <span>{{ e.name }}</span>
                <span v-if="typeof e.count === 'number'" class="font-mono text-micro font-normal tabular-nums text-white-32">
                  {{ t('handbookEntryCount').replace('{count}', String(e.count)) }}
                </span>
              </h3>
              <RichText class="hb-desc max-w-[640px] text-sm leading-[1.85] text-white-60" :text="linkedDescOf(activeTab.key, e)" />

              <div v-if="e.examples?.length || activeKey === 'criteria'" class="mt-2.5 flex max-w-[640px] flex-wrap items-center gap-x-3 gap-y-1.5 text-xs">
                <template v-if="e.examples?.length">
                  <span class="text-tiny text-white-35">{{ t('handbookExamplesLabel') }}</span>
                  <router-link
                    v-for="ex in e.examples"
                    :key="ex.id"
                    :to="exampleItemRoute(ex.id)"
                    class="hb-example-link"
                  >
                    {{ ex.title }}
                  </router-link>
                </template>
                <button
                  v-if="activeKey === 'criteria'"
                  type="button"
                  class="hb-viewin"
                  @click="viewInIceberg(e)"
                >
                  <span>{{ t('viewInIceberg') }}</span>
                  <ArrowUpRight :size="11" :stroke-width="2" aria-hidden="true" />
                </button>
              </div>
            </article>
          </section>
        </template>

        <div v-else class="rounded-xl border border-dashed border-white-08 bg-white-02 px-6 py-12 text-center">
          <p class="text-sm text-white-45">{{ isFiltering ? t('noResults') : t('handbookEmpty') }}</p>
          <div v-if="otherTabMatches.length" class="mt-4 flex flex-wrap items-center justify-center gap-2 text-xs">
            <span class="text-white-40">{{ t('handbookOtherTabMatches') }}</span>
            <button
              v-for="other in otherTabMatches"
              :key="other.key"
              type="button"
              class="hb-other-tab"
              @click="selectTab(other.key)"
            >
              {{ other.label }} ({{ other.count }})
            </button>
          </div>
          <button
            v-if="isFiltering"
            type="button"
            class="mt-3 text-xs text-accent-soft transition-colors hover:text-white"
            @click="criteriaKind = 'all'; keyword = ''; syncUrl()"
          >
            {{ t('clearAll') }}
          </button>
        </div>
      </div>

      <footer class="mt-14 border-t border-white-05 pt-4 text-xs tabular-nums text-white-35">
        {{ buildDate }} · {{ statsText }}
      </footer>
    </div>

    <Transition name="hb-top-fade">
      <button
        v-if="showBackTop"
        type="button"
        class="hb-back-top"
        :title="t('backToTop')"
        :aria-label="t('backToTop')"
        @click="scrollToTop"
      >
        <ArrowUp :size="18" :stroke-width="2" aria-hidden="true" />
      </button>
    </Transition>
  </div>
</template>

<style scoped>
.hb-title {
  text-wrap: balance;
}

.hb-letter-heading {
  scroll-margin-top: 10rem;
}

/* 深链定位目标：吸顶导航补偿 + 高亮聚焦 */
.hb-term {
  scroll-margin-top: 10rem;
  margin-inline: -0.75rem;
  padding: 1.125rem 0.75rem;
  border-bottom: 1px solid var(--white-04);
  transition: background-color 0.35s ease, box-shadow 0.35s ease, border-color 0.35s ease;
}
.hb-term:last-child {
  border-bottom-color: transparent;
}
.hb-flash {
  border-radius: var(--radius-md);
  background: color-mix(in srgb, var(--color-accent) 7%, transparent);
  border-bottom-color: transparent;
  box-shadow: inset 2px 0 0 var(--color-accent);
}

/* 示例词条链接：克制的下划线编辑排版，避免碎片化小框 */
.hb-example-link {
  border-bottom: 1px solid var(--white-15);
  padding-bottom: 1px;
  font-size: var(--font-tiny);
  color: var(--white-65);
  transition: color 0.16s ease, border-color 0.16s ease;
}
.hb-example-link:hover {
  color: var(--color-accent-soft);
  border-bottom-color: color-mix(in srgb, var(--color-accent-soft) 65%, transparent);
}

.hb-other-tab {
  border-radius: var(--radius-sm);
  border: 1px solid var(--white-10);
  background: var(--white-04);
  padding: 0.25rem 0.625rem;
  font-size: var(--font-tiny);
  color: var(--white-80);
  transition: border-color 0.15s ease, color 0.15s ease, background-color 0.15s ease;
}
.hb-other-tab:hover {
  border-color: color-mix(in srgb, var(--color-accent) 45%, transparent);
  background: color-mix(in srgb, var(--color-accent) 8%, transparent);
  color: var(--color-accent-soft);
}

/* 反向回跳（仅分类/标签页）：置于词条示例行末，明确可读 */
.hb-viewin {
  display: inline-flex; align-items: center; gap: 0.2rem;
  margin-left: auto;
  border-radius: var(--radius-sm);
  background: none; border: none; cursor: pointer; padding: 0.125rem 0.25rem;
  font-size: var(--font-tiny); color: var(--white-42);
  transition: color 0.15s;
}
.hb-viewin:hover { color: var(--color-accent-soft); }

/* 返回：与 3D / 深潜页同款（lucide 箭头 + backToHome），放在标题上方当面包屑 */
.hb-back {
  display: inline-flex; align-items: center; gap: 0.35rem;
  margin-bottom: 0.35rem; border-radius: var(--radius-sm);
  font-size: var(--font-xs); color: var(--white-45);
  transition: color 0.2s;
}
.hb-back:hover { color: var(--white-88); }

/* 吸顶导航：沿用全站 v2 表面令牌，与 ICEBERG / 专题页的卡片表面同源 */
.hb-surface {
  position: relative;
  overflow: hidden;
  border: 1px solid transparent;
  border-radius: var(--v2-r-lg);
  background: transparent;
  box-shadow: none;
  transition:
    background-color 0.45s var(--ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
    border-color 0.45s var(--ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
    box-shadow 0.45s var(--ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.hb-nav.stuck .hb-surface {
  background: var(--v2-surface);
  border-color: var(--white-10);
  box-shadow: var(--v2-shadow-sm);
  backdrop-filter: blur(var(--v2-blur));
  -webkit-backdrop-filter: blur(var(--v2-blur));
}

/* 吸顶时的阅读进度细线：仅使用 transform 合成层 */
.hb-progress {
  position: absolute;
  inset: auto 0 0 0;
  height: 1px;
  background: color-mix(in srgb, var(--color-accent) 65%, transparent);
  opacity: 0;
  transform-origin: left center;
  transform: scaleX(var(--hb-progress, 0));
  pointer-events: none;
  transition: opacity 0.28s ease;
}
.hb-nav.stuck .hb-progress {
  opacity: 1;
}

/* 选项卡：移动端三等分铺满（三个标签都完整可见） */
.hb-tabs { display: grid; grid-template-columns: repeat(3, 1fr); gap: 0.25rem; padding: 0.35rem 0.5rem; }
.hb-tab {
  display: inline-flex; align-items: center; justify-content: center; gap: 0.375rem;
  min-height: 2.25rem; padding: 0.4rem 0.5rem; border-radius: var(--v2-r-md);
  width: 100%;
  font-size: var(--font-xs); font-weight: 500; color: var(--white-45);
  transition: color 0.2s, background-color 0.2s;
}
.hb-tab:hover { color: var(--white-85); background: var(--white-05); }
.hb-tab.on { color: var(--white-95); background: var(--white-08); }
.hb-tab-label { white-space: nowrap; }
.hb-tab-count { font-size: var(--font-micro); font-weight: 400; color: var(--white-30); font-variant-numeric: tabular-nums; }
.hb-tab.on .hb-tab-count { color: var(--white-55); }

/* 筛选与搜索行 */
.hb-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
  padding: 0.35rem 0.625rem;
  border-top: 1px solid var(--white-05);
}
.hb-kind-group {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
}
.hb-kind-btn {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  height: 1.625rem;
  padding: 0 0.55rem;
  border-radius: var(--radius-sm);
  font-size: var(--font-tiny);
  font-weight: 500;
  color: var(--white-45);
  transition: color 0.15s, background-color 0.15s;
}
.hb-kind-btn:hover { color: var(--white-85); background: var(--white-05); }
.hb-kind-btn.on { color: var(--white-95); background: var(--white-10); }
.hb-kind-count {
  font-size: var(--font-micro);
  color: var(--white-30);
  font-variant-numeric: tabular-nums;
}
.hb-kind-btn.on .hb-kind-count { color: var(--white-55); }

.hb-search-wrap {
  position: relative;
  display: flex;
  align-items: center;
  min-width: 11rem;
  flex: 1 1 12rem;
  max-width: 16rem;
}
.hb-search-wrap.w-full { max-width: none; }
.hb-search-icon {
  position: absolute;
  left: 0.5rem;
  color: var(--white-32);
  pointer-events: none;
}
.hb-search-input {
  height: 1.875rem;
  width: 100%;
  border-radius: var(--radius-sm);
  border: 1px solid var(--white-08);
  background: var(--white-03);
  padding: 0 1.75rem 0 1.65rem;
  font-size: var(--font-xs);
  color: var(--white-90);
  transition: border-color 0.15s, background-color 0.15s;
}
.hb-search-input::placeholder { color: var(--white-35); }
.hb-search-input:focus {
  outline: none;
  border-color: var(--white-22);
  background: var(--white-05);
}
.hb-search-clear {
  position: absolute;
  right: 0.25rem;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 1.375rem;
  height: 1.375rem;
  border-radius: var(--radius-sm);
  color: var(--white-42);
  transition: color 0.15s, background-color 0.15s;
}
.hb-search-clear:hover { color: var(--white-90); background: var(--white-06); }

/* 统一的键盘焦点环 */
.hb-back:focus-visible,
.hb-tab:focus-visible,
.hb-kind-btn:focus-visible,
.hb-search-clear:focus-visible,
.hb-az-letter:focus-visible,
.hb-example-link:focus-visible,
.hb-viewin:focus-visible,
.hb-other-tab:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--color-accent) 70%, transparent);
  outline-offset: 2px;
}

/* A-Z */
.hb-az {
  display: flex; gap: 0.125rem;
  padding: 0.3rem 0.5rem 0.4rem;
  border-top: 1px solid var(--white-05);
  overflow-x: auto;
  scrollbar-width: none;
}
.hb-az::-webkit-scrollbar { display: none; }
.hb-az-inner { display: flex; gap: 0.125rem; width: max-content; }
.hb-az-letter {
  height: 1.5rem; min-width: 1.25rem; padding: 0 0.15rem;
  border-radius: 6px; font-size: var(--font-tiny); font-weight: 600;
  color: var(--white-55); transition: color 0.15s, background-color 0.15s;
}
.hb-az-letter:hover { color: var(--white-90); background: var(--white-06); }
.hb-az-letter.on { color: var(--white-95); background: var(--white-10); }
.hb-az-letter:disabled { color: var(--white-20); cursor: default; background: none; }

@media (min-width: 640px) {
  .hb-tabs { grid-template-columns: repeat(3, 1fr); padding: 0.4rem 0.5rem; }
  .hb-tab { font-size: var(--font-sm); }
  .hb-az { padding: 0.3rem 0.5rem 0.4rem; }
  .hb-az-inner { width: 100%; justify-content: space-between; }
  .hb-az-letter { height: 1.5rem; min-width: 1.25rem; flex: 1; max-width: 2rem; font-size: var(--font-xs); }
}
@media (max-width: 639px) {
  .hb-letter-heading,
  .hb-term {
    scroll-margin-top: 12.5rem;
  }
  .hb-controls { padding: 0.4rem 0.5rem; }
  .hb-kind-btn { height: 2rem; padding: 0 0.65rem; }
  .hb-search-wrap { max-width: none; flex: 1 1 100%; }
  .hb-search-input { height: 2.125rem; padding-right: 2.125rem; }
  .hb-search-clear { width: 1.75rem; height: 1.75rem; }
  .hb-az {
    padding: 0.25rem 0 0.35rem;
    -webkit-mask-image: linear-gradient(to right, transparent 0 10px, #000 10px, #000 calc(100% - 10px), transparent calc(100% - 10px) 100%);
    mask-image: linear-gradient(to right, transparent 0 10px, #000 10px, #000 calc(100% - 10px), transparent calc(100% - 10px) 100%);
  }
  .hb-az-inner { padding: 0 0.75rem; }
  .hb-az-letter { height: 1.875rem; min-width: 1.875rem; font-size: var(--font-tiny); }
}

.hb-back-top {
  position: fixed;
  right: 24px;
  bottom: calc(24px + env(safe-area-inset-bottom, 0px));
  z-index: 30;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  border-radius: 9999px;
  border: 1px solid var(--white-10);
  background: var(--v2-surface);
  color: var(--white-55);
  box-shadow: var(--v2-shadow-sm);
  backdrop-filter: blur(var(--v2-blur));
  -webkit-backdrop-filter: blur(var(--v2-blur));
  cursor: pointer;
  transition: color 0.16s ease, border-color 0.16s ease, background-color 0.16s ease, transform 0.16s ease;
}
.hb-back-top:hover {
  color: var(--white-95);
  border-color: var(--white-22);
  background: var(--white-08);
}
.hb-back-top:active {
  transform: scale(0.94);
}
.hb-back-top:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--color-accent) 70%, transparent);
  outline-offset: 2px;
}

@media (max-width: 639px) {
  .hb-back-top {
    right: 16px;
    bottom: calc(16px + env(safe-area-inset-bottom, 0px));
    width: 40px;
    height: 40px;
  }
}

.hb-top-fade-enter-active,
.hb-top-fade-leave-active {
  transition: opacity 0.2s var(--ease-out, cubic-bezier(0.16, 1, 0.3, 1)), transform 0.2s var(--ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.hb-top-fade-enter-from,
.hb-top-fade-leave-to {
  opacity: 0;
  transform: translate3d(0, 8px, 0);
}

@media (prefers-reduced-motion: reduce) {
  .hb-surface,
  .hb-progress,
  .hb-term,
  .hb-back-top,
  .hb-top-fade-enter-active,
  .hb-top-fade-leave-active {
    transition: none;
  }
}
</style>

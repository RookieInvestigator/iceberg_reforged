<script setup lang="ts">
/**
 * 3D 冰山 —— 界面层。
 *
 * 引擎（lib/iceberg3d/engine.ts）负责场景、相机、拾取与邻域高亮；这里只负责
 * 浮在画布上的界面与数据装配：
 *   顶栏（返回 / 搜索 / 随机 / 重置视角）· 左侧深度标尺 · 右侧详情面板 · 加载 / 降级提示。
 *
 * 数据：词条落位来自构建期产物 `data/berg-graph.json`；标题 / 分类 / 标签来自
 * `wall-index.json`（轻量索引）；正文与链接按需从 tier 分片水合（focused 词条才拉）。
 * 颜色 / 字号 / 圆角 / 缓动全部走站点令牌，WebGL 侧走 lib/iceberg3d/theme.ts。
 */
import { computed, onActivated, onBeforeUnmount, onDeactivated, onMounted, provide, ref, shallowRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type { QuoteStyle } from '../lib/data'
import {
  buildV3DatasetFromShards,
  getLoadedTierShards,
  getShardLoadTick,
  isTierShardLoaded,
  isTierShardLoading,
  loadTierShard,
  loadWallIndex,
} from '../lib/dataLoader'
import type { BergGraphPayload } from '../lib/iceberg3d/bergGraph'
import { BergScene, type BergView } from '../lib/iceberg3d/engine'
import { createBergSearch, runBergSearch, suggestRows, type BergSearchState } from '../lib/iceberg3d/bergSearch'
import { cssVars } from '../lib/iceberg3d/theme'
import type { EntryView } from '../lib/iceberg/entryView'
import { toEntryView } from '../lib/iceberg/entryView'
import type { ContributorRecord, ExtraRecord, ReadingRecord } from '../lib/iceberg/appendix'
import { itemCategories } from '../lib/iceberg/extraCategories'
import {
  CATEGORY_COLORS_KEY,
  CONTRIBUTORS_MAP_KEY,
  DEFAULT_COLOR_KEY,
  EXTRA_MAP_KEY,
  READING_MAP_KEY,
  REFERENCES_MAP_KEY,
  type ReferenceLink,
} from '../lib/injectionKeys'
import { quoteStyle } from '../lib/settingsStore'
import { useI18n } from '../lib/useI18n'
import { reportError } from '../lib/report'
import BergDepthScale from '../components/iceberg3d/BergDepthScale.vue'
import BergEntryPanel from '../components/iceberg3d/BergEntryPanel.vue'
import BergTopBar from '../components/iceberg3d/BergTopBar.vue'

const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const QUERY_KEY = 'item'

/** theme.ts 是 WebGL 侧设计真源：根元素一次性注入 --berg-* */
const themeVars = cssVars()

const containerRef = ref<HTMLDivElement>()
const topBarRef = ref<InstanceType<typeof BergTopBar>>()
const isLoading = ref(true)
const webglUnavailable = ref(false)
const focusedId = ref<string | null>(null)
const hoveredId = ref<string | null>(null)
const tierOrder = ref<string[]>([])
const total = ref(0)
/** 引擎是否已上报过读数（未上报时标尺显示「—」，不编造数值） */
const hasView = ref(false)
const view = ref<BergView>({ cameraY: 0, lookY: 0, distance: 0, tierIndex: 0 })

/**
 * 详情面板子组件（EntryBody / EntryActions / EntryMarks）按注入键取副表数据。
 * 必须在 setup 同步阶段 provide：数据是异步加载的，所以先用空容器占位、
 * 加载完成后就地填充（Map / 普通对象是引用，子组件读到的永远是同一个容器）。
 */
const appendix = {
  categoryColors: {} as Record<string, string>,
  defaultColor: '#FFFFFF',
  references: new Map<string, ReferenceLink[]>(),
  reading: new Map<string, ReadingRecord[]>(),
  extra: new Map<string, ExtraRecord[]>(),
  contributors: new Map<string, ContributorRecord[]>(),
}
provide(CATEGORY_COLORS_KEY, appendix.categoryColors)
provide(DEFAULT_COLOR_KEY, appendix.defaultColor)
provide(REFERENCES_MAP_KEY, appendix.references)
provide(READING_MAP_KEY, appendix.reading)
provide(EXTRA_MAP_KEY, appendix.extra)
provide(CONTRIBUTORS_MAP_KEY, appendix.contributors)

// ── 搜索 ──
const query = ref('')
const suggestOpen = ref(false)
const hitCount = ref<number | null>(null)
const suggest = shallowRef<ReturnType<typeof suggestRows>>([])
let search: BergSearchState | null = null
let searchDebounce = 0

// ── 数据 ──
let engine: BergScene | null = null
let disposed = false
/** keep-alive 失活期间不恢复渲染循环 */
let wantPaused = false
let listenersBound = false
let idAliases: Record<string, string> = {}
const itemTierMap = new Map<string, number>()
const itemLookup = new Map<string, { title: string; desc: string; link: string; category: string; categoryColor: string; categories?: string[]; tags: string[]; tier: string }>()
/** 邻域（来自构建期语义图）：id → 关联词条（按权重降序） */
const neighborMap = new Map<string, Array<{ id: string; title: string; w: number }>>()
/** 水合 tick：分片到位 / 正文写入后 +1，驱动 focusedView 重算（itemLookup 是普通 Map，不响应式） */
const hydrateTick = ref(0)

const focusedView = computed<EntryView | null>(() => {
  const id = focusedId.value
  if (!id) return null
  // itemLookup 是普通 Map（原地水合 desc / link 不触发响应式），靠 hydrateTick 触发重算
  void hydrateTick.value
  const it = itemLookup.get(id)
  if (!it) return null
  return toEntryView({
    id,
    title: it.title,
    tier: it.tier,
    desc: it.desc,
    category: it.category,
    categoryColor: it.categoryColor,
    categories: itemCategories(it),
    tags: it.tags,
    link: it.link,
  })
})

const neighbors = computed(() => {
  const id = focusedId.value
  if (!id) return []
  return (neighborMap.get(id) || []).map((nb) => ({ id: nb.id, title: nb.title }))
})

const hydrating = computed(() => {
  void hydrateTick.value
  const id = focusedId.value
  if (!id) return false
  const tierIndex = itemTierMap.get(id)
  if (tierIndex === undefined || tierIndex < 0) return false
  return !isTierShardLoaded(tierIndex) && isTierShardLoading(tierIndex)
})

/** 仪表就绪（引擎已出图） */
const hudReady = computed(() => !isLoading.value && !webglUnavailable.value)

// ── 数据水合 ──

function resolveId(rawId: string | null): string | null {
  if (!rawId) return null
  return idAliases[rawId] || rawId
}

async function hydrateFocusedItem(id: string) {
  const tierIndex = itemTierMap.get(id)
  if (tierIndex === undefined) return
  // 分片已在缓存里但正文还没写进 itemLookup（深链直接聚焦时）：照样写一次
  try {
    const shard = await loadTierShard(tierIndex)
    if (disposed) return
    const entry = shard.items[id]
    if (!entry) return
    const q = (quoteStyle.value as QuoteStyle) || 'corner'
    const desc = (q === 'curly' ? (entry.descCurly ?? entry.desc) : entry.desc) || ''
    const refItem = itemLookup.get(id)
    if (refItem && (refItem.desc !== desc || refItem.link !== (entry.link || refItem.link))) {
      refItem.desc = desc
      if (entry.link) refItem.link = entry.link
      hydrateTick.value++
    }
  } catch {
    // 离线无缓存分片时保留索引基本信息，不阻塞 3D 浏览
  }
}

async function loadGraph(): Promise<BergGraphPayload> {
  const base = import.meta.env.BASE_URL || '/'
  const prefix = base.endsWith('/') ? base : `${base}/`
  const res = await fetch(`${prefix}data/berg-graph.json`)
  if (!res.ok) throw new Error(`Failed to load berg-graph.json: ${res.status}`)
  return res.json() as Promise<BergGraphPayload>
}

// ── URL 同步 ──

function syncUrl(id: string | null) {
  const next = { ...route.query }
  if (id) next[QUERY_KEY] = id
  else delete next[QUERY_KEY]
  router.replace({ query: next }).catch(() => {})
}

watch(
  () => route.query[QUERY_KEY],
  (item) => {
    if (!engine) return
    const target = resolveId(typeof item === 'string' ? item : null)
    if (target !== engine.focusedId) engine.focusById(target)
  },
)

// ── 搜索 ──

function applySearch() {
  if (!search || !engine) return
  runBergSearch(search, query.value)
  suggest.value = suggestRows(search)
  hitCount.value = search.hits ? search.hits.length : null
  engine.setSearchFilter(search.hitSet)
}

watch(query, () => {
  window.clearTimeout(searchDebounce)
  searchDebounce = window.setTimeout(applySearch, 150)
})

function pickSuggest(id: string) {
  query.value = ''
  suggestOpen.value = false
  engine?.focusById(id)
}

function pickRandom() {
  if (!engine) return
  const ids = [...itemLookup.keys()]
  if (!ids.length) return
  const current = focusedId.value
  const pool = current ? ids.filter((id) => id !== current) : ids
  engine.focusById(pool[Math.floor(Math.random() * pool.length)])
}

function resetView() {
  query.value = ''
  suggestOpen.value = false
  engine?.resetView()
}

// ── 键盘 ──

/** Esc 关闭词条；「/」聚焦搜索（焦点在输入框里时不重复触发） */
function onRootKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape' && focusedId.value && !suggestOpen.value) {
    e.preventDefault()
    engine?.focusById(null)
    return
  }
  if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey) {
    const tag = (e.target as HTMLElement | null)?.tagName
    if (tag === 'INPUT' || tag === 'TEXTAREA') return
    e.preventDefault()
    topBarRef.value?.focusSearch()
  }
}

function onVisibilityChange() {
  if (document.hidden) {
    engine?.pause()
  } else if (!wantPaused) {
    engine?.resume()
  }
}

function bindListeners() {
  if (listenersBound) return
  listenersBound = true
  document.addEventListener('visibilitychange', onVisibilityChange)
}

function unbindListeners() {
  if (!listenersBound) return
  listenersBound = false
  document.removeEventListener('visibilitychange', onVisibilityChange)
}

// ── 生命周期 ──

onMounted(async () => {
  const container = containerRef.value
  if (!container) return

  bindListeners()

  if (!BergScene.supportsWebGL2()) {
    webglUnavailable.value = true
    isLoading.value = false
    return
  }

  try {
    const [wi, graph] = await Promise.all([loadWallIndex(), loadGraph()])
    if (disposed) return

    const v3Ds = buildV3DatasetFromShards(wi, getLoadedTierShards(), (quoteStyle.value as QuoteStyle) || 'corner')
    tierOrder.value = v3Ds.tierOrder
    idAliases = v3Ds.idAliases
    itemTierMap.clear()
    itemLookup.clear()
    for (const it of v3Ds.items) {
      itemTierMap.set(it.id, it.tierIndex)
      itemLookup.set(it.id, it)
    }
    total.value = v3Ds.items.length

    // 邻域表：构建期图里的边 → 标题（标题来自轻量索引）
    neighborMap.clear()
    const indexOf = new Map<string, number>()
    graph.nodes.forEach((tuple, i) => indexOf.set(tuple[0], i))
    for (const e of graph.edges) {
      const a = graph.nodes[e.a]?.[0]
      const b = graph.nodes[e.b]?.[0]
      if (!a || !b) continue
      const push = (from: string, to: string) => {
        const title = itemLookup.get(to)?.title
        if (!title) return
        const list = neighborMap.get(from)
        if (list) list.push({ id: to, title, w: e.w })
        else neighborMap.set(from, [{ id: to, title, w: e.w }])
      }
      push(a, b)
      push(b, a)
    }
    for (const list of neighborMap.values()) list.sort((x, y) => y.w - x.w)

    // 搜索索引（标题 / 标签 / 分类；正文不在 3D 页索引里）
    search = createBergSearch(
      v3Ds.items.map((it) => ({
        id: it.id,
        title: it.title,
        category: it.category,
        tags: it.tags,
        color: it.categoryColor,
      })),
    )

    // 详情面板的副表数据：就地填进 setup 阶段 provide 的容器（引用不变，子组件无需重新注入）
    Object.assign(appendix.categoryColors, v3Ds.categoryColors)
    appendix.defaultColor = v3Ds.defaultColor
    appendix.references.clear()
    for (const [k, v] of v3Ds.references) appendix.references.set(k, v)
    appendix.reading.clear()
    for (const [k, v] of v3Ds.reading) appendix.reading.set(k, v)
    appendix.extra.clear()
    for (const [k, v] of v3Ds.extra) appendix.extra.set(k, v)
    appendix.contributors.clear()
    for (const [k, v] of v3Ds.contributors) appendix.contributors.set(k, v)

    engine = new BergScene({
      container,
      graph,
      colorOf: (id) => itemLookup.get(id)?.categoryColor || v3Ds.defaultColor,
      onFocusChange: (id) => {
        focusedId.value = id
        syncUrl(id)
        if (id) void hydrateFocusedItem(id)
      },
      onHoverChange: (id) => {
        hoveredId.value = id
      },
      onViewChange: (next) => {
        hasView.value = true
        view.value = next
      },
      onReady: () => {
        isLoading.value = false
      },
      onError: () => {
        webglUnavailable.value = true
        isLoading.value = false
      },
      onContextRestored: () => {
        webglUnavailable.value = false
      },
    })
    engine.init()

    const initial = resolveId(typeof route.query[QUERY_KEY] === 'string' ? route.query[QUERY_KEY] : null)
    if (initial) engine.focusById(initial)
    if (wantPaused) engine.pause()
  } catch (err) {
    reportError('iceberg3d', err, { phase: 'load' })
    isLoading.value = false
    webglUnavailable.value = true
  }
})

onActivated(() => {
  wantPaused = false
  bindListeners()
  engine?.resume()
})

onDeactivated(() => {
  wantPaused = true
  unbindListeners()
  engine?.pause()
})

onBeforeUnmount(() => {
  disposed = true
  window.clearTimeout(searchDebounce)
  unbindListeners()
  engine?.dispose()
  engine = null
})
</script>

<template>
  <div class="berg-page" :style="themeVars" @keydown="onRootKeydown">
    <div
      ref="containerRef"
      class="berg-canvas"
      role="application"
      :aria-label="t('homeCta2Title')"
    ></div>

    <div v-if="isLoading" class="berg-status" role="status" aria-live="polite">
      <span class="berg-spinner" aria-hidden="true"></span>
      <span>{{ t('loading3d') }}</span>
    </div>
    <div v-else-if="webglUnavailable" class="berg-status" role="alert">
      <span>{{ t('webglUnsupported') }}</span>
      <router-link to="/" class="berg-status-link">{{ t('otdBackToIceberg') }}</router-link>
    </div>

    <BergTopBar
      ref="topBarRef"
      v-model:query="query"
      v-model:suggest-open="suggestOpen"
      :suggest="suggest"
      :hit-count="hitCount"
      :total="total"
      @pick="pickSuggest"
      @random="pickRandom"
      @reset="resetView"
    />

    <BergDepthScale
      v-if="hudReady"
      :look-y="view.lookY"
      :tier-index="view.tierIndex"
      :tier-order="tierOrder"
      :known="hasView"
    />

    <BergEntryPanel
      :view="focusedView"
      :neighbors="neighbors"
      :hydrating="hydrating"
      @close="engine?.focusById(null)"
      @navigate="(id) => engine?.focusById(id)"
    />

    <!-- hover 提示：只在没有聚焦词条时出现（聚焦时详情面板已经给出完整信息） -->
    <p v-if="hoveredId && !focusedId" class="berg-hover" aria-hidden="true">
      {{ itemLookup.get(hoveredId)?.title }}
    </p>

    <!-- 状态播报：聚焦 / 搜索结果变化 -->
    <p class="berg-sr-only" role="status" aria-live="polite" aria-atomic="true">
      {{
        focusedId
          ? itemLookup.get(focusedId)?.title
          : hitCount !== null
            ? `${hitCount} / ${total}`
            : ''
      }}
    </p>
  </div>
</template>

<style scoped>
.berg-page {
  position: fixed;
  inset: 0;
  overflow: hidden;
  background-color: #04060a;
  color: var(--color-text-primary);
  font-family: var(--font-sans);
  -webkit-font-smoothing: antialiased;
}

/* 画布铺满视口；天空 / 水体 / 冰山都在 WebGL 内渲染，界面层不再叠 CSS 天空 */
.berg-canvas {
  position: absolute;
  inset: 0;
  touch-action: none;
  outline: none;
}

.berg-page .berg-canvas:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: -4px;
}

/* 加载 / 降级：只有文字，浮在画布上 */
.berg-status {
  position: absolute;
  inset: 0;
  z-index: 40;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 0.9rem;
  padding: 1.5rem;
  color: var(--white-52);
  font-size: var(--font-sm);
  letter-spacing: 0.12em;
  text-align: center;
}

.berg-status-link {
  color: var(--color-accent-soft);
  font-size: var(--font-xs);
  letter-spacing: 0.04em;
  text-decoration: none;
}

.berg-status-link:hover {
  text-decoration: underline;
  text-underline-offset: 3px;
}

.berg-spinner {
  width: 1.1rem;
  height: 1.1rem;
  border: 1px solid var(--white-18);
  border-top-color: var(--color-accent);
  border-radius: 50%;
  animation: berg-spin 0.9s linear infinite;
}

@keyframes berg-spin {
  to {
    transform: rotate(360deg);
  }
}

/* hover 标题：底部居中一行，不遮挡主体 */
.berg-hover {
  position: absolute;
  left: 50%;
  bottom: calc(1.4rem + env(safe-area-inset-bottom, 0px));
  z-index: 12;
  max-width: min(32rem, calc(100vw - 2.4rem));
  margin: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  transform: translateX(-50%);
  color: var(--white-85);
  font-size: var(--font-sm);
  letter-spacing: 0.02em;
  pointer-events: none;
  text-shadow: 0 1px 12px rgba(0, 0, 0, 0.9);
}

/* 仅供读屏 */
.berg-sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  border: 0;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}

@media (max-width: 720px) {
  .berg-hover {
    bottom: calc(1rem + env(safe-area-inset-bottom, 0px));
    font-size: var(--font-xs);
  }
}
</style>

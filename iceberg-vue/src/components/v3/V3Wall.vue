<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useIntervalFn } from '@vueuse/core'
import { useI18n } from '../../lib/useI18n'
import { V3_CTX_KEY, type V3Item } from '../../lib/v3/keys'
import { resolveV3Id } from '../../lib/v3/dataSource'
import { buildCategoryShapeMap, DRIFT_SLOTS, hashSeed } from '../../lib/v3/wall'
import { sortTier, type V3Sort } from '../../lib/v3/entryView'
import {
  sortMode,
  filterMode,
  showReadMark,
  showNewMark,
  scatterMode,
  colorblindMode,
  favorites,
  readItems,
  NEW_MARK_WINDOW_DAYS,
} from '../../lib/v3/store'

const ctx = inject(V3_CTX_KEY)
if (!ctx) throw new Error('[V3Wall] 缺少 V3_CTX_KEY')

const { t } = useI18n()
const hostRef = ref<HTMLElement | null>(null)
const tooltipActiveId = ref<string | null>(null)

const ds = computed(() => ctx.dataset.value)
const matched = computed(() => ctx.filter.value.matched)

const sort = sortMode
const fltMode = filterMode
const showRead = showReadMark
const showNew = showNewMark
const scatter = scatterMode
const cb = colorblindMode
const favList = favorites
const readList = readItems

const effectiveMode = computed<'hide' | 'dim'>(() => (fltMode.value === 'dim' ? 'dim' : 'hide'))
const readIdSet = computed(() => new Set(readList.value.map((id) => resolveV3Id(ds.value, id))))
const favIdSet = computed(() => new Set(favList.value.map((id) => resolveV3Id(ds.value, id))))
const catShape = computed(() => buildCategoryShapeMap(ds.value.categoryColors))

// 「N 天内新增」的 cutoff 随时间推移必须刷新：computed 没有任何响应式依赖会永久缓存，
// 长会话里判定不会更新。改为定时推进的 ref，isNew / v-memo key 随之重算（口径与 lib/v3/filter.ts 一致）。
const newCutoff = ref(Date.now() / 1000 - NEW_MARK_WINDOW_DAYS * 86400)
useIntervalFn(() => {
  newCutoff.value = Date.now() / 1000 - NEW_MARK_WINDOW_DAYS * 86400
}, 60_000)

// 散落模式洗牌序表：按「盐 + id」的哈希定序，而不是对当前已水合词条做整体洗牌。
// 盐只在开启散落的那一刻生成一次；之后分片水合新增的词条只会按哈希插进序里，
// 已渲染词条之间的相对顺序保持不变 —— 整面墙不会因为懒加载而跳动。
const scatterSalt = ref(0)
watch(
  scatter,
  (isScatter) => {
    if (isScatter) scatterSalt.value = Math.floor(Math.random() * 0xffffffff) >>> 0
  },
  { immediate: true },
)
const scatterRank = computed<Map<string, number> | null>(() => {
  if (!scatter.value || ds.value.items.length === 0) return null
  const salt = scatterSalt.value
  const rank = new Map<string, number>()
  for (const it of ds.value.items) rank.set(it.id, hashSeed(`${salt}:${it.id}`))
  return rank
})

interface WallTierSection {
  key: string
  name: string
  tierIndex: number
  isScatter: boolean
  items: V3Item[]
}

const sourceTiers = computed<WallTierSection[]>(() => {
  if (ds.value.items.length === 0) return []
  const order = ds.value.tierOrder
  if (scatter.value) {
    const rank = scatterRank.value
    const flat = order.flatMap((name) => ds.value.tiers[name] || [])
    const items = rank
      ? [...flat].sort((a, b) => (rank.get(a.id) ?? 0) - (rank.get(b.id) ?? 0))
      : flat
    return [{ key: '__scatter__', name: '__scatter__', tierIndex: -1, isScatter: true, items }]
  }
  const s = sort.value as V3Sort
  return order.map((name, idx) => ({
    key: name,
    name,
    tierIndex: idx,
    isScatter: false,
    items: sortTier(ds.value.tiers[name] || [], s),
  }))
})

// 渐进挂载层数（首批 2 层，空闲帧补齐；搜索筛选 / 散落模式 / flush 时立即全量）
const mountedLimit = ref(2)
let idleHandle = 0
let timeoutHandle = 0

function cancelProgressiveMount() {
  if (idleHandle && typeof window !== 'undefined' && typeof window.cancelIdleCallback === 'function') {
    window.cancelIdleCallback(idleHandle)
  }
  if (timeoutHandle && typeof window !== 'undefined') {
    window.clearTimeout(timeoutHandle)
  }
  idleHandle = 0
  timeoutHandle = 0
}

function scheduleProgressiveMount() {
  cancelProgressiveMount()
  const total = sourceTiers.value.length
  if (total === 0) return
  if (matched.value !== null || scatter.value) {
    mountedLimit.value = total
    return
  }
  if (mountedLimit.value >= total) return
  const step = () => {
    idleHandle = 0
    timeoutHandle = 0
    const maxTotal = sourceTiers.value.length
    if (mountedLimit.value < maxTotal) {
      mountedLimit.value = Math.min(maxTotal, mountedLimit.value + 1)
      if (mountedLimit.value < maxTotal) scheduleProgressiveMount()
    }
  }
  if (typeof window === 'undefined') return
  if (typeof window.requestIdleCallback === 'function') {
    idleHandle = window.requestIdleCallback(step, { timeout: 600 })
  } else {
    timeoutHandle = window.setTimeout(step, 40)
  }
}

watch(
  [() => sourceTiers.value.length, matched, scatter],
  ([total, m, isScatter]) => {
    if (m !== null || isScatter) {
      cancelProgressiveMount()
      mountedLimit.value = total
      return
    }
    if (mountedLimit.value < 2) mountedLimit.value = Math.min(2, total)
    scheduleProgressiveMount()
  },
  { immediate: true },
)

interface RenderedTier extends WallTierSection {
  visibleItems: V3Item[]
  showEmpty: boolean
}

const renderedTiers = computed<RenderedTier[]>(() => {
  const m = matched.value
  const mode = effectiveMode.value
  if (mode === 'hide' && m !== null && m.size === 0) {
    return []
  }
  const limit = m !== null || scatter.value ? sourceTiers.value.length : mountedLimit.value
  const slice = sourceTiers.value.slice(0, limit)
  return slice.map((tier) => {
    if (mode === 'hide' && m !== null) {
      const visibleItems = tier.items.filter((it) => m.has(it.id))
      return {
        ...tier,
        visibleItems,
        showEmpty: visibleItems.length === 0 && tier.items.length > 0,
      }
    }
    return {
      ...tier,
      visibleItems: tier.items,
      showEmpty: false,
    }
  })
})

const mountedIds = computed(() => {
  const ids: string[] = []
  for (const tier of renderedTiers.value) {
    for (const item of tier.items) ids.push(item.id)
  }
  return ids
})

function isMulti(item: V3Item): boolean {
  return Boolean(item.gradStops && item.categories && item.categories.length > 1)
}

function itemCats(item: V3Item): string[] {
  return item.categories && item.categories.length > 0 ? item.categories : [item.category]
}

function entryStyle(item: V3Item): Record<string, string> {
  const style: Record<string, string> = {
    '--entry-color': item.categoryColor || ds.value.defaultColor || '#e9eee9',
  }
  if (isMulti(item) && item.gradStops) {
    style['--grad-stops'] = item.gradStops
  }
  return style
}

function driftClass(id: string): string {
  return `d-${hashSeed(id) % DRIFT_SLOTS}`
}

function isNewItem(item: V3Item): boolean {
  return showNew.value && (item.modifiedAt || 0) >= newCutoff.value
}

function isDimItem(id: string): boolean {
  return effectiveMode.value === 'dim' && matched.value !== null && !matched.value.has(id)
}

// 视口前瞻预取各层级数据分片（rootMargin 提前 800px 拉取）
let tierObserver: IntersectionObserver | null = null

function refreshTierObserver() {
  if (typeof window === 'undefined' || typeof IntersectionObserver === 'undefined') return
  if (!tierObserver) {
    tierObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue
          const idxRaw = (entry.target as HTMLElement).dataset.tierIndex
          if (idxRaw === undefined) continue
          const idx = Number(idxRaw)
          if (Number.isInteger(idx) && idx >= 0) {
            ctx?.prefetchTier?.(idx)
          }
          tierObserver?.unobserve(entry.target)
        }
      },
      { rootMargin: '800px 0px' },
    )
  }
  tierObserver.disconnect()
  const host = hostRef.value
  if (!host) return
  const sections = host.querySelectorAll<HTMLElement>('.v3-tier[data-tier-index]')
  sections.forEach((sec) => {
    const idx = Number(sec.dataset.tierIndex)
    if (Number.isInteger(idx) && idx >= 0) {
      tierObserver?.observe(sec)
    }
  })
}

watch(
  () => renderedTiers.value.map((t) => `${t.key}:${t.tierIndex}`).join('|'),
  () => {
    nextTick(refreshTierObserver)
  },
)

onMounted(() => {
  scheduleProgressiveMount()
  nextTick(refreshTierObserver)
})

onBeforeUnmount(() => {
  cancelProgressiveMount()
  tierObserver?.disconnect()
  tierObserver = null
})

function flush() {
  cancelProgressiveMount()
  mountedLimit.value = sourceTiers.value.length
}

function getEl(id: string): HTMLElement | null {
  flush()
  const host = hostRef.value
  if (!host) return null
  return host.querySelector<HTMLElement>(`.v3-entry[data-id="${CSS.escape(id)}"]`)
}

defineExpose({
  flush,
  markRead: (_id: string) => {},
  markFav: (_id: string) => {},
  setTooltipActive: (id: string | null) => {
    tooltipActiveId.value = id ? resolveV3Id(ds.value, id) : null
  },
  getEl,
  // ids：已挂载进 DOM 的词条；order：完整渲染顺序（含尚未挂载的层），
  // 供前后导航与深链使用，避免渐进挂载期间导航顺序与墙不一致。
  getWall: () => {
    const order = sourceTiers.value.flatMap((t) => t.items.map((it) => it.id))
    return order.length > 0 ? { ids: mountedIds.value, order, scatter: scatter.value } : null
  },
})
</script>

<template>
  <div id="v3-strata" ref="hostRef" class="v3-strata-host">
    <div
      v-if="ctx.loading?.value && ds.items.length === 0"
      class="v3-wall-state"
      role="status"
      aria-live="polite"
    >
      {{ t('loadingWall') }}
    </div>

    <div
      v-else-if="ctx.loadError?.value && ds.items.length === 0"
      class="v3-wall-state v3-wall-state--error"
      role="alert"
    >
      <span>{{ t('wallLoadFailed') }}</span>
      <button type="button" class="v3-nav-tool" @click="ctx.retryLoad?.()">{{ t('retry') }}</button>
    </div>

    <section
      v-for="tier in renderedTiers"
      :key="tier.key"
      :class="tier.isScatter ? 'v3-tier v3-tier--scatter' : 'v3-tier'"
      :data-tier="tier.isScatter ? undefined : tier.name"
      :data-tier-index="tier.isScatter ? undefined : tier.tierIndex"
    >
      <h2 v-if="!tier.isScatter" class="v3-tier-name">{{ tier.name }}</h2>

      <div :class="tier.isScatter ? 'v3-cloud v3-cloud--scatter' : 'v3-cloud'">
        <span
          v-for="item in tier.visibleItems"
          :key="item.id"
          v-memo="[
            item.title,
            item.category,
            item.categoryColor,
            item.gradStops,
            item.emojis.length,
            item.modifiedAt,
            showNew && (item.modifiedAt || 0) >= newCutoff,
            showRead && readIdSet.has(item.id),
            favIdSet.has(item.id),
            effectiveMode === 'dim' && matched !== null && !matched.has(item.id),
            cb,
            tooltipActiveId === item.id,
          ]"
          class="v3-entry"
          :class="[
            driftClass(item.id),
            {
              'is-multi': isMulti(item),
              'is-new': isNewItem(item),
              'is-dim': isDimItem(item.id),
              'tooltip-active': tooltipActiveId === item.id,
            },
          ]"
          :style="entryStyle(item)"
          :data-id="item.id"
          :data-category="item.category"
          :data-read="showRead && readIdSet.has(item.id) ? '' : undefined"
          :data-fav="favIdSet.has(item.id) ? '' : undefined"
          tabindex="0"
          role="button"
        >
          <span v-if="cb" class="v3-cmarks" aria-hidden="true">
            <span
              v-for="cat in itemCats(item)"
              :key="cat"
              class="v3-cmark"
              :class="`cm-${catShape.get(cat) ?? 0}`"
              :style="{ '--mark-color': ds.categoryColors[cat] || item.categoryColor || '#e9eee9' }"
            />
          </span>

          <span v-if="isMulti(item)" class="v3-entry-text v3-entry-text--multi">
            <span class="v3-entry-stroke" aria-hidden="true"><MirrorText :text="item.title" /></span>
            <span class="v3-entry-fill"><MirrorText :text="item.title" /></span>
          </span>
          <span v-else class="v3-entry-text"><MirrorText :text="item.title" /></span>

          <span
            v-for="(emoji, ei) in item.emojis"
            :key="ei"
            class="v3-entry-tag"
            aria-hidden="true"
          >{{ emoji }}</span>
        </span>
      </div>

      <p v-if="tier.showEmpty" class="v3-tier-empty">{{ t('tierEmpty') }}</p>
    </section>
  </div>
</template>

<style scoped>
.v3-strata-host { position: relative; }
.v3-wall-state {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 0.75rem;
  min-height: 38vh;
  padding: 4rem 1rem;
  text-align: center;
  font-size: var(--font-sm);
  color: var(--white-45);
  letter-spacing: 0.04em;
}
.v3-wall-state--error {
  color: var(--white-60);
}
</style>

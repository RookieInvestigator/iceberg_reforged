import { computed, onScopeDispose, provide, shallowRef, watch } from 'vue'
import type { QuoteStyle } from '../data'
import {
  buildV3DatasetFromShards,
  createEmptyV3Dataset,
  getLoadedTierShards,
  getShardLoadTick,
  isTierShardLoaded,
  isTierShardLoading,
  loadAllTierShards,
  loadTierShard,
  loadWallIndex,
  prefetchTierShard,
} from '../dataLoader'
import type { WallIndexPayload } from '../iceberg/compileDataset'
import type {
  CategoryRecord,
  ContributorRecord,
  ExtraRecord,
  ReadingRecord,
} from '../iceberg/appendix'
import {
  CATEGORIES_MAP_KEY,
  CATEGORY_COLORS_KEY,
  CONTRIBUTORS_MAP_KEY,
  DEFAULT_COLOR_KEY,
  DESC_MAP_KEY,
  ENSURE_ALL_SHARDS_KEY,
  EXTRA_MAP_KEY,
  ID_ALIASES_KEY,
  READING_MAP_KEY,
  REFERENCES_MAP_KEY,
  RENDER_ITEMS_KEY,
  RELATED_MAP_KEY,
  TAG_MAP_KEY,
  TIER_ORDER_KEY,
  type ReferenceLink,
} from '../injectionKeys'
import { quoteStyle } from './store'
import type { V3Dataset, V3Item } from './keys'

export function resolveV3Id(ds: V3Dataset, id: string | null | undefined): string {
  if (!id) return ''
  return ds.idAliases[id] || id
}

function replaceMap<K, V>(target: Map<K, V>, source: Map<K, V>) {
  target.clear()
  for (const [k, v] of source) target.set(k, v)
}

function replaceRecord<T extends string | number | symbol, V>(
  target: Record<T, V>,
  source: Record<T, V>,
) {
  for (const k of Object.keys(target)) {
    delete target[k as T]
  }
  Object.assign(target, source)
}

/**
 * V3 分片响应式数据源：
 * 1) 首帧使用轻量 meta.json 骨架挂载，零捆绑 iceberg.json / CSV；
 * 2) 异步拉取 wall-index.json 后立即构建词条墙索引；
 * 3) 各层级按可见区 / 悬停 / 打开详情按需水合 shards/tier-<k>.json；
 * 4) 向共享子组件就地同步注入的 Map/Ref，确保懒加载与切换引号风格零撕裂。
 */
export function useV3Data() {
  const qStyle = quoteStyle
  const first = createEmptyV3Dataset()

  const dataset = shallowRef<V3Dataset>(first)
  const itemsRef = shallowRef<V3Item[]>(first.items)
  const loaded = shallowRef(false)
  const loading = shallowRef(true)
  const loadError = shallowRef(false)
  const wallIndexRef = shallowRef<WallIndexPayload | null>(null)

  const tierOrderArr = [...first.tierOrder]
  const categoryColorsObj: Record<string, string> = { ...first.categoryColors }
  const tagMapObj: Record<string, string> = { ...first.tagMap }
  const descMap = new Map<string, string>()
  const aliasMap = new Map<string, string>()
  const relatedMap = new Map<string, string[]>()
  const referencesMap = new Map<string, ReferenceLink[]>()
  const readingMap = new Map<string, ReadingRecord[]>()
  const contributorsMap = new Map<string, ContributorRecord[]>()
  const extraMap = new Map<string, ExtraRecord[]>()
  const categoryRecordsMap = new Map<string, CategoryRecord[]>()
  const tierOrder = computed(() => dataset.value.tierOrder)

  let disposed = false
  onScopeDispose(() => {
    disposed = true
  })

  function syncInjectedCollections(ds: V3Dataset) {
    tierOrderArr.splice(0, tierOrderArr.length, ...ds.tierOrder)
    replaceRecord(categoryColorsObj, ds.categoryColors)
    replaceRecord(tagMapObj, ds.tagMap)

    descMap.clear()
    for (const it of ds.items) descMap.set(it.id, it.desc || '')
    aliasMap.clear()
    for (const [k, v] of Object.entries(ds.idAliases)) aliasMap.set(k, v)

    replaceMap(relatedMap, ds.related)
    replaceMap(referencesMap, ds.references)
    replaceMap(readingMap, ds.reading)
    replaceMap(contributorsMap, ds.contributors)
    replaceMap(extraMap, ds.extra)
    replaceMap(categoryRecordsMap, ds.categoryRecords)
  }

  function rebuildFromShards() {
    const wi = wallIndexRef.value
    if (!wi || disposed) return
    const next = buildV3DatasetFromShards(wi, getLoadedTierShards(), (qStyle.value as QuoteStyle) || 'corner')
    dataset.value = next
    itemsRef.value = next.items
    syncInjectedCollections(next)
  }

  let activeLoadPromise: Promise<WallIndexPayload | null> = Promise.resolve(null)

  function startLoad(): Promise<WallIndexPayload | null> {
    loading.value = true
    loadError.value = false
    const req = loadWallIndex()
      .then((wi) => {
        if (disposed) return wi
        wallIndexRef.value = wi
        rebuildFromShards()
        loaded.value = true
        loading.value = false
        loadError.value = false
        return wi
      })
      .catch(() => {
        if (!disposed) {
          loading.value = false
          loadError.value = true
        }
        return null
      })
    activeLoadPromise = req
    return req
  }

  const initPromise = startLoad()

  async function retryLoad(): Promise<boolean> {
    if (wallIndexRef.value) return true
    const wi = await startLoad()
    return wi !== null
  }

  async function hydrateTierShard(tierIndex: number): Promise<void> {
    if (tierIndex < 0) return
    if (!wallIndexRef.value) {
      const wi = await activeLoadPromise
      if (!wi || disposed) return
    }
    try {
      await loadTierShard(tierIndex)
      if (!disposed) rebuildFromShards()
    } catch {
      // 分片拉取失败时保留索引基础信息，loading 状态已由 dataLoader 清除
    }
  }

  function prefetchTier(tierIndex: number): void {
    if (tierIndex < 0) return
    prefetchTierShard(tierIndex)
  }

  function ensureItemHydrated(rawId: string): Promise<void> {
    if (!wallIndexRef.value) {
      return activeLoadPromise.then((wi) => {
        if (!wi || disposed) return
        const resolved = resolveV3Id(dataset.value, rawId)
        const item = dataset.value.byId.get(resolved)
        if (!item) return
        return hydrateTierShard(item.tierIndex)
      })
    }
    const resolved = resolveV3Id(dataset.value, rawId)
    const item = dataset.value.byId.get(resolved)
    if (!item) return Promise.resolve()
    return hydrateTierShard(item.tierIndex)
  }

  function isItemHydrating(rawId: string): boolean {
    getShardLoadTick()
    const resolved = resolveV3Id(dataset.value, rawId)
    const item = dataset.value.byId.get(resolved)
    if (!item || item.tierIndex < 0) return false
    return !isTierShardLoaded(item.tierIndex) && isTierShardLoading(item.tierIndex)
  }

  async function ensureAllShards(): Promise<void> {
    const wi = wallIndexRef.value ?? (await activeLoadPromise)
    if (!wi || disposed) return
    await loadAllTierShards(wi.tierOrder.length)
    if (!disposed) rebuildFromShards()
  }

  if (typeof window !== 'undefined') {
    watch(qStyle, () => {
      rebuildFromShards()
    })
  }

  provide(TIER_ORDER_KEY, tierOrderArr)
  provide(CATEGORY_COLORS_KEY, categoryColorsObj)
  provide(TAG_MAP_KEY, tagMapObj)
  provide(DEFAULT_COLOR_KEY, first.defaultColor)
  provide(RENDER_ITEMS_KEY, itemsRef)
  provide(DESC_MAP_KEY, descMap)
  provide(RELATED_MAP_KEY, relatedMap)
  provide(REFERENCES_MAP_KEY, referencesMap)
  provide(READING_MAP_KEY, readingMap)
  provide(CONTRIBUTORS_MAP_KEY, contributorsMap)
  provide(EXTRA_MAP_KEY, extraMap)
  provide(CATEGORIES_MAP_KEY, categoryRecordsMap)
  provide(ID_ALIASES_KEY, aliasMap)
  provide(ENSURE_ALL_SHARDS_KEY, ensureAllShards)

  return {
    dataset,
    itemsRef,
    tierOrder,
    descMap,
    qStyle,
    loaded,
    loading,
    loadError,
    initPromise,
    retryLoad,
    hydrateTierShard,
    prefetchTier,
    ensureItemHydrated,
    isItemHydrating,
    ensureAllShards,
  }
}

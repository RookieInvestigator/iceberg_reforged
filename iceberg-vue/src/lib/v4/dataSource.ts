import { computed, onScopeDispose, provide, shallowRef, watch } from 'vue'
import type { QuoteStyle } from '../data'
import {
  buildV3DatasetFromShards,
  createEmptyV3Dataset,
  getLoadedTierShards,
  isTierShardLoaded,
  isTierShardLoading,
  loadAllTierShards,
  loadTierShard,
  loadWallIndex,
  prefetchTierShard,
} from '../dataLoader'
import type { TierShardPayload, WallIndexPayload } from '../iceberg/compileDataset'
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
import type { V3Dataset, V3Item } from '../v3/keys'

export function resolveV4Id(ds: V3Dataset, id: string | null | undefined): string {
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
 * V4 零卡顿数据源：
 * 1) wall-index.json 返回后仅构建一次 dataset / items 引用，永不因分片水合重建整墙；
 * 2) 分片抵达后原地回填 item.desc / item.link 与 descMap，并仅递增轻量 detailVersion；
 *    -> 零 SDF/Icon/Grad 图集重烘焙、零布局重排、零 bitsetIndex/relIndex 缓存失效；
 * 3) 空闲期按批静默预加载全部 8 个 tier 分片（总计仅 ~327KB gzip），点击任意词条零等待！
 */
export function useV4Data() {
  const qStyle = quoteStyle
  const first = createEmptyV3Dataset()

  const dataset = shallowRef<V3Dataset>(first)
  const itemsRef = shallowRef<V3Item[]>(first.items)
  const loaded = shallowRef(false)
  const loading = shallowRef(true)
  const loadError = shallowRef(false)
  const detailVersion = shallowRef(0)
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
  let prefetchStarted = false
  let idleHandle = 0
  let timeoutHandle = 0
  const appliedShards = new Set<number>()

  onScopeDispose(() => {
    disposed = true
    if (idleHandle && typeof cancelIdleCallback === 'function') {
      cancelIdleCallback(idleHandle)
    }
    if (timeoutHandle) window.clearTimeout(timeoutHandle)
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

  /** 将分片详情原地写入既有 dataset.byId 与 descMap，不破坏任何引用缓存 */
  function patchShardInPlace(shard: TierShardPayload, force = false): boolean {
    if (disposed) return false
    if (!force && appliedShards.has(shard.tierIndex)) return false
    const ds = dataset.value
    const style = (qStyle.value as QuoteStyle) || 'corner'
    const isCurly = style === 'curly'
    let changed = false

    for (const [id, entry] of Object.entries(shard.items)) {
      const it = ds.byId.get(id)
      if (!it) continue
      const nextDesc = ((isCurly && entry.descCurly !== undefined ? entry.descCurly : entry.desc) || '')
      const nextLink = entry.link || ''
      if (it.desc !== nextDesc) {
        it.desc = nextDesc
        descMap.set(id, nextDesc)
        changed = true
      }
      if (it.link !== nextLink) {
        it.link = nextLink
        changed = true
      }
    }
    appliedShards.add(shard.tierIndex)
    if (changed || force) {
      detailVersion.value++
    }
    return changed
  }

  function buildInitialDataset() {
    const wi = wallIndexRef.value
    if (!wi || disposed) return
    const loadedShards = getLoadedTierShards()
    const next = buildV3DatasetFromShards(wi, loadedShards, (qStyle.value as QuoteStyle) || 'corner')
    appliedShards.clear()
    for (const tierIdx of loadedShards.keys()) appliedShards.add(tierIdx)
    dataset.value = next
    itemsRef.value = next.items
    syncInjectedCollections(next)
    detailVersion.value++
  }

  /** 仅在切换引号风格时原地刷新 title/desc/introText，尽量保持 items 引用稳定 */
  function applyQuoteStyleInPlace() {
    const wi = wallIndexRef.value
    if (!wi || disposed) return
    const style = (qStyle.value as QuoteStyle) || 'corner'
    const isCurly = style === 'curly'
    const loadedShards = getLoadedTierShards()
    const ds = dataset.value
    ds.introText = (isCurly && wi.introTextCurly ? wi.introTextCurly : wi.introText) || ''
    for (const w of wi.items) {
      const it = ds.byId.get(w.id)
      if (!it) continue
      it.title = isCurly && w.titleCurly ? w.titleCurly : w.title
      const shardEntry = loadedShards.get(w.tierIndex)?.items[w.id]
      if (shardEntry) {
        const nextDesc = ((isCurly && shardEntry.descCurly !== undefined ? shardEntry.descCurly : shardEntry.desc) || '')
        it.desc = nextDesc
        descMap.set(w.id, nextDesc)
      }
    }
    // 通知弹窗 / 搜索同步更新
    detailVersion.value++
  }

  function scheduleIdle(fn: () => void, delayMs = 60) {
    if (disposed || typeof window === 'undefined') return
    if (typeof requestIdleCallback === 'function') {
      idleHandle = requestIdleCallback(() => {
        idleHandle = 0
        if (!disposed) fn()
      }, { timeout: 600 })
    } else {
      timeoutHandle = window.setTimeout(() => {
        timeoutHandle = 0
        if (!disposed) fn()
      }, delayMs)
    }
  }

  /** 空闲期分批静默预加载全部层级分片（2 个并发/批），彻底消除点击等待 */
  function startIdlePrefetch(tierCount: number) {
    if (prefetchStarted || disposed || tierCount <= 0) return
    prefetchStarted = true
    let nextIdx = 0

    const pump = () => {
      if (disposed || nextIdx >= tierCount) return
      const batch: Promise<void>[] = []
      while (nextIdx < tierCount && batch.length < 2) {
        const ti = nextIdx++
        if (appliedShards.has(ti)) continue
        batch.push(
          loadTierShard(ti)
            .then((shard) => { patchShardInPlace(shard) })
            .catch(() => {}),
        )
      }
      if (batch.length === 0) {
        pump()
        return
      }
      void Promise.all(batch).then(() => {
        if (!disposed && nextIdx < tierCount) {
          scheduleIdle(pump, 50)
        }
      })
    }

    scheduleIdle(pump, 120)
  }

  let activeLoadPromise: Promise<WallIndexPayload | null> = Promise.resolve(null)

  function startLoad(): Promise<WallIndexPayload | null> {
    loading.value = true
    loadError.value = false
    const req = loadWallIndex()
      .then((wi) => {
        if (disposed) return wi
        wallIndexRef.value = wi
        buildInitialDataset()
        loaded.value = true
        loading.value = false
        loadError.value = false
        startIdlePrefetch(wi.tierOrder.length)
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
    if (appliedShards.has(tierIndex)) return
    if (!wallIndexRef.value) {
      const wi = await activeLoadPromise
      if (!wi || disposed) return
    }
    try {
      const shard = await loadTierShard(tierIndex)
      patchShardInPlace(shard)
    } catch {
      // 拉取失败保留索引信息
    }
  }

  function prefetchTier(tierIndex: number): void {
    if (tierIndex < 0 || appliedShards.has(tierIndex)) return
    if (isTierShardLoaded(tierIndex)) {
      const s = getLoadedTierShards().get(tierIndex)
      if (s) patchShardInPlace(s)
      return
    }
    prefetchTierShard(tierIndex)
    // 若正在加载，完成后原地补丁
    void loadTierShard(tierIndex).then((shard) => {
      patchShardInPlace(shard)
    }).catch(() => {})
  }

  function ensureItemHydrated(rawId: string): Promise<void> {
    if (!wallIndexRef.value) {
      return activeLoadPromise.then((wi) => {
        if (!wi || disposed) return
        const resolved = resolveV4Id(dataset.value, rawId)
        const item = dataset.value.byId.get(resolved)
        if (!item) return
        return hydrateTierShard(item.tierIndex)
      })
    }
    const resolved = resolveV4Id(dataset.value, rawId)
    const item = dataset.value.byId.get(resolved)
    if (!item || appliedShards.has(item.tierIndex)) return Promise.resolve()
    return hydrateTierShard(item.tierIndex)
  }

  function isItemHydrating(rawId: string): boolean {
    // 读取 detailVersion 以便分片到位时及时收敛
    void detailVersion.value
    const resolved = resolveV4Id(dataset.value, rawId)
    const item = dataset.value.byId.get(resolved)
    if (!item || item.tierIndex < 0) return false
    if (appliedShards.has(item.tierIndex)) return false
    return !isTierShardLoaded(item.tierIndex) && isTierShardLoading(item.tierIndex)
  }

  function isItemShardReady(rawId: string): boolean {
    const resolved = resolveV4Id(dataset.value, rawId)
    const item = dataset.value.byId.get(resolved)
    if (!item) return false
    return appliedShards.has(item.tierIndex) || isTierShardLoaded(item.tierIndex)
  }

  async function ensureAllShards(): Promise<void> {
    const wi = wallIndexRef.value ?? (await activeLoadPromise)
    if (!wi || disposed) return
    const shards = await loadAllTierShards(wi.tierOrder.length)
    let any = false
    for (const s of shards) {
      if (patchShardInPlace(s)) any = true
    }
    if (any) detailVersion.value++
  }

  if (typeof window !== 'undefined') {
    watch(qStyle, () => {
      applyQuoteStyleInPlace()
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
    detailVersion,
    retryLoad,
    hydrateTierShard,
    prefetchTier,
    ensureItemHydrated,
    isItemHydrating,
    isItemShardReady,
    ensureAllShards,
  }
}

import { toEntryView, type EntryView } from '../iceberg/entryView'
import { itemCategories } from '../iceberg/extraCategories'
import type { EntityRecord } from '../iceberg/appendix'
import type { V3Dataset, V3Item } from './keys'

export type V3Sort = 'default' | 'title-asc' | 'title-desc' | 'category'

export function sortTier<T extends { title: string; category: string }>(list: readonly T[], mode: V3Sort): T[] {
  if (mode === 'default') return list as T[]
  const arr = [...list]
  if (mode === 'title-asc') arr.sort((a, b) => a.title.localeCompare(b.title, 'zh-CN'))
  else if (mode === 'title-desc') arr.sort((a, b) => b.title.localeCompare(a.title, 'zh-CN'))
  else arr.sort((a, b) => a.category.localeCompare(b.category, 'zh-CN'))
  return arr
}

interface RelIndex {
  catIdx: Map<string, string[]>
  tagIdx: Map<string, string[]>
  bgIdx: Map<string, string[]>
  /** 实体值 → 拥有该实体的词条 id 列表；键带类型前缀（n/p/t/plat），避免同名跨类型混算 */
  entIdx: Map<string, string[]>
}

const relIndexCache = new WeakMap<V3Dataset, RelIndex>()

/** 实体打分忽略的超高频噪声词阈值（df 超过此值视为通用词，无区分度） */
const ENTITY_DF_CUTOFF = 60
/** 实体类型前缀 → 每个共享实体的权重与单类别封顶 */
const ENTITY_WEIGHTS: Record<string, { w: number; cap: number }> = {
  n: { w: 4, cap: 8 },     // 核心名词：区分度最高
  p: { w: 3, cap: 6 },     // 地名
  t: { w: 2, cap: 4 },     // 时间
  plat: { w: 2, cap: 4 },  // 发布平台
}

function entityKeys(rec: EntityRecord | undefined): string[] {
  if (!rec) return []
  const out: string[] = []
  for (const n of rec.nouns || []) out.push('n:' + n)
  for (const p of rec.places || []) out.push('p:' + p)
  for (const t of rec.times || []) out.push('t:' + t)
  for (const pl of rec.platforms || []) out.push('plat:' + pl)
  return out
}

function getRelIndex(ds: V3Dataset): RelIndex {
  const hit = relIndexCache.get(ds)
  if (hit) return hit

  const catIdx = new Map<string, string[]>()
  const tagIdx = new Map<string, string[]>()
  const bgIdx = new Map<string, string[]>()
  const entIdx = new Map<string, string[]>()

  for (const item of ds.items) {
    let catList = catIdx.get(item.category)
    if (!catList) {
      catList = []
      catIdx.set(item.category, catList)
    }
    catList.push(item.id)

    for (const t of item.tags || []) {
      let tagList = tagIdx.get(t)
      if (!tagList) {
        tagList = []
        tagIdx.set(t, tagList)
      }
      tagList.push(item.id)
    }

    for (let i = 0; i < item.title.length - 1; i++) {
      const bg = item.title.slice(i, i + 2)
      let bgList = bgIdx.get(bg)
      if (!bgList) {
        bgList = []
        bgIdx.set(bg, bgList)
      }
      bgList.push(item.id)
    }

    // 实体倒排：先收集本词条的实体，构建后再按 df 过滤高频词
    for (const key of entityKeys(ds.entities.get(item.id))) {
      let list = entIdx.get(key)
      if (!list) {
        list = []
        entIdx.set(key, list)
      }
      list.push(item.id)
    }
  }

  // 高频通用词（互联网/都市传说/灵异…）无区分度，直接移出索引
  for (const [key, ids] of entIdx) {
    if (ids.length > ENTITY_DF_CUTOFF) entIdx.delete(key)
  }

  const built: RelIndex = { catIdx, tagIdx, bgIdx, entIdx }
  relIndexCache.set(ds, built)
  return built
}

function pickRelatedSingle(ds: V3Dataset, item: V3Item) {
  const explicitIds = ds.related.get(item.id) || (item.related?.length ? item.related : [])
  const explicit: V3Item[] = []
  const usedIds = new Set<string>([item.id])

  for (const id of explicitIds) {
    const r = ds.byId.get(id)
    if (r && !usedIds.has(r.id)) {
      explicit.push(r)
      usedIds.add(r.id)
    }
  }

  const { catIdx, tagIdx, bgIdx, entIdx } = getRelIndex(ds)
  const scores = new Map<string, number>()
  const bgN = new Map<string, number>()
  const entHits = new Map<string, Record<string, number>>()

  for (const id of catIdx.get(item.category) || []) {
    if (!usedIds.has(id)) scores.set(id, 3)
  }
  for (const t of item.tags || []) {
    for (const id of tagIdx.get(t) || []) {
      if (!usedIds.has(id)) scores.set(id, (scores.get(id) || 0) + 2)
    }
  }
  for (let i = 0; i < item.title.length - 1; i++) {
    for (const id of bgIdx.get(item.title.slice(i, i + 2)) || []) {
      if (!usedIds.has(id)) bgN.set(id, (bgN.get(id) || 0) + 1)
    }
  }
  for (const [id, n] of bgN) {
    scores.set(id, (scores.get(id) || 0) + Math.min(n, 3))
  }

  // 实体/关键词打分：共享地名/时间/核心名词/平台，按类型加权并单类别封顶。
  // 高频噪声词已在 getRelIndex 里按 df 过滤，这里只累加有区分度的实体。
  for (const key of entityKeys(ds.entities.get(item.id))) {
    const cfg = ENTITY_WEIGHTS[key.slice(0, key.indexOf(':'))]
    if (!cfg) continue
    const prefix = key.slice(0, key.indexOf(':') + 1)
    for (const id of entIdx.get(key) || []) {
      if (usedIds.has(id)) continue
      const hit = entHits.get(id) || {}
      hit[prefix] = (hit[prefix] || 0) + 1
      entHits.set(id, hit)
    }
  }
  for (const [id, hits] of entHits) {
    let bonus = 0
    for (const [prefix, n] of Object.entries(hits)) {
      const cfg = ENTITY_WEIGHTS[prefix.slice(0, -1)]
      if (cfg) bonus += Math.min(n * cfg.w, cfg.cap)
    }
    if (bonus > 0) scores.set(id, (scores.get(id) || 0) + bonus)
  }

  const pool: Array<[string, number]> = []
  for (const [id, s] of scores) {
    if (s >= 2) pool.push([id, s])
  }
  pool.sort((a, b) => b[1] - a[1])

  const top = pool.slice(0, 10).map(([id]) => id)
  for (let i = top.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[top[i], top[j]] = [top[j], top[i]]
  }
  const recommended = top
    .slice(0, 2)
    .map((id) => ds.byId.get(id))
    .filter((r): r is V3Item => Boolean(r))

  return { explicit, recommended }
}

/** 悬浮卡片专用 O(1) 轻量视图：零导航序列扫描、零相似度索引构建 */
export function createV3TooltipView(ds: V3Dataset, id: string): EntryView | null {
  const resolved = ds.idAliases[id] || id
  const item = ds.byId.get(resolved)
  if (!item) return null
  return toEntryView({
    id: item.id,
    title: item.title,
    tier: item.tier,
    desc: item.desc,
    category: item.category,
    categoryColor: item.categoryColor,
    categories: itemCategories(item),
    tags: item.tags,
    link: item.link,
    references: ds.references.get(item.id),
  })
}

export function createV3EntryViewFactory(
  ds: V3Dataset,
  visibleOrder: () => string[],
): (id: string) => EntryView | null {
  return (id: string): EntryView | null => {
    const resolved = ds.idAliases[id] || id
    const item = ds.byId.get(resolved)
    if (!item) return null

    const { explicit, recommended } = pickRelatedSingle(ds, item)
    const list = visibleOrder()
    const pos = list.indexOf(item.id)
    const prevId = pos > 0 ? list[pos - 1] : null
    const nextId = pos > -1 && pos < list.length - 1 ? list[pos + 1] : null

    return toEntryView(
      {
        id: item.id,
        title: item.title,
        tier: item.tier,
        desc: item.desc,
        category: item.category,
        categoryColor: item.categoryColor,
        categories: itemCategories(item),
        tags: item.tags,
        link: item.link,
        references: ds.references.get(item.id),
      },
      {
        related: explicit.map((r) => ({ id: r.id, title: r.title })),
        recommended: recommended.map((r) => ({ id: r.id, title: r.title })),
        prevId,
        nextId,
      },
    )
  }
}

export function pickRandom(
  matched: Set<string> | null,
  order: readonly string[],
  excludeId?: string,
): string | null {
  const pool = matched ? order.filter((id) => matched.has(id)) : order
  if (!pool.length) return null
  let pick = pool[Math.floor(Math.random() * pool.length)]
  if (pool.length > 1 && pick === excludeId) {
    pick = pool[(pool.indexOf(pick) + 1) % pool.length]
  }
  return pick
}

export type { V3Item }

import { normalizeData, type IcebergItem, type QuoteStyle } from '../data'
import type {
  AppendixData,
  CategoryRecord,
  ContributorRecord,
  EntityRecord,
  ExtraRecord,
  ReadingRecord,
} from './appendix'
import { applyCategories, itemCategories } from './extraCategories'
import { applyOverrides } from './overrides'
import { pickLinks } from './entryLinks'
import type { ReferenceLink } from '../injectionKeys'
import type { V3Dataset, V3Item } from '../v3/keys'
import {
  adjacencyOf,
  buildGraph,
  categoryDistribution,
  computeConstellationsLayout,
  rankNodesByDegree,
  type CategoryStat,
  type ConstellationsLayoutResult,
  type GraphEdge,
  type GraphNode,
  type WordGraph,
} from './wordGraph'
import metaJson from '../../data/meta.json'
import { computeBergLayout } from '../iceberg3d/bergLayout'
import {
  BERG_MAX_EDGES_PER_NODE,
  type BergGraphEdge,
  type BergGraphPayload,
} from '../iceberg3d/bergGraph'

export interface WallIndexItem {
  id: string
  title: string
  titleCurly?: string
  tier: string
  tierIndex: number
  category: string
  categoryColor: string
  categories?: string[]
  gradStops?: string
  tags: string[]
  emojis: string[]
  modifiedAt: number
  hasDesc: boolean
  hasLink: boolean
}

export interface WallIndexPayload {
  generatedAt: number
  tierOrder: string[]
  categoryColors: Record<string, string>
  tagMap: Record<string, string>
  defaultColor: string
  introText: string
  introTextCurly?: string
  idAliases: Record<string, string>
  items: WallIndexItem[]
  related: Record<string, string[]>
  categories: Record<string, CategoryRecord[]>
  contributors: Record<string, ContributorRecord[]>
  extra: Record<string, ExtraRecord[]>
  reading: Record<string, ReadingRecord[]>
  references: Record<string, ReferenceLink[]>
  /** item_id → 抽取实体（地名/时间/名词/平台），供主页关联词条打分使用 */
  entities: Record<string, EntityRecord>
}

export interface TierShardItem {
  desc: string
  descCurly?: string
  link?: string
}

export interface TierShardPayload {
  tierIndex: number
  tier: string
  items: Record<string, TierShardItem>
}

export interface SearchCorpusRecord {
  id: string
  title: string
  titleCurly?: string
  desc: string
  descCurly?: string
  category: string
  tags: string[]
}

export interface SearchCorpusPayload {
  items: SearchCorpusRecord[]
}

export interface SerializedStarsGraph {
  graph: {
    nodes: GraphNode[]
    edges: GraphEdge[]
    index: Array<[string, number]>
  }
  adj: Array<[number, number[]]>
  ranked: number[]
  categories: CategoryStat[]
  sky: ConstellationsLayoutResult
}

export interface CompiledDatasetResult {
  items: Array<IcebergItem & { tier: string; tierIndex: number }>
  tierOrder: string[]
  categoryColors: Record<string, string>
  tagMap: Record<string, string>
  defaultColor: string
  wallIndex: WallIndexPayload
  shards: TierShardPayload[]
  searchCorpus: SearchCorpusPayload
  starsGraph: SerializedStarsGraph
  /** 3D 冰山的词条落位（构建期力导向，见 compileBergGraph） */
  bergGraph: BergGraphPayload
}

function assembleForStyle(raw: any, appendix: AppendixData, style: QuoteStyle) {
  const base = normalizeData(raw, style)
  const tierOrder = [...(base.tierOrder || [])]
  const categoryColors = { ...(base.categoryColors || {}) }
  const tagMap = { ...(base.tagMap || {}) }
  const defaultColor = base.defaultColor || '#FFFFFF'

  const nameToEmoji: Record<string, string> = {}
  for (const [emoji, name] of Object.entries(tagMap)) {
    nameToEmoji[name] = emoji
  }

  const tiers: Record<string, IcebergItem[]> = {}
  const allItems: IcebergItem[] = []
  const flatItems: Array<IcebergItem & { tier: string; tierIndex: number }> = []

  tierOrder.forEach((tierName, tierIndex) => {
    const clonedList = (base.tiers[tierName] || []).map((item) => ({
      ...item,
      tags: [...(item.tags || [])],
      emojis: [...(item.emojis || [])],
      related: [...(item.related || [])],
    }))
    tiers[tierName] = clonedList
    for (const item of clonedList) {
      allItems.push(item)
      flatItems.push(Object.assign(item, { tier: tierName, tierIndex }))
    }
  })

  applyOverrides(allItems, appendix.overrides, { nameToEmoji })
  applyCategories(
    { tiers, categoryColors, defaultColor },
    appendix.categories,
  )

  return {
    base,
    tierOrder,
    categoryColors,
    tagMap,
    defaultColor,
    tiers,
    flatItems,
  }
}

export function compileIcebergDataset(
  raw: any,
  appendix: AppendixData,
  defaultStyle: QuoteStyle = 'corner',
): CompiledDatasetResult {
  const corner = assembleForStyle(raw, appendix, 'corner')
  const curly = assembleForStyle(raw, appendix, 'curly')

  const curlyById = new Map(curly.flatItems.map((it) => [it.id, it]))

  const wallItems: WallIndexItem[] = []
  const shards: TierShardPayload[] = corner.tierOrder.map((tier, tierIndex) => ({
    tierIndex,
    tier,
    items: {},
  }))
  const searchCorpusItems: SearchCorpusRecord[] = []

  for (const cItem of corner.flatItems) {
    const qItem = curlyById.get(cItem.id) || cItem
    const picked = pickLinks(cItem.link, appendix.references.get(cItem.id))
    const hasLink = Boolean(picked.main?.url || cItem.link?.trim())
    const hasDesc = Boolean((cItem.desc || '').trim())

    const wallEntry: WallIndexItem = {
      id: cItem.id,
      title: cItem.title,
      ...(qItem.title !== cItem.title ? { titleCurly: qItem.title } : {}),
      tier: cItem.tier,
      tierIndex: cItem.tierIndex,
      category: cItem.category,
      categoryColor: cItem.categoryColor,
      ...(cItem.categories && cItem.categories.length > 1 ? { categories: [...cItem.categories] } : {}),
      ...(cItem.gradStops ? { gradStops: cItem.gradStops } : {}),
      tags: [...(cItem.tags || [])],
      emojis: [...(cItem.emojis || [])],
      modifiedAt: cItem.modifiedAt || 0,
      hasDesc,
      hasLink,
    }
    wallItems.push(wallEntry)

    const shard = shards[cItem.tierIndex]
    if (shard) {
      const shardEntry: TierShardItem = {
        desc: cItem.desc || '',
        ...(qItem.desc !== cItem.desc ? { descCurly: qItem.desc || '' } : {}),
        ...(cItem.link ? { link: cItem.link } : {}),
      }
      shard.items[cItem.id] = shardEntry
    }

    searchCorpusItems.push({
      id: cItem.id,
      title: cItem.title,
      ...(qItem.title !== cItem.title ? { titleCurly: qItem.title } : {}),
      desc: cItem.desc || '',
      ...(qItem.desc !== cItem.desc ? { descCurly: qItem.desc || '' } : {}),
      category: cItem.category,
      tags: [...(cItem.tags || [])],
    })
  }

  const graph = buildGraph(
    corner.flatItems.map((it) => ({
      id: it.id,
      title: it.title,
      category: it.category,
      categories: itemCategories(it),
      tags: it.tags,
      tier: it.tier,
      desc: it.desc,
    })),
    {
      colorOf: (it) => corner.categoryColors[it.category] || corner.defaultColor,
      explicitRelated: appendix.related,
      entitiesMap: appendix.entities,
    },
  )
  const adj = adjacencyOf(graph)
  const ranked = rankNodesByDegree(graph)
  const categories = categoryDistribution(graph)
  const sky = computeConstellationsLayout(graph, adj)
  const bergGraph = compileBergGraph(graph, corner.flatItems, Number(raw.generatedAt) || 0)

  const wallIndex: WallIndexPayload = {
    generatedAt: Number(raw.generatedAt) || 0,
    tierOrder: corner.tierOrder,
    categoryColors: corner.categoryColors,
    tagMap: corner.tagMap,
    defaultColor: corner.defaultColor,
    introText: corner.base.introText || '',
    ...(curly.base.introText && curly.base.introText !== corner.base.introText
      ? { introTextCurly: curly.base.introText }
      : {}),
    idAliases: { ...(raw.idAliases || {}) },
    items: wallItems,
    related: Object.fromEntries(appendix.related),
    categories: Object.fromEntries(appendix.categories),
    contributors: Object.fromEntries(appendix.contributors),
    extra: Object.fromEntries(appendix.extra),
    reading: Object.fromEntries(appendix.reading),
    references: Object.fromEntries(appendix.references),
    entities: Object.fromEntries(appendix.entities),
  }

  const primary = defaultStyle === 'curly' ? curly : corner

  return {
    items: primary.flatItems,
    tierOrder: primary.tierOrder,
    categoryColors: primary.categoryColors,
    tagMap: primary.tagMap,
    defaultColor: primary.defaultColor,
    wallIndex,
    shards,
    searchCorpus: { items: searchCorpusItems },
    starsGraph: {
      graph: {
        nodes: graph.nodes,
        edges: graph.edges,
        index: Array.from(graph.index.entries()),
      },
      adj: Array.from(adj.entries()),
      ranked,
      categories,
      sky,
    },
    bergGraph,
  }
}

/**
 * 3D 冰山的词条落位（`data/berg-graph.json`）。
 *
 * 复用上面那张语义图（同分类 / 同地名 / 同时间 / 同名词 / 同标签 / 手工关联），
 * 在构建期跑一次三维力导向，把「关联」翻译成空间上的靠近；深度由层级决定。
 * 运行时只读坐标，不跑仿真、不引入 d3（d3-force-3d 只在构建期被这段代码用到）。
 *
 * 输出只带 3D 页面真正需要的字段（坐标 + 关联边），title / 分类 / 描述仍在
 * wall-index 与分片里，避免 1.3 万条边里再重复一份词条元数据。
 */
function compileBergGraph(
  graph: WordGraph,
  flatItems: ReadonlyArray<{ id: string; tierIndex: number }>,
  generatedAt: number,
): BergGraphPayload {
  const tierOf = new Map(flatItems.map((it) => [it.id, it.tierIndex]))

  // 邻接表（一次遍历建好，避免每个节点都扫一遍全部边）
  const incident: Array<Array<{ other: number; w: number }>> = graph.nodes.map(() => [])
  for (const e of graph.edges) {
    incident[e.a].push({ other: e.b, w: e.w })
    incident[e.b].push({ other: e.a, w: e.w })
  }

  const layout = computeBergLayout(
    graph.nodes.map((nd, i) => ({
      id: nd.id,
      tier: tierOf.get(nd.id) ?? 0,
      links: incident[i].map((l) => ({ target: graph.nodes[l.other].id, weight: l.w })),
    })),
  )

  // 边只留 3D 页面会画的那些：按权重降序，每个节点最多 BERG_MAX_EDGES_PER_NODE 条
  const used = new Uint16Array(graph.nodes.length)
  const kept = new Set<number>()
  const edges: BergGraphEdge[] = []
  const order = graph.edges.map((_, i) => i).sort((p, q) => graph.edges[q].w - graph.edges[p].w)
  for (const ei of order) {
    const e = graph.edges[ei]
    if (used[e.a] >= BERG_MAX_EDGES_PER_NODE || used[e.b] >= BERG_MAX_EDGES_PER_NODE) continue
    used[e.a]++
    used[e.b]++
    kept.add(ei)
    edges.push({
      a: e.a,
      b: e.b,
      w: Math.round(e.w * 100) / 100,
      ...(e.explicit ? { x: 1 } : {}),
      ...(e.reasons?.length ? { r: e.reasons.slice(0, 2).map((r) => `${r.kind}:${r.label}`) } : {}),
    })
  }

  return {
    generatedAt,
    // 紧凑元组：坐标保留 1 位小数、权重 2 位（画面无差别，体积减半）
    nodes: layout.map((nd) => [
      nd.id,
      Math.round(nd.x * 10) / 10,
      Math.round(nd.y * 10) / 10,
      Math.round(nd.z * 10) / 10,
      Math.round(nd.w * 100) / 100,
    ]),
    edges,
  }
}

function tierNameZh(tier: string): string {
  const m = tier.match(/^Tier\s*(\d+)$/i)
  return m ? `层级 ${m[1]}` : tier
}

export function createEmptyV3Dataset(): V3Dataset {
  const tierOrder = (metaJson.tierOrder || []).map(tierNameZh)
  const tiers: Record<string, V3Item[]> = {}
  for (const t of tierOrder) tiers[t] = []
  return {
    tierOrder,
    tiers,
    items: [],
    byId: new Map(),
    categoryColors: { ...(metaJson.categoryColors || {}) },
    tagMap: { ...(metaJson.tagMap || {}) },
    defaultColor: '#FFFFFF',
    introText: '',
    generatedAt: Number(metaJson.generatedAt) || 0,
    idAliases: {},
    facetCats: {},
    facetTags: {},
    related: new Map(),
    references: new Map(),
    reading: new Map(),
    contributors: new Map(),
    extra: new Map(),
    categoryRecords: new Map(),
    entities: new Map(),
  }
}

export function buildV3DatasetFromShards(
  wi: WallIndexPayload,
  shards: Map<number, TierShardPayload>,
  qStyle: QuoteStyle = 'corner',
): V3Dataset {
  const tiers: Record<string, V3Item[]> = {}
  for (const t of wi.tierOrder) tiers[t] = []

  const items: V3Item[] = []
  const byId = new Map<string, V3Item>()
  const facetCats: Record<string, number> = {}
  const facetTags: Record<string, number> = {}

  for (const w of wi.items) {
    const shardEntry = shards.get(w.tierIndex)?.items[w.id]
    const title = qStyle === 'curly' && w.titleCurly ? w.titleCurly : w.title
    const desc = shardEntry
      ? ((qStyle === 'curly' && shardEntry.descCurly !== undefined ? shardEntry.descCurly : shardEntry.desc) || '')
      : ''
    const link = shardEntry?.link || ''

    const vItem: V3Item = {
      id: w.id,
      title,
      tier: w.tier,
      tierIndex: w.tierIndex,
      category: w.category,
      categoryColor: w.categoryColor,
      ...(w.categories ? { categories: [...w.categories] } : {}),
      ...(w.gradStops ? { gradStops: w.gradStops } : {}),
      tags: [...(w.tags || [])],
      emojis: [...(w.emojis || [])],
      desc,
      link,
      modifiedAt: w.modifiedAt || 0,
      related: [...(wi.related[w.id] || [])],
      hasDesc: w.hasDesc,
      hasLink: w.hasLink,
    }

    if (!tiers[w.tier]) tiers[w.tier] = []
    tiers[w.tier].push(vItem)
    items.push(vItem)
    byId.set(vItem.id, vItem)

    for (const c of itemCategories(vItem)) {
      facetCats[c] = (facetCats[c] || 0) + 1
    }
    for (const e of vItem.emojis) {
      facetTags[e] = (facetTags[e] || 0) + 1
    }
  }

  return {
    tierOrder: [...wi.tierOrder],
    tiers,
    items,
    byId,
    categoryColors: { ...wi.categoryColors },
    tagMap: { ...wi.tagMap },
    defaultColor: wi.defaultColor || '#FFFFFF',
    introText: (qStyle === 'curly' && wi.introTextCurly ? wi.introTextCurly : wi.introText) || '',
    generatedAt: wi.generatedAt || 0,
    idAliases: { ...(wi.idAliases || {}) },
    facetCats,
    facetTags,
    related: new Map(Object.entries(wi.related || {})),
    references: new Map(Object.entries(wi.references || {})),
    reading: new Map(Object.entries(wi.reading || {})),
    contributors: new Map(Object.entries(wi.contributors || {})),
    extra: new Map(Object.entries(wi.extra || {})),
    categoryRecords: new Map(Object.entries(wi.categories || {})),
    entities: new Map(Object.entries(wi.entities || {})),
  }
}

import { shallowRef } from 'vue'
import type { IcebergData, QuoteStyle } from './data'
import type {
  SearchCorpusPayload,
  SerializedStarsGraph,
  TierShardPayload,
  WallIndexPayload,
} from './iceberg/compileDataset'
import {
  buildV3DatasetFromShards,
  createEmptyV3Dataset,
} from './iceberg/compileDataset'
import type { CategoryStat, ConstellationsLayoutResult, WordGraph } from './iceberg/wordGraph'
import type { V3Dataset } from './v3/keys'

export { buildV3DatasetFromShards, createEmptyV3Dataset }

export interface StarsGraphBundle {
  graph: WordGraph
  adj: Map<number, number[]>
  ranked: number[]
  categories: CategoryStat[]
  sky: ConstellationsLayoutResult
}

let wallIndexPromise: Promise<WallIndexPayload> | null = null
let wallIndexCache: WallIndexPayload | null = null
const tierShardPromises = new Map<number, Promise<TierShardPayload>>()
const tierShardCache = new Map<number, TierShardPayload>()
let searchCorpusPromise: Promise<SearchCorpusPayload> | null = null
let starsGraphPromise: Promise<StarsGraphBundle> | null = null

const shardTick = shallowRef(0)

function bumpShardTick() {
  shardTick.value++
}

function dataUrl(rel: string): string {
  const base = import.meta.env.BASE_URL || '/'
  const prefix = base.endsWith('/') ? base : `${base}/`
  return `${prefix}${rel.replace(/^\/+/, '')}`
}

async function fetchJson<T>(rel: string): Promise<T> {
  const url = dataUrl(rel)
  const res = await fetch(url)
  if (!res.ok) {
    throw new Error(`Failed to load ${url}: ${res.status} ${res.statusText}`)
  }
  return res.json() as Promise<T>
}

export function getShardLoadTick(): number {
  return shardTick.value
}

export function getLoadedWallIndex(): WallIndexPayload | null {
  return wallIndexCache
}

export function getLoadedTierShards(): Map<number, TierShardPayload> {
  return tierShardCache
}

export function isTierShardLoaded(tierIndex: number): boolean {
  return tierShardCache.has(tierIndex)
}

export function isTierShardLoading(tierIndex: number): boolean {
  return tierIndex >= 0 && tierShardPromises.has(tierIndex) && !tierShardCache.has(tierIndex)
}

export function loadWallIndex(): Promise<WallIndexPayload> {
  if (wallIndexCache) return Promise.resolve(wallIndexCache)
  if (!wallIndexPromise) {
    wallIndexPromise = fetchJson<WallIndexPayload>('data/wall-index.json')
      .then((payload) => {
        wallIndexCache = payload
        return payload
      })
      .catch((err) => {
        wallIndexPromise = null
        throw err
      })
  }
  return wallIndexPromise
}

export function loadTierShard(tierIndex: number): Promise<TierShardPayload> {
  const cached = tierShardCache.get(tierIndex)
  if (cached) return Promise.resolve(cached)

  const inFlight = tierShardPromises.get(tierIndex)
  if (inFlight) return inFlight

  const req = fetchJson<TierShardPayload>(`data/shards/tier-${tierIndex}.json`)
    .then((shard) => {
      tierShardCache.set(tierIndex, shard)
      tierShardPromises.delete(tierIndex)
      bumpShardTick()
      return shard
    })
    .catch((err) => {
      tierShardPromises.delete(tierIndex)
      bumpShardTick()
      throw err
    })

  tierShardPromises.set(tierIndex, req)
  bumpShardTick()
  return req
}

export function prefetchTierShard(tierIndex: number): void {
  if (tierIndex < 0 || tierShardCache.has(tierIndex) || tierShardPromises.has(tierIndex)) return
  void loadTierShard(tierIndex).catch(() => {})
}

export function loadAllTierShards(tierCount: number): Promise<TierShardPayload[]> {
  const jobs: Array<Promise<TierShardPayload>> = []
  for (let i = 0; i < tierCount; i++) {
    jobs.push(loadTierShard(i))
  }
  return Promise.all(jobs)
}

export interface SearchCorpusEntry {
  id: string
  title: string
  desc: string
  category: string
  tags: string[]
}

export async function loadSearchCorpus(style: QuoteStyle = 'corner'): Promise<SearchCorpusEntry[]> {
  if (!searchCorpusPromise) {
    searchCorpusPromise = fetchJson<SearchCorpusPayload>('data/shards/search-corpus.json').catch((err) => {
      searchCorpusPromise = null
      throw err
    })
  }
  const payload = await searchCorpusPromise
  const curly = style === 'curly'
  return payload.items.map((row) => ({
    id: row.id,
    title: curly ? (row.titleCurly ?? row.title) : row.title,
    desc: curly ? (row.descCurly ?? row.desc) : row.desc,
    category: row.category,
    tags: row.tags,
  }))
}

export function loadStarsGraph(): Promise<StarsGraphBundle> {
  if (!starsGraphPromise) {
    starsGraphPromise = fetchJson<SerializedStarsGraph>('data/stars-graph.json')
      .then((raw) => ({
        graph: {
          nodes: raw.graph.nodes,
          edges: raw.graph.edges,
          index: new Map(raw.graph.index),
        },
        adj: new Map(raw.adj),
        ranked: raw.ranked,
        categories: raw.categories,
        sky: raw.sky,
      }))
      .catch((err) => {
        starsGraphPromise = null
        throw err
      })
  }
  return starsGraphPromise
}

export function buildIcebergDataFromV3(ds: V3Dataset): IcebergData {
  return {
    generatedAt: ds.generatedAt,
    tierOrder: ds.tierOrder,
    tiers: ds.tiers,
    categoryColors: ds.categoryColors,
    tagMap: ds.tagMap,
    introText: ds.introText,
    defaultColor: ds.defaultColor,
    idAliases: ds.idAliases,
  }
}

export function resetDataLoaderCacheForTests(): void {
  wallIndexPromise = null
  wallIndexCache = null
  tierShardPromises.clear()
  tierShardCache.clear()
  searchCorpusPromise = null
  starsGraphPromise = null
  bumpShardTick()
}

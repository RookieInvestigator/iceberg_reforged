import type { InjectionKey, Ref, ShallowRef } from 'vue'
import type { IcebergItem } from '../data'
import type { EntryView } from '../iceberg/entryView'
import type { CategoryRecord, ContributorRecord, ExtraRecord, ReadingRecord } from '../iceberg/appendix'
import type { ReferenceLink } from '../injectionKeys'
import type { TrailNode } from '../iceberg/useTrail'

export interface V4Item extends IcebergItem {
  tier: string
  tierIndex: number
}

export interface V4Dataset {
  tierOrder: string[]
  tiers: Record<string, V4Item[]>
  items: V4Item[]
  byId: Map<string, V4Item>
  categoryColors: Record<string, string>
  tagMap: Record<string, string>
  defaultColor: string
  introText: string
  generatedAt: number
  idAliases: Record<string, string>
  facetCats: Record<string, number>
  facetTags: Record<string, number>
  related: Map<string, string[]>
  references: Map<string, ReferenceLink[]>
  reading: Map<string, ReadingRecord[]>
  contributors: Map<string, ContributorRecord[]>
  extra: Map<string, ExtraRecord[]>
  categoryRecords: Map<string, CategoryRecord[]>
}

export interface V4SearchState {
  hits: Readonly<Ref<string[] | null>>
  hitMask: Readonly<Ref<Uint32Array | null>>
  resultSet: Readonly<Ref<Set<string> | null>>
  fuzzy: Readonly<Ref<boolean>>
  exactCount: Readonly<Ref<number>>
  hitsQuery: Readonly<Ref<string>>
  draftQuery: Ref<string>
  draftHits: Readonly<Ref<string[] | null>>
  draftFuzzy: Readonly<Ref<boolean>>
  draftExactCount: Readonly<Ref<number>>
  draftHitsQuery: Readonly<Ref<string>>
  commitDraft: () => void
  clearSearch: () => void
  prewarm?: () => void
  snippetFor?: (id: string, rawQuery: string) => string
}

export interface V4FilterResult {
  visible: Set<string> | null
  matched: Set<string> | null
  /** 仅匹配项为 1 的 Uint32Array 位图；null 表示无筛选（全匹配） */
  matchedMask: Uint32Array | null
  /** 各层级在当前筛选下的匹配数量（隐藏模式用于层级布局裁剪） */
  tierCounts: Map<string, number> | null
  /** 各层级实时命中数量（含高亮/暗化模式，供直方图展示） */
  tierMatchCounts: Map<string, number>
  /** 按分类顺序存储的实时命中计数（供筛选面板零开销展示） */
  catCounts: Record<string, number>
  /** 按标签 emoji 存储的实时命中计数（供筛选面板零开销展示） */
  tagCounts: Record<string, number>
  total: number
  visibleOrder: string[]
  visibleIndices: Int32Array | null
}

export interface V4SuggestRow {
  id: string
  title: string
  category: string
  snippet: string
}

export interface V4TierBand {
  name: string
  tierIndex: number
  top: number
  bottom: number
  count: number
}

export interface V4VirtualRect {
  left: number
  top: number
  right: number
  bottom: number
  width: number
  height: number
}

export interface V4AnchorTarget {
  getBoundingClientRect: () => DOMRect | V4VirtualRect
}

export interface V4PerfStats {
  backend: 'webgl2' | 'canvas2d'
  fps: number
  renderScale: number
  visibleGlyphs: number
  totalGlyphs: number
  atlasStage: 'loading' | 'partial' | 'ready' | 'fallback'
  atlasProgress: number
  filterMs: number
  frameMs?: number
  drawCalls?: number
  onDemand?: boolean
}

export interface V4Context {
  dataset: ShallowRef<V4Dataset>
  loading: Readonly<Ref<boolean>>
  loadError: Readonly<Ref<boolean>>
  retryLoad: () => Promise<boolean>
  buildDate: Readonly<Ref<string>>
  filter: Readonly<Ref<V4FilterResult>>
  isFiltered: Readonly<Ref<boolean>>
  search: V4SearchState
  trail: ShallowRef<TrailNode[]>
  activeView: Ref<EntryView | null>
  tierBands: ShallowRef<V4TierBand[]>
  perfStats: ShallowRef<V4PerfStats>
  catShapes: Readonly<Ref<Map<string, number>>>
  bitsetIndex: Readonly<Ref<import('./bitsetFilter').BitsetIndex>>
  detailVersion: Readonly<Ref<number>>
  openEntry: (id: string, opts?: { fromId?: string | null; preferHover?: boolean }) => void
  openEntryDialog: (id: string, fromId?: string | null) => void
  closeEntry: () => void
  pickAndShowRandom: (mode?: 'quick' | 'show') => void
  jumpTier: (name: string) => void
  scrollToBottom: () => Promise<void>
  toggleFilterPanel: (source?: 'fab' | 'bar') => void
  openSettings: () => void
  openShortcuts: () => void
  openOnThisDay: () => void
  prefetchTier: (tierIndex: number) => void
  ensureItemHydrated: (rawId: string) => Promise<void>
  isItemHydrating: (rawId: string) => boolean
  captureSnapshot: () => Promise<void>
  pingItem: (id: string) => void
  locateEntry: (id: string) => void
  stepMatch: (dir: 1 | -1) => void
  activeMatchIdx: Readonly<Ref<number>>
  toast: (msg: string) => void
  switchToV3: () => void
}

export const V4_CTX_KEY: InjectionKey<V4Context> = Symbol('v4Context')

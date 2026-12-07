/**
 * bergSearch —— 3D 页的搜索（复用全站搜索逻辑，不另起一套）。
 *
 * 检索实现完全走 `lib/iceberg/searchIndex.ts`（Fuse 精确层 + 拼音/覆盖模糊层，多关键词 AND），
 * 只是在 3D 页里**同步**跑在主线程：1488 条标题建索引约几十毫秒，
 * 换来「输入即高亮」的零延迟体验；全文检索仍走 Worker（loadSearchCorpus）。
 *
 * 搜索只作用于标题 / 标签 / 分类（3D 页没有正文墙），命中后由引擎把非命中节点压暗。
 */
import { createSearchIndex, type SearchIndex, type SearchableItem } from '../iceberg/searchIndex'

export interface BergSearchItem extends SearchableItem {
  color: string
}

export interface BergSuggestRow {
  id: string
  title: string
  category: string
  color: string
}

/** 搜索状态（与全站三态语义一致：null = 没有搜索 / [] = 搜了但零命中 / 非空 = 命中） */
export interface BergSearchState {
  index: SearchIndex
  byId: Map<string, BergSearchItem>
  /** 命中 id；null = 没有搜索 */
  hits: string[] | null
  /** 模糊层是否有贡献 */
  fuzzy: boolean
  /** 命中 id → Set（引擎按 id 查表） */
  hitSet: Set<string> | null
}

export function createBergSearch(items: readonly BergSearchItem[]): BergSearchState {
  return {
    index: createSearchIndex([...items]),
    byId: new Map(items.map((it) => [it.id, it])),
    hits: null,
    fuzzy: false,
    hitSet: null,
  }
}

/** 执行一次搜索并就地更新状态；查询为空时回到「没有搜索」 */
export function runBergSearch(state: BergSearchState, query: string, allowFuzzy = true): void {
  // 'full' 模式 = 标题(×3) + 标签 + 分类；3D 页的条目没有 desc，所以它就等于「不搜正文」
  const outcome = state.index.search(query, 'full', { allowFuzzy })
  if (outcome.ids === null) {
    state.hits = null
    state.fuzzy = false
    state.hitSet = null
    return
  }
  state.hits = outcome.ids
  state.fuzzy = outcome.fuzzy
  state.hitSet = new Set(outcome.ids)
}

/** 建议下拉：最多 8 条，按相关度序（命中序） */
export function suggestRows(state: BergSearchState, limit = 8): BergSuggestRow[] {
  if (!state.hits) return []
  const out: BergSuggestRow[] = []
  for (const id of state.hits) {
    const it = state.byId.get(id)
    if (!it) continue
    out.push({ id, title: it.title, category: it.category || '', color: it.color })
    if (out.length >= limit) break
  }
  return out
}

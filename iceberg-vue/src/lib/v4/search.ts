import { computed, onScopeDispose, ref, watch } from 'vue'
import { loadSearchCorpus } from '../dataLoader'
import type { QuoteStyle } from '../data'
import { normalizeSearchText, searchTerms } from '../iceberg/searchIndex'
import { toPlainText } from '../richText'
import { reportError } from '../report'
import { quoteStyle, searchFuzzyMode, searchMode, searchQuery } from './store'
import type { V4Item, V4SearchState } from './keys'

const SNIPPET_BEFORE = 10
const SNIPPET_AFTER = 16

let lastQuery = ''
let lastTerms: string[] = []

function cachedTerms(rawQuery: string): string[] {
  if (rawQuery === lastQuery) return lastTerms
  lastQuery = rawQuery
  lastTerms = searchTerms(rawQuery)
  return lastTerms
}

export function bodySnippet(item: Pick<V4Item, 'title' | 'desc'>, rawQuery: string): string {
  const terms = cachedTerms(rawQuery)
  if (!terms.length) return ''
  const normTitle = normalizeSearchText(item.title)
  if (terms.every((t) => normTitle.includes(t))) return ''
  const plain = toPlainText(item.desc || '')
  if (!plain) return ''
  const lower = plain.toLowerCase()
  const norm = normalizeSearchText(plain)
  for (const term of terms) {
    let at = lower.indexOf(term)
    if (at < 0) at = norm.indexOf(term)
    if (at < 0) continue
    const start = Math.max(0, at - SNIPPET_BEFORE)
    const end = Math.min(plain.length, at + term.length + SNIPPET_AFTER)
    const head = start > 0 ? '…' : ''
    const tail = end < plain.length ? '…' : ''
    return `${head}${plain.slice(start, end).replace(/\s+/g, ' ').trim()}${tail}`
  }
  return ''
}

type SearchPayloadItem = { id: string; title: string; desc: string; category: string; tags: string[] }

/**
 * V4 异步 Worker 检索引擎：懒加载语料库并在后台线程执行模糊/精确/拼音检索；
 * 结果同时提供有序 id 列表（联想弹窗）与位图接口（零分配交集筛选）。
 */
export function useV4Search(items: () => readonly V4Item[]): V4SearchState {
  const query = searchQuery
  const scope = searchMode
  const fuzzyMode = searchFuzzyMode

  // 已提交到词条墙的筛选结果（仅在确认筛选 / URL 恢复 / 清除时改变）
  const hits = ref<string[] | null>(null)
  const hitMask = ref<Uint32Array | null>(null)
  const fuzzy = ref(false)
  const exactCount = ref(0)
  const hitsQuery = ref('')

  // 输入框实时草稿结果（仅驱动顶部联想下拉快速跳转，绝不触碰词条墙重排）
  const draftQuery = ref(query.value)
  const draftHits = ref<string[] | null>(null)
  const draftFuzzy = ref(false)
  const draftExactCount = ref(0)
  const draftHitsQuery = ref('')

  let worker: Worker | null = null
  let corpusList: SearchPayloadItem[] | null = null
  let corpusById = new Map<string, SearchPayloadItem>()
  let corpusStyle: QuoteStyle | null = null
  let corpusLoading: Promise<void> | null = null
  let disposed = false
  let seq = 0
  let draftDebounce = 0
  const pendingMeta = new Map<number, { channel: 'draft' | 'commit'; q: string }>()

  function settleCommit(ids: string[] | null, isFuzzy: boolean, exact: number, qSnapshot: string) {
    hits.value = ids
    fuzzy.value = isFuzzy && !!ids && ids.length > 0
    exactCount.value = exact
    hitsQuery.value = qSnapshot
  }

  function settleDraft(ids: string[] | null, isFuzzy: boolean, exact: number, qSnapshot: string) {
    draftHits.value = ids
    draftFuzzy.value = isFuzzy && !!ids && ids.length > 0
    draftExactCount.value = exact
    draftHitsQuery.value = qSnapshot
  }

  function ensureWorker(): Worker {
    if (worker) return worker
    const w = new Worker(new URL('../search.worker.ts', import.meta.url), { type: 'module' })
    w.onmessage = (e) => {
      if (e.data?.type === 'results') {
        const reqSeq = e.data.seq as number | undefined
        const meta = reqSeq !== undefined ? pendingMeta.get(reqSeq) : undefined
        if (reqSeq !== undefined) pendingMeta.delete(reqSeq)
        if (!meta) return
        const ids = (e.data.ids ?? null) as string[] | null
        const isFuzzy = e.data.fuzzy === true
        const exact = (e.data.exactCount ?? 0) as number
        if (meta.channel === 'draft') {
          if (draftQuery.value === meta.q) {
            settleDraft(ids, isFuzzy, exact, meta.q)
          }
        } else if (query.value === meta.q) {
          settleCommit(ids, isFuzzy, exact, meta.q)
        }
      } else if (e.data?.type === 'error') {
        reportError('worker', new Error(e.data.message), { op: 'v4-search' })
        const reqSeq = e.data.seq as number | undefined
        if (reqSeq !== undefined) pendingMeta.delete(reqSeq)
      }
    }
    w.onerror = (e) => {
      reportError('worker', new Error(e.message || 'unknown'), { op: 'v4-worker' })
      pendingMeta.clear()
      settleDraft(null, false, 0, draftQuery.value)
      settleCommit(null, false, 0, query.value)
    }
    worker = w
    if (corpusList) w.postMessage({ type: 'init', items: corpusList })
    return w
  }

  function applyPayload(list: SearchPayloadItem[], style: QuoteStyle) {
    corpusList = list
    corpusStyle = style
    corpusById = new Map(list.map((it) => [it.id, it]))
    if (worker) worker.postMessage({ type: 'init', items: list })
  }

  async function ensureCorpus(): Promise<void> {
    const style = (quoteStyle.value as QuoteStyle) || 'corner'
    if (corpusList && corpusStyle === style) return
    if (corpusLoading && corpusStyle === style) {
      await corpusLoading
      return
    }
    corpusStyle = style
    const p = loadSearchCorpus(style)
      .then((rows) => {
        if (disposed || (quoteStyle.value as QuoteStyle) !== style) return
        applyPayload(rows, style)
      })
      .catch(() => {
        if (disposed || corpusList) return
        const fallback = items().map((it) => ({
          id: it.id,
          title: it.title,
          desc: it.desc || '',
          category: it.category,
          tags: it.tags || [],
        }))
        applyPayload(fallback, style)
      })
      .finally(() => {
        if (corpusLoading === p) corpusLoading = null
      })
    corpusLoading = p
    await p
  }

  async function dispatch(channel: 'draft' | 'commit', q: string) {
    if (!q.trim()) {
      if (channel === 'draft') settleDraft(null, false, 0, '')
      else settleCommit(null, false, 0, '')
      return
    }
    await ensureCorpus()
    if (disposed) return
    if (channel === 'draft' && draftQuery.value !== q) return
    if (channel === 'commit' && query.value !== q) return
    const mySeq = ++seq
    pendingMeta.set(mySeq, { channel, q })
    ensureWorker().postMessage({
      type: 'search',
      query: q,
      mode: scope.value === 'title' ? 'title' : 'full',
      allowFuzzy: fuzzyMode.value !== 'exact',
      seq: mySeq,
    })
  }

  function commitDraft() {
    const q = draftQuery.value
    if (!q.trim()) {
      clearSearch()
      return
    }
    searchQuery.set(q)
    // 若草稿结果已经就绪，零延迟直接同步至墙面筛选，不再等待第二次 Worker 往返
    if (draftHitsQuery.value === q && draftHits.value !== null) {
      settleCommit(draftHits.value, draftFuzzy.value, draftExactCount.value, q)
    } else {
      void dispatch('commit', q)
    }
  }

  function clearSearch() {
    window.clearTimeout(draftDebounce)
    draftQuery.value = ''
    settleDraft(null, false, 0, '')
    searchQuery.set('')
    settleCommit(null, false, 0, '')
  }

  function prewarm() {
    if (disposed) return
    void ensureCorpus().then(() => {
      if (!disposed) ensureWorker()
    })
  }

  watch([draftQuery, scope, fuzzyMode], ([q, nextScope, nextFuzzy], [prevQ, prevScope, prevFuzzy]) => {
    window.clearTimeout(draftDebounce)
    if (!q.trim()) {
      settleDraft(null, false, 0, '')
      return
    }
    const modeChanged = nextScope !== prevScope || nextFuzzy !== prevFuzzy
    if (modeChanged || q !== prevQ) {
      if (modeChanged) {
        void dispatch('draft', q)
        return
      }
    }
    draftDebounce = window.setTimeout(() => { void dispatch('draft', q) }, 55)
  })

  watch([query, scope, fuzzyMode], ([q], [prevQ]) => {
    if (!q.trim()) {
      settleCommit(null, false, 0, '')
      if (prevQ && draftQuery.value === prevQ) {
        draftQuery.value = ''
        settleDraft(null, false, 0, '')
      }
      return
    }
    // 外部更改（如 URL 恢复）同步到草稿输入框
    if (q !== prevQ && draftQuery.value !== q) {
      draftQuery.value = q
    }
    if (draftHitsQuery.value === q && draftHits.value !== null && q !== hitsQuery.value) {
      settleCommit(draftHits.value, draftFuzzy.value, draftExactCount.value, q)
      return
    }
    void dispatch('commit', q)
  })

  watch(quoteStyle, () => {
    corpusList = null
    corpusById.clear()
    if (worker || draftQuery.value.trim() || query.value.trim()) {
      void ensureCorpus().then(() => {
        if (disposed) return
        if (draftQuery.value.trim()) void dispatch('draft', draftQuery.value)
        if (query.value.trim()) void dispatch('commit', query.value)
      })
    }
  })

  onScopeDispose(() => {
    disposed = true
    window.clearTimeout(draftDebounce)
    pendingMeta.clear()
    worker?.terminate()
    worker = null
    corpusList = null
    corpusById.clear()
    corpusLoading = null
  })

  const resultSet = computed<Set<string> | null>(() => {
    const h = hits.value
    return h ? new Set(h) : null
  })

  function snippetFor(id: string, rawQuery: string): string {
    const it = corpusById.get(id)
    if (it) return bodySnippet(it, rawQuery)
    return ''
  }

  return {
    hits,
    hitMask,
    resultSet,
    fuzzy,
    exactCount,
    hitsQuery,
    draftQuery,
    draftHits,
    draftFuzzy,
    draftExactCount,
    draftHitsQuery,
    commitDraft,
    clearSearch,
    prewarm,
    snippetFor,
  }
}

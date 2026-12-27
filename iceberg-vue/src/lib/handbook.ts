import handbookRaw from '../data/handbook.md?raw'
import {
  hrefKind,
  normalizeDesc,
  safeHref,
  segmentDesc,
  splitParagraphs,
  stripMdEm,
  toPlainText,
} from './richText'

// 术语表单一事实源（HandbookView 与词条徽章共用）：tab 定义、深链构造、md 解析。
// 富文本原语（行内标记 / 引用块 / 换行规整）统一在 lib/richText.ts，这里只做手册专属的
// 文件结构解析（## 节 → ### 条目）并向后兼容地转出共用原语。
export const HANDBOOK_TABS = [
  { key: 'criteria', heading: '划定标准', labelKey: 'handbookTabCriteria' },
  { key: 'concepts', heading: '各类概念', labelKey: 'handbookTabConcepts' },
  { key: 'people', heading: '人物作品', labelKey: 'handbookTabPeople' },
] as const

export type HandbookTab = (typeof HANDBOOK_TABS)[number]['key']

/** 深链唯一构造处：徽章 → 术语表。from 供反向回跳（术语表设筛选后回原路）。 */
export const handbookLink = (tab: HandbookTab, term: string, from?: string) => ({
  path: '/handbook',
  query: { tab, term, ...(from ? { from } : {}) },
})

export { hrefKind, normalizeDesc, segmentDesc, splitParagraphs, stripMdEm, toPlainText }
export type { DescSeg, HrefKind, RichBlock } from './richText'
/** 旧名保留：手册侧曾把链接白名单叫 safeHandbookHref（词条正文也走同一套）。 */
export const safeHandbookHref = safeHref

/** 解析 handbook.md：二级标题 →（三级标题 → 描述）。释义首行若为 `> ` 开头，视为短版摘要行：
 * 从 desc 剥离（术语表不显示），由 getShortMap 另行提取（徽章 hover 优先显示短版）。 */
export function parseSections(md: string): Map<string, Record<string, string>> {
  const sections = new Map<string, Record<string, string>>()
  const parts = md.split(/\r?\n## /)
  for (const part of parts.slice(1)) {
    const nl = part.indexOf('\n')
    const title = (nl === -1 ? part : part.slice(0, nl)).trim()
    const body = nl === -1 ? '' : part.slice(nl + 1)
    const entries: Record<string, string> = {}
    // body 首行紧贴 ###（无空行）时首块会粘住标题，先剥掉
    const blocks = body.replace(/^### /, '').split(/\r?\n### /)
    for (const block of blocks) {
      const sn = block.indexOf('\n')
      if (sn === -1) continue
      const name = block.slice(0, sn).trim()
      let rest = block.slice(sn + 1)
      // 短版行剥离（只认紧随标题后的第一行）
      const firstNl = rest.indexOf('\n')
      const firstLine = (firstNl === -1 ? rest : rest.slice(0, firstNl)).trim()
      if (firstLine.startsWith('> ')) {
        rest = firstNl === -1 ? '' : rest.slice(firstNl + 1)
      }
      const end = rest.search(/\n(?:### |## )/)
      const desc = normalizeDesc(end === -1 ? rest : rest.slice(0, end))
      if (name && desc) entries[name] = desc
    }
    sections.set(title, entries)
  }
  return sections
}

let criteriaDescCache: Record<string, string> | null = null
let criteriaDescCacheMd = ''

/** 「划定标准」节的名 → 释义表（分类 + 标签；徽章 hover 预览用，惰性单例）。 */
export function getCriteriaDescMap(rawMd: string): Record<string, string> {
  if (!criteriaDescCache || criteriaDescCacheMd !== rawMd) {
    const sections = parseSections(rawMd)
    criteriaDescCache = sections.get('划定标准') || {}
    criteriaDescCacheMd = rawMd
  }
  return criteriaDescCache
}

let shortCache: Record<string, string> | null = null
let shortCacheMd = ''

/**
 * 全节的名 → 短版表（释义首行 `> ` 开头即短版；徽章 hover 优先显示，无则回退全文）。
 * 与 parseSections 同源解析，两表互补（短版行已从 desc 剥离，不会重复出现）。
 */
export function getShortMap(rawMd: string): Record<string, string> {
  if (!shortCache || shortCacheMd !== rawMd) {
    const out: Record<string, string> = {}
    const parts = rawMd.split(/\r?\n## /)
    for (const part of parts.slice(1)) {
      const blocks = part.slice(part.indexOf('\n') + 1).replace(/^### /, '').split(/\r?\n### /)
      for (const block of blocks) {
        const sn = block.indexOf('\n')
        if (sn === -1) continue
        const name = block.slice(0, sn).trim()
        const rest = block.slice(sn + 1)
        const firstNl = rest.indexOf('\n')
        const firstLine = (firstNl === -1 ? rest : rest.slice(0, firstNl)).trim()
        if (name && firstLine.startsWith('> ')) {
          out[name] = firstLine.slice(2).trim()
        }
      }
    }
    shortCache = out
    shortCacheMd = rawMd
  }
  return shortCache
}

/**
 * 术语气泡文案：优先取手册「划定标准」短版，无短版则取完整介绍，统一截断到指定长度；
 * 都没有时回退名称本身。分类与 tag 胶囊共用（TipBubble 唯一实现）。
 */
export function termTip(term: string, maxLen = 46): string {
  if (!term) return ''
  const sections = parseSections(handbookRaw)
  const criteria = sections.get('划定标准') || {}
  const short = getShortMap(handbookRaw)[term]
  const full = criteria[term]
  const raw = short || full || term
  const clean = stripMdEm(raw).replace(/\s+/g, ' ').replace(/\s*\\\s*/g, ' ').trim()
  if (!clean) return term
  return clean.length > maxLen ? clean.slice(0, maxLen - 1).trimEnd() + '…' : clean
}

export interface HandbookTermTarget {
  name: string
  tab: HandbookTab
}

const TERM_ALIASES: Readonly<Record<string, string>> = {
  邪教组织: '会道门・秘密结社・新宗教运动・邪教',
  邪教: '会道门・秘密结社・新宗教运动・邪教',
  伪科学: '边缘科学・伪科学',
  都市传说: '都市传说・超自然事件・超常经历',
  边缘理论: '阴谋论・边缘理论',
  鬼宅: '鬼宅・异常地点',
  隐匿生物学: '神秘动物学',
}

const NO_PLAIN_AUTOLINK_TERMS: ReadonlySet<string> = new Set([
  '冰山图',
  '日本',
  '游戏',
  '佛教',
])

const PROTECTED_PLAIN_PHRASES = ['中文兔子洞冰山图', '历史学家'] as const

function handbookHref(tab: HandbookTab, term: string): string {
  return `/handbook?tab=${encodeURIComponent(tab)}&term=${encodeURIComponent(term)}`
}

/**
 * 手册内术语互链预处理：
 * 1) 把 `==词条名==`（或常见别名，如 `==邪教组织==`）且指向有效非自身词条的强调，转为 `==[词条名](深链)==`；
 * 2) 对正文中尚未包裹链接或强调的其他有效术语，将首次出现的术语转为 `[术语](深链)`（按最长优先、跳过已有 `[...](...)`、`中文兔子洞冰山图`、通用高频词如 `冰山图` 与自身标题）。
 */
export function linkifyHandbookTerms(
  desc: string,
  currentName: string,
  terms: readonly HandbookTermTarget[],
): string {
  if (!desc || terms.length === 0) return desc
  const byName = new Map<string, HandbookTermTarget>()
  for (const t of terms) {
    if (t.name && !byName.has(t.name)) byName.set(t.name, t)
  }

  const resolveTarget = (raw: string): HandbookTermTarget | null => {
    const clean = raw.trim()
    const direct = byName.get(clean)
    if (direct && direct.name !== currentName) return direct
    const aliasName = TERM_ALIASES[clean]
    if (aliasName) {
      const aliased = byName.get(aliasName)
      if (aliased && aliased.name !== currentName) return aliased
    }
    return null
  }

  const linkedTerms = new Set<string>()

  // 1) 先处理显式 ==...== 强调块（跳过内部已含链接的片段）
  let out = desc.replace(/==([^=\n]+)==/g, (full, inner: string) => {
    if (/\[[^\]]+\]\([^)]+\)/.test(inner)) return full
    const target = resolveTarget(inner)
    if (!target) return full
    linkedTerms.add(target.name)
    return `==[${inner}](${handbookHref(target.tab, target.name)})==`
  })

  // 2) 对正文中纯文本的其它术语按「最长优先」做首次互链（保护已有 [...] (...)、==...== 与站点全称等复合词）
  const matchable = terms
    .filter((t) =>
      t.name !== currentName
      && !linkedTerms.has(t.name)
      && !NO_PLAIN_AUTOLINK_TERMS.has(t.name)
      && t.name.length >= 2,
    )
    .sort((a, b) => b.name.length - a.name.length)

  if (matchable.length === 0) return out

  const targetByName = new Map(matchable.map((t) => [t.name, t]))
  const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const TERM_RE = new RegExp(matchable.map((t) => escapeRe(t.name)).join('|'), 'g')
  const TOKEN_RE = new RegExp(
    `(\\[[^\\]]+\\]\\([^)\\s]+\\)|==[^=\\n]+==|《[^》\\n]+》|${PROTECTED_PLAIN_PHRASES.map(escapeRe).join('|')})`,
    'g',
  )

  return out
    .split(TOKEN_RE)
    .map((part, idx) => {
      // 奇数位是保护块（已有链接或高亮块）
      if (idx % 2 === 1) return part
      return part.replace(TERM_RE, (matched, offset: number, whole: string) => {
        const target = targetByName.get(matched)
        if (!target || linkedTerms.has(target.name)) return matched
        // 避免英文词（如 ARG）命中单词内部子串
        if (/^[A-Za-z0-9]+$/.test(matched)) {
          const before = offset > 0 ? whole[offset - 1] : ''
          const after = offset + matched.length < whole.length ? whole[offset + matched.length] : ''
          if (/[A-Za-z0-9]/.test(before) || /[A-Za-z0-9]/.test(after)) return matched
        }
        linkedTerms.add(target.name)
        return `[${matched}](${handbookHref(target.tab, target.name)})`
      })
    })
    .join('')
}

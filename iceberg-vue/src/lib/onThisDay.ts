export interface OnThisDayEvent {
  date: string
  year: string
  title: string
  desc: string
  link: string
  item: string
}

export type OnThisDayLang = 'zh' | 'en' | 'ja' | string

export function normalizeOnThisDayEvents(rows: Record<string, string>[]): OnThisDayEvent[] {
  return rows.map((r) => ({
    date: (r.date ?? '').trim(),
    year: (r.year ?? '').trim(),
    title: r.title ?? '',
    desc: r.desc ?? '',
    link: (r.link ?? '').trim(),
    item: (r.item ?? '').trim(),
  }))
}

export function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

export function toMMDD(d: Date): string {
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

/**
 * 解析 URL 查询参数里的 `MM-DD` 日期（非法日期或越界如 02-30 返回 null）。
 * 02-29 自动借用闰年（2024）以免在平年溢出到 03-01。
 */
export function parseDateParam(param: unknown, referenceYear = new Date().getFullYear()): Date | null {
  if (typeof param !== 'string') return null
  const trimmed = param.trim()
  const match = /^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.exec(trimmed)
  if (!match) return null
  const month = Number(match[1])
  const day = Number(match[2])
  const year = month === 2 && day === 29 ? 2024 : referenceYear
  const candidate = new Date(year, month - 1, day)
  if (candidate.getMonth() !== month - 1 || candidate.getDate() !== day) return null
  return candidate
}

/**
 * 返回公历某月的最大天数（2 月返回 29，便于随时定位闰日 02-29）。
 */
export function getDaysInCalendarMonth(monthOneBased: number): number {
  if (monthOneBased === 2) return 29
  if ([4, 6, 9, 11].includes(monthOneBased)) return 30
  return 31
}

/**
 * 解析用户输入的任意具体日期格式并归一化为 `MM-DD`：
 * 支持 `07-27` / `7-27` / `7/27` / `7.27` / `7月27日` / `7月27号` / `7月27` / `0727` / `2024-07-27` / `2024年7月27日`。
 * 非法日期（如 `02-30`、`13-01`）返回 null。
 */
export function parseDateJumpInput(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const s = raw.trim()
  if (!s) return null

  let month: number | null = null
  let day: number | null = null

  const ymd = /^(?:\d{3,4}[-/.年]\s*)(\d{1,2})[-/.月]\s*(\d{1,2})[日号]?$/.exec(s)
  const md = /^(\d{1,2})(?:[-/.]|月)\s*(\d{1,2})[日号]?$/.exec(s)
  const compact = /^(\d{2})(\d{2})$/.exec(s)

  if (ymd) {
    month = Number(ymd[1])
    day = Number(ymd[2])
  } else if (md) {
    month = Number(md[1])
    day = Number(md[2])
  } else if (compact) {
    month = Number(compact[1])
    day = Number(compact[2])
  }

  if (month === null || day === null) return null
  const mmdd = `${pad2(month)}-${pad2(day)}`
  return parseDateParam(mmdd, 2024) ? mmdd : null
}

function parseYearNumber(year: string): number | null {
  const s = (year || '').trim()
  if (!s || s === 'Unknown') return null
  const n = Number.parseInt(s, 10)
  return Number.isFinite(n) ? n : null
}

/**
 * 按年份倒序排列（同年保持稳定相对顺序，未知年份排在最后）。
 */
export function sortEventsByYearDesc(events: OnThisDayEvent[]): OnThisDayEvent[] {
  return [...events].sort((a, b) => {
    const ya = parseYearNumber(a.year)
    const yb = parseYearNumber(b.year)
    if (ya === null && yb === null) return 0
    if (ya === null) return 1
    if (yb === null) return -1
    return yb - ya
  })
}

export interface YearEventGroup {
  year: string
  events: OnThisDayEvent[]
}

export function groupEventsByYear(events: OnThisDayEvent[]): YearEventGroup[] {
  const groups = new Map<string, OnThisDayEvent[]>()
  for (const event of events) {
    const key = (event.year || '').trim() || 'Unknown'
    const bucket = groups.get(key)
    if (bucket) bucket.push(event)
    else groups.set(key, [event])
  }
  return [...groups.entries()]
    .sort(([a], [b]) => {
      const ya = parseYearNumber(a)
      const yb = parseYearNumber(b)
      if (ya === null && yb === null) return 0
      if (ya === null) return 1
      if (yb === null) return -1
      return yb - ya
    })
    .map(([year, list]) => ({ year, events: list }))
}

/**
 * 紧凑年标（弹窗左列 / 列表行内使用）：-44 -> 前44 / 44 BCE
 */
export function formatYearShort(year: string, lang: OnThisDayLang, unknownLabel: string): string {
  const n = parseYearNumber(year)
  if (n === null) return unknownLabel
  if (n < 0) {
    const abs = Math.abs(n)
    return lang === 'en' ? `${abs} BCE` : `前${abs}`
  }
  return String(n)
}

/**
 * 分组标题年标（档案页分组大标题使用）：-44 -> 公元前 44 年 / 44 BCE / 紀元前 44 年
 */
export function formatYearHeading(year: string, lang: OnThisDayLang, unknownLabel: string): string {
  const n = parseYearNumber(year)
  if (n === null) return unknownLabel
  if (n < 0) {
    const abs = Math.abs(n)
    if (lang === 'en') return `${abs} BCE`
    if (lang === 'ja') return `紀元前 ${abs} 年`
    return `公元前 ${abs} 年`
  }
  if (lang === 'en') return String(n)
  return `${n} 年`
}

export function getSortedRecordedDates(events: OnThisDayEvent[]): string[] {
  const set = new Set<string>()
  for (const ev of events) {
    if (/^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(ev.date)) {
      set.add(ev.date)
    }
  }
  return [...set].sort((a, b) => a.localeCompare(b))
}

/**
 * 查找紧邻当前 MM-DD 的上一个 (-1) 或下一个 (+1) 有档案记录的日期（跨年循环）。
 */
export function getAdjacentRecordedDate(
  recordedDates: string[],
  currentMMDD: string,
  dir: -1 | 1,
): string | null {
  if (recordedDates.length === 0) return null
  if (recordedDates.length === 1 && recordedDates[0] === currentMMDD) return null

  if (dir === 1) {
    for (const d of recordedDates) {
      if (d > currentMMDD) return d
    }
    return recordedDates[0]
  }

  for (let i = recordedDates.length - 1; i >= 0; i--) {
    if (recordedDates[i] < currentMMDD) return recordedDates[i]
  }
  return recordedDates[recordedDates.length - 1]
}

export interface MonthDayGroup {
  date: string
  day: number
  events: OnThisDayEvent[]
}

export function getMonthChronicleGroups(events: OnThisDayEvent[], monthOneBased: number): MonthDayGroup[] {
  const prefix = `${pad2(monthOneBased)}-`
  const byDate = new Map<string, OnThisDayEvent[]>()
  for (const ev of events) {
    if (!ev.date?.startsWith(prefix)) continue
    const list = byDate.get(ev.date)
    if (list) list.push(ev)
    else byDate.set(ev.date, [ev])
  }
  return [...byDate.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, list]) => ({
      date,
      day: Number.parseInt(date.slice(3, 5), 10),
      events: sortEventsByYearDesc(list),
    }))
}

export function searchOnThisDayEvents(events: OnThisDayEvent[], rawQuery: string): OnThisDayEvent[] {
  const q = rawQuery.trim().toLowerCase()
  if (!q) return []
  const matched = events.filter((ev) => {
    const mm = Number.parseInt(ev.date.slice(0, 2), 10)
    const dd = Number.parseInt(ev.date.slice(3, 5), 10)
    const altDate = Number.isFinite(mm) && Number.isFinite(dd) ? `${mm}月${dd}日 ${mm}/${dd}` : ''
    const haystack = `${ev.date} ${altDate} ${ev.year} ${ev.title} ${ev.desc}`.toLowerCase()
    return haystack.includes(q)
  })
  return matched.sort((a, b) => {
    const cmp = a.date.localeCompare(b.date)
    if (cmp !== 0) return cmp
    const ya = parseYearNumber(a.year)
    const yb = parseYearNumber(b.year)
    if (ya === null && yb === null) return 0
    if (ya === null) return 1
    if (yb === null) return -1
    return yb - ya
  })
}

/**
 * 构建月历网格单元格：按当月实际所需周数返回 28 / 35 / 42 格（避免无谓空尾行）。
 */
export function buildCalendarCells(year: number, monthZeroBased: number): Array<number | null> {
  const daysInMonth = new Date(year, monthZeroBased + 1, 0).getDate()
  const firstDay = new Date(year, monthZeroBased, 1).getDay()
  const totalRows = Math.ceil((firstDay + daysInMonth) / 7)
  const totalCells = totalRows * 7
  const cells: Array<number | null> = []
  for (let i = 0; i < firstDay; i++) cells.push(null)
  for (let d = 1; d <= daysInMonth; d++) cells.push(d)
  while (cells.length < totalCells) cells.push(null)
  return cells
}

/**
 * 格式化月日短标签（用于空状态 / 月览 / 跳转提示）：
 * - zh/ja: `11月24日`
 * - en: `Nov 24`
 */
export function formatMMDDLabel(mmdd: string, lang: OnThisDayLang): string {
  const d = parseDateParam(mmdd, 2024)
  if (!d) return mmdd
  if (lang === 'en') {
    return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' }).format(d)
  }
  return `${d.getMonth() + 1}月${d.getDate()}日`
}

/**
 * 格式化完整年月日（供词条标记 tooltip 使用）：
 * - zh: `1994年12月1日` / `公元前44年3月15日`
 * - ja: `1994年12月1日` / `紀元前44年3月15日`
 * - en: `Dec 1, 1994` / `Mar 15, 44 BCE`
 * 无年份时回退为 `formatMMDDLabel`。
 */
export function formatEventFullDate(mmdd: string, year: string, lang: OnThisDayLang): string {
  const dateLabel = formatMMDDLabel(mmdd, lang)
  const yearNum = parseYearNumber(year)
  if (yearNum === null) return dateLabel
  if (yearNum < 0) {
    const abs = Math.abs(yearNum)
    if (lang === 'en') return `${dateLabel}, ${abs} BCE`
    if (lang === 'ja') return `紀元前${abs}年${dateLabel}`
    return `公元前${abs}年${dateLabel}`
  }
  if (lang === 'en') return `${dateLabel}, ${yearNum}`
  return `${yearNum}年${dateLabel}`
}

export interface EventAnniversary {
  years: number
  isExactToday: boolean
}

/**
 * 计算历史事件距参考年份的整十年纪念：
 * - 公元前年份（如 -44）无公元 0 年，故 span = refYear - year - 1；
 * - 仅在满整十年（years >= 10 && years % 10 === 0）时返回提示，其余年份返回 null。
 */
export function getEventAnniversary(
  eventDate: string,
  eventYear: string,
  referenceDate: Date = new Date(),
): EventAnniversary | null {
  const yearNum = parseYearNumber(eventYear)
  if (yearNum === null) return null
  const refYear = referenceDate.getFullYear()
  const years = yearNum < 0 ? refYear - yearNum - 1 : refYear - yearNum
  if (years < 10 || years % 10 !== 0) return null
  const isExactToday = eventDate === toMMDD(referenceDate)
  return { years, isExactToday }
}

function formatOrdinalEn(n: number): string {
  const mod100 = n % 100
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`
  switch (n % 10) {
    case 1: return `${n}st`
    case 2: return `${n}nd`
    case 3: return `${n}rd`
    default: return `${n}th`
  }
}

/**
 * 格式化整十年周年纪念提示文案：
 * - 当天吻合（MM-DD === 今日）：返回「今日 30 周年 / 30th anniv. today / 今日で30周年」
 * - 同年其他日期的整十年：返回「30 周年 / 30th anniv. / 30周年」
 */
export function formatAnniversaryLabel(
  anniv: EventAnniversary | null,
  lang: OnThisDayLang,
): string {
  if (!anniv) return ''
  const { years, isExactToday } = anniv
  if (isExactToday) {
    if (lang === 'en') return `${formatOrdinalEn(years)} anniv. today`
    if (lang === 'ja') return `今日で${years}周年`
    return `今日 ${years} 周年`
  }
  if (lang === 'en') return `${formatOrdinalEn(years)} anniv.`
  if (lang === 'ja') return `${years}周年`
  return `${years} 周年`
}

/**
 * 构建词条 ID → 历史上的今天事件列表索引（按年份倒序）。
 */
export function buildOnThisDayItemMap(events: OnThisDayEvent[]): Map<string, OnThisDayEvent[]> {
  const map = new Map<string, OnThisDayEvent[]>()
  for (const ev of events) {
    const id = (ev.item || '').trim()
    if (!id) continue
    const list = map.get(id)
    if (list) list.push(ev)
    else map.set(id, [ev])
  }
  for (const [id, list] of map.entries()) {
    map.set(id, sortEventsByYearDesc(list))
  }
  return map
}

let cachedCsvRaw = ''
let cachedItemMap: Map<string, OnThisDayEvent[]> | null = null

/**
 * 缓存式按 CSV 原始文本构造 item_id → 事件列表（与 EntryMarks 轻量共用）。
 */
export function getOnThisDayByItemMap(
  csvRaw: string,
  parseCsvFn: (raw: string) => Record<string, string>[],
): Map<string, OnThisDayEvent[]> {
  if (!cachedItemMap || cachedCsvRaw !== csvRaw) {
    cachedCsvRaw = csvRaw
    cachedItemMap = buildOnThisDayItemMap(normalizeOnThisDayEvents(parseCsvFn(csvRaw)))
  }
  return cachedItemMap
}

/**
 * 为某词条挑选主展示的历史上的今天事件：若当天恰好命中其中一条则优先返回当天那条。
 */
export function pickPrimaryItemEvent(
  events: OnThisDayEvent[] | undefined,
  todayMMDD: string,
): { event: OnThisDayEvent; isToday: boolean } | null {
  if (!events || events.length === 0) return null
  const todayHit = events.find((e) => e.date === todayMMDD)
  if (todayHit) return { event: todayHit, isToday: true }
  return { event: events[0], isToday: false }
}

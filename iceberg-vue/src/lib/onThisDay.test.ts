import { describe, expect, it } from 'vitest'
import csvRaw from '../data/on-this-day.csv?raw'
import idIndex from '../data/id-index.json'
import { parseCSV } from './csv'
import {
  buildCalendarCells,
  buildOnThisDayItemMap,
  formatAnniversaryLabel,
  formatEventFullDate,
  formatMMDDLabel,
  formatYearHeading,
  formatYearShort,
  getAdjacentRecordedDate,
  getDaysInCalendarMonth,
  getEventAnniversary,
  getMonthChronicleGroups,
  getSortedRecordedDates,
  groupEventsByYear,
  normalizeOnThisDayEvents,
  parseDateJumpInput,
  parseDateParam,
  pickPrimaryItemEvent,
  searchOnThisDayEvents,
  sortEventsByYearDesc,
  toMMDD,
  type OnThisDayEvent,
} from './onThisDay'

const SAMPLE: OnThisDayEvent[] = [
  { date: '03-15', year: '-44', title: '凯撒遇刺', desc: '元老院事件', link: '', item: '' },
  { date: '03-15', year: '1974', title: '另一件', desc: '', link: 'https://example.com', item: 'abc' },
  { date: '08-21', year: '', title: '古手梨花生日', desc: '寒蝉', link: '', item: '' },
  { date: '11-24', year: '1971', title: 'D.B. Cooper', desc: '跳伞', link: '', item: '' },
  { date: '12-01', year: '1994', title: '空中怪车', desc: '都溪林场', link: '', item: '' },
  { date: '12-01', year: '1947', title: '克劳利去世', desc: '', link: '', item: '' },
]

describe('onThisDay helpers', () => {
  it('parses valid MM-DD including leap day and rejects invalid dates', () => {
    const mar15 = parseDateParam('03-15', 2026)
    expect(mar15?.getMonth()).toBe(2)
    expect(mar15?.getDate()).toBe(15)

    const feb29 = parseDateParam('02-29', 2026)
    expect(feb29?.getMonth()).toBe(1)
    expect(feb29?.getDate()).toBe(29)

    expect(parseDateParam('02-30', 2026)).toBeNull()
    expect(parseDateParam('13-01', 2026)).toBeNull()
    expect(parseDateParam('bad', 2026)).toBeNull()
    expect(toMMDD(mar15!)).toBe('03-15')
  })

  it('parses flexible user date jump inputs and returns month day counts', () => {
    expect(parseDateJumpInput('7-4')).toBe('07-04')
    expect(parseDateJumpInput('07/27')).toBe('07-27')
    expect(parseDateJumpInput('12.3')).toBe('12-03')
    expect(parseDateJumpInput('7月4日')).toBe('07-04')
    expect(parseDateJumpInput('0229')).toBe('02-29')
    expect(parseDateJumpInput('2024-02-29')).toBe('02-29')
    expect(parseDateJumpInput('1994年9月18日')).toBe('09-18')
    expect(parseDateJumpInput('02-30')).toBeNull()
    expect(parseDateJumpInput('火星')).toBeNull()

    expect(getDaysInCalendarMonth(2)).toBe(29)
    expect(getDaysInCalendarMonth(4)).toBe(30)
    expect(getDaysInCalendarMonth(12)).toBe(31)
  })

  it('sorts and groups events by year descending with BCE and unknown handled', () => {
    const mar = SAMPLE.filter((e) => e.date === '03-15')
    const sorted = sortEventsByYearDesc(mar)
    expect(sorted.map((e) => e.year)).toEqual(['1974', '-44'])

    const groups = groupEventsByYear([...mar, SAMPLE[2]])
    expect(groups.map((g) => g.year)).toEqual(['1974', '-44', 'Unknown'])
  })

  it('formats positive, negative BCE, and unknown years per locale', () => {
    expect(formatYearShort('-44', 'zh', '不详')).toBe('前44')
    expect(formatYearShort('-44', 'en', 'Unknown')).toBe('44 BCE')
    expect(formatYearHeading('-44', 'zh', '年份不详')).toBe('公元前 44 年')
    expect(formatYearHeading('-44', 'ja', '年代不詳')).toBe('紀元前 44 年')
    expect(formatYearHeading('1971', 'zh', '年份不详')).toBe('1971 年')
    expect(formatYearHeading('1971', 'en', 'Year Unknown')).toBe('1971')
    expect(formatYearHeading('', 'zh', '年份不详')).toBe('年份不详')
  })

  it('finds adjacent recorded dates with year wraparound', () => {
    const dates = getSortedRecordedDates(SAMPLE)
    expect(dates).toEqual(['03-15', '08-21', '11-24', '12-01'])

    expect(getAdjacentRecordedDate(dates, '11-25', -1)).toBe('11-24')
    expect(getAdjacentRecordedDate(dates, '11-25', 1)).toBe('12-01')
    expect(getAdjacentRecordedDate(dates, '12-01', 1)).toBe('03-15')
    expect(getAdjacentRecordedDate(dates, '03-15', -1)).toBe('12-01')
  })

  it('builds month chronicle groups and searches archive', () => {
    const dec = getMonthChronicleGroups(SAMPLE, 12)
    expect(dec).toHaveLength(1)
    expect(dec[0].date).toBe('12-01')
    expect(dec[0].events.map((e) => e.year)).toEqual(['1994', '1947'])

    expect(searchOnThisDayEvents(SAMPLE, '都溪')).toHaveLength(1)
    expect(searchOnThisDayEvents(SAMPLE, '1971')[0].title).toBe('D.B. Cooper')
    expect(searchOnThisDayEvents(SAMPLE, '   ')).toEqual([])
  })

  it('builds minimal full-week calendar rows and formats MM-DD labels', () => {
    // 2026-02 starts on Sunday (0) with 28 days -> exactly 28 cells (4 rows)
    expect(buildCalendarCells(2026, 1)).toHaveLength(28)
    // 2026-11 starts on Sunday (0) with 30 days -> 35 cells (5 rows)
    expect(buildCalendarCells(2026, 10)).toHaveLength(35)
    expect(formatMMDDLabel('11-24', 'zh')).toBe('11月24日')
    expect(formatMMDDLabel('11-24', 'en')).toBe('Nov 24')
  })

  it('formats full event date (year + month + day) per locale', () => {
    expect(formatEventFullDate('12-01', '1994', 'zh')).toBe('1994年12月1日')
    expect(formatEventFullDate('12-01', '1994', 'ja')).toBe('1994年12月1日')
    expect(formatEventFullDate('12-01', '1994', 'en')).toBe('Dec 1, 1994')
    expect(formatEventFullDate('03-15', '-44', 'zh')).toBe('公元前44年3月15日')
    expect(formatEventFullDate('03-15', '-44', 'en')).toBe('Mar 15, 44 BCE')
    expect(formatEventFullDate('08-21', '', 'zh')).toBe('8月21日')
  })

  it('computes event anniversaries strictly for decadal milestones (10, 20, 30...) with today match and BCE', () => {
    const ref = new Date(2026, 11, 3) // 2026-12-03
    const today30 = getEventAnniversary('12-03', '1996', ref)
    expect(today30).toEqual({ years: 30, isExactToday: true })
    expect(formatAnniversaryLabel(today30, 'zh')).toBe('今日 30 周年')
    expect(formatAnniversaryLabel(today30, 'en')).toBe('30th anniv. today')
    expect(formatAnniversaryLabel(today30, 'ja')).toBe('今日で30周年')

    const decadal = getEventAnniversary('12-01', '1996', ref)
    expect(decadal).toEqual({ years: 30, isExactToday: false })
    expect(formatAnniversaryLabel(decadal, 'zh')).toBe('30 周年')
    expect(formatAnniversaryLabel(decadal, 'en')).toBe('30th anniv.')
    expect(formatAnniversaryLabel(decadal, 'ja')).toBe('30周年')

    // 非整十年（如 5/25/32/42/75 周年）一律不提示
    expect(getEventAnniversary('12-03', '1984', ref)).toBeNull() // 42y
    expect(getEventAnniversary('12-01', '2021', ref)).toBeNull() // 5y
    expect(getEventAnniversary('12-01', '2001', ref)).toBeNull() // 25y
    expect(getEventAnniversary('12-01', '1994', ref)).toBeNull() // 32y

    expect(getEventAnniversary('03-15', '-75', ref)).toEqual({ years: 2100, isExactToday: false })
    expect(getEventAnniversary('03-15', '-44', ref)).toBeNull() // 2069y
    expect(getEventAnniversary('12-03', '2026', ref)).toBeNull()
    expect(getEventAnniversary('08-21', '', ref)).toBeNull()
  })

  it('builds item reverse lookup map and prioritizes today event', () => {
    const events: OnThisDayEvent[] = [
      { date: '05-10', year: '1990', title: '旧事件', desc: '', link: '', item: 'x1' },
      { date: '12-03', year: '2001', title: '今日事件', desc: '', link: '', item: 'x1' },
      { date: '01-01', year: '2005', title: '无绑定', desc: '', link: '', item: '' },
    ]
    const map = buildOnThisDayItemMap(events)
    expect(map.size).toBe(1)
    expect(pickPrimaryItemEvent(map.get('x1'), '12-03')).toMatchObject({
      isToday: true,
      event: { title: '今日事件' },
    })
    expect(pickPrimaryItemEvent(map.get('x1'), '12-04')).toMatchObject({
      isToday: false,
      event: { title: '今日事件' }, // year 2001 > 1990
    })
  })
})

describe('on-this-day.csv integrity', () => {
  const events = normalizeOnThisDayEvents(parseCSV(csvRaw))
  const validIds = new Set(Object.keys(idIndex as Record<string, unknown>))

  it('contains valid dates in MM-DD order, non-empty titles, and valid linked item IDs', () => {
    // 事件条数由人工策展增删，不设固定条数下限；只保证文件非空 + 逐条结构合法
    expect(events.length).toBeGreaterThan(0)
    for (let i = 0; i < events.length; i++) {
      const ev = events[i]
      expect(parseDateParam(ev.date, 2024), `无效日期: ${ev.date} (${ev.title})`).not.toBeNull()
      expect(ev.title.trim().length, `空标题: ${ev.date}`).toBeGreaterThan(0)
      if (ev.year) {
        expect(/^-?\d+$/.test(ev.year), `无效年份: ${ev.year} (${ev.title})`).toBe(true)
      }
      if (ev.item) {
        expect(validIds.has(ev.item), `无效词条 ID ${ev.item} (${ev.title})`).toBe(true)
      }
      if (i > 0) {
        expect(events[i - 1].date <= ev.date, `日期未升序: ${events[i - 1].date} > ${ev.date}`).toBe(true)
      }
    }
  })
})

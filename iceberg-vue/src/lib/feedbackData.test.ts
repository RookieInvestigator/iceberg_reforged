import { describe, expect, it, vi, beforeEach } from 'vitest'
import {
  FEEDBACK_LIMITS,
  SITE_FEEDBACK_ID,
  deleteFeedback,
  diffFeedback,
  fetchMyFeedback,
  getAnonymousFeedbackStatus,
  isSafeFeedbackLink,
  postFeedback,
} from './feedbackData'

let inserted: Record<string, unknown>[] = []
let failInsert: Error | null = null
let mockUser: { id: string } | null = { id: 'u1' }

const rows = [
  { id: 3, item_id: 'a1', changes: { title: '新' }, note: 'n', user_id: 'u1', status: 'open', applied: false, created_at: '2026-09-01' },
  { id: 2, item_id: 'a2', changes: {}, note: 'm', user_id: 'u1', status: 'accepted', applied: true, created_at: '2026-08-01' },
]

vi.mock('./supabase', () => {
  const chain: Record<string, (...args: any[]) => any> = {}
  chain.select = () => chain
  chain.eq = () => chain
  chain.order = () => chain
  chain.limit = () => chain
  chain.delete = () => chain
  chain.insert = (payload: Record<string, unknown>) => {
    inserted.push(payload)
    if (failInsert) return Promise.resolve({ data: null, error: failInsert })
    return Promise.resolve({ data: [payload], error: null })
  }
  ;(chain as any).then = (resolve: (v: unknown) => void) => {
    if ((chain as any)._deleted) return resolve({ data: null, error: null })
    return resolve({ data: rows, error: null })
  }
  const origDelete = chain.delete
  chain.delete = () => { (chain as any)._deleted = true; return origDelete() }
  return {
    supabase: {
      auth: { getUser: () => Promise.resolve({ data: { user: mockUser } }) },
      from: (table: string) => {
        if (table !== 'entry_feedback') throw new Error('unexpected table ' + table)
        ;(chain as any)._deleted = false
        return chain
      },
    },
    isSupabaseReady: () => true,
  }
})

vi.mock('./report', () => ({ reportError: () => {} }))

beforeEach(() => {
  inserted = []
  failInsert = null
  mockUser = { id: 'u1' }
  localStorage.clear()
})

describe('diffFeedback', () => {
  const cur = { title: '旧', desc: 'd', link: '', category: 'c', tags: ['a'] }
  it('只收差异项', () => {
    expect(diffFeedback(cur, { ...cur, title: '新' })).toEqual({ title: '新' })
  })
  it('全未改返回空对象（纯反馈）', () => {
    expect(diffFeedback(cur, { ...cur })).toEqual({})
  })
  it('数组按 JSON 比对', () => {
    expect(diffFeedback(cur, { ...cur, tags: ['a', 'b'] })).toEqual({ tags: ['a', 'b'] })
  })
})

describe('isSafeFeedbackLink', () => {
  it('仅放行空串与 http(s) 协议', () => {
    expect(isSafeFeedbackLink('')).toBe(true)
    expect(isSafeFeedbackLink('https://example.com/a')).toBe(true)
    expect(isSafeFeedbackLink('http://example.com')).toBe(true)
    expect(isSafeFeedbackLink('javascript:alert(1)')).toBe(false)
    expect(isSafeFeedbackLink('data:text/html,hi')).toBe(false)
  })
})

describe('postFeedback', () => {
  it('说明空拒绝（本地拦，不碰网络）', async () => {
    await expect(postFeedback('a1', { title: 'x' }, '  ')).rejects.toThrow()
    expect(inserted).toHaveLength(0)
  })
  it('说明超过 1000 字拒绝', async () => {
    await expect(postFeedback('a1', {}, 'x'.repeat(FEEDBACK_LIMITS.MAX_NOTE_LENGTH + 1))).rejects.toThrow()
    expect(inserted).toHaveLength(0)
  })
  it('超长总载荷拒绝', async () => {
    await expect(postFeedback('a1', { desc: 'y'.repeat(1500) }, 'x'.repeat(600))).rejects.toThrow()
    expect(inserted).toHaveLength(0)
  })
  it('危险协议链接在本地被拦截', async () => {
    await expect(postFeedback('a1', { link: 'javascript:alert(1)' }, '说明')).rejects.toThrow('http')
    expect(inserted).toHaveLength(0)
  })
  it('词条反馈需要登录并记录 user_id；站点反馈纯匿名（user_id 为 null）', async () => {
    await postFeedback('a1', { title: '新' }, '说明')
    expect(inserted).toHaveLength(1)
    expect(inserted[0]).toEqual({
      item_id: 'a1',
      changes: { title: '新' },
      note: '说明',
      user_id: 'u1',
    })
    // 词条反馈不消耗匿名站点反馈配额
    expect(getAnonymousFeedbackStatus().remainingToday).toBe(3)

    mockUser = null
    await expect(postFeedback('a2', { title: '改' }, '未登录词条反馈')).rejects.toThrow('登录')
    expect(inserted).toHaveLength(1)

    await postFeedback(SITE_FEEDBACK_ID, {}, '【新版 v4 体验】页面很流畅')
    expect(inserted).toHaveLength(2)
    expect(inserted[1]).toEqual({
      item_id: '__site__',
      changes: {},
      note: '【新版 v4 体验】页面很流畅',
      user_id: null,
    })
    const st = getAnonymousFeedbackStatus()
    expect(st.dailyMax).toBe(3)
    expect(st.remainingToday).toBe(2)
    expect(st.cooldownSec).toBeGreaterThan(0)
  })
  it('RLS 拒绝向上抛', async () => {
    failInsert = new Error('denied')
    await expect(postFeedback('a1', {}, '说明')).rejects.toThrow('denied')
  })

  it('站点反馈连续提交触发 60 秒冷却限制，词条反馈不受匿名冷却影响', async () => {
    mockUser = null
    await postFeedback(SITE_FEEDBACK_ID, {}, '第一条匿名站点反馈')
    await expect(postFeedback(SITE_FEEDBACK_ID, {}, '第二条匿名站点反馈')).rejects.toThrow('频繁')
    expect(inserted).toHaveLength(1)

    mockUser = { id: 'u1' }
    await postFeedback('a1', {}, '已登录词条订正')
    expect(inserted).toHaveLength(2)
  })

  it('站点反馈超出每天 3 条配额时拒绝提交', async () => {
    mockUser = null
    const oldTs = Date.now() - 120_000
    localStorage.setItem(
      'iceberg-feedback-anon-rl',
      JSON.stringify({
        timestamps: [oldTs - 200_000, oldTs - 100_000, oldTs],
      }),
    )
    expect(getAnonymousFeedbackStatus().remainingToday).toBe(0)
    await expect(postFeedback(SITE_FEEDBACK_ID, {}, '超额测试')).rejects.toThrow('上限')
    expect(inserted).toHaveLength(0)
  })

  it('将数据库速率限制与鉴权错误映射为友好中文提示', async () => {
    mockUser = null
    failInsert = new Error('rate limit: cooldown')
    await expect(postFeedback(SITE_FEEDBACK_ID, {}, '触发服务端限流')).rejects.toThrow('60 秒')
    // 失败时不扣减本地配额
    expect(getAnonymousFeedbackStatus().remainingToday).toBe(3)

    mockUser = { id: 'u1' }
    failInsert = new Error('login required')
    await expect(postFeedback('a1', {}, '触发服务端鉴权')).rejects.toThrow('登录')
  })
})

describe('fetchMyFeedback', () => {
  it('返回本人列表（倒序）', async () => {
    const list = await fetchMyFeedback()
    expect(list.map((r) => r.id)).toEqual([3, 2])
  })
})

describe('deleteFeedback', () => {
  it('按 id 删除', async () => {
    await expect(deleteFeedback(3)).resolves.toBeUndefined()
  })
})

import { supabase, isSupabaseReady } from './supabase'
import { reportError } from './report'

// ==========================================
// 反馈/订正：
//   - 站点反馈（__site__）：纯匿名提交，每日限 3 条，带 60 秒冷却与输入校验
//   - 词条反馈（其余 item_id）：需登录账号，关联 user_id
// ==========================================
export const FEEDBACK_FIELDS = ['title', 'desc', 'link', 'category', 'tags'] as const
export type FeedbackField = (typeof FEEDBACK_FIELDS)[number]

/** 整站反馈虚拟条目 ID（非词条级纠错时使用） */
export const SITE_FEEDBACK_ID = '__site__'

export const FEEDBACK_LIMITS = {
  MAX_ITEM_ID_LENGTH: 64,
  MAX_NOTE_LENGTH: 1000,
  MAX_PAYLOAD_LENGTH: 2000,
  ANON_COOLDOWN_MS: 60_000,
  ANON_DAILY_MAX: 3,
  ANON_WINDOW_MS: 24 * 60 * 60 * 1000,
  DUPLICATE_WINDOW_MS: 10 * 60 * 1000,
} as const

const ANON_RL_KEY = 'iceberg-feedback-anon-rl'

export interface FeedbackChanges {
  title?: string
  desc?: string
  link?: string
  category?: string
  tags?: string[]
}

export interface FeedbackRow {
  id: number
  item_id: string
  changes: FeedbackChanges
  note: string
  user_id: string | null
  status: string
  applied: boolean
  created_at: string
}

export interface AnonymousFeedbackStatus {
  remainingToday: number
  dailyMax: number
  cooldownSec: number
}

interface AnonRateRecord {
  timestamps: number[]
  lastDigest?: string
  lastAt?: number
}

function readAnonRateRecord(now = Date.now()): AnonRateRecord {
  try {
    if (typeof localStorage === 'undefined') return { timestamps: [] }
    const raw = localStorage.getItem(ANON_RL_KEY)
    if (!raw) return { timestamps: [] }
    const parsed = JSON.parse(raw) as Partial<AnonRateRecord>
    const cutoff = now - FEEDBACK_LIMITS.ANON_WINDOW_MS
    const timestamps = Array.isArray(parsed.timestamps)
      ? parsed.timestamps.filter((ts): ts is number => typeof ts === 'number' && Number.isFinite(ts) && ts > cutoff && ts <= now + 60_000)
      : []
    return {
      timestamps,
      lastDigest: typeof parsed.lastDigest === 'string' ? parsed.lastDigest : undefined,
      lastAt: typeof parsed.lastAt === 'number' ? parsed.lastAt : undefined,
    }
  } catch {
    return { timestamps: [] }
  }
}

function writeAnonRateRecord(rec: AnonRateRecord): void {
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.setItem(ANON_RL_KEY, JSON.stringify(rec))
  } catch {
    /* 隐私模式或配额不足时静默，仍由数据库触发器兜底 */
  }
}

/** 读取当前匿名反馈的本地剩余配额与冷却秒数 */
export function getAnonymousFeedbackStatus(now = Date.now()): AnonymousFeedbackStatus {
  const rec = readAnonRateRecord(now)
  const latest = rec.timestamps.length ? Math.max(...rec.timestamps) : 0
  const remainMs = latest ? Math.max(0, latest + FEEDBACK_LIMITS.ANON_COOLDOWN_MS - now) : 0
  return {
    remainingToday: Math.max(0, FEEDBACK_LIMITS.ANON_DAILY_MAX - rec.timestamps.length),
    dailyMax: FEEDBACK_LIMITS.ANON_DAILY_MAX,
    cooldownSec: Math.ceil(remainMs / 1000),
  }
}

export function isSafeFeedbackLink(raw: string): boolean {
  const trimmed = raw.trim()
  if (!trimmed) return true
  try {
    const parsed = new URL(trimmed)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

function sanitizeChanges(changes: FeedbackChanges): FeedbackChanges {
  const out: FeedbackChanges = {}
  for (const field of FEEDBACK_FIELDS) {
    const val = (changes as Record<string, unknown>)[field]
    if (val === undefined) continue
    if (field === 'tags') {
      if (Array.isArray(val)) {
        out.tags = val.map((x) => String(x).trim()).filter(Boolean).slice(0, 20)
      }
      continue
    }
    if (typeof val === 'string') {
      const trimmed = val.trim()
      if (field === 'link' && trimmed && !isSafeFeedbackLink(trimmed)) {
        throw new Error('参考链接仅支持 http:// 或 https:// 协议')
      }
      ;(out as Record<string, unknown>)[field] = field === 'link' ? trimmed : val
    }
  }
  return out
}

function mapSupabaseFeedbackError(err: unknown): Error {
  if (!(err instanceof Error) && (!err || typeof err !== 'object')) {
    return new Error(String(err))
  }
  const msg = err instanceof Error ? err.message : String((err as Record<string, unknown>).message || '')
  if (/rate limit:\s*cooldown/i.test(msg)) {
    return new Error('提交过于频繁，请等待 60 秒后再试')
  }
  if (/rate limit:\s*daily limit/i.test(msg)) {
    return new Error(`今日反馈已达上限（每天最多 ${FEEDBACK_LIMITS.ANON_DAILY_MAX} 条），请明天再试`)
  }
  if (/rate limit:\s*global burst/i.test(msg)) {
    return new Error('当前提交反馈人数较多，请稍后再试')
  }
  if (/duplicate feedback/i.test(msg)) {
    return new Error('请勿在短时间内重复提交相同的反馈内容')
  }
  if (/invalid link protocol/i.test(msg)) {
    return new Error('参考链接仅支持 http:// 或 https:// 协议')
  }
  if (/invalid note length|feedback payload too large/i.test(msg)) {
    return new Error('反馈内容长度超出限制')
  }
  if (/login required/i.test(msg)) {
    return new Error('请先登录后再提交词条反馈')
  }
  if (/unsupported feedback field/i.test(msg)) {
    return new Error('包含不支持的反馈字段')
  }
  return err instanceof Error ? err : new Error(msg || '提交失败，请稍后重试')
}

/** 前端 diff：只收改过的字段（全未改返回空对象，调用方凭此判定纯反馈） */
export function diffFeedback(
  current: Record<FeedbackField, string | string[]>,
  edited: Record<FeedbackField, string | string[]>,
): FeedbackChanges {
  const out: FeedbackChanges = {}
  for (const f of FEEDBACK_FIELDS) {
    const a = current[f]
    const b = edited[f]
    const same = Array.isArray(a) || Array.isArray(b)
      ? JSON.stringify(a) === JSON.stringify(b)
      : a === b
    if (!same) (out as Record<string, unknown>)[f] = b
  }
  return out
}

/** 提交反馈：站点反馈（__site__）纯匿名限流；词条反馈需登录并绑定 user_id */
export async function postFeedback(itemId: string, changes: FeedbackChanges, note: string) {
  if (!isSupabaseReady()) throw new Error('反馈服务未配置')
  const cleanItemId = itemId.trim()
  if (!cleanItemId || cleanItemId.length > FEEDBACK_LIMITS.MAX_ITEM_ID_LENGTH) {
    throw new Error('词条标识无效')
  }
  const cleanNote = note.trim()
  if (!cleanNote) throw new Error('请填写反馈说明')
  if (cleanNote.length > FEEDBACK_LIMITS.MAX_NOTE_LENGTH) {
    throw new Error(`反馈说明请控制在 ${FEEDBACK_LIMITS.MAX_NOTE_LENGTH} 字以内`)
  }

  const cleanChanges = sanitizeChanges(changes || {})
  if (cleanNote.length + JSON.stringify(cleanChanges).length > FEEDBACK_LIMITS.MAX_PAYLOAD_LENGTH) {
    throw new Error('内容过长')
  }

  const isSiteFeedback = cleanItemId === SITE_FEEDBACK_ID
  let userId: string | null = null
  const now = Date.now()
  const digest = `${cleanItemId}::${cleanNote}`
  let rec: AnonRateRecord | null = null

  if (isSiteFeedback) {
    const status = getAnonymousFeedbackStatus(now)
    if (status.cooldownSec > 0) {
      throw new Error(`提交过于频繁，请在 ${status.cooldownSec} 秒后再试`)
    }
    if (status.remainingToday <= 0) {
      throw new Error(`今日反馈已达上限（每天最多 ${FEEDBACK_LIMITS.ANON_DAILY_MAX} 条），请明天再试`)
    }
    rec = readAnonRateRecord(now)
    if (rec.lastDigest === digest && rec.lastAt && now - rec.lastAt < FEEDBACK_LIMITS.DUPLICATE_WINDOW_MS) {
      throw new Error('请勿重复提交相同的反馈内容')
    }
  } else {
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) {
      throw new Error('请先登录后再提交词条反馈')
    }
    userId = user.id
  }

  const { error } = await supabase.from('entry_feedback').insert({
    item_id: cleanItemId,
    changes: cleanChanges,
    note: cleanNote,
    user_id: userId,
  })
  if (error) throw mapSupabaseFeedbackError(error)

  if (isSiteFeedback && rec) {
    writeAnonRateRecord({
      timestamps: [...rec.timestamps, now],
      lastDigest: digest,
      lastAt: now,
    })
  }
}

/** 本人的反馈列表（UserModal "我的反馈"；只读降级返回空） */
export async function fetchMyFeedback(): Promise<FeedbackRow[]> {
  if (!isSupabaseReady()) return []
  try {
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return []
    const { data, error } = await supabase
      .from('entry_feedback')
      .select('id, item_id, changes, note, user_id, status, applied, created_at')
      .eq('user_id', user.id)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(100)
    if (error || !data) return []
    return data as FeedbackRow[]
  } catch (e) {
    reportError('supabase', e, { op: 'my-feedback' })
    return []
  }
}

/** 撤回本人反馈 */
export async function deleteFeedback(feedbackId: number) {
  if (!isSupabaseReady()) throw new Error('登录服务未配置')
  const { error } = await supabase.from('entry_feedback').delete().eq('id', feedbackId)
  if (error) throw error
}

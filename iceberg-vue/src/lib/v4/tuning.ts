import { storedAtom } from '../settingsStore'
import { atom } from '../reactiveAtom'

export type V4GradMode = 'oklab' | 'band' | 'vibrant'
export type V4TunerTab = 'stroke' | 'shadow' | 'clarity' | 'grad' | 'layout' | 'motion'
export type V4ClarityPresetId = 'soft' | 'standard' | 'sharp' | 'ultraSharp'

export interface V4Tuning {
  // ── 描边 ──
  strokeW: number
  strokeA: number
  newStrokeW: number
  newStrokeA: number
  newBgA: number
  newLumBoost: number
  // ── 阴影 ──
  shadowX: number
  shadowY: number
  shadowBlur: number
  shadowA: number
  emojiShadowX: number
  emojiShadowY: number
  emojiShadowA: number
  // ── 字体清晰度 ──
  fontSharpness: number
  fontWeightBias: number
  renderClarity: number
  // ── 多分类渐变 ──
  gradMode: V4GradMode
  gradSoft: number
  gradVibrancy: number
  // ── 排版与间距 ──
  emojiScale: number
  emojiLead: number
  emojiGap: number
  letterGap: number
  lineH: number
  gapXScale: number
  gapYScale: number
  padXScale: number
  padYScale: number
  driftScale: number
  // ── 动效 ──
  hoverSpeed: number
  filterSpeed: number
  hoverScale: number
}

export const DEFAULT_V4_TUNING: V4Tuning = {
  // 已应用用户实测微调后的默认视觉数值
  strokeW: 0.8,
  strokeA: 0.8,
  newStrokeW: 0.8,
  newStrokeA: 1,
  newBgA: 0.7,
  newLumBoost: 0,

  shadowX: 1.2,
  shadowY: 1.2,
  shadowBlur: 4,
  shadowA: 0.5,
  emojiShadowX: 0.08,
  emojiShadowY: 0.08,
  emojiShadowA: 0.5,

  fontSharpness: 1,
  fontWeightBias: 0,
  renderClarity: 1,

  gradMode: 'oklab',
  gradSoft: 0.55,
  gradVibrancy: 0.08,

  emojiScale: 0.78,
  emojiLead: 0.2,
  emojiGap: 0.05,
  letterGap: 0.025,
  lineH: 1.4,
  gapXScale: 1,
  gapYScale: 1.2,
  padXScale: 1,
  padYScale: 1,
  driftScale: 1.7,

  hoverSpeed: 16,
  filterSpeed: 15,
  hoverScale: 1.028,
}

export const CLARITY_PRESETS: ReadonlyArray<{
  id: V4ClarityPresetId
  label: string
  labelKey: string
  fontSharpness: number
  fontWeightBias: number
  renderClarity: number
}> = [
  { id: 'soft', label: '柔和', labelKey: 'v4ClaritySoft', fontSharpness: 0.75, fontWeightBias: -0.005, renderClarity: 1.0 },
  { id: 'standard', label: '标准', labelKey: 'v4ClarityStandard', fontSharpness: 1.0, fontWeightBias: 0, renderClarity: 1.0 },
  { id: 'sharp', label: '锐利', labelKey: 'v4ClaritySharp', fontSharpness: 1.5, fontWeightBias: 0.015, renderClarity: 1.25 },
  { id: 'ultraSharp', label: '超清', labelKey: 'v4ClarityUltra', fontSharpness: 1.85, fontWeightBias: 0.02, renderClarity: 1.5 },
]

export const V4_GRAD_KEYS: ReadonlyArray<keyof V4Tuning> = [
  'gradMode',
  'gradSoft',
  'gradVibrancy',
]

export const V4_LAYOUT_KEYS: ReadonlyArray<keyof V4Tuning> = [
  'emojiScale',
  'emojiLead',
  'emojiGap',
  'letterGap',
  'lineH',
  'gapXScale',
  'gapYScale',
  'padXScale',
  'padYScale',
  'driftScale',
]

export const V4_RENDER_KEYS: ReadonlyArray<keyof V4Tuning> = [
  'renderClarity',
]

function clampNum(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v))
}

function sanitizeTuning(raw: unknown): V4Tuning {
  const out: V4Tuning = { ...DEFAULT_V4_TUNING }
  if (!raw || typeof raw !== 'object') return out
  const src = raw as Partial<Record<keyof V4Tuning, unknown>>
  for (const key of Object.keys(DEFAULT_V4_TUNING) as Array<keyof V4Tuning>) {
    const val = src[key]
    if (key === 'gradMode') {
      if (val === 'oklab' || val === 'band' || val === 'vibrant') out.gradMode = val
    } else if (typeof val === 'number' && Number.isFinite(val)) {
      ;(out[key] as number) = val
    }
  }
  out.fontSharpness = clampNum(out.fontSharpness, 0.4, 2.5)
  out.fontWeightBias = clampNum(out.fontWeightBias, -0.08, 0.08)
  out.renderClarity = clampNum(out.renderClarity, 0.65, 2.0)
  return out
}

export const v4Tuning = storedAtom<V4Tuning>('iceberg-v4-tuning', { ...DEFAULT_V4_TUNING })
export const showV4Tuner = storedAtom<boolean>('iceberg-v4-tuner-open', false)
export const v4TunerTab = atom<V4TunerTab>('stroke')

// 启动时自动合并缺失的默认字段（避免旧版本 localStorage 缺键）
const _initial = v4Tuning.get()
const _sanitized = sanitizeTuning(_initial)
if (JSON.stringify(_initial) !== JSON.stringify(_sanitized)) {
  v4Tuning.set(_sanitized)
}

export function patchTuning(partial: Partial<V4Tuning>) {
  const cur = sanitizeTuning(v4Tuning.get())
  v4Tuning.set(sanitizeTuning({ ...cur, ...partial }))
}

export function applyClarityPreset(id: V4ClarityPresetId) {
  const p = CLARITY_PRESETS.find((x) => x.id === id)
  if (!p) return
  patchTuning({
    fontSharpness: p.fontSharpness,
    fontWeightBias: p.fontWeightBias,
    renderClarity: p.renderClarity,
  })
}

export function matchClarityPreset(t: V4Tuning): V4ClarityPresetId | null {
  for (const p of CLARITY_PRESETS) {
    if (
      Math.abs(t.fontSharpness - p.fontSharpness) < 0.03
      && Math.abs(t.fontWeightBias - p.fontWeightBias) < 0.004
      && Math.abs(t.renderClarity - p.renderClarity) < 0.03
    ) {
      return p.id
    }
  }
  return null
}

export function openV4TunerAt(tab: V4TunerTab) {
  v4TunerTab.set(tab)
  showV4Tuner.set(true)
}

export function resetTuning() {
  v4Tuning.set({ ...DEFAULT_V4_TUNING })
}

export function resetTuningKey<K extends keyof V4Tuning>(key: K) {
  patchTuning({ [key]: DEFAULT_V4_TUNING[key] } as Pick<V4Tuning, K>)
}

export function getTuningDiff(cur: V4Tuning = v4Tuning.get()): Partial<V4Tuning> {
  const diff: Partial<V4Tuning> = {}
  for (const key of Object.keys(DEFAULT_V4_TUNING) as Array<keyof V4Tuning>) {
    const a = cur[key]
    const b = DEFAULT_V4_TUNING[key]
    if (typeof a === 'number' && typeof b === 'number') {
      if (Math.abs(a - b) > 1e-4) {
        ;(diff[key] as number) = Number(a.toFixed(4))
      }
    } else if (a !== b) {
      ;(diff[key] as V4Tuning[typeof key]) = a
    }
  }
  return diff
}

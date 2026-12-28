import { reactive, watch } from 'vue'

/**
 * Home V4 / V4 ASCII 粒子背景的可调参数。
 * 通过页面右下角「ASCII 调节」面板实时修改，自动持久化到 localStorage。
 */
export interface AsciiTuning {
  // 构图（桌面 / 窄屏分开）
  centerX: number
  centerY: number
  fit: number
  mobileCenterX: number
  mobileCenterY: number
  mobileFit: number
  // 字符块
  cellHeight: number
  mobileCellHeight: number
  glyphOverscan: number
  densityFactor: number
  glyphVariety: number
  edgeDither: number
  alphaBase: number
  alphaRange: number
  colorSaturation: number
  colorBrightness: number
  // 采样
  alphaThreshold: number
  // 粒子力学
  springDiv: number
  mouseForce: number
  mouseCutoff: number
  maxSpeed: number
  // 图案运动
  rotateMs: number
  bergFloatAmp: number
  bergFloatSpeed: number
  sealSpinSpeed: number
  fishSwimAmp: number
  fishSwimSpeed: number
}

export const DEFAULT_ASCII_TUNING: AsciiTuning = {
  centerX: 0.72,
  centerY: 0.58,
  fit: 1.06,
  mobileCenterX: 0.5,
  mobileCenterY: 0.42,
  mobileFit: 0.95,
  cellHeight: 18,
  mobileCellHeight: 13,
  glyphOverscan: 1.06,
  densityFactor: 0.78,
  glyphVariety: 0,
  edgeDither: 0,
  alphaBase: 0.42,
  alphaRange: 0.58,
  colorSaturation: 1,
  colorBrightness: 1,
  alphaThreshold: 0.12,
  springDiv: 22,
  mouseForce: 350,
  mouseCutoff: 230,
  maxSpeed: 4,
  rotateMs: 30000,
  bergFloatAmp: 10,
  bergFloatSpeed: 0.5,
  sealSpinSpeed: 0.22,
  fishSwimAmp: 1,
  fishSwimSpeed: 70,
}

const STORAGE_KEY = 'iceberg-v4-ascii-tuning-v4'

function loadTuning(): AsciiTuning {
  const base = { ...DEFAULT_ASCII_TUNING }
  try {
    if (typeof localStorage === 'undefined') return base
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return base
    const parsed = JSON.parse(raw) as Partial<AsciiTuning>
    for (const key of Object.keys(base) as Array<keyof AsciiTuning>) {
      const v = parsed[key]
      if (typeof v === 'number' && Number.isFinite(v)) base[key] = v
    }
  } catch {
    // 坏缓存回退默认
  }
  return base
}

export const asciiTuning = reactive<AsciiTuning>(loadTuning())

export function saveAsciiTuning() {
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.setItem(STORAGE_KEY, JSON.stringify(asciiTuning))
  } catch {
    // 忽略存储失败
  }
}

export function resetAsciiTuning() {
  Object.assign(asciiTuning, DEFAULT_ASCII_TUNING)
}

watch(asciiTuning, () => saveAsciiTuning(), { deep: true })

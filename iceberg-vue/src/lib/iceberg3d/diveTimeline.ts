import { BERG_SHAPE, bergRadiusAt, tierAtY } from './bergShape'

/**
 * 滚轮下潜导演时间轴（Scroll-Driven Helical Dive）。
 *
 * 将全局标准化进度 `progress ∈ [0, 1]` 映射为沿全新冰山螺旋下降的 9 段电影机位：
 *  - 0.000：峰顶序幕俯瞰（极地暮色全貌，水上峰脊与地平线海雾）
 *  - 0.125：Tier 0 冰山之巅（陡峭雪脊）
 *  - 0.250：Tier 1 冰架悬崖（海浪掏蚀带上方）
 *  - 0.375：Tier 2 潜入浪蚀水线与浅水蓝带
 *  - 0.500：Tier 3 ~ 0.875：沿龙骨螺旋绕行深潜
 *  - 1.000：Tier 7 幽渊最深基底
 */

export interface DiveKeyframe {
  progress: number
  azimuth: number
  radius: number
  cameraY: number
  lookX: number
  lookY: number
  lookZ: number
  fov: number
  tierIndex: number
}

export interface DiveSample {
  cameraX: number
  cameraY: number
  cameraZ: number
  lookX: number
  lookY: number
  lookZ: number
  fov: number
  tierIndex: number
}

const KEYFRAMES: readonly DiveKeyframe[] = [
  { progress: 0.0, azimuth: 1.04, radius: 486, cameraY: 42, lookX: 12, lookY: 94, lookZ: 5, fov: 40.0, tierIndex: 0 },
  { progress: 0.125, azimuth: 2.65, radius: 344, cameraY: 82, lookX: 18, lookY: 99, lookZ: 8, fov: 35.5, tierIndex: 0 },
  { progress: 0.25, azimuth: 4.55, radius: 318, cameraY: 46, lookX: -6, lookY: 36, lookZ: 4, fov: 37.2, tierIndex: 1 },
  { progress: 0.375, azimuth: 6.6, radius: 364, cameraY: -12, lookX: -12, lookY: -28, lookZ: -4, fov: 38.8, tierIndex: 2 },
  { progress: 0.5, azimuth: 8.7, radius: 410, cameraY: -78, lookX: -8, lookY: -99, lookZ: -10, fov: 38.0, tierIndex: 3 },
  { progress: 0.625, azimuth: 10.75, radius: 405, cameraY: -146, lookX: 6, lookY: -165, lookZ: -6, fov: 36.5, tierIndex: 4 },
  { progress: 0.75, azimuth: 12.8, radius: 374, cameraY: -216, lookX: 8, lookY: -231, lookZ: 6, fov: 35.5, tierIndex: 5 },
  { progress: 0.875, azimuth: 14.8, radius: 348, cameraY: -286, lookX: 2, lookY: -297, lookZ: 8, fov: 34.8, tierIndex: 6 },
  { progress: 1.0, azimuth: 16.75, radius: 326, cameraY: -344, lookX: 0, lookY: -358, lookZ: 0, fov: 34.2, tierIndex: 7 },
]

function clamp01(v: number): number {
  return v <= 0 ? 0 : v >= 1 ? 1 : v
}

/** 严格单调的非线性动态节奏调制（起势沉稳、跨水线舒缓滑入、深海优雅缓收） */
function tempoWarp(p: number): number {
  return clamp01(p - 0.022 * Math.sin(p * Math.PI * 2) + 0.01 * Math.sin(p * Math.PI * 4))
}

function catmullRom(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const t2 = t * t
  const t3 = t2 * t
  return (
    0.5 *
    (2 * p1 +
      (-p0 + p2) * t +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * t3)
  )
}

export function sampleDivePose(progress: number, parallaxAzimuth = 0, parallaxY = 0): DiveSample {
  const p = tempoWarp(clamp01(progress))
  const last = KEYFRAMES.length - 1
  const scaled = p * last
  const i1 = Math.min(last - 1, Math.floor(scaled))
  const i0 = Math.max(0, i1 - 1)
  const i2 = Math.min(last, i1 + 1)
  const i3 = Math.min(last, i1 + 2)
  const t = scaled - i1

  const k0 = KEYFRAMES[i0]
  const k1 = KEYFRAMES[i1]
  const k2 = KEYFRAMES[i2]
  const k3 = KEYFRAMES[i3]

  const azimuth = catmullRom(k0.azimuth, k1.azimuth, k2.azimuth, k3.azimuth, t) + parallaxAzimuth
  const rawCameraY = catmullRom(k0.cameraY, k1.cameraY, k2.cameraY, k3.cameraY, t) + parallaxY
  const cameraY = Math.min(BERG_SHAPE.maxY - 4, Math.max(BERG_SHAPE.minY + 12, rawCameraY))
  const lookX = catmullRom(k0.lookX, k1.lookX, k2.lookX, k3.lookX, t)
  const lookY = catmullRom(k0.lookY, k1.lookY, k2.lookY, k3.lookY, t)
  const lookZ = catmullRom(k0.lookZ, k1.lookZ, k2.lookZ, k3.lookZ, t)
  const fov = catmullRom(k0.fov, k1.fov, k2.fov, k3.fov, t)
  const rawRadius = catmullRom(k0.radius, k1.radius, k2.radius, k3.radius, t)
  const minSafeRadius = bergRadiusAt(cameraY) + BERG_SHAPE.clearance + 18
  const radius = Math.max(minSafeRadius, rawRadius)

  const tierIndex = tierAtY(lookY)

  return {
    cameraX: Math.cos(azimuth) * radius,
    cameraY,
    cameraZ: Math.sin(azimuth) * radius,
    lookX,
    lookY,
    lookZ,
    fov,
    tierIndex,
  }
}

/** 从近似世界高度反推最近的叙事 progress（切换回导览或搜索后对齐用） */
export function progressForY(y: number): number {
  let bestP = 0
  let bestDist = Infinity
  for (let i = 0; i < KEYFRAMES.length; i++) {
    const d = Math.abs(KEYFRAMES[i].lookY - y)
    if (d < bestDist) {
      bestDist = d
      bestP = KEYFRAMES[i].progress
    }
  }
  return bestP
}

export function progressForTier(tierIndex: number): number {
  const clamped = Math.max(0, Math.min(7, Math.floor(tierIndex)))
  return (clamped + 1) / 8
}

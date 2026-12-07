import { describe, expect, it } from 'vitest'
import {
  ABOVE_BAND,
  ABOVE_TIERS,
  BELOW_BAND,
  BELOW_TIERS,
  BERG_SHAPE,
  bergHeightAt,
  bergRadiusAt,
  bergSummit,
  bergSurfaceRadiusAt,
  clampTier,
  depthMeters,
  isTierAboveWater,
  keelProfileAt,
  keelRadiusAt,
  tierAtY,
  tierBandY,
  waterlineRadiusAt,
} from './bergShape'

const THETA = 48
const thetaAt = (k: number) => (k / THETA) * Math.PI * 2

function radiusSpread(y: number) {
  let min = Infinity
  let max = 0
  let sum = 0
  for (let k = 0; k < THETA; k++) {
    const r = bergSurfaceRadiusAt(y, thetaAt(k))
    min = Math.min(min, r)
    max = Math.max(max, r)
    sum += r
  }
  return { min, max, mean: sum / THETA }
}

describe('bergShape（冰山形体）', () => {
  it('8 个 tier：2 个在水上、6 个在水下，层带等高', () => {
    expect(ABOVE_TIERS + BELOW_TIERS).toBe(8)
    expect(ABOVE_BAND).toBe(BELOW_BAND)
    // 水上带中心在水面之上、水下带中心在水面之下
    for (let t = 0; t < ABOVE_TIERS; t++) expect(tierBandY(t)).toBeGreaterThan(BERG_SHAPE.waterY)
    for (let t = ABOVE_TIERS; t < 8; t++) expect(tierBandY(t)).toBeLessThan(BERG_SHAPE.waterY)
    // tier 越深越靠下（单调）
    for (let t = 1; t < 8; t++) expect(tierBandY(t)).toBeLessThan(tierBandY(t - 1))
    // 水上 tier 顶在峰顶之下
    expect(tierBandY(0)).toBeLessThan(BERG_SHAPE.peakY)
    // 水下最深层在海床之上
    expect(tierBandY(7)).toBeGreaterThan(BERG_SHAPE.floorY)
  })

  it('tier 序号钳制到 0..7', () => {
    expect(clampTier(-5)).toBe(0)
    expect(clampTier(3.9)).toBe(3)
    expect(clampTier(99)).toBe(7)
    expect(isTierAboveWater(0)).toBe(true)
    expect(isTierAboveWater(1)).toBe(true)
    expect(isTierAboveWater(2)).toBe(false)
  })

  it('tierBandY 与 tierAtY 互逆', () => {
    for (let t = 0; t < 8; t++) expect(tierAtY(tierBandY(t))).toBe(t)
    expect(tierAtY(BERG_SHAPE.peakY - 1)).toBe(0)
    expect(tierAtY(1)).toBe(ABOVE_TIERS - 1)
    expect(tierAtY(-1)).toBe(ABOVE_TIERS)
    expect(tierAtY(BERG_SHAPE.floorY)).toBe(7)
    expect(tierAtY(BERG_SHAPE.floorY * 3)).toBe(7)
  })

  it('水线轮廓不是正圆：椭圆 + 瓣，方位半径互不相同', () => {
    const radii = Array.from({ length: 12 }, (_, k) => waterlineRadiusAt((k * Math.PI) / 6))
    expect(new Set(radii.map((r) => r.toFixed(3))).size).toBe(12)
    const min = Math.min(...radii)
    const max = Math.max(...radii)
    expect((max - min) / (radii.reduce((a, b) => a + b, 0) / radii.length)).toBeGreaterThan(0.15)
    // 始终为正且不超过龙骨最宽处
    for (const r of radii) {
      expect(r).toBeGreaterThan(BERG_SHAPE.topRadius * 0.6)
      expect(r).toBeLessThan(BERG_SHAPE.keelMaxRadius * 1.5)
    }
  })

  it('水下是龙骨：水线 → 最宽处 → 海床钝底（不是针尖）', () => {
    expect(keelProfileAt(BERG_SHAPE.waterY)).toBeCloseTo(BERG_SHAPE.topRadius, 6)
    expect(keelProfileAt(BERG_SHAPE.keelWidestY)).toBeCloseTo(BERG_SHAPE.keelMaxRadius, 6)
    expect(keelProfileAt(BERG_SHAPE.floorY)).toBeCloseTo(BERG_SHAPE.bottomRadius, 6)
    expect(BERG_SHAPE.bottomRadius).toBeGreaterThan(25)

    let widestY = 0
    let widest = 0
    for (let y = BERG_SHAPE.floorY; y <= BERG_SHAPE.waterY; y += 2) {
      const { mean } = radiusSpread(y)
      if (mean > widest) {
        widest = mean
        widestY = y
      }
    }
    // 最宽处在水线之下、海床之上
    expect(widestY).toBeLessThan(-10)
    expect(widestY).toBeGreaterThan(BERG_SHAPE.floorY * 0.5)
    // 逐层收窄
    expect(radiusSpread(BERG_SHAPE.waterY).mean).toBeLessThan(widest)
    expect(radiusSpread(BERG_SHAPE.floorY).mean).toBeLessThan(widest * 0.6)
    // 钝底
    expect(radiusSpread(BERG_SHAPE.floorY).mean).toBeGreaterThan(20)
  })

  it('水下不是旋转体：同高度不同方位的半径差 > 15%', () => {
    for (const y of [BERG_SHAPE.floorY * 0.8, BERG_SHAPE.floorY * 0.5, -52, -22, -4]) {
      const { min, max, mean } = radiusSpread(y)
      expect((max - min) / mean).toBeGreaterThan(0.15)
    }
    // 方位瓣随深度扭转：同一 y 上龙骨半径与水线轮廓不同
    expect(keelRadiusAt(-60, 0)).not.toBeCloseTo(waterlineRadiusAt(0), 3)
  })

  it('水线处连续：水上表面与水下龙骨共用同一条边界曲线', () => {
    for (let k = 0; k < THETA; k++) {
      expect(bergSurfaceRadiusAt(BERG_SHAPE.waterY, thetaAt(k))).toBeCloseTo(
        waterlineRadiusAt(thetaAt(k)),
        6,
      )
    }
  })

  it('水上是尖顶：主峰倾斜、峰顶是最高点、边界之外没有冰', () => {
    const summit = bergSummit()
    expect(summit.y).toBe(BERG_SHAPE.peakY)
    expect(bergHeightAt(summit.x, summit.z)).toBeGreaterThan(BERG_SHAPE.peakY - 1)
    // 主峰倾斜 8~15°
    const tilt = (Math.atan2(Math.hypot(summit.x - 4, summit.z + 3), summit.y) * 180) / Math.PI
    expect(tilt).toBeGreaterThan(8)
    expect(tilt).toBeLessThan(15)
    // 平台：冰轴附近有一圈低矮的冰架
    expect(bergHeightAt(0, 0)).toBeGreaterThan(0)
    // 水线边界之外是 0
    expect(bergHeightAt(400, 0)).toBe(0)
    // 峰顶之外低于峰顶
    expect(bergHeightAt(summit.x + 30, summit.z)).toBeLessThan(BERG_SHAPE.peakY)
  })

  it('水上轮廓不对称且随高度收窄', () => {
    const { min, max, mean } = radiusSpread(40)
    expect((max - min) / mean).toBeGreaterThan(0.15)
    // 越往上越窄
    expect(radiusSpread(70).mean).toBeLessThan(radiusSpread(30).mean)
  })

  it('bergRadiusAt 是安全包络：不小于任何方位上的真实表面', () => {
    for (let y = BERG_SHAPE.floorY; y <= BERG_SHAPE.peakY; y += 7) {
      const env = bergRadiusAt(y)
      expect(env).toBeGreaterThan(0)
      for (let k = 0; k < THETA; k++) {
        expect(env).toBeGreaterThanOrEqual(bergSurfaceRadiusAt(y, thetaAt(k)))
      }
    }
    // 峰顶之上、海床之下都钳制在包络内
    expect(bergRadiusAt(BERG_SHAPE.peakY + 400)).toBe(bergRadiusAt(BERG_SHAPE.peakY))
    expect(bergRadiusAt(BERG_SHAPE.floorY - 400)).toBe(bergRadiusAt(BERG_SHAPE.floorY))
  })

  it('深度换算：水面 0，水上恒为 0', () => {
    expect(depthMeters(0)).toBe(0)
    expect(depthMeters(30)).toBe(0)
    expect(depthMeters(-100)).toBe(200)
  })
})

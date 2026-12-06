import { describe, expect, it } from 'vitest'
import {
  ABOVE_BAND_HEIGHT,
  ABOVE_TIER_COUNT,
  BELOW_TIER_COUNT,
  BERG_PEAK_Y,
  BERG_SPIRE_RADIUS,
  BERG_TIP_Y,
  BERG_TOP_RADIUS,
  DIVE_BAND_HEIGHT,
  DIVE_FLOOR_Y,
  DIVE_TIER_COUNT,
  WATER_Y,
  bergRadiusAt,
  clampTier,
  depthMeters,
  idSeed,
  isTierAboveWater,
  nodePosition,
  tierAtY,
  tierBandHeight,
  tierBandY,
} from './diveLayout'

describe('diveLayout（统一世界布局）', () => {
  it('8 个 tier：3 个在水上、5 个在水下，海床止于最深层带下沿', () => {
    expect(DIVE_TIER_COUNT).toBe(8)
    expect(ABOVE_TIER_COUNT).toBe(3)
    expect(BELOW_TIER_COUNT).toBe(5)
    expect(DIVE_BAND_HEIGHT).toBe(60)
    expect(ABOVE_BAND_HEIGHT).toBe(30)
    expect(DIVE_FLOOR_Y).toBe(-300)
    expect(BERG_TIP_Y).toBe(DIVE_FLOOR_Y)
    expect(WATER_Y).toBe(0)
    // 水上带中心：15 / 45 / 75
    expect(tierBandY(0)).toBe(15)
    expect(tierBandY(1)).toBe(45)
    expect(tierBandY(2)).toBe(75)
    // 水下带中心：-30 / -90 / ... / -270
    expect(tierBandY(3)).toBe(-30)
    expect(tierBandY(7)).toBe(-270)
    expect(tierBandY(99)).toBe(-270)
    expect(tierBandY(-3)).toBe(15)
  })

  it('带高度按介质区分：水上 30、水下 60', () => {
    expect(tierBandHeight(0)).toBe(ABOVE_BAND_HEIGHT)
    expect(tierBandHeight(2)).toBe(ABOVE_BAND_HEIGHT)
    expect(tierBandHeight(3)).toBe(DIVE_BAND_HEIGHT)
    expect(tierBandHeight(7)).toBe(DIVE_BAND_HEIGHT)
    expect(isTierAboveWater(2)).toBe(true)
    expect(isTierAboveWater(3)).toBe(false)
  })

  it('tier 序号钳制到 0..7', () => {
    expect(clampTier(-5)).toBe(0)
    expect(clampTier(3.9)).toBe(3)
    expect(clampTier(99)).toBe(7)
  })

  it('同 id 位置稳定，不同 id 大概率不同', () => {
    expect(nodePosition('87fbcd52', 0)).toEqual(nodePosition('87fbcd52', 0))
    const a = JSON.stringify(nodePosition('87fbcd52', 0))
    const b = JSON.stringify(nodePosition('be29bf68', 0))
    expect(a).not.toBe(b)
  })

  it('节点绕冰体分布：壳内径大于冰体半径 + 余量，且不越出世界', () => {
    const shallow = nodePosition('87fbcd52', 0)
    const deep = nodePosition('87fbcd52', 7)
    expect(Math.abs(shallow.y - tierBandY(0))).toBeLessThanOrEqual(ABOVE_BAND_HEIGHT * 0.35 + 1)
    expect(Math.abs(deep.y - tierBandY(7))).toBeLessThanOrEqual(DIVE_BAND_HEIGHT * 0.35 + 1)
    for (const [p, t] of [[shallow, 0], [deep, 7]] as const) {
      const r = Math.hypot(p.x, p.z)
      expect(r).toBeGreaterThan(bergRadiusAt(p.y) + 10)
      expect(r).toBeLessThanOrEqual(335)
      expect(p.scale).toBeGreaterThan(0.5)
      // 水上 tier 的节点必须整体位于水面之上（cruise 才能直接点选）
      if (isTierAboveWater(t)) expect(p.y).toBeGreaterThan(WATER_Y + 2)
      else expect(p.y).toBeLessThan(WATER_Y)
    }
  })

  it('冰体轮廓：水线处躯干宽、尖端收零；水上冰峰更窄并收尖到峰顶', () => {
    expect(bergRadiusAt(0)).toBe(BERG_TOP_RADIUS)
    expect(bergRadiusAt(BERG_TIP_Y)).toBe(0)
    expect(bergRadiusAt(-9999)).toBe(0)
    expect(bergRadiusAt(BERG_PEAK_Y)).toBe(0)
    expect(bergRadiusAt(9999)).toBe(0)
    // 水线之上是冰峰：比水下的躯干窄得多
    expect(bergRadiusAt(1)).toBeLessThan(BERG_SPIRE_RADIUS)
    expect(bergRadiusAt(1)).toBeGreaterThan(BERG_SPIRE_RADIUS * 0.9)
    expect(BERG_SPIRE_RADIUS).toBeLessThan(BERG_TOP_RADIUS)
    // 单调收尖
    expect(bergRadiusAt(-60)).toBeLessThan(bergRadiusAt(-30))
    expect(bergRadiusAt(60)).toBeLessThan(bergRadiusAt(30))
  })

  it('深度与层级互逆', () => {
    expect(depthMeters(0)).toBe(0)
    expect(depthMeters(-100)).toBe(200)
    expect(depthMeters(30)).toBe(0)
    expect(tierAtY(10)).toBe(0)
    expect(tierAtY(45)).toBe(1)
    expect(tierAtY(-1)).toBe(3)
    expect(tierAtY(-30)).toBe(3)
    expect(tierAtY(-90)).toBe(4)
    expect(tierAtY(-9999)).toBe(7)
  })

  it('idSeed 为无符号 32 位', () => {
    const s = idSeed('be29bf68')
    expect(Number.isInteger(s)).toBe(true)
    expect(s).toBeGreaterThanOrEqual(0)
    expect(s).toBeLessThan(4294967296)
  })
})

import { describe, expect, it } from 'vitest'
import { BERG_SHAPE, bergRadiusAt } from './bergShape'
import { progressForTier, progressForY, sampleDivePose } from './diveTimeline'

describe('diveTimeline（滚轮螺旋下潜轨道）', () => {
  it('全程采样保持有限数值且相机不穿进冰体表面', () => {
    for (let i = 0; i <= 20; i++) {
      const p = i / 20
      const pose = sampleDivePose(p)
      expect(Number.isFinite(pose.cameraX)).toBe(true)
      expect(Number.isFinite(pose.cameraY)).toBe(true)
      expect(Number.isFinite(pose.cameraZ)).toBe(true)
      expect(Number.isFinite(pose.lookY)).toBe(true)
      const r = Math.hypot(pose.cameraX, pose.cameraZ)
      expect(r).toBeGreaterThanOrEqual(bergRadiusAt(pose.cameraY) + BERG_SHAPE.clearance)
    }
  })

  it('随进度从水上峰顶平滑潜入深海龙骨', () => {
    const top = sampleDivePose(0)
    const mid = sampleDivePose(0.5)
    const bottom = sampleDivePose(1)
    expect(top.cameraY).toBeGreaterThan(0)
    expect(top.tierIndex).toBe(0)
    expect(mid.cameraY).toBeLessThan(0)
    expect(bottom.cameraY).toBeLessThan(mid.cameraY)
    expect(bottom.tierIndex).toBe(7)
  })

  it('下潜螺旋机位绕冰山连续旋转超过两整圈', () => {
    let totalTurn = 0
    let prevAngle: number | null = null
    const steps = 160
    for (let i = 0; i <= steps; i++) {
      const pose = sampleDivePose(i / steps)
      const ang = Math.atan2(pose.cameraZ, pose.cameraX)
      if (prevAngle !== null) {
        let delta = ang - prevAngle
        if (delta > Math.PI) delta -= Math.PI * 2
        if (delta < -Math.PI) delta += Math.PI * 2
        totalTurn += delta
      }
      prevAngle = ang
    }
    expect(Math.abs(totalTurn)).toBeGreaterThan(Math.PI * 4)
  })

  it('progressForY 与 progressForTier 映射合法且钳制在 [0, 1]', () => {
    expect(progressForY(500)).toBeGreaterThanOrEqual(0)
    expect(progressForY(-500)).toBeLessThanOrEqual(1)
    expect(progressForTier(-3)).toBeGreaterThan(0)
    expect(progressForTier(99)).toBe(1)
  })
})

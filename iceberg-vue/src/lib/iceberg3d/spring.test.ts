import { describe, expect, it } from 'vitest'
import { MOTION } from './theme'
import {
  Spring3,
  createSpring,
  dampingRatio,
  isSpringSettled,
  shortestAngle,
  snapSpring,
  springOmega,
  stepSpring,
} from './spring'

describe('spring（全部动效的唯一驱动）', () => {
  it('临界阻尼：从静止出发单调收敛到目标，不过冲', () => {
    const s = createSpring(0)
    s.target = 10
    let peak = 0
    for (let i = 0; i < 240; i++) {
      stepSpring(s, MOTION.spring, 1 / 60)
      peak = Math.max(peak, s.value)
    }
    expect(s.value).toBeCloseTo(10, 6)
    expect(s.velocity).toBe(0)
    expect(peak).toBeLessThanOrEqual(10 + 1e-6)
  })

  it('起步快、收尾缓：前半程走完的位移明显大于后半程', () => {
    const s = createSpring(0)
    s.target = 1
    const half = 0.25
    let elapsed = 0
    while (elapsed < half) {
      stepSpring(s, MOTION.spring, 1 / 60)
      elapsed += 1 / 60
    }
    expect(s.value).toBeGreaterThan(0.55)
  })

  it('帧率无关：16ms×2 与 32ms×1 结果一致（解析解）', () => {
    const a = createSpring(0)
    a.target = 5
    stepSpring(a, MOTION.springCamera, 0.016)
    stepSpring(a, MOTION.springCamera, 0.016)

    const b = createSpring(0)
    b.target = 5
    stepSpring(b, MOTION.springCamera, 0.032)

    expect(a.value).toBeCloseTo(b.value, 9)
    expect(a.velocity).toBeCloseTo(b.velocity, 9)
  })

  it('可打断：改目标后从当前位置连续过渡（不重开、不跳变）', () => {
    const s = createSpring(0)
    s.target = 10
    for (let i = 0; i < 10; i++) stepSpring(s, MOTION.spring, 1 / 60)
    const velocityBefore = s.velocity
    const valueBefore = s.value
    expect(velocityBefore).toBeGreaterThan(0)

    s.target = -10
    stepSpring(s, MOTION.spring, 1 / 60)
    // 位置连续：没有瞬移，也没有回到起点重新开始
    expect(Math.abs(s.value - valueBefore)).toBeLessThan(2)
    // 速度没有被清零（补间重开会是 0）
    expect(s.velocity).not.toBe(0)
    expect(Number.isFinite(s.velocity)).toBe(true)

    for (let i = 0; i < 600; i++) stepSpring(s, MOTION.spring, 1 / 60)
    expect(s.value).toBeCloseTo(-10, 6)
    expect(s.velocity).toBe(0)
  })

  it('带初速度出发也不会发散，最终仍收敛到目标', () => {
    const s = createSpring(0)
    s.target = 0
    s.velocity = 400
    for (let i = 0; i < 600; i++) stepSpring(s, MOTION.springSnappy, 1 / 60)
    expect(s.value).toBeCloseTo(0, 6)
  })

  it('snapSpring 直落终值（减弱动效）', () => {
    const s = createSpring(0)
    s.velocity = 12
    snapSpring(s, 7)
    expect(s.value).toBe(7)
    expect(s.target).toBe(7)
    expect(s.velocity).toBe(0)
    expect(isSpringSettled(s)).toBe(true)
  })

  it('dt <= 0 不推进', () => {
    const s = createSpring(0)
    s.target = 10
    stepSpring(s, MOTION.spring, 0)
    stepSpring(s, MOTION.spring, -1)
    expect(s.value).toBe(0)
    expect(isSpringSettled(s)).toBe(false)
  })

  it('theme 的四档弹簧都贴着临界阻尼（ζ≈1）', () => {
    for (const key of ['spring', 'springCamera', 'springSnappy', 'springEstablish'] as const) {
      expect(Math.abs(dampingRatio(MOTION[key]) - 1), key).toBeLessThan(0.08)
      expect(springOmega(MOTION[key]), key).toBeGreaterThan(0)
    }
    // 开场推近最慢，指示器最快
    expect(springOmega(MOTION.springEstablish)).toBeLessThan(springOmega(MOTION.springCamera))
    expect(springOmega(MOTION.springCamera)).toBeLessThan(springOmega(MOTION.spring))
    expect(springOmega(MOTION.spring)).toBeLessThan(springOmega(MOTION.springSnappy))
  })

  it('Spring3 三分量独立收敛', () => {
    const v = new Spring3(0, 0, 0)
    v.retarget(3, -2, 5)
    for (let i = 0; i < 300; i++) v.step(MOTION.spring, 1 / 60)
    expect(v.settled()).toBe(true)
    expect(v.x.value).toBeCloseTo(3, 6)
    expect(v.y.value).toBeCloseTo(-2, 6)
    expect(v.z.value).toBeCloseTo(5, 6)

    v.snap(1, 1, 1)
    expect(v.x.value).toBe(1)
    expect(v.settled()).toBe(true)
  })

  it('shortestAngle 走最短弧线', () => {
    const TAU = Math.PI * 2
    expect(shortestAngle(0, 0.5)).toBeCloseTo(0.5, 10)
    expect(shortestAngle(0.1, TAU - 0.1)).toBeCloseTo(-0.2, 10)
    expect(shortestAngle(TAU - 0.1, 0.1)).toBeCloseTo(0.2, 10)
    expect(Math.abs(shortestAngle(0, Math.PI))).toBeCloseTo(Math.PI, 10)
    expect(Math.abs(shortestAngle(1, 1 + TAU))).toBeLessThan(1e-9)
  })
})

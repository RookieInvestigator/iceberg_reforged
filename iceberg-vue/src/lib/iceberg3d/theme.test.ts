import { describe, expect, it } from 'vitest'
import { MOTION, PALETTE, POST, STAR, THREAD, cssVars } from './theme'
import { dampingRatio } from './spring'

describe('theme（WebGL 侧设计真源）', () => {
  it('调色板：冰 / 水是冷色，强调色是站点橙', () => {
    for (const [key, value] of Object.entries(PALETTE)) {
      expect(value, key).toMatch(/^#[0-9a-f]{6}$/i)
    }
    // 冰与水：蓝 >= 红（冷色），且是低饱和的暗色
    for (const key of ['skyTop', 'skyHorizon', 'water', 'waterDeep', 'ice', 'iceDeep'] as const) {
      const hex = PALETTE[key].slice(1)
      const r = parseInt(hex.slice(0, 2), 16)
      const g = parseInt(hex.slice(2, 4), 16)
      const b = parseInt(hex.slice(4, 6), 16)
      expect(b, key).toBeGreaterThanOrEqual(r)
      expect(Math.max(r, g, b), key).toBeLessThan(60)
    }
    // 冰棱与丝线是亮冷色：比冰体亮一个量级（能在暗底上读出轮廓），且蓝 >= 红
    for (const key of ['iceEdge', 'iceRim', 'thread'] as const) {
      const hex = PALETTE[key].slice(1)
      const r = parseInt(hex.slice(0, 2), 16)
      const g = parseInt(hex.slice(2, 4), 16)
      const b = parseInt(hex.slice(4, 6), 16)
      expect(b, key).toBeGreaterThanOrEqual(r)
      // 亮度明显高于冰体体色（体色最亮通道 < 60）
      expect(Math.max(r, g, b), key).toBeGreaterThan(100)
    }
    // 强调色 = 站点 --color-accent（#ff6a06）
    expect(PALETTE.accent.toLowerCase()).toBe('#ff6a06')
    expect(PALETTE.accentBright.toLowerCase()).toBe('#ff9a3c')
  })

  it('动效：四档弹簧全部贴着临界阻尼，且开场最慢、小元素最快', () => {
    for (const key of ['spring', 'springCamera', 'springSnappy', 'springEstablish'] as const) {
      expect(Math.abs(dampingRatio(MOTION[key]) - 1), key).toBeLessThan(0.08)
    }
    const omega = (c: { stiffness: number; mass: number }) => Math.sqrt(c.stiffness / c.mass)
    expect(omega(MOTION.springEstablish)).toBeLessThan(omega(MOTION.springCamera))
    expect(omega(MOTION.springCamera)).toBeLessThan(omega(MOTION.spring))
    expect(omega(MOTION.spring)).toBeLessThan(omega(MOTION.springSnappy))
  })

  it('后处理克制：Bloom 有阈值，曝光接近 1', () => {
    expect(POST.bloomThreshold).toBeGreaterThan(0.4)
    expect(POST.bloomStrength).toBeLessThanOrEqual(0.8)
    expect(POST.bloomRadius).toBeLessThanOrEqual(0.8)
    expect(POST.exposure).toBeGreaterThan(0.9)
    expect(POST.exposure).toBeLessThan(1.3)
  })

  it('光点与丝线：尺寸有上下界，触屏命中半径更大', () => {
    expect(STAR.radiusMin).toBeGreaterThan(0.5)
    expect(STAR.radiusMax).toBeGreaterThan(STAR.radiusMin)
    expect(STAR.radiusMax).toBeLessThan(8)
    expect(STAR.pickRadiusCoarse).toBeGreaterThan(STAR.pickRadius)
    expect(THREAD.webAlpha).toBeLessThan(THREAD.focusAlpha)
    expect(THREAD.webAlpha).toBeLessThanOrEqual(0.1)
  })

  it('cssVars 只注入 WebGL 需要同步的量，且强调色与站点一致', () => {
    const vars = cssVars()
    expect(vars['--berg-accent']).toBe(PALETTE.accent)
    expect(vars['--berg-accent-bright']).toBe(PALETTE.accentBright)
    expect(vars['--berg-font-mono']).toContain('monospace')
  })
})

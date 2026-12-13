import { describe, expect, it } from 'vitest'
import { MOTION, PALETTE, POST, STAR, THREAD, cssVars } from './theme'
import { dampingRatio } from './spring'

describe('theme（极地暮色 × 哑光板岩与霜雪真源）', () => {
  it('调色板：全部为合法十六进制，冷色基调配唯一站点橙强调色', () => {
    for (const [key, value] of Object.entries(PALETTE)) {
      expect(value, key).toMatch(/^#[0-9a-f]{6}$/i)
    }
    // 天空与深海为冷色调（蓝通道 >= 红通道）
    for (const key of ['skyTop', 'skyHorizon', 'water', 'waterDeep', 'iceSlate', 'iceDeep'] as const) {
      const hex = PALETTE[key].slice(1)
      const r = parseInt(hex.slice(0, 2), 16)
      const g = parseInt(hex.slice(2, 4), 16)
      const b = parseInt(hex.slice(4, 6), 16)
      expect(b, key).toBeGreaterThanOrEqual(r)
      expect(g, key).toBeGreaterThanOrEqual(r)
    }
    // 霜雪高光明显亮于板岩暗面，形成真实体量明暗反差
    const frostMax = Math.max(
      parseInt(PALETTE.iceFrost.slice(1, 3), 16),
      parseInt(PALETTE.iceFrost.slice(3, 5), 16),
      parseInt(PALETTE.iceFrost.slice(5, 7), 16),
    )
    const slateMax = Math.max(
      parseInt(PALETTE.iceSlate.slice(1, 3), 16),
      parseInt(PALETTE.iceSlate.slice(3, 5), 16),
      parseInt(PALETTE.iceSlate.slice(5, 7), 16),
    )
    expect(frostMax).toBeGreaterThan(200)
    expect(slateMax).toBeLessThan(90)

    expect(PALETTE.accent.toLowerCase()).toBe('#ff6a06')
    expect(PALETTE.accentBright.toLowerCase()).toBe('#ff9a3c')
  })

  it('动效：弹簧均贴近临界阻尼，且开场最沉稳、小元素最快', () => {
    for (const key of ['spring', 'springCamera', 'springSnappy', 'springEstablish', 'springScroll'] as const) {
      expect(Math.abs(dampingRatio(MOTION[key]) - 1), key).toBeLessThan(0.08)
    }
    const omega = (c: { stiffness: number; mass: number }) => Math.sqrt(c.stiffness / c.mass)
    expect(omega(MOTION.springEstablish)).toBeLessThan(omega(MOTION.springCamera))
    expect(omega(MOTION.springCamera)).toBeLessThan(omega(MOTION.springScroll))
    expect(omega(MOTION.springScroll)).toBeLessThan(omega(MOTION.spring))
    expect(omega(MOTION.spring)).toBeLessThan(omega(MOTION.springSnappy))
  })

  it('无全屏泛光干扰：Bloom 已彻底关闭，曝光贴近 1', () => {
    expect(POST.bloomStrength).toBe(0)
    expect(POST.exposure).toBeGreaterThan(0.9)
    expect(POST.exposure).toBeLessThan(1.2)
  })

  it('空间标点与丝线：常态零底网，标点尺寸克制且触屏更易点', () => {
    expect(STAR.radiusMin).toBeGreaterThan(1)
    expect(STAR.radiusMax).toBeGreaterThan(STAR.radiusMin)
    expect(STAR.radiusMax).toBeLessThan(6)
    expect(STAR.pickRadiusCoarse).toBeGreaterThan(STAR.pickRadius)
    expect(THREAD.webAlpha).toBe(0)
    expect(THREAD.focusAlpha).toBeGreaterThan(0.4)
  })

  it('cssVars 注入与站点一致的强调色与等宽字体栈', () => {
    const vars = cssVars()
    expect(vars['--berg-accent']).toBe(PALETTE.accent)
    expect(vars['--berg-accent-bright']).toBe(PALETTE.accentBright)
    expect(vars['--berg-font-mono']).toContain('monospace')
  })
})

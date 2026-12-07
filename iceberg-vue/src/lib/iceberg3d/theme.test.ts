import { describe, expect, it } from 'vitest'
import { ENV, HUD, MOTION, PALETTE, cssVars, lerpEnv, mixHex } from './theme'
import { createEnvState, deepenEnv, depthRatio, lerpEnvInto } from './env'
import { DIVE_FLOOR_Y } from './diveLayout'
import { dampingRatio } from './spring'

describe('theme（唯一设计真源）', () => {
  it('单色冷白 + 唯一强调色：全场景没有第二种色相', () => {
    for (const [key, value] of Object.entries(PALETTE)) {
      expect(value, key).toMatch(/^(#[0-9a-f]{6}|rgba\([^)]*\))$/i)
    }

    for (const [key, value] of Object.entries(PALETTE)) {
      if (!value.startsWith('#')) continue
      const hex = value.slice(1)
      const r = parseInt(hex.slice(0, 2), 16)
      const g = parseInt(hex.slice(2, 4), 16)
      const b = parseInt(hex.slice(4, 6), 16)
      // 冷色：蓝 ≥ 红（禁止暖色相 / 彩虹）
      expect(b, key).toBeGreaterThanOrEqual(r)
      const spread = Math.max(r, g, b) - Math.min(r, g, b)
      if (key === 'accent') expect(spread, key).toBeGreaterThan(60)
      else expect(spread, key).toBeLessThan(40)
    }

    // 半透明条目只能是 ink（冷白）或 accent 的透明度变体
    for (const [key, value] of Object.entries(PALETTE)) {
      if (!value.startsWith('rgba')) continue
      expect(value, key).toMatch(/^rgba\((243, 245, 247|143, 211, 255), /)
    }
  })

  it('环境预设克制：没有光柱 / 颗粒，Bloom ≤ 0.2、颗粒 ≤ 0.022、暗角 ≤ 0.22', () => {
    for (const preset of [ENV.cruise, ENV.dive]) {
      expect(preset.beamIntensity).toBe(0)
      expect(preset.particles).toBe(0)
      expect(preset.bloomStrength).toBeLessThanOrEqual(0.2)
      expect(preset.grain).toBeLessThanOrEqual(0.022)
      expect(preset.vignette).toBeLessThanOrEqual(0.22)
    }
    // 水下更暗、更浓（深度只靠雾与亮度表达）
    expect(ENV.dive.fogDensity).toBeGreaterThan(ENV.cruise.fogDensity)
    expect(ENV.dive.sunIntensity).toBeLessThan(ENV.cruise.sunIntensity)
  })

  it('lerpEnv 端点等于预设，中点连续', () => {
    // 端点：数值字段用 closeTo（x + (y-x)*k 在 k=1 时有浮点尾差），颜色字段忽略大小写
    for (const [t, preset] of [[0, ENV.cruise], [1, ENV.dive]] as const) {
      const env = lerpEnv(t)
      for (const [key, value] of Object.entries(preset)) {
        if (typeof value === 'number') expect(env[key as keyof typeof env], key).toBeCloseTo(value, 10)
        else expect(String(env[key as keyof typeof env]).toLowerCase(), key).toBe(value.toLowerCase())
      }
    }
    expect(lerpEnv(-3).underwater).toBe(0)
    expect(lerpEnv(9).underwater).toBe(1)

    const mid = lerpEnv(0.5)
    expect(mid.underwater).toBe(0.5)
    expect(mid.fogDensity).toBeCloseTo((ENV.cruise.fogDensity + ENV.dive.fogDensity) / 2, 10)
    expect(mid.bloomStrength).toBeCloseTo((ENV.cruise.bloomStrength + ENV.dive.bloomStrength) / 2, 10)
    expect(mid.exposure).toBeCloseTo((ENV.cruise.exposure + ENV.dive.exposure) / 2, 10)
  })

  it('mixHex 端点稳定且输出 6 位十六进制', () => {
    expect(mixHex('#000000', '#ffffff', 0)).toBe('#000000')
    expect(mixHex('#000000', '#ffffff', 1)).toBe('#ffffff')
    expect(mixHex('#000000', '#ffffff', 0.5)).toBe('#808080')
    expect(mixHex('#0b2a3f', '#cfefff', 0.25)).toMatch(/^#[0-9a-f]{6}$/)
    expect(mixHex('#fff', '#000', 0.5)).toBe('#808080')
  })

  it('动效只有 fast / base / slow 三档且递增，弹簧全部贴着临界阻尼', () => {
    expect(MOTION.fast).toBeLessThan(MOTION.base)
    expect(MOTION.base).toBeLessThan(MOTION.slow)
    expect(MOTION.ease).toMatch(/cubic-bezier/)
    for (const key of ['spring', 'springCamera', 'springSnappy', 'springEstablish'] as const) {
      const ratio = dampingRatio(MOTION[key])
      expect(Math.abs(ratio - 1), key).toBeLessThan(0.08)
    }
  })

  it('cssVars 覆盖全部调色板与动效令牌', () => {
    const vars = cssVars()
    for (const key of Object.keys(PALETTE)) {
      if (key === 'hair') expect(vars['--berg-hairline']).toBe(PALETTE.hair)
      else expect(vars[`--berg-${key}`]).toBeDefined()
    }
    // --berg-hair 只表示发丝线宽度（1px），颜色走 --berg-hairline / --berg-hairStrong
    expect(vars['--berg-hair']).toBe(`${HUD.hair}px`)
    expect(vars['--berg-dur-slow']).toBe(`${MOTION.slow}ms`)
    expect(vars['--berg-ease']).toBe(MOTION.ease)
  })
})

describe('env（零分配插值 + 深度调制）', () => {
  it('lerpEnvInto 与 theme.lerpEnv 数值一致', () => {
    const out = createEnvState()
    for (const t of [0, 0.13, 0.5, 0.77, 1]) {
      const ref = lerpEnv(t)
      const got = lerpEnvInto(t, out)
      expect(got).toEqual(ref)
    }
  })

  it('lerpEnvInto 复用同一个对象（不产生新引用）', () => {
    const out = createEnvState()
    expect(lerpEnvInto(1, out)).toBe(out)
    expect(out.underwater).toBe(1)
    expect(lerpEnvInto(0, out)).toBe(out)
    expect(out.underwater).toBe(0)
  })

  it('depthRatio：水面 0、海床 1、水面之上恒为 0', () => {
    expect(depthRatio(0)).toBe(0)
    expect(depthRatio(40)).toBe(0)
    expect(depthRatio(DIVE_FLOOR_Y)).toBe(1)
    expect(depthRatio(DIVE_FLOOR_Y * 2)).toBe(1)
    expect(depthRatio(DIVE_FLOOR_Y / 2)).toBeCloseTo(0.5, 10)
  })

  it('deepenEnv：k=0 是恒等变换，越深雾越浓越暗（只改亮度与雾）', () => {
    const out = createEnvState()
    const base = lerpEnv(1)
    expect(deepenEnv(base, 0, out)).toEqual(base)

    const shallow = deepenEnv(base, 0.1, createEnvState())
    const deep = deepenEnv(base, 1, createEnvState())
    expect(deep.fogDensity).toBeGreaterThan(shallow.fogDensity)
    expect(deep.sunIntensity).toBeLessThan(shallow.sunIntensity)
    expect(deep.ambientIntensity).toBeLessThan(shallow.ambientIntensity)
    expect(deep.vignette).toBeGreaterThanOrEqual(shallow.vignette)
    // 深度调制不改水下比例，也不改颗粒/曝光（保持预设连续）
    expect(deep.underwater).toBe(base.underwater)
    expect(deep.exposure).toBe(base.exposure)
    expect(deep.particles).toBe(base.particles)
    expect(deep.beamIntensity).toBe(0)
  })

  it('deepenEnv 可以原地写入（out === env）', () => {
    const state = lerpEnv(1)
    const expected = deepenEnv(lerpEnv(1), 0.6, createEnvState())
    deepenEnv(state, 0.6, state)
    expect(state).toEqual(expected)
  })
})

import { describe, expect, it } from 'vitest'
import { ENV, MOTION, PALETTE, cssVars, lerpEnv, mixHex } from './theme'
import { createEnvState, deepenEnv, depthRatio, lerpEnvInto } from './env'
import { DIVE_FLOOR_Y } from './diveLayout'

describe('theme（唯一设计真源）', () => {
  it('色彩只有深渊 / 冰 / 琥珀三族，全部是 #rrggbb 或 rgba', () => {
    for (const [key, value] of Object.entries(PALETTE)) {
      expect(value, key).toMatch(/^(#[0-9a-f]{6}|rgba\([^)]*\))$/i)
    }
    // 禁止霓虹紫 / 彩虹：蓝绿通道必须大于红通道（琥珀除外）
    const cool = ['abyss', 'abyssDeep', 'water', 'waterDeep', 'ice', 'iceMid', 'iceDeep', 'beam'] as const
    for (const key of cool) {
      const hex = PALETTE[key].replace('#', '')
      const r = parseInt(hex.slice(0, 2), 16)
      const b = parseInt(hex.slice(4, 6), 16)
      expect(b, key).toBeGreaterThan(r)
    }
    const amber = PALETTE.amber.replace('#', '')
    expect(parseInt(amber.slice(0, 2), 16)).toBeGreaterThan(parseInt(amber.slice(4, 6), 16))
  })

  it('lerpEnv 端点等于预设，中点连续', () => {
    // 端点：数值字段用 closeTo（x + (y-x)*k 在 k=1 时有浮点尾差），颜色字段严格相等
    for (const [t, preset] of [[0, ENV.cruise], [1, ENV.dive]] as const) {
      const env = lerpEnv(t)
      for (const [key, value] of Object.entries(preset)) {
        if (typeof value === 'number') expect(env[key as keyof typeof env], key).toBeCloseTo(value, 10)
        else expect(env[key as keyof typeof env], key).toBe(value)
      }
    }
    expect(lerpEnv(-3).underwater).toBe(0)
    expect(lerpEnv(9).underwater).toBe(1)

    const mid = lerpEnv(0.5)
    expect(mid.underwater).toBe(0.5)
    expect(mid.fogDensity).toBeCloseTo((ENV.cruise.fogDensity + ENV.dive.fogDensity) / 2, 10)
    expect(mid.bloomStrength).toBeCloseTo((ENV.cruise.bloomStrength + ENV.dive.bloomStrength) / 2, 10)
    expect(mid.beamIntensity).toBeCloseTo(ENV.dive.beamIntensity / 2, 10)
    // 水上不下潜时：光柱与浮游颗粒必须为 0
    expect(ENV.cruise.beamIntensity).toBe(0)
    expect(ENV.cruise.particles).toBe(0)
    expect(ENV.dive.beamIntensity).toBeGreaterThan(0)
    expect(ENV.dive.particles).toBeGreaterThan(0)
  })

  it('mixHex 端点稳定且输出 6 位十六进制', () => {
    expect(mixHex('#000000', '#ffffff', 0)).toBe('#000000')
    expect(mixHex('#000000', '#ffffff', 1)).toBe('#ffffff')
    expect(mixHex('#000000', '#ffffff', 0.5)).toBe('#808080')
    expect(mixHex('#0b2a3f', '#cfefff', 0.25)).toMatch(/^#[0-9a-f]{6}$/)
    expect(mixHex('#fff', '#000', 0.5)).toBe('#808080')
  })

  it('动效只有 fast / base / slow 三档且递增', () => {
    expect(MOTION.fast).toBeLessThan(MOTION.base)
    expect(MOTION.base).toBeLessThan(MOTION.slow)
    expect(MOTION.ease).toMatch(/cubic-bezier/)
  })

  it('cssVars 覆盖全部调色板与动效令牌', () => {
    const vars = cssVars()
    for (const key of Object.keys(PALETTE)) expect(vars[`--berg-${key}`]).toBeDefined()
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

  it('deepenEnv：k=0 是恒等变换，越深雾越浓越暗', () => {
    const out = createEnvState()
    const base = lerpEnv(1)
    expect(deepenEnv(base, 0, out)).toEqual(base)

    const shallow = deepenEnv(base, 0.1, createEnvState())
    const deep = deepenEnv(base, 1, createEnvState())
    expect(deep.fogDensity).toBeGreaterThan(shallow.fogDensity)
    expect(deep.sunIntensity).toBeLessThan(shallow.sunIntensity)
    expect(deep.ambientIntensity).toBeLessThan(shallow.ambientIntensity)
    expect(deep.beamIntensity).toBeLessThan(shallow.beamIntensity)
    expect(deep.vignette).toBeGreaterThanOrEqual(shallow.vignette)
    // 深度调制不改水下比例，也不改颗粒/曝光（保持预设连续）
    expect(deep.underwater).toBe(base.underwater)
    expect(deep.exposure).toBe(base.exposure)
    expect(deep.particles).toBe(base.particles)
  })
})

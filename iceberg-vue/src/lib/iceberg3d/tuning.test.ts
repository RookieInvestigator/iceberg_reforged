import { describe, expect, it } from 'vitest'
import { buildBergBlocks } from './bergBlocks'
import { createBergShape } from './bergShape'
import {
  BERG_PARAM_GROUPS,
  BERG_PARAM_SPECS,
  BERG_PRESETS,
  DEFAULT_BERG_PARAMS,
  clampBergParams,
  countModifiedParams,
  isParamModified,
} from './tuning'

describe('3D 冰山参数调节器真源', () => {
  it('至少包含 45 个可调参数且全部归属于有效分组', () => {
    expect(BERG_PARAM_SPECS.length).toBeGreaterThanOrEqual(45)
    expect(BERG_PARAM_SPECS.length).toBe(53)
    expect(BERG_PRESETS.length).toBeGreaterThanOrEqual(5)
    const keys = new Set(BERG_PARAM_SPECS.map((s) => s.key))
    expect(keys.size).toBe(BERG_PARAM_SPECS.length)

    const groupIds = new Set(BERG_PARAM_GROUPS.map((g) => g.id))
    for (const spec of BERG_PARAM_SPECS) {
      expect(groupIds.has(spec.group)).toBe(true)
      expect(spec.key in DEFAULT_BERG_PARAMS).toBe(true)
      if (spec.type === 'number') {
        expect(spec.min).toBeLessThan(spec.max)
        expect(spec.step).toBeGreaterThan(0)
        const defVal = Number(DEFAULT_BERG_PARAMS[spec.key])
        expect(defVal).toBeGreaterThanOrEqual(spec.min)
        expect(defVal).toBeLessThanOrEqual(spec.max)
      }
    }
  })

  it('所有预设参数均在允许区间内且默认无修改项', () => {
    expect(countModifiedParams(DEFAULT_BERG_PARAMS)).toBe(0)
    for (const preset of BERG_PRESETS) {
      const clamped = clampBergParams(preset.params)
      expect(clamped).toEqual({
        ...preset.params,
        frostColor: preset.params.frostColor.toUpperCase(),
        bodyColor: preset.params.bodyColor.toUpperCase(),
        slateColor: preset.params.slateColor.toUpperCase(),
        rimColor: preset.params.rimColor.toUpperCase(),
        waterColor: preset.params.waterColor.toUpperCase(),
        waterDeepColor: preset.params.waterDeepColor.toUpperCase(),
      })
    }
  })

  it('越界数值会被钳位，非法颜色会被忽略', () => {
    const out = clampBergParams({
      roughness: 99,
      keyAzimuth: -999,
      peakHeight: 500,
      frostColor: 'not-a-color',
    })
    expect(out.roughness).toBe(1.0)
    expect(out.keyAzimuth).toBe(-180)
    expect(out.peakHeight).toBe(224)
    expect(out.frostColor).toBe(DEFAULT_BERG_PARAMS.frostColor)
    expect(isParamModified(out, 'roughness')).toBe(true)
    expect(isParamModified(out, 'peakHeight')).toBe(true)
    expect(isParamModified(out, 'frostColor')).toBe(false)
  })

  it('极端形态参数重建块面无 NaN 且保持有效包络', () => {
    const extremeShape = createBergShape({
      peakHeight: 220,
      topRadius: 112,
      keelMaxRadius: 158,
      spireLean: 24,
      cleavageDepth: 1.7,
    })
    const blocks = buildBergBlocks(20260801, extremeShape)
    expect(blocks.length).toBeGreaterThan(1500)
    for (let i = 0; i < 40; i++) {
      const b = blocks[i]
      expect(Number.isFinite(b.centroid[0])).toBe(true)
      expect(Number.isFinite(b.centroid[1])).toBe(true)
      expect(Number.isFinite(b.centroid[2])).toBe(true)
      expect(b.positions.length).toBeGreaterThanOrEqual(9)
      for (let k = 0; k < b.positions.length; k++) {
        expect(Number.isFinite(b.positions[k])).toBe(true)
      }
    }
  })
})

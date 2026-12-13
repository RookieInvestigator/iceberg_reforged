import { describe, expect, it } from 'vitest'
import { computeFocalTitleLayout, splitRenderTokens, titleOpticalCols } from './mirror'

describe('mirror & title layout helpers', () => {
  it('applies optical punctuation squeeze weights for CJK titles', () => {
    expect(titleOpticalCols('猫脸老太太')).toBe(5)
    const squeezed = titleOpticalCols('《推背图》・缺失的四象')
    expect(squeezed).toBeLessThan(11)
    expect(squeezed).toBeGreaterThan(8.5)
  })

  it('maximizes width within proportional max font sizes across 1-4 lines', () => {
    const shortDesktop = computeFocalTitleLayout('猫脸老太太', 1919, 873)
    expect(shortDesktop.lines).toBe(1)
    expect(shortDesktop.fontSize).toBeGreaterThanOrEqual(195)

    const medDesktop = computeFocalTitleLayout('《推背图》・缺失的四象', 1919, 873)
    expect(medDesktop.lines).toBe(1)
    expect(medDesktop.fontSize).toBeGreaterThanOrEqual(170)

    const long1 = computeFocalTitleLayout('沧海桑田为三海平原之记忆·大洪水神话来自于大理冰期', 1919, 873)
    expect(long1.lines).toBe(2)
    expect(long1.fontSize).toBeGreaterThanOrEqual(130)
    expect(long1.maxWidth).toBeGreaterThan(1650)

    const long2 = computeFocalTitleLayout('禹征三苗 = 屈家岭-石家河文化北上征服仰韶和大汶口晚期', 1919, 873)
    expect(long2.lines).toBe(2)
    expect(long2.fontSize).toBeGreaterThanOrEqual(120)

    const longLaptop = computeFocalTitleLayout('禹征三苗 = 屈家岭-石家河文化北上征服仰韶和大汶口晚期', 1440, 900)
    expect(longLaptop.lines).toBe(3)
    expect(longLaptop.fontSize).toBeGreaterThanOrEqual(120)

    const longMobile = computeFocalTitleLayout('沧海桑田为三海平原之记忆·大洪水神话来自于大理冰期', 390, 844)
    expect(longMobile.lines).toBe(3)
    expect(longMobile.fontSize).toBeGreaterThanOrEqual(38)
  })

  it('preserves mirror tokens while squeezing surrounding punctuation', () => {
    const tokens = splitRenderTokens('《廻戮戈》', true)
    expect(tokens).toEqual([
      { text: '《', mirror: false, squeeze: 'open' },
      { text: '廻戮戈', mirror: true },
      { text: '》', mirror: false, squeeze: 'close' },
    ])
  })
})

import { describe, expect, it } from 'vitest'
import { BLOCK_COLS, buildBergBlocks } from './bergBlocks'
import { BERG_SHAPE, bergHeightAt, bergSurfaceRadiusAt } from './bergShape'

describe('bergBlocks（多面体碎冰块阵）', () => {
  const blocks = buildBergBlocks()

  it('生成覆盖 8 个深度层级的实心楔形块阵，无穿模、翻面或 NaN', () => {
    expect(blocks.length).toBeGreaterThanOrEqual(BLOCK_COLS * 18)
    const tiers = new Set<number>()
    for (const b of blocks) {
      tiers.add(b.tierIndex)
      expect(b.positions.length).toBeGreaterThanOrEqual(24 * 3)
      expect(b.positions.length).toBe(b.normals.length)
      expect(b.positions.length).toBe(b.restPos.length)
      expect(b.positions.length).toBe(b.restNorm.length)

      let vol6 = 0
      for (let i = 0; i < b.restPos.length; i += 9) {
        const ax = b.restPos[i]
        const ay = b.restPos[i + 1]
        const az = b.restPos[i + 2]
        const bx = b.restPos[i + 3]
        const by = b.restPos[i + 4]
        const bz = b.restPos[i + 5]
        const cx = b.restPos[i + 6]
        const cy = b.restPos[i + 7]
        const cz = b.restPos[i + 8]
        vol6 += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)
      }
      expect(vol6).toBeGreaterThan(0)

      let nonFinite = 0
      for (let i = 0; i < b.positions.length; i++) {
        if (!Number.isFinite(b.positions[i]) || !Number.isFinite(b.restPos[i])) nonFinite++
      }
      expect(nonFinite).toBe(0)

      let protrusions = 0
      for (let i = 0; i < b.restPos.length; i += 3) {
        const x = b.restPos[i]
        const y = b.restPos[i + 1]
        const z = b.restPos[i + 2]
        if (y > 2) {
          if (y > bergHeightAt(x, z) + 0.5) protrusions++
        } else if (y < -5) {
          if (Math.hypot(x, z) > bergSurfaceRadiusAt(y, Math.atan2(z, x)) + 4.5) protrusions++
        }
      }
      expect(protrusions).toBe(0)
      expect(b.centroid[1]).toBeGreaterThanOrEqual(BERG_SHAPE.floorY - 10)
      expect(b.centroid[1]).toBeLessThanOrEqual(BERG_SHAPE.peakY + 2)
    }
    expect(tiers.size).toBe(8)
  })

  it('同一种子确定性一致', () => {
    const again = buildBergBlocks()
    expect(again.length).toBe(blocks.length)
    expect(again[0].centroid).toEqual(blocks[0].centroid)
    expect(Array.from(again[12].positions)).toEqual(Array.from(blocks[12].positions))
  })
})

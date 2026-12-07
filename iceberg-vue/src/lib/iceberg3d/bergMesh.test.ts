import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import {
  BERG_RADIAL,
  FEATURE_EDGE_ANGLE_DEG,
  buildBergMesh,
} from './bergMesh'
import { BERG_SHAPE, bergHeightAt, bergSummit, bergSurfaceRadiusAt } from './bergShape'

const mesh = buildBergMesh()

/** 三角形面积 */
function area(t: number): number {
  const p = mesh.positions
  const o = t * 9
  const ux = p[o + 3] - p[o]
  const uy = p[o + 4] - p[o + 1]
  const uz = p[o + 5] - p[o + 2]
  const vx = p[o + 6] - p[o]
  const vy = p[o + 7] - p[o + 1]
  const vz = p[o + 8] - p[o + 2]
  return 0.5 * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx)
}

describe('bergMesh（冰体网格）', () => {
  it('是一整块封闭网格：每条棱恰好属于两个三角形', () => {
    expect(mesh.triangleCount).toBeGreaterThan(800)
    // 封闭流形：三角形数 × 3 = 棱数 × 2
    expect(mesh.edgeCount * 2).toBe(mesh.triangleCount * 3)
    expect(mesh.positions.length).toBe(mesh.triangleCount * 9)
    expect(mesh.bary.length).toBe(mesh.triangleCount * 9)
    expect(mesh.edges.length).toBe(mesh.triangleCount * 9)
  })

  it('水上水下是同一块连续网格：水线处有一整环 y=0 的顶点，没有硬台阶', () => {
    let onWaterline = 0
    let maxEdge = 0
    let edgesUp = 0
    let edgesDown = 0
    let flatAtWaterline = 0
    const p = mesh.positions
    const yOf = (i: number) => p[i * 3 + 1]
    for (let t = 0; t < mesh.triangleCount; t++) {
      const base = t * 3
      const ys = [yOf(base), yOf(base + 1), yOf(base + 2)]
      if (ys.every((y) => Math.abs(y) < 1e-4)) flatAtWaterline++
      for (let v = 0; v < 3; v++) {
        if (Math.abs(ys[v]) < 1e-4) onWaterline++
        const a = t * 9 + v * 3
        const b = t * 9 + ((v + 1) % 3) * 3
        maxEdge = Math.max(maxEdge, Math.hypot(p[a] - p[b], p[a + 1] - p[b + 1], p[a + 2] - p[b + 2]))
        // 水线环同时向上、向下连着相邻的环（两侧共用一整圈顶点）
        const ya = ys[v]
        const yb = ys[(v + 1) % 3]
        if (Math.abs(ya) < 1e-4 && yb > 1e-4) edgesUp++
        if (Math.abs(ya) < 1e-4 && yb < -1e-4) edgesDown++
      }
    }
    expect(onWaterline).toBeGreaterThanOrEqual(BERG_RADIAL)
    expect(edgesUp).toBeGreaterThanOrEqual(BERG_RADIAL)
    expect(edgesDown).toBeGreaterThanOrEqual(BERG_RADIAL)
    // 没有任何「水线处的封口面」
    expect(flatAtWaterline).toBe(0)
    expect(maxEdge).toBeLessThan(110)
  })

  it('顶点在形体函数上：峰顶在 peakY，海床是钝底', () => {
    let yMax = -Infinity
    let yMin = Infinity
    for (let i = 1; i < mesh.positions.length; i += 3) {
      yMax = Math.max(yMax, mesh.positions[i])
      yMin = Math.min(yMin, mesh.positions[i])
    }
    expect(yMax).toBeGreaterThan(BERG_SHAPE.peakY - 1.5)
    expect(yMax).toBeLessThanOrEqual(BERG_SHAPE.peakY + 0.5)
    expect(yMin).toBeLessThan(BERG_SHAPE.floorY)
    expect(yMin).toBeGreaterThan(BERG_SHAPE.floorY - 12)
    // 峰顶顶点就是高度场的最高点
    const summit = bergSummit()
    expect(bergHeightAt(summit.x, summit.z)).toBeGreaterThan(BERG_SHAPE.peakY - 1)
    // 海床那一环仍然是钝的（不是针尖）
    const bottom = bergSurfaceRadiusAt(BERG_SHAPE.floorY, 0)
    expect(bottom).toBeGreaterThan(20)
  })

  it('去经纬化：三角面大小不一', () => {
    const areas: number[] = []
    for (let t = 0; t < mesh.triangleCount; t++) areas.push(area(t))
    const min = Math.min(...areas)
    const max = Math.max(...areas)
    expect(min).toBeGreaterThan(0)
    // 最大 / 最小面积差一个数量级以上：不是规整的经纬三角格
    expect(max / min).toBeGreaterThan(20)
    const sorted = [...areas].sort((a, b) => a - b)
    const median = sorted[sorted.length >> 1]
    expect(sorted[0]).toBeLessThan(median * 0.2)
    expect(sorted[sorted.length - 1]).toBeGreaterThan(median * 3)
  })

  it('棱线只画特征棱：数量是全部棱的一小部分，且每条只由一侧三角形画', () => {
    expect(FEATURE_EDGE_ANGLE_DEG).toBeGreaterThanOrEqual(20)
    expect(FEATURE_EDGE_ANGLE_DEG).toBeLessThanOrEqual(35)
    expect(mesh.featureEdgeCount).toBeGreaterThan(mesh.edgeCount * 0.05)
    expect(mesh.featureEdgeCount).toBeLessThan(mesh.edgeCount * 0.5)
    // 展开后：每条特征棱只在一个三角形上置位（不叠成 2px）
    let flagged = 0
    for (let t = 0; t < mesh.triangleCount; t++) {
      for (let slot = 0; slot < 3; slot++) {
        if (mesh.edges[t * 9 + slot] > 0.5) flagged++
      }
      // 同一个三角形的三个顶点带同一份标记（aEdge 是逐顶点属性）
      expect(mesh.edges[t * 9]).toBe(mesh.edges[t * 9 + 3])
      expect(mesh.edges[t * 9]).toBe(mesh.edges[t * 9 + 6])
    }
    expect(flagged).toBe(mesh.featureEdgeCount)
  })

  it('平面着色用的重心坐标合法（每个顶点只在自己那一维为 1）', () => {
    for (let t = 0; t < mesh.triangleCount; t++) {
      const o = t * 9
      for (let v = 0; v < 3; v++) {
        const b = mesh.bary.slice(o + v * 3, o + v * 3 + 3)
        expect(b[v]).toBe(1)
        expect(b[(v + 1) % 3]).toBe(0)
        expect(b[(v + 2) % 3]).toBe(0)
      }
    }
  })

  it('水下顶点落在龙骨表面上（与节点壳层用的是同一个函数）', () => {
    let checked = 0
    for (let i = 0; i < mesh.positions.length; i += 3) {
      const y = mesh.positions[i + 1]
      if (y > BERG_SHAPE.waterY || y < BERG_SHAPE.floorY) continue
      const theta = Math.atan2(mesh.positions[i + 2], mesh.positions[i])
      const r = Math.hypot(mesh.positions[i], mesh.positions[i + 2])
      const expected = bergSurfaceRadiusAt(y, theta)
      expect(Math.abs(r - expected)).toBeLessThan(1e-3)
      checked++
    }
    expect(checked).toBeGreaterThan(200)
  })

  it('同一份种子得到同一座冰山（确定性）', () => {
    const again = buildBergMesh()
    expect(again.triangleCount).toBe(mesh.triangleCount)
    expect(Array.from(again.positions.slice(0, 90))).toEqual(Array.from(mesh.positions.slice(0, 90)))
    expect(again.featureEdgeCount).toBe(mesh.featureEdgeCount)
  })

  it('几何可以交给 three 直接使用（顶点有限、无 NaN）', () => {
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(mesh.positions, 3))
    geo.computeBoundingSphere()
    expect(Number.isFinite(geo.boundingSphere!.radius)).toBe(true)
    for (let i = 0; i < mesh.positions.length; i++) {
      expect(Number.isFinite(mesh.positions[i])).toBe(true)
    }
  })
})

import { describe, expect, it } from 'vitest'
import {
  computeBergLayout,
  idSeed,
  normalizeWeight,
  radialRangeAt,
  surfaceRadiusAt,
  type LayoutNodeInput,
} from './bergLayout'
import { BERG_SHAPE, bergSurfaceRadiusAt, tierBandY } from './bergShape'

/** 造一张小图：n 个节点，链式相连 + 少量跨链边 */
function makeGraph(n: number, linksPerNode = 3): LayoutNodeInput[] {
  const nodes: LayoutNodeInput[] = []
  for (let i = 0; i < n; i++) {
    const links: Array<{ target: string; weight: number }> = []
    for (let k = 1; k <= linksPerNode; k++) {
      const j = (i + k) % n
      links.push({ target: `n${j}`, weight: 10 - k })
    }
    nodes.push({ id: `n${i}`, tier: i % 8, links })
  }
  return nodes
}

describe('bergLayout（构建期力导向落位）', () => {
  it('空输入返回空数组', () => {
    expect(computeBergLayout([])).toEqual([])
  })

  it('idSeed 为无符号 32 位且稳定', () => {
    const s = idSeed('87fbcd52')
    expect(Number.isInteger(s)).toBe(true)
    expect(s).toBeGreaterThanOrEqual(0)
    expect(s).toBeLessThan(4294967296)
    expect(idSeed('87fbcd52')).toBe(s)
    expect(idSeed('be29bf68')).not.toBe(s)
  })

  it('normalizeWeight：最大度为 1、孤立点为 0、单调', () => {
    const w = normalizeWeight([0, 1, 4, 16])
    expect(w[0]).toBe(0)
    expect(w[3]).toBe(1)
    expect(w[1]).toBeCloseTo(0.25, 6)
    expect(w[2]).toBeCloseTo(0.5, 6)
    // 全 0 不产生 NaN
    expect([...normalizeWeight([0, 0])]).toEqual([0, 0])
  })

  it('确定性：同一输入两次运行坐标完全一致', () => {
    const graph = makeGraph(60)
    const a = computeBergLayout(graph, { ticks: 60 })
    const b = computeBergLayout(graph, { ticks: 60 })
    expect(a).toEqual(b)
  })

  it('每个节点都落在合法区间：高度在层级带内、半径在 [真实表面 + 净空, 真实表面 + 净空 + 跨度]', () => {
    const graph = makeGraph(240)
    const out = computeBergLayout(graph, { ticks: 120 })
    expect(out).toHaveLength(graph.length)
    const ids = new Set(out.map((o) => o.id))
    expect(ids.size).toBe(graph.length)
    const tierOf = new Map(graph.map((g) => [g.id, g.tier]))

    for (const nd of out) {
      expect(Number.isFinite(nd.x)).toBe(true)
      expect(Number.isFinite(nd.y)).toBe(true)
      expect(Number.isFinite(nd.z)).toBe(true)
      const r = Math.hypot(nd.x, nd.z)
      const theta = Math.atan2(nd.z, nd.x)
      // 与收尾钳制同源：真实表面 + 净空为下界，跨度为宽度
      const minR = bergSurfaceRadiusAt(nd.y, theta) + BERG_SHAPE.clearance
      const span = nd.y > BERG_SHAPE.waterY ? BERG_SHAPE.aboveSpan : BERG_SHAPE.belowSpan
      expect(r).toBeGreaterThanOrEqual(minR - 1e-6)
      expect(r).toBeLessThanOrEqual(minR + span + 1e-6)
      // 高度在该 tier 的带内
      const t = tierOf.get(nd.id)!
      const center = tierBandY(t)
      const half = (t < BERG_SHAPE.aboveTiers ? BERG_SHAPE.aboveBand : BERG_SHAPE.belowBand) / 2
      expect(nd.y).toBeGreaterThanOrEqual(center - half - 1e-6)
      expect(nd.y).toBeLessThanOrEqual(center + half + 1e-6)
      // 高度在形体允许的范围内
      expect(nd.y).toBeGreaterThanOrEqual(BERG_SHAPE.minY)
      expect(nd.y).toBeLessThanOrEqual(BERG_SHAPE.maxY)
    }
  })

  it('层级决定深度：tier 越深 y 越低（水上 / 水下不串层）', () => {
    const graph = makeGraph(240)
    const out = computeBergLayout(graph, { ticks: 120 })
    const tierOf = new Map(graph.map((g) => [g.id, g.tier]))
    const byTier = new Map<number, number[]>()
    for (const nd of out) {
      const t = tierOf.get(nd.id)!
      const list = byTier.get(t)
      if (list) list.push(nd.y)
      else byTier.set(t, [nd.y])
    }
    const meanY = (t: number) => byTier.get(t)!.reduce((a, b) => a + b, 0) / byTier.get(t)!.length
    for (let t = 1; t < 8; t++) expect(meanY(t)).toBeLessThan(meanY(t - 1))
    // 水上 tier 全在水面之上、水下 tier 全在水面之下
    for (const nd of out) {
      const t = tierOf.get(nd.id)!
      if (t < BERG_SHAPE.aboveTiers) expect(nd.y).toBeGreaterThan(BERG_SHAPE.waterY)
      else expect(nd.y).toBeLessThan(BERG_SHAPE.waterY)
    }
  })

  it('节点永不嵌进冰体：半径不小于该高度任何方位的真实表面 + 净空', () => {
    const graph = makeGraph(160)
    const out = computeBergLayout(graph, { ticks: 100 })
    for (const nd of out) {
      const r = Math.hypot(nd.x, nd.z)
      const theta = Math.atan2(nd.z, nd.x)
      const surface = bergSurfaceRadiusAt(nd.y, theta)
      expect(r).toBeGreaterThanOrEqual(surface + BERG_SHAPE.clearance - 1e-6)
    }
  })

  it('节点不叠在一起：任意两点的间距不小于 collide 半径的一小部分', () => {
    const graph = makeGraph(120)
    const out = computeBergLayout(graph, { ticks: 200 })
    let minDist = Infinity
    for (let i = 0; i < out.length; i++) {
      for (let j = i + 1; j < out.length; j++) {
        const d = Math.hypot(out[i].x - out[j].x, out[i].y - out[j].y, out[i].z - out[j].z)
        if (d < minDist) minDist = d
      }
    }
    // collide 是软约束，但不应出现完全重合的节点
    expect(minDist).toBeGreaterThan(1)
  })

  it('有权重：有关联的节点 w > 0，孤立节点 w = 0', () => {
    const graph: LayoutNodeInput[] = [
      { id: 'hub', tier: 0, links: [{ target: 'a', weight: 1 }, { target: 'b', weight: 1 }] },
      { id: 'a', tier: 0, links: [{ target: 'hub', weight: 1 }] },
      { id: 'b', tier: 0, links: [{ target: 'hub', weight: 1 }] },
      { id: 'lonely', tier: 0, links: [] },
    ]
    const out = computeBergLayout(graph, { ticks: 40 })
    const w = new Map(out.map((o) => [o.id, o.w]))
    expect(w.get('hub')).toBe(1)
    expect(w.get('a')).toBeGreaterThan(0)
    expect(w.get('lonely')).toBe(0)
  })

  it('关联会把节点拉近：相连的节点平均间距小于不相连的节点', () => {
    // 两簇：A 簇内部相连、B 簇内部相连，两簇之间不连
    const graph: LayoutNodeInput[] = []
    for (let i = 0; i < 20; i++) {
      const links = [1, 2, 3].map((k) => ({ target: `a${(i + k) % 20}`, weight: 5 }))
      graph.push({ id: `a${i}`, tier: 4, links })
    }
    for (let i = 0; i < 20; i++) {
      const links = [1, 2, 3].map((k) => ({ target: `b${(i + k) % 20}`, weight: 5 }))
      graph.push({ id: `b${i}`, tier: 4, links })
    }
    const out = computeBergLayout(graph, { ticks: 200 })
    const pos = new Map(out.map((o) => [o.id, o]))
    const dist = (a: string, b: string) => {
      const p = pos.get(a)!
      const q = pos.get(b)!
      return Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z)
    }
    let within = 0
    let across = 0
    for (let i = 0; i < 20; i++) {
      within += dist(`a${i}`, `a${(i + 1) % 20}`)
      across += dist(`a${i}`, `b${i}`)
    }
    expect(within / 20).toBeLessThan(across / 20)
  })

  it('忽略指向不存在节点 / 自身的边', () => {
    const graph: LayoutNodeInput[] = [
      { id: 'x', tier: 3, links: [{ target: 'ghost', weight: 9 }, { target: 'x', weight: 9 }, { target: 'y', weight: 1 }] },
      { id: 'y', tier: 3, links: [] },
    ]
    const out = computeBergLayout(graph, { ticks: 20 })
    expect(out).toHaveLength(2)
    expect(Number.isFinite(out[0].x)).toBe(true)
  })

  it('radialRangeAt / surfaceRadiusAt：水上随高度收窄，水下最宽处在中段', () => {
    const [, aboveMax] = radialRangeAt(60)
    const [, belowMax] = radialRangeAt(BERG_SHAPE.keelWidestY)
    expect(aboveMax).toBeLessThan(belowMax)
    expect(surfaceRadiusAt(BERG_SHAPE.peakY)).toBeCloseTo(0, 6)
    expect(surfaceRadiusAt(BERG_SHAPE.waterY)).toBeCloseTo(surfaceRadiusAt(0), 6)
    // 层级带中心一定在形体允许的高度范围内
    for (let t = 0; t < 8; t++) {
      const y = tierBandY(t)
      expect(y).toBeGreaterThan(BERG_SHAPE.minY)
      expect(y).toBeLessThan(BERG_SHAPE.maxY)
    }
  })
})

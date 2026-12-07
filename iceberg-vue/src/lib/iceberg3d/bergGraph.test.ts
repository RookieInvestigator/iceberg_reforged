import { describe, expect, it } from 'vitest'
import {
  BERG_MAX_EDGES_PER_NODE,
  buildBergAdjacency,
  decodeBergEdges,
  decodeBergNodes,
  type BergGraphPayload,
} from './bergGraph'

const payload: BergGraphPayload = {
  generatedAt: 1,
  nodes: [
    ['a', 1, 2, 3, 0.5],
    ['b', -4, 5, 6, 1],
    ['c', 7, -8, 9, 0],
  ],
  edges: [
    { a: 0, b: 1, w: 8 },
    { a: 1, b: 2, w: 3, x: 1 },
    { a: 2, b: 0, w: 5 },
  ],
}

describe('bergGraph（构建期落位的解码）', () => {
  it('decodeBergNodes 还原元组', () => {
    const nodes = decodeBergNodes(payload)
    expect(nodes).toHaveLength(3)
    expect(nodes[0]).toEqual({ id: 'a', x: 1, y: 2, z: 3, w: 0.5 })
    expect(nodes[2].w).toBe(0)
  })

  it('decodeBergNodes 丢弃坏元组（长度不对 / 非有限值 / 空 id）', () => {
    const bad = {
      generatedAt: 0,
      nodes: [
        ['ok', 1, 2, 3, 0],
        ['short', 1, 2],
        ['nan', Number.NaN, 0, 0, 0],
        ['inf', 0, Number.POSITIVE_INFINITY, 0, 0],
        ['', 0, 0, 0, 0],
        [42, 0, 0, 0, 0],
      ],
      edges: [],
    } as unknown as BergGraphPayload
    expect(decodeBergNodes(bad).map((n) => n.id)).toEqual(['ok'])
  })

  it('decodeBergEdges 只保留两端都在节点范围内的边', () => {
    const bad = {
      generatedAt: 0,
      nodes: payload.nodes,
      edges: [
        { a: 0, b: 1, w: 1 },
        { a: 0, b: 9, w: 1 },
        { a: -1, b: 1, w: 1 },
        { a: 1, b: 1, w: 1 },
        { a: 0.5, b: 1, w: 1 },
      ],
    } as unknown as BergGraphPayload
    expect(decodeBergEdges(bad, 3)).toEqual([{ a: 0, b: 1, w: 1 }])
  })

  it('buildBergAdjacency 双向、按权重降序', () => {
    const adj = buildBergAdjacency(payload.edges, 3)
    // 节点 0 邻接 1(w8) 与 2(w5)
    expect(adj[0]).toEqual([{ to: 1, w: 8 }, { to: 2, w: 5 }])
    // 节点 1 邻接 0(w8) 与 2(w3)
    expect(adj[1]).toEqual([{ to: 0, w: 8 }, { to: 2, w: 3 }])
    // 无边的节点返回空数组
    expect(buildBergAdjacency([], 2)).toEqual([[], []])
  })

  it('每个节点保留的边数上限是常量', () => {
    expect(BERG_MAX_EDGES_PER_NODE).toBeGreaterThan(0)
    expect(BERG_MAX_EDGES_PER_NODE).toBeLessThanOrEqual(12)
  })
})

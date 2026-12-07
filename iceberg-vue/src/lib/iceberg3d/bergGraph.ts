/**
 * bergGraph —— `data/berg-graph.json` 的载荷类型与解码（运行时只读，不跑仿真）。
 *
 * 构建期由 `lib/iceberg/compileDataset.ts` 的 `compileBergGraph()` 产出：
 * 复用语义图（同分类 / 同地名 / 同时间 / 同名词 / 同标签 / 手工关联）跑一次三维力导向，
 * 把「关联」翻译成空间上的靠近，深度由层级决定。详见 `bergLayout.ts`。
 *
 * 体积取舍：节点是**紧凑元组** `[id, x, y, z, w]`（坐标保留 1 位小数、权重 2 位），
 * 1488 个节点 + 数千条边约 200KB，而不是把 title / 分类 / 描述再重复一遍
 * —— 那些仍在 wall-index 与分片里，3D 页面按 id 关联即可。
 *
 * 纯类型 + 纯函数：不依赖 three / DOM / d3。
 */

/** 紧凑节点元组：id / x / y / z / 关联权重(0..1) */
export type BergNodeTuple = [id: string, x: number, y: number, z: number, w: number]

/** 关联边：两端是 `nodes` 的下标 */
export interface BergGraphEdge {
  a: number
  b: number
  /** 相似度权重（越大关系越近） */
  w: number
  /** 1 = 来自手工关联表 related.csv */
  x?: 1
  /** 关联依据（最多 2 条，`kind:label`） */
  r?: string[]
}

export interface BergGraphPayload {
  /** 与 iceberg.json 同批的生成时间（秒） */
  generatedAt: number
  nodes: BergNodeTuple[]
  edges: BergGraphEdge[]
}

/** 解码后的节点 */
export interface BergNode {
  id: string
  x: number
  y: number
  z: number
  w: number
}

/** 每个节点最多保留几条关联边（按权重降序，去重、无向） */
export const BERG_MAX_EDGES_PER_NODE = 8

/** 紧凑元组 → 节点对象（校验长度与有限性，坏数据直接丢弃而不是渲染出 NaN 顶点） */
export function decodeBergNodes(payload: BergGraphPayload): BergNode[] {
  const out: BergNode[] = []
  for (const t of payload.nodes) {
    if (!Array.isArray(t) || t.length < 5) continue
    const [id, x, y, z, w] = t
    if (typeof id !== 'string' || !id) continue
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z) || !Number.isFinite(w)) continue
    out.push({ id, x, y, z, w })
  }
  return out
}

/** 边的两端都必须在节点范围内（防止坏数据让 GPU 读越界） */
export function decodeBergEdges(payload: BergGraphPayload, nodeCount: number): BergGraphEdge[] {
  return payload.edges.filter(
    (e) =>
      Number.isInteger(e.a) &&
      Number.isInteger(e.b) &&
      e.a >= 0 &&
      e.b >= 0 &&
      e.a < nodeCount &&
      e.b < nodeCount &&
      e.a !== e.b,
  )
}

/** 节点 → 邻接表（按边权降序），供 hover / 聚焦时取「关联词条」 */
export function buildBergAdjacency(
  edges: readonly BergGraphEdge[],
  nodeCount: number,
): Array<Array<{ to: number; w: number }>> {
  const adj: Array<Array<{ to: number; w: number }>> = Array.from({ length: nodeCount }, () => [])
  for (const e of edges) {
    adj[e.a].push({ to: e.b, w: e.w })
    adj[e.b].push({ to: e.a, w: e.w })
  }
  for (const list of adj) list.sort((p, q) => q.w - p.w)
  return adj
}

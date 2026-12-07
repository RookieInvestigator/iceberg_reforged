import { BERG_SHAPE, bergHeightAt, bergSummit, bergSurfaceRadiusAt, waterlineRadiusAt, type BergShape } from './bergShape'
import { mulberry32 } from './prng'

/**
 * 冰体网格（纯数据，不依赖 three / DOM，可直接单测）。
 *
 * 一整块连续网格：海床钝底 → 水下龙骨 → 水线 → 水上冰架 → 主峰峰顶。
 * 顶点全部落在 `bergShape` 的解析形体上：
 *  - 水下：环上顶点 = 方位角 × bergSurfaceRadiusAt(y, θ)；
 *  - 水上：环向峰顶收拢（中心从水线中心滑向峰顶），顶点高度 = bergHeightAt(x, z)；
 *  - 水线那一环两边共用，因此没有「两段拼接」的台阶。
 *
 * 网格刻意**去经纬化**：每个顶点的方位角 / 高度都做大幅抖动，三角形对角线随机，
 * 于是三角面大小不一、方向随机 —— 读起来是「被水切出来的冰」而不是「旋转体网格」。
 *
 * 棱线只画**特征棱**：相邻两个三角面法线夹角 > FEATURE_EDGE_ANGLE_DEG（或网格边界）
 * 才算特征棱，并且只由该棱两侧中序号较小的那一个三角形来画（1px，不重复叠线）。
 */

/** 特征棱判定阈值：相邻面法线夹角（度） */
export const FEATURE_EDGE_ANGLE_DEG = 24

/** 每环顶点数 */
export const BERG_RADIAL = 28

/** 水下环的基准高度（首尾两环不抖动：底环 = 海床，水线环 = y 0） */
const UNDERWATER_RINGS: ReadonlyArray<number> = [
  -264, -256, -242, -224, -202, -176, -148, -120, -94, -70, -50, -34, -21, -11, -4, 0,
]
/** 水上环向峰顶收拢的参数（0 = 水线，1 = 峰顶） */
const ABOVE_RINGS: ReadonlyArray<number> = [0.07, 0.17, 0.3, 0.44, 0.58, 0.72, 0.85, 0.95]
/** 方位角抖动幅度（占一格的比例） */
const THETA_JITTER = 0.78
/** 高度抖动幅度（占相邻两环间距的比例） */
const HEIGHT_JITTER = 0.72

export interface BergMeshData {
  /** 三角形顶点（3 × 3 × 三角形数） */
  positions: Float32Array
  /** 重心坐标（1,0,0 / 0,1,0 / 0,0,1） */
  bary: Float32Array
  /** 该三角形的哪几条对边是特征棱（只由一侧三角形置 1） */
  edges: Float32Array
  triangleCount: number
  /** 特征棱 / 全部棱的数量（自检用） */
  featureEdgeCount: number
  edgeCount: number
}

export function buildBergMesh(seed = 20260801, shape: BergShape = BERG_SHAPE): BergMeshData {
  const rand = mulberry32(seed)
  const radial = BERG_RADIAL
  const ringCount = UNDERWATER_RINGS.length + ABOVE_RINGS.length
  const summit = bergSummit(shape)

  // ── 顶点 ──
  const vx: number[] = []
  const vy: number[] = []
  const vz: number[] = []

  for (let r = 0; r < UNDERWATER_RINGS.length; r++) {
    const baseY = UNDERWATER_RINGS[r]
    const prevY = UNDERWATER_RINGS[Math.max(0, r - 1)]
    const nextY = UNDERWATER_RINGS[Math.min(UNDERWATER_RINGS.length - 1, r + 1)]
    const spacing = Math.min(baseY - prevY, nextY - baseY)
    const jitterable = r > 0 && r < UNDERWATER_RINGS.length - 1
    for (let i = 0; i < radial; i++) {
      const theta = ((i + (rand() - 0.5) * THETA_JITTER) / radial) * Math.PI * 2
      const y = jitterable ? baseY + (rand() - 0.5) * HEIGHT_JITTER * spacing : baseY
      const radius = bergSurfaceRadiusAt(y, theta, shape)
      vx.push(Math.cos(theta) * radius)
      vy.push(y)
      vz.push(Math.sin(theta) * radius)
    }
  }

  for (let k = 0; k < ABOVE_RINGS.length; k++) {
    const baseS = ABOVE_RINGS[k]
    const prevS = k === 0 ? 0 : ABOVE_RINGS[k - 1]
    const nextS = k === ABOVE_RINGS.length - 1 ? 1 : ABOVE_RINGS[k + 1]
    const spacing = Math.min(baseS - prevS, nextS - baseS)
    for (let i = 0; i < radial; i++) {
      const theta = ((i + (rand() - 0.5) * THETA_JITTER) / radial) * Math.PI * 2
      const s = Math.min(0.985, Math.max(0.02, baseS + (rand() - 0.5) * HEIGHT_JITTER * spacing))
      // 环心从水线中心滑向峰顶，半径同步收拢 → 峰顶被真正网格到
      const radius = (1 - s) * waterlineRadiusAt(theta, shape)
      const x = summit.x * s + Math.cos(theta) * radius
      const z = summit.z * s + Math.sin(theta) * radius
      vx.push(x)
      vy.push(bergHeightAt(x, z, shape))
      vz.push(z)
    }
  }

  const apexIndex = vx.length
  vx.push(summit.x)
  vy.push(bergHeightAt(summit.x, summit.z, shape))
  vz.push(summit.z)

  const bottomIndex = vx.length
  vx.push(0)
  vy.push(shape.floorY - 5)
  vz.push(0)

  // ── 三角形（索引） ──
  const tris: number[] = []
  const ringVertex = (ring: number, i: number) => ring * radial + (i % radial)
  for (let r = 0; r < ringCount - 1; r++) {
    for (let i = 0; i < radial; i++) {
      const a = ringVertex(r, i)
      const b = ringVertex(r, i + 1)
      const c = ringVertex(r + 1, i)
      const d = ringVertex(r + 1, i + 1)
      if (rand() < 0.5) {
        tris.push(a, c, b, b, c, d)
      } else {
        tris.push(a, c, d, a, d, b)
      }
    }
  }
  const lastRing = ringCount - 1
  for (let i = 0; i < radial; i++) {
    tris.push(ringVertex(lastRing, i), apexIndex, ringVertex(lastRing, i + 1))
    // 底部钝底：朝下的封口
    tris.push(ringVertex(0, i), ringVertex(0, i + 1), bottomIndex)
  }

  const triangleCount = tris.length / 3

  // ── 面法线 ──
  const normals = new Float32Array(triangleCount * 3)
  for (let t = 0; t < triangleCount; t++) {
    const a = tris[t * 3]
    const b = tris[t * 3 + 1]
    const c = tris[t * 3 + 2]
    const e1x = vx[b] - vx[a]
    const e1y = vy[b] - vy[a]
    const e1z = vz[b] - vz[a]
    const e2x = vx[c] - vx[a]
    const e2y = vy[c] - vy[a]
    const e2z = vz[c] - vz[a]
    let nx = e1y * e2z - e1z * e2y
    let ny = e1z * e2x - e1x * e2z
    let nz = e1x * e2y - e1y * e2x
    const len = Math.hypot(nx, ny, nz) || 1
    nx /= len
    ny /= len
    nz /= len
    normals[t * 3] = nx
    normals[t * 3 + 1] = ny
    normals[t * 3 + 2] = nz
  }

  // ── 棱邻接 → 特征棱 ──
  const vertexCount = vx.length
  const edgeFirst = new Map<number, number>()
  const edgeSecond = new Map<number, number>()
  const edgeKey = (a: number, b: number) => (a < b ? a * vertexCount + b : b * vertexCount + a)
  const cosThreshold = Math.cos((FEATURE_EDGE_ANGLE_DEG * Math.PI) / 180)
  /** 该三角形的第 slot 条对边（0 = 对顶点 0 的边）是否为特征棱 */
  const feature = new Uint8Array(triangleCount * 3)

  const registerEdge = (t: number, slot: number, a: number, b: number) => {
    const key = edgeKey(a, b)
    const first = edgeFirst.get(key)
    if (first === undefined) {
      edgeFirst.set(key, t * 3 + slot)
      return
    }
    edgeSecond.set(key, t * 3 + slot)
    const ft = (first / 3) | 0
    const cos =
      normals[ft * 3] * normals[t * 3] +
      normals[ft * 3 + 1] * normals[t * 3 + 1] +
      normals[ft * 3 + 2] * normals[t * 3 + 2]
    if (cos < cosThreshold) {
      // 只让序号较小的一侧画线：1px，不叠成 2px
      feature[first] = 1
    }
  }

  for (let t = 0; t < triangleCount; t++) {
    const a = tris[t * 3]
    const b = tris[t * 3 + 1]
    const c = tris[t * 3 + 2]
    registerEdge(t, 0, b, c)
    registerEdge(t, 1, c, a)
    registerEdge(t, 2, a, b)
  }

  // 边界棱（只有一侧有三角形）：整条都算特征棱
  for (const [key, slot] of edgeFirst) {
    if (!edgeSecond.has(key)) feature[slot] = 1
  }
  let featureEdgeCount = 0
  for (let i = 0; i < feature.length; i++) if (feature[i]) featureEdgeCount++

  // ── 展开成非索引三角形 ──
  const positions = new Float32Array(triangleCount * 9)
  const bary = new Float32Array(triangleCount * 9)
  const edges = new Float32Array(triangleCount * 9)
  for (let t = 0; t < triangleCount; t++) {
    for (let v = 0; v < 3; v++) {
      const vi = tris[t * 3 + v]
      const o = t * 9 + v * 3
      positions[o] = vx[vi]
      positions[o + 1] = vy[vi]
      positions[o + 2] = vz[vi]
      bary[o + v] = 1
      // aEdge[i] 对应「对顶点 i 的那条边」是否由本三角形画线
      edges[o] = feature[t * 3]
      edges[o + 1] = feature[t * 3 + 1]
      edges[o + 2] = feature[t * 3 + 2]
    }
  }

  return {
    positions,
    bary,
    edges,
    triangleCount,
    featureEdgeCount,
    edgeCount: edgeFirst.size,
  }
}

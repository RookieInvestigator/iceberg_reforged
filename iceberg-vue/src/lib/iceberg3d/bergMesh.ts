import { BERG_SHAPE, bergHeightAt, bergSummit, bergSurfaceRadiusAt, waterlineRadiusAt, type BergShape } from './bergShape'
import { mulberry32 } from './prng'

/**
 * 冰体网格（纯数据，不依赖 three / DOM，可直接单测）。
 *
 * 相比旧版 28 边稀疏圆锥，重建模升级为 64 径向 × 36 环向（约 4,600+ 雕塑三角面）的高精闭环流形：
 *  - 水线处精准加密海浪掏蚀凹槽环带；
 *  - 水上峰体与次峰通过山脊收敛与有机方位错动形成锐利劈理面；
 *  - 计算折痕混合法线（Creased Normals）：缓坡雪原保持柔和霜雪渐变，> 20° 冰川断崖保留硬朗棱面折光，
 *    完全依靠真实形体明暗塑形，不再依赖任何发光线框着色。
 */

/** 特征棱判定阈值：相邻面法线夹角（度） */
export const FEATURE_EDGE_ANGLE_DEG = 22

/** 每环顶点数 */
export const BERG_RADIAL = 64

/** 水下环高度（延伸至 -396 深渊，并在 y=0..-16 浪蚀凹槽处加密） */
const UNDERWATER_RINGS: ReadonlyArray<number> = [
  -396, -386, -372, -354, -334, -312, -288, -264, -240, -216, -192, -168, -144, -120, -98, -78, -60, -45, -32, -21, -13, -8, -4.5, -2, 0,
]

/** 水上环向峰顶收拢的参数（0 = 水线，1 = 峰顶；外缘崖壁加密以呈现冰架陡坎） */
const ABOVE_RINGS: ReadonlyArray<number> = [
  0.018, 0.045, 0.085, 0.135, 0.195, 0.27, 0.36, 0.46, 0.57, 0.68, 0.78, 0.87, 0.935, 0.974,
]

/** 温和地质微扰：打破经纬机械感同时保持冰川脊线结构 */
const THETA_JITTER = 0.44
const HEIGHT_JITTER = 0.46

export interface BergMeshData {
  /** 三角形顶点（3 × 3 × 三角形数） */
  positions: Float32Array
  /** 折痕混合法线（缓坡平滑 + 断崖硬边） */
  normals: Float32Array
  /** 重心坐标（1,0,0 / 0,1,0 / 0,0,1） */
  bary: Float32Array
  /** 该三角形的哪几条对边是特征棱（只由一侧三角形置 1） */
  edges: Float32Array
  triangleCount: number
  featureEdgeCount: number
  edgeCount: number
}

export function buildBergMesh(seed = 20260801, shape: BergShape = BERG_SHAPE): BergMeshData {
  const rand = mulberry32(seed)
  const radial = BERG_RADIAL
  const ringCount = UNDERWATER_RINGS.length + ABOVE_RINGS.length
  const summit = bergSummit(shape)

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
      const s = Math.min(0.988, Math.max(0.015, baseS + (rand() - 0.5) * HEIGHT_JITTER * spacing))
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
    tris.push(ringVertex(0, i), ringVertex(0, i + 1), bottomIndex)
  }

  const triangleCount = tris.length / 3
  const faceNormals = new Float32Array(triangleCount * 3)
  const vertexFaces: number[][] = Array.from({ length: vx.length }, () => [])

  for (let t = 0; t < triangleCount; t++) {
    const a = tris[t * 3]
    const b = tris[t * 3 + 1]
    const c = tris[t * 3 + 2]
    vertexFaces[a].push(t)
    vertexFaces[b].push(t)
    vertexFaces[c].push(t)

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
    faceNormals[t * 3] = nx
    faceNormals[t * 3 + 1] = ny
    faceNormals[t * 3 + 2] = nz
  }

  // ── 棱邻接 → 特征棱 ──
  const vertexCount = vx.length
  const edgeFirst = new Map<number, number>()
  const edgeSecond = new Map<number, number>()
  const edgeKey = (a: number, b: number) => (a < b ? a * vertexCount + b : b * vertexCount + a)
  const cosThreshold = Math.cos((FEATURE_EDGE_ANGLE_DEG * Math.PI) / 180)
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
      faceNormals[ft * 3] * faceNormals[t * 3] +
      faceNormals[ft * 3 + 1] * faceNormals[t * 3 + 1] +
      faceNormals[ft * 3 + 2] * faceNormals[t * 3 + 2]
    if (cos < cosThreshold) {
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

  for (const [key, slot] of edgeFirst) {
    if (!edgeSecond.has(key)) feature[slot] = 1
  }
  let featureEdgeCount = 0
  for (let i = 0; i < feature.length; i++) if (feature[i]) featureEdgeCount++

  // ── 展开成非索引三角形 + 折痕混合法线（20° 以上断崖保留硬棱折面） ──
  const creaseCos = Math.cos((20 * Math.PI) / 180)
  const positions = new Float32Array(triangleCount * 9)
  const normals = new Float32Array(triangleCount * 9)
  const bary = new Float32Array(triangleCount * 9)
  const edges = new Float32Array(triangleCount * 9)

  for (let t = 0; t < triangleCount; t++) {
    const fnx = faceNormals[t * 3]
    const fny = faceNormals[t * 3 + 1]
    const fnz = faceNormals[t * 3 + 2]

    for (let v = 0; v < 3; v++) {
      const vi = tris[t * 3 + v]
      const o = t * 9 + v * 3
      positions[o] = vx[vi]
      positions[o + 1] = vy[vi]
      positions[o + 2] = vz[vi]

      let sx = 0
      let sy = 0
      let sz = 0
      const adj = vertexFaces[vi]
      for (let a = 0; a < adj.length; a++) {
        const ft = adj[a]
        const nx = faceNormals[ft * 3]
        const ny = faceNormals[ft * 3 + 1]
        const nz = faceNormals[ft * 3 + 2]
        if (fnx * nx + fny * ny + fnz * nz >= creaseCos) {
          sx += nx
          sy += ny
          sz += nz
        }
      }
      const sLen = Math.hypot(sx, sy, sz)
      if (sLen > 1e-6) {
        normals[o] = sx / sLen
        normals[o + 1] = sy / sLen
        normals[o + 2] = sz / sLen
      } else {
        normals[o] = fnx
        normals[o + 1] = fny
        normals[o + 2] = fnz
      }

      bary[o + v] = 1
      edges[o] = feature[t * 3]
      edges[o + 1] = feature[t * 3 + 1]
      edges[o + 2] = feature[t * 3 + 2]
    }
  }

  return {
    positions,
    normals,
    bary,
    edges,
    triangleCount,
    featureEdgeCount,
    edgeCount: edgeFirst.size,
  }
}

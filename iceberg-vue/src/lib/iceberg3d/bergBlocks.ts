import {
  BERG_SHAPE,
  bergHeightAt,
  bergSummit,
  bergSurfaceRadiusAt,
  smoothstep,
  tierAtY,
  waterlineRadiusAt,
  type BergShape,
} from './bergShape'
import { mulberry32 } from './prng'

/**
 * 非规则多尺度冰川多面体块阵生成器（纯数学，无 DOM/WebGL 依赖）。
 *
 * 工程化几何保障：
 *  - 环带采用受控半列交错 + 单调微偏，严格杜绝经纬跨列绞缠与翻面（Zero Bowtie）；
 *  - 水上主峰区环带平滑收敛至主峰几何中心（`summit`），保证顶环严格包围峰尖；
 *  - 实体楔块沿局部外法线逆向（`-faceN`）收束内底，峰冠与底冠收敛至局部脊芯，
 *    并对水上/水下内顶点施加解析包络钳制，彻底消除峰顶及侧峰穿模；
 *  - 仅在曲率平缓区融合六边形崖板（且沿真实表面分剖，不设悬浮假中心），
 *    兼顾天然不规则晶体块面与零穿模雕塑精度。
 */

export const BLOCK_COLS = 38

const UNDERWATER_RINGS: ReadonlyArray<number> = [
  -396, -372, -346, -320, -294, -268, -242, -216, -200, -184, -169, -155, -142, -130, -119, -108, -98, -88, -78, -68, -59, -50, -41, -32, -23, -15, -8, -3, 0,
]

const ABOVE_RINGS: ReadonlyArray<number> = [
  0.03, 0.095, 0.175, 0.265, 0.365, 0.47, 0.58, 0.69, 0.79, 0.875, 0.935,
]

const THETA_JITTER = 0.22
const HEIGHT_JITTER = 0.24
/** 近乎无缝咬合，彻底消除表面砖瓦格子线 */
const SEAM_INSET = 0.9978

export interface BergBlockData {
  index: number
  tierIndex: number
  centroid: [number, number, number]
  outwardNormal: [number, number, number]
  azimuth: number
  isApexCap: boolean
  positions: Float32Array
  normals: Float32Array
  restPos: Float32Array
  restNorm: Float32Array
  uvs: Float32Array
}

interface Vec3 {
  x: number
  y: number
  z: number
}

function sub(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z }
}

function add(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z }
}

function scale(a: Vec3, s: number): Vec3 {
  return { x: a.x * s, y: a.y * s, z: a.z * s }
}

function lerp3(a: Vec3, b: Vec3, t: number): Vec3 {
  return {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    z: a.z + (b.z - a.z) * t,
  }
}

function dot3(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z
}

function distSq(a: Vec3, b: Vec3): number {
  const dx = a.x - b.x
  const dy = a.y - b.y
  const dz = a.z - b.z
  return dx * dx + dy * dy + dz * dz
}

function normalize(v: Vec3): Vec3 {
  const l = Math.hypot(v.x, v.y, v.z)
  return l > 1e-6 ? { x: v.x / l, y: v.y / l, z: v.z / l } : { x: 0, y: 1, z: 0 }
}

function faceNormalRaw(a: Vec3, b: Vec3, c: Vec3): Vec3 {
  const e1 = sub(b, a)
  const e2 = sub(c, a)
  return {
    x: e1.y * e2.z - e1.z * e2.y,
    y: e1.z * e2.x - e1.x * e2.z,
    z: e1.x * e2.y - e1.y * e2.x,
  }
}

function faceNormal(a: Vec3, b: Vec3, c: Vec3): Vec3 {
  return normalize(faceNormalRaw(a, b, c))
}

function insetTowardCenter(v: Vec3, center: Vec3, k: number): Vec3 {
  return {
    x: center.x + (v.x - center.x) * k,
    y: center.y + (v.y - center.y) * k,
    z: center.z + (v.z - center.z) * k,
  }
}

function pushTri(
  triVerts: Vec3[],
  triNorms: Vec3[],
  triRestPos: Vec3[],
  triRestNorm: Vec3[],
  a: Vec3,
  b: Vec3,
  c: Vec3,
  centroid: Vec3,
) {
  const n = faceNormal(a, b, c)
  triVerts.push(sub(a, centroid), sub(b, centroid), sub(c, centroid))
  triNorms.push(n, n, n)
  triRestPos.push(a, b, c)
  triRestNorm.push(n, n, n)
}

interface InnerAnchor {
  point: Vec3
  pullFactor: number
}

function clampInnerToShape(p: Vec3, outerY: number, shape: BergShape): Vec3 {
  let { x, y, z } = p
  if (y > 0.25) {
    const surfH = bergHeightAt(x, z, shape)
    if (surfH <= 0.6) {
      // 若外顶点贴近水面且内顶点越出崖壁上缘，将其平滑拉回冰体核心内部
      const r = Math.hypot(x, z)
      if (r > 1e-4) {
        const pull = Math.max(0.72, (r - 12) / r)
        x *= pull
        z *= pull
      }
      const pulledH = bergHeightAt(x, z, shape)
      y = Math.min(y, Math.max(0.2, pulledH - 0.85))
    } else if (y > surfH - 0.85) {
      y = Math.max(outerY > 4 ? -2 : -4, surfH - 0.85)
    }
  }
  if (y < -2) {
    const r = Math.hypot(x, z)
    if (r > 1e-4) {
      const surfR = bergSurfaceRadiusAt(y, Math.atan2(z, x), shape)
      const maxInnerR = Math.max(2, surfR - 0.85)
      if (r > maxInnerR) {
        const k = maxInnerR / r
        x *= k
        z *= k
      }
    }
  }
  return { x, y, z }
}

/** 根据三角剖分列表计算多边形平均面法线 */
function computeOuterFaceNormal(q: Vec3[], outerTris: ReadonlyArray<readonly [number, number, number]>): Vec3 {
  let nx = 0
  let ny = 0
  let nz = 0
  for (let i = 0; i < outerTris.length; i++) {
    const [a, b, c] = outerTris[i]
    const raw = faceNormalRaw(q[a], q[b], q[c])
    nx += raw.x
    ny += raw.y
    nz += raw.z
  }
  return normalize({ x: nx, y: ny, z: nz })
}

/** 选出四边最平整不翻折的对角剖分 */
function chooseQuadTris(q: Vec3[], ia: number, ib: number, ic: number, id: number): Array<[number, number, number]> {
  const nA1 = faceNormal(q[ia], q[ib], q[id])
  const nA2 = faceNormal(q[ib], q[ic], q[id])
  const dotA = dot3(nA1, nA2)

  const nB1 = faceNormal(q[ia], q[ib], q[ic])
  const nB2 = faceNormal(q[ia], q[ic], q[id])
  const dotB = dot3(nB1, nB2)

  const dA = distSq(q[ib], q[id])
  const dB = distSq(q[ia], q[ic])
  const useA = Math.abs(dotA - dotB) > 0.14 ? dotA >= dotB : dA <= dB
  return useA
    ? [
        [ia, ib, id],
        [ib, ic, id],
      ]
    : [
        [ia, ib, ic],
        [ia, ic, id],
      ]
}

/** 将任意外表面多边形（CCW 从外侧看）沿内部方向封闭为实心零穿模多面体楔块 */
function buildPolyBlock(
  index: number,
  outerPoly: Vec3[],
  thickness: number,
  isApexCap: boolean,
  shape: BergShape,
  capAnchor?: InnerAnchor,
): BergBlockData {
  const n = outerPoly.length
  let cx = 0
  let cy = 0
  let cz = 0
  for (let i = 0; i < n; i++) {
    cx += outerPoly[i].x
    cy += outerPoly[i].y
    cz += outerPoly[i].z
  }
  const outerCenter: Vec3 = { x: cx / n, y: cy / n, z: cz / n }
  const q = outerPoly.map((p) => insetTowardCenter(p, outerCenter, SEAM_INSET))

  // 1. 确定无穿模贴合表面的外表面三角剖分索引
  let outerTris: Array<[number, number, number]>
  if (n === 3) {
    outerTris = [[0, 1, 2]]
  } else if (n === 4) {
    if (isApexCap) {
      // 峰冠四边 [p0, summit, pEnd, pMid]：始终从 q[1] (summit) 扇形剖分，禁止横切对角线
      outerTris = [
        [0, 1, 3],
        [1, 2, 3],
      ]
    } else {
      outerTris = chooseQuadTris(q, 0, 1, 2, 3)
    }
  } else if (n === 6) {
    // 六边形崖板 [p00, p01, p11, p21, p20, p10]：贴合左右两列表面四边直剖，绝不用悬空中心
    outerTris = [...chooseQuadTris(q, 0, 1, 2, 5), ...chooseQuadTris(q, 5, 2, 3, 4)]
  } else {
    outerTris = []
    for (let i = 1; i < n - 1; i++) {
      outerTris.push([0, i, i + 1])
    }
  }

  const faceN = computeOuterFaceNormal(q, outerTris)

  // 计算外多边形尺寸以自适应缩放楔块厚度，防止在细窄峰体或尖端穿透对侧表面
  let avgEdge = 0
  for (let i = 0; i < n; i++) {
    avgEdge += Math.sqrt(distSq(q[i], q[(i + 1) % n]))
  }
  avgEdge /= n

  let tSafe = Math.min(thickness, Math.max(3.6, avgEdge * 0.92))
  if (outerCenter.y > 0) {
    const heightRatio = Math.min(1, Math.max(0, outerCenter.y / shape.peakY))
    const spireCap = 4.2 + (1 - heightRatio) * 14.5
    tSafe = Math.min(tSafe, spireCap)
  } else {
    const localSurfR = bergSurfaceRadiusAt(outerCenter.y, Math.atan2(outerCenter.z, outerCenter.x), shape)
    tSafe = Math.min(tSafe, Math.max(4.0, localSurfR * 0.42))
  }

  // 2. 生成内底面顶点（沿局部 -faceN 退后 + 轻度内缩形成实心楔锥；顶/底冠沿局部脊芯退缩）
  let inner: Vec3[]
  if (capAnchor) {
    const insetCenter = lerp3(outerCenter, capAnchor.point, capAnchor.pullFactor * 0.92)
    inner = q.map((p) => {
      const target = {
        x: capAnchor.point.x,
        y: Math.min(p.y - tSafe * 0.42, capAnchor.point.y),
        z: capAnchor.point.z,
      }
      const raw = lerp3(p, target, capAnchor.pullFactor)
      const beveled = lerp3(raw, insetCenter, 0.12)
      return clampInnerToShape(beveled, p.y, shape)
    })
  } else {
    // 浪蚀凹槽悬挑区（y ≈ -18..4 且法线大幅朝下）：沿水平向心方向退入龙骨内核，避免垂直上刺穿出海岸陡坎
    let inwardDir = scale(faceN, -1)
    if (outerCenter.y >= -18 && outerCenter.y <= 4 && faceN.y < -0.25) {
      const rad = Math.hypot(outerCenter.x, outerCenter.z)
      if (rad > 1e-4) {
        const radialIn = normalize({ x: -outerCenter.x / rad, y: 0.14, z: -outerCenter.z / rad })
        const w = Math.min(1, (-faceN.y - 0.25) * 1.45)
        inwardDir = normalize(lerp3(inwardDir, radialIn, w))
      }
    }
    const innerCenter = add(outerCenter, scale(inwardDir, tSafe))
    inner = q.map((p) => {
      const stepped = add(p, scale(inwardDir, tSafe))
      const beveled = lerp3(stepped, innerCenter, 0.22)
      return clampInnerToShape(beveled, p.y, shape)
    })
  }

  const centroid: Vec3 = sub(outerCenter, scale(faceN, Math.min(tSafe * 0.3, 4.2)))

  const triVerts: Vec3[] = []
  const triNorms: Vec3[] = []
  const triRestPos: Vec3[] = []
  const triRestNorm: Vec3[] = []

  // 外表面
  for (let i = 0; i < outerTris.length; i++) {
    const [a, b, c] = outerTris[i]
    pushTri(triVerts, triNorms, triRestPos, triRestNorm, q[a], q[b], q[c], centroid)
  }

  // 内底面（严格与外表面反向）
  for (let i = 0; i < outerTris.length; i++) {
    const [a, b, c] = outerTris[i]
    pushTri(triVerts, triNorms, triRestPos, triRestNorm, inner[a], inner[c], inner[b], centroid)
  }

  // 周边劈理侧壁
  for (let i = 0; i < n; i++) {
    const next = (i + 1) % n
    pushTri(triVerts, triNorms, triRestPos, triRestNorm, q[next], q[i], inner[i], centroid)
    pushTri(triVerts, triNorms, triRestPos, triRestNorm, q[next], inner[i], inner[next], centroid)
  }

  const outwardNormal = isApexCap ? normalize(add(faceN, { x: 0, y: 0.35, z: 0 })) : faceN

  return packBlock(
    index,
    isApexCap ? 0 : tierAtY(outerCenter.y, shape),
    centroid,
    outwardNormal,
    Math.atan2(outerCenter.z, outerCenter.x),
    isApexCap,
    triVerts,
    triNorms,
    triRestPos,
    triRestNorm,
  )
}

export function buildBergBlocks(seed = 20260801, shape: BergShape = BERG_SHAPE): BergBlockData[] {
  const rand = mulberry32(seed)
  const cols = BLOCK_COLS
  const totalRings = UNDERWATER_RINGS.length + ABOVE_RINGS.length
  const summit = bergSummit(shape)

  // 1. 生成单调无绞缠、平滑错列的共享外表面点阵 [ring][col]
  const grid: Vec3[][] = []

  for (let r = 0; r < UNDERWATER_RINGS.length; r++) {
    const baseY = UNDERWATER_RINGS[r]
    const prevY = UNDERWATER_RINGS[Math.max(0, r - 1)]
    const nextY = UNDERWATER_RINGS[Math.min(UNDERWATER_RINGS.length - 1, r + 1)]
    const spacing = r === 0 ? nextY - baseY : r === UNDERWATER_RINGS.length - 1 ? baseY - prevY : Math.min(baseY - prevY, nextY - baseY)
    const isWaterline = r === UNDERWATER_RINGS.length - 1
    const isBottom = r === 0
    const ringShift = isWaterline ? 0 : (r % 2) * 0.5 + 0.06 * Math.sin(r * 0.55)
    const row: Vec3[] = []

    for (let c = 0; c < cols; c++) {
      const jitterT = isWaterline ? 0 : (rand() - 0.5) * THETA_JITTER
      const theta = ((c + ringShift + jitterT) / cols) * Math.PI * 2
      const strataTilt =
        isWaterline || isBottom
          ? 0
          : spacing * 0.18 * (Math.cos(theta - 0.55 + r * 0.16) + 0.35 * Math.sin(2 * theta + 0.9))
      const yJitter = isWaterline || isBottom ? 0 : (rand() - 0.5) * HEIGHT_JITTER * spacing
      const yClamp = Math.max(-0.32 * spacing, Math.min(0.32 * spacing, strataTilt + yJitter))
      const y = isWaterline || isBottom ? baseY : baseY + yClamp
      const baseRad = bergSurfaceRadiusAt(y, theta, shape)
      const relief =
        isWaterline || isBottom
          ? 0
          : 2.2 * Math.sin(theta * 3 + y * 0.045) + 1.4 * Math.cos(theta * 5 - y * 0.03)
      const rad = Math.max(Math.max(10, baseRad * 0.88), baseRad + relief)
      row.push({ x: Math.cos(theta) * rad, y, z: Math.sin(theta) * rad })
    }
    grid.push(row)
  }

  for (let k = 0; k < ABOVE_RINGS.length; k++) {
    const baseS = ABOVE_RINGS[k]
    const prevS = k === 0 ? 0 : ABOVE_RINGS[k - 1]
    const nextS = k === ABOVE_RINGS.length - 1 ? 1 : ABOVE_RINGS[k + 1]
    const spacing = Math.min(baseS - prevS, nextS - baseS)
    const ringIdx = UNDERWATER_RINGS.length + k
    const ringShift = (ringIdx % 2) * 0.5 + 0.06 * Math.sin(ringIdx * 0.55)
    const isTopRing = k === ABOVE_RINGS.length - 1
    const row: Vec3[] = []

    for (let c = 0; c < cols; c++) {
      const theta = ((c + ringShift + (rand() - 0.5) * THETA_JITTER) / cols) * Math.PI * 2
      const strataAmp = isTopRing ? 0.12 : 0.22
      const jitterScale = isTopRing ? HEIGHT_JITTER * 0.45 : HEIGHT_JITTER
      const strataS = spacing * strataAmp * Math.cos(theta + k * 0.45)
      const ds = Math.max(-0.3 * spacing, Math.min(0.3 * spacing, strataS + (rand() - 0.5) * jitterScale * spacing))
      const s = Math.min(0.955, Math.max(0.02, baseS + ds))

      // 高海拔环（s > 0.55）平滑收束至主峰正心 (summit.x, summit.z)，保证顶环严格环绕峰顶不跨峰翻折
      const centerLerp = smoothstep(0.55, 0.88, s)
      const saddleShift = Math.sin(Math.PI * Math.pow(s, 0.85)) * (1 - centerLerp) * 11
      const cxLow = summit.x * s - saddleShift * 0.85
      const czLow = summit.z * s + saddleShift * 0.45
      const cx = cxLow + (summit.x - cxLow) * centerLerp
      const cz = czLow + (summit.z - czLow) * centerLerp

      const rad = (1 - s) * waterlineRadiusAt(theta, shape) * (1 - 0.3 * centerLerp)
      let x = cx + Math.cos(theta) * rad
      let z = cz + Math.sin(theta) * rad

      if (centerLerp < 0.99) {
        const ptTheta = Math.atan2(z, x)
        const maxR = waterlineRadiusAt(ptTheta, shape) * 0.98
        const ptR = Math.hypot(x, z)
        if (ptR > maxR && ptR > 1e-4) {
          const kClamp = maxR / ptR
          x *= kClamp
          z *= kClamp
        }
      }

      const y = bergHeightAt(x, z, shape)
      row.push({ x, y, z })
    }
    grid.push(row)
  }

  const summitOuter: Vec3 = {
    x: summit.x,
    y: bergHeightAt(summit.x, summit.z, shape),
    z: summit.z,
  }

  const blocks: BergBlockData[] = []

  // 2. 深海龙骨底冠（封闭 y = -396 底面，消除水下仰视空洞）
  const bottomRow = grid[0]
  const bottomOuter: Vec3 = { x: 0, y: shape.floorY - 4, z: 0 }
  const bottomAnchor: InnerAnchor = {
    point: { x: 0, y: shape.floorY + 14, z: 0 },
    pullFactor: 0.42,
  }
  let cBot = 0
  while (cBot < cols) {
    const span = cBot + 2 <= cols && rand() < 0.48 ? 2 : 1
    const p0 = bottomRow[cBot]
    const pMid = bottomRow[(cBot + 1) % cols]
    const pEnd = bottomRow[(cBot + span) % cols]
    // 底面法线朝下（从外侧看 CCW: bottomOuter -> p0 -> pEnd）
    const poly = span === 2 ? [p0, pMid, pEnd, bottomOuter] : [p0, pEnd, bottomOuter]
    blocks.push(buildPolyBlock(blocks.length, poly, 12, false, shape, bottomAnchor))
    cBot += span
  }

  // 3. 异形多尺度剖分：平缓区融合六边形崖板 + 锋利斜脊三角晶楔 + 交错斜梯形块
  const waterlineIdx = UNDERWATER_RINGS.length - 1
  for (let r = 0; r < totalRings - 1; r++) {
    let c = 0
    while (c < cols) {
      const c1 = (c + 1) % cols
      const p00 = grid[r][c]
      const p10 = grid[r][c1]
      const p01 = grid[r + 1][c]
      const p11 = grid[r + 1][c1]
      const modeRoll = rand()
      const thickness = 14 + rand() * 7

      const allowHex =
        c + 1 < cols && r !== waterlineIdx && r < totalRings - 3 && modeRoll < 0.22

      if (allowHex) {
        const c2 = (c + 2) % cols
        const p20 = grid[r][c2]
        const p21 = grid[r + 1][c2]
        const nLeft = faceNormal(p00, p01, p10)
        const nRight = faceNormal(p10, p11, p20)
        // 仅当两列夹角平缓（> 0.88）时合并六边形崖板，尖脊与陡谷处自动退回单列，避免跨脊平切
        if (dot3(nLeft, nRight) > 0.88) {
          blocks.push(
            buildPolyBlock(blocks.length, [p00, p01, p11, p21, p20, p10], thickness + 2, false, shape),
          )
          c += 2
          continue
        }
      }

      if (modeRoll < 0.7) {
        if (distSq(p10, p01) <= distSq(p00, p11)) {
          blocks.push(buildPolyBlock(blocks.length, [p00, p01, p10], thickness, false, shape))
          blocks.push(
            buildPolyBlock(blocks.length, [p10, p01, p11], thickness * 0.94, false, shape),
          )
        } else {
          blocks.push(buildPolyBlock(blocks.length, [p00, p01, p11], thickness, false, shape))
          blocks.push(
            buildPolyBlock(blocks.length, [p00, p11, p10], thickness * 0.94, false, shape),
          )
        }
      } else {
        blocks.push(buildPolyBlock(blocks.length, [p00, p01, p11, p10], thickness, false, shape))
      }
      c += 1
    }
  }

  // 4. 峰顶多面体冠：内芯锚定在顶环中心下方（summitCore），绝对不穿透对侧坡面
  const lastRow = grid[totalRings - 1]
  let lx = 0
  let ly = 0
  let lz = 0
  for (let i = 0; i < cols; i++) {
    lx += lastRow[i].x
    ly += lastRow[i].y
    lz += lastRow[i].z
  }
  const apexAnchor: InnerAnchor = {
    point: { x: lx / cols, y: Math.min(ly / cols - 2, summitOuter.y - 14), z: lz / cols },
    pullFactor: 0.48,
  }

  let cApex = 0
  while (cApex < cols) {
    const span = cApex + 2 <= cols && rand() < 0.46 ? 2 : 1
    const p0 = lastRow[cApex]
    const pMid = lastRow[(cApex + 1) % cols]
    const pEnd = lastRow[(cApex + span) % cols]
    const poly = span === 2 ? [p0, summitOuter, pEnd, pMid] : [p0, summitOuter, pEnd]
    blocks.push(buildPolyBlock(blocks.length, poly, 6.2, true, shape, apexAnchor))
    cApex += span
  }

  return blocks
}

function packBlock(
  index: number,
  tierIndex: number,
  centroid: Vec3,
  outwardNormal: Vec3,
  azimuth: number,
  isApexCap: boolean,
  triVerts: Vec3[],
  triNorms: Vec3[],
  triRestPos: Vec3[],
  triRestNorm: Vec3[],
): BergBlockData {
  const count = triVerts.length
  const positions = new Float32Array(count * 3)
  const normals = new Float32Array(count * 3)
  const restPos = new Float32Array(count * 3)
  const restNorm = new Float32Array(count * 3)
  const uvs = new Float32Array(count * 2)

  for (let i = 0; i < count; i++) {
    const v = triVerts[i]
    const n = triNorms[i]
    const rp = triRestPos[i]
    const rn = triRestNorm[i]
    positions[i * 3] = v.x
    positions[i * 3 + 1] = v.y
    positions[i * 3 + 2] = v.z

    normals[i * 3] = n.x
    normals[i * 3 + 1] = n.y
    normals[i * 3 + 2] = n.z

    restPos[i * 3] = rp.x
    restPos[i * 3 + 1] = rp.y
    restPos[i * 3 + 2] = rp.z

    restNorm[i * 3] = rn.x
    restNorm[i * 3 + 1] = rn.y
    restNorm[i * 3 + 2] = rn.z

    uvs[i * 2] = Math.atan2(rp.z, rp.x) / (Math.PI * 2) + 0.5
    uvs[i * 2 + 1] = rp.y / 180
  }

  return {
    index,
    tierIndex,
    centroid: [centroid.x, centroid.y, centroid.z],
    outwardNormal: [outwardNormal.x, outwardNormal.y, outwardNormal.z],
    azimuth,
    isApexCap,
    positions,
    normals,
    restPos,
    restNorm,
    uvs,
  }
}

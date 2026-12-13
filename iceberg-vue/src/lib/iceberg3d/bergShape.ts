/**
 * bergShape —— 冰山形体（解析函数，**唯一真源**）。
 *
 * 建筑雕塑级冰山建模（Chiseled Antarctic Massif）：
 *  1. 水线轮廓 `waterlineRadiusAt(θ)`：锋利角砾切面 + 三向非对称大冰体瓣，
 *     形成宽窄对比鲜明的崩解断崖底框，摒弃圆滑波浪轮廓；
 *  2. 水下龙骨 `keelRadiusAt(y, θ)`：海面下方急缩出真实「波蚀凹槽（Wave-cut Notch）」，
 *     向下外挑成不对称深水冰台，再沿着斜向劈理脊线利落收束至深海基底；
 *  3. 水上峰体 `bergHeightAt(x, z)`：主倾斜尖峰 + 扁平阶梯崩解冰架（Tabular Shelf）+
 *     硬朗冰鞍脊线（Concave Faces + Sharp Ridge Spines），呈现极地巨岩刀削般的折面感。
 *
 * 纯数学：不依赖 three / DOM，可直接单测；与节点落位（bergLayout.ts）及网格（bergMesh.ts / bergBlocks.ts）共用。
 */

export interface BergShape {
  waterY: number
  peakY: number
  floorY: number
  topRadius: number
  keelMaxRadius: number
  keelWidestY: number
  bottomRadius: number
  ellipseRatio: number
  lobes: ReadonlyArray<readonly [angle: number, amplitude: number]>
  platformHeight: number
  clearance: number
  aboveSpan: number
  belowSpan: number
  bandJitter: number
  maxY: number
  minY: number
  margin: number
  keelRadiusAt: (y: number) => number
  waterlineRadiusAt: (theta: number) => number
  heightAt: (x: number, z: number) => number
  summit: { x: number; y: number; z: number }
  aboveBand: number
  belowBand: number
  aboveTiers: number
  belowTiers: number
  spireLeanDeg?: number
  cleavageDepth?: number
}

export interface BergMorphOptions {
  peakHeight?: number
  topRadius?: number
  keelMaxRadius?: number
  spireLean?: number
  cleavageDepth?: number
}

/** 水上 tier 数（tier 0..1） */
export const ABOVE_TIERS = 2
/** 水下 tier 数（tier 2..7） */
export const BELOW_TIERS = 6

/** 水上 / 水下每个 tier 带高度 */
export const ABOVE_BAND = 66
export const BELOW_BAND = 66

const WATER_Y = 0
const PEAK_Y = 158
const FLOOR_Y = -(BELOW_TIERS * BELOW_BAND)
const TOP_RADIUS = 88
const KEEL_MAX_RADIUS = 122
const KEEL_WIDEST_Y = -82
const BOTTOM_RADIUS = 28
const ELLIPSE_RATIO = 1.56
const PLATFORM_HEIGHT = 24
const CLEARANCE = 16
const ABOVE_SPAN = 52
const BELOW_SPAN = 76
const BAND_JITTER = 42

/**
 * 水下龙骨基准轮廓 [y, 基准半径]。
 * 整体尺度拉伸至 -396 深渊：y = -10 雕出深邃浪蚀凹槽（r = 71 < 水线 88），
 * 随后外张成棱角分明的潜海冰脊与不对称冰台，再向深渊分化出多支倒悬侧峰与钝底。
 */
const KEEL_KNOTS: ReadonlyArray<readonly [number, number]> = [
  [FLOOR_Y, BOTTOM_RADIUS],
  [FLOOR_Y * 0.88, 36],
  [FLOOR_Y * 0.72, 58],
  [FLOOR_Y * 0.54, 86],
  [FLOOR_Y * 0.36, 108],
  [KEEL_WIDEST_Y, KEEL_MAX_RADIUS],
  [-42, TOP_RADIUS + 18],
  [-20, TOP_RADIUS - 7],
  [-10, TOP_RADIUS - 17],
  [WATER_Y, TOP_RADIUS],
]

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp((x - e0) / (e1 - e0), 0, 1)
  return t * t * (3 - 2 * t)
}

/** 锐折三角波（-1..1）：替代正弦波，形成刀削冰崖与硬朗棱脊 */
function facetWave(a: number): number {
  const TAU = Math.PI * 2
  const m = ((a % TAU) + TAU) % TAU
  const t = m / Math.PI
  return t <= 1 ? 1 - 2 * t : 2 * (t - 1) - 1
}

/** 水下龙骨轴对称基准半径 */
export function keelProfileAt(y: number, shape: BergShape = BERG_SHAPE): number {
  const k = KEEL_KNOTS
  const n = k.length
  let rBase: number
  if (y <= k[0][0]) {
    rBase = k[0][1]
  } else if (y >= k[n - 1][0]) {
    rBase = k[n - 1][1]
  } else {
    let i = 0
    while (i < n - 2 && y > k[i + 1][0]) i++
    const y0 = k[i][0]
    const r0 = k[i][1]
    const y1 = k[i + 1][0]
    const r1 = k[i + 1][1]
    const h = y1 - y0
    const t = (y - y0) / h
    const m0 = i > 0 ? (r1 - k[i - 1][1]) / (y1 - k[i - 1][0]) : (r1 - r0) / h
    const m1 = i < n - 2 ? (k[i + 2][1] - r0) / (k[i + 2][0] - y0) : (r1 - r0) / h
    const t2 = t * t
    const t3 = t2 * t
    rBase =
      (2 * t3 - 3 * t2 + 1) * r0 +
      (t3 - 2 * t2 + t) * h * m0 +
      (-2 * t3 + 3 * t2) * r1 +
      (t3 - t2) * h * m1
  }

  if (shape.topRadius === TOP_RADIUS && shape.keelMaxRadius === KEEL_MAX_RADIUS) {
    return rBase
  }
  const wTop = smoothstep(-32, 0, y)
  const wKeel = smoothstep(FLOOR_Y, -56, y) * (1 - wTop)
  const scale =
    wTop * (shape.topRadius / TOP_RADIUS) +
    wKeel * (shape.keelMaxRadius / KEEL_MAX_RADIUS) +
    (1 - wTop - wKeel)
  return rBase * scale
}

const ELLIPSE_A = Math.sqrt(ELLIPSE_RATIO)
const ELLIPSE_B = 1 / ELLIPSE_A
const ELLIPSE_PHASE = 0.48

/** 强非对称三大冰体凸岬与深海龙骨扶壁 */
const LOBES: ReadonlyArray<readonly [number, number]> = [
  [0.24, 0.28],
  [2.22, 0.2],
  [4.38, 0.24],
]

function lobeFactor(theta: number, twist: number): number {
  let f = 0
  for (let i = 0; i < LOBES.length; i++) {
    const [angle, amp] = LOBES[i]
    const d = Math.cos(theta - angle - twist)
    f += amp * (d > 0 ? Math.pow(d, 1.55) : 0)
  }
  return 1 + f
}

function ellipseFactor(theta: number, twist: number): number {
  const c = Math.cos(theta - twist)
  const s = Math.sin(theta - twist)
  return 1 / Math.sqrt((c / ELLIPSE_A) * (c / ELLIPSE_A) + (s / ELLIPSE_B) * (s / ELLIPSE_B))
}

/** 非对称多尺度冰川劈理切面：打破对称感，雕出深谷与斜脊 */
function cleavageFactor(theta: number, y: number, cleavageDepth = 1): number {
  const depth = Math.max(0, -y)
  const primary = 0.095 * facetWave(2 * theta + 0.55 - depth * 0.0042)
  const secondary = 0.062 * facetWave(3 * theta - 0.95 + depth * 0.0028)
  const chisel = 0.036 * Math.max(0, facetWave(5 * theta + 0.32 - depth * 0.0018))
  const asymRib = 0.028 * facetWave(4 * theta + 1.45 + depth * 0.0015)
  return Math.max(0.55, 1 + (primary + secondary + chisel + asymRib) * cleavageDepth)
}

/** 水线轮廓：方位 θ 上冰体与水面的交线半径 */
export function waterlineRadiusAt(theta: number, shape: BergShape = BERG_SHAPE): number {
  return (
    shape.topRadius *
    ellipseFactor(theta, ELLIPSE_PHASE) *
    lobeFactor(theta, 0) *
    cleavageFactor(theta, 0, shape.cleavageDepth ?? 1)
  )
}

/** 水下倒悬侧峰 / 深海冰牙（模拟底部多叉倒悬尖峰，且各有不同隆起/收窄速率） */
interface KeelSpur {
  angle: number
  startY: number
  tipY: number
  width: number
  amp: number
  slopeExp: number
}

const KEEL_SPURS: ReadonlyArray<KeelSpur> = [
  // 西南侧巨大倒悬冰牙：从 -120 下探至 -336，宽厚外张后收尖
  { angle: 3.42, startY: -120, tipY: -336, width: 0.64, amp: 0.44, slopeExp: 0.68 },
  // 东侧陡削凹形侧峰：从 -88 快速内收于 -258 形成锐利副尖
  { angle: 0.72, startY: -88, tipY: -258, width: 0.52, amp: 0.36, slopeExp: 1.42 },
  // 西北深渊潜根：直探 -376 基底附近的深层侧脊
  { angle: 5.08, startY: -146, tipY: -376, width: 0.68, amp: 0.38, slopeExp: 0.92 },
  // 东南浅海斜鳍：从 -58 伸展至 -198 的不对称侧翼扶壁
  { angle: 1.98, startY: -58, tipY: -198, width: 0.46, amp: 0.28, slopeExp: 1.18 },
  // 北侧深水刃脊：从 -200 延伸至 -386 的深海副峰
  { angle: 4.18, startY: -200, tipY: -386, width: 0.56, amp: 0.34, slopeExp: 0.82 },
]

function keelSpurFactor(y: number, theta: number, cleavageDepth = 1): number {
  let add = 0
  const ampScale = 0.45 + 0.55 * cleavageDepth
  for (let i = 0; i < KEEL_SPURS.length; i++) {
    const sp = KEEL_SPURS[i]
    if (y >= sp.startY || y <= sp.tipY) continue
    const u = clamp((y - sp.tipY) / (sp.startY - sp.tipY), 0, 1)
    const verticalEnv = Math.max(0, Math.sin(Math.PI * Math.pow(u, sp.slopeExp)))
    let dTheta = Math.abs(theta - sp.angle)
    if (dTheta > Math.PI) dTheta = Math.PI * 2 - dTheta
    if (dTheta >= sp.width) continue
    const cosAng = Math.max(0, Math.cos((dTheta / sp.width) * (Math.PI * 0.5)))
    const angEnv = Math.pow(cosAng, 1.55)
    add += sp.amp * ampScale * verticalEnv * angEnv
  }
  return 1 + add
}

/** 水下龙骨在 (y, θ) 的半径：非对称扶壁 + 底部多叉倒悬侧峰 + 差异化收窄速率 */
export function keelRadiusAt(y: number, theta: number, shape: BergShape = BERG_SHAPE): number {
  const ellipseTwist = ELLIPSE_PHASE + y * 0.0018
  const lobeTwist = y * 0.0028
  const cd = shape.cleavageDepth ?? 1
  const depthProgress = clamp(-y / Math.abs(shape.floorY), 0, 1)
  const taperRateMod = 1 + 0.13 * cd * Math.sin(depthProgress * Math.PI) * facetWave(2 * theta - 0.9 + depthProgress * 1.1)
  const stepLedge = 1 + 0.042 * cd * Math.sin(y * 0.088 + facetWave(3 * theta) * 1.4) * Math.sin(depthProgress * Math.PI)
  return (
    shape.keelRadiusAt(y) *
    ellipseFactor(theta, ellipseTwist) *
    lobeFactor(theta, lobeTwist) *
    cleavageFactor(theta, y, cd) *
    keelSpurFactor(y, theta, cd) *
    taperRateMod *
    stepLedge
  )
}

// ── 水上峰体：多组非对称冰塔 + 斜向旋扭脊线 + 崩解断崖与缓坡冰舌 ──

interface Spire {
  bx: number
  bz: number
  lx: number
  lz: number
  h: number
  r: number
  concave: number
  spines: number
  rot: number
  spineAmp: number
  twist?: number
}

const TILT = (13.4 * Math.PI) / 180
const TILT_DIR = 0.52
const MAIN_LEAN = Math.tan(TILT) * PEAK_Y

const SPIRES: ReadonlyArray<Spire> = [
  // 主大教堂冰塔：高耸前倾，四道旋扭斜脊直落海崖
  {
    bx: 4,
    bz: -3,
    lx: Math.cos(TILT_DIR) * MAIN_LEAN,
    lz: Math.sin(TILT_DIR) * MAIN_LEAN,
    h: PEAK_Y,
    r: 78,
    concave: 1.14,
    spines: 4,
    rot: 0.68,
    spineAmp: 0.31,
    twist: 0.42,
  },
  // 西北翼外倾次峰：与主峰形成深邃 V 形冰鞍剪影
  {
    bx: -40,
    bz: 22,
    lx: -15,
    lz: 9,
    h: 118,
    r: 56,
    concave: 1.2,
    spines: 3,
    rot: 2.18,
    spineAmp: 0.29,
    twist: -0.35,
  },
  // 东侧断裂犬牙肩峰
  {
    bx: 38,
    bz: -31,
    lx: 11,
    lz: -11,
    h: 82,
    r: 46,
    concave: 1.24,
    spines: 3,
    rot: -0.45,
    spineAmp: 0.25,
    twist: 0.28,
  },
  // 东南锋利冰塔副峰：拉出前后多层次折面天际线
  {
    bx: 21,
    bz: 44,
    lx: 7,
    lz: 13,
    h: 94,
    r: 42,
    concave: 1.18,
    spines: 4,
    rot: 1.15,
    spineAmp: 0.28,
    twist: -0.46,
  },
  // 西南侧低矮断脊冰牙：连接平板冰架与西北次峰
  {
    bx: -48,
    bz: -20,
    lx: -9,
    lz: -6,
    h: 66,
    r: 44,
    concave: 1.08,
    spines: 3,
    rot: -1.18,
    spineAmp: 0.24,
    twist: 0.22,
  },
]

function spireHeightAt(
  sp: Spire,
  x: number,
  z: number,
  radScale: number,
  peakScale: number,
  leanRatio: number,
  spineScale: number,
): number {
  const bx = sp.bx * radScale
  const bz = sp.bz * radScale
  const lx = sp.lx * leanRatio * peakScale
  const lz = sp.lz * leanRatio * peakScale
  const hCap = sp.h * peakScale
  const rCap = sp.r * radScale
  const spineAmp = sp.spineAmp * spineScale

  const maxR = rCap * (0.7 + spineAmp + 0.16)
  const len2 = lx * lx + lz * lz
  const dx0 = x - bx
  const dz0 = z - bz
  let s = len2 > 1e-6 ? clamp((dx0 * lx + dz0 * lz) / len2, 0, 1) : 0
  // 快速包络剔除：若距主轴线段最近点已超出最大可能半径，直接返回 0
  const nearDx = dx0 - lx * s
  const nearDz = dz0 - lz * s
  if (nearDx * nearDx + nearDz * nearDz >= maxR * maxR) return 0

  let h = 0
  const twist = sp.twist ?? 0
  for (let i = 0; i < 8; i++) {
    const cx = bx + lx * s
    const cz = bz + lz * s
    const dx = x - cx
    const dz = z - cz
    const d = Math.hypot(dx, dz)
    const phi = Math.atan2(dz, dx)
    const rotAtAlt = sp.rot + twist * s
    const ridge1 = 0.5 + 0.5 * facetWave(sp.spines * phi + rotAtAlt)
    const ridge2 = 0.5 + 0.5 * facetWave(2 * phi - rotAtAlt * 0.9 + 0.4)
    const effectiveR = rCap * (0.7 + spineAmp * ridge1 + 0.16 * ridge2)
    const k = 1 - d / Math.max(12, effectiveR)
    const slopeExp = sp.concave * (1 + 0.17 * facetWave(2 * phi - rotAtAlt))
    const terrace = k > 0.08 && k < 0.92 ? 0.032 * Math.sin(k * Math.PI * 3.2) * (0.5 + 0.5 * facetWave(phi + 0.7)) : 0
    h = k > 0 ? hCap * Math.max(0, Math.pow(k, slopeExp) + terrace) : 0
    const nextS = s * 0.35 + (h / hCap) * 0.65
    if (Math.abs(nextS - s) < 2e-4) break
    s = nextS
  }
  return h
}

/** 西南侧高位崩解平板冰架（Tabular Cliff Shelf），拉出非对称阶梯剪影 */
function tabularShelfHeightAt(x: number, z: number, radScale: number, peakScale: number): number {
  const dx = x + 31 * radScale
  const dz = z + 21 * radScale
  const d = Math.hypot(dx * 0.82, dz * 1.12)
  const rim = (59 + 10 * facetWave(3 * Math.atan2(dz, dx) + 0.45)) * radScale
  if (d >= rim) return 0
  const t = clamp((rim - d) / Math.max(6, 14 * radScale), 0, 1)
  const tiltSlope = clamp((-x - z) * 0.08, -5, 9)
  return (50 + tiltSlope) * peakScale * Math.pow(t, 0.36)
}

/** 悬崖边缘陡坎宽度随方位非对称变化：一侧绝壁崩崖、另一侧缓坡冰舌自然滑入海面 */
export function bergHeightAt(x: number, z: number, shape: BergShape = BERG_SHAPE): number {
  const r = Math.hypot(x, z)
  const theta = Math.atan2(z, x)
  const r0 = waterlineRadiusAt(theta, shape)
  if (r >= r0) return 0

  const peakScale = shape.peakY / PEAK_Y
  const radScale = shape.topRadius / TOP_RADIUS
  const leanRatio = Math.tan(((shape.spireLeanDeg ?? 13.4) * Math.PI) / 180) / Math.tan(TILT)
  const spineScale = 0.42 + 0.58 * (shape.cleavageDepth ?? 1)

  const coastalAsym = 0.5 + 0.5 * Math.cos(theta - 2.95)
  const edgeSpan = 0.14 + 0.14 * (1 - coastalAsym)
  const edgeT = clamp((1 - r / r0) / edgeSpan, 0, 1)
  const cliffMask = Math.pow(edgeT, 0.34 + 0.24 * (1 - coastalAsym))

  const shelfBase =
    (9 + 34 * Math.pow(coastalAsym, 1.35)) *
    peakScale *
    (0.84 + 0.26 * (0.5 + 0.5 * facetWave(3 * theta + 0.9)))
  let raw = Math.max(shelfBase, tabularShelfHeightAt(x, z, radScale, peakScale))

  for (let i = 0; i < SPIRES.length; i++) {
    const h = spireHeightAt(SPIRES[i], x, z, radScale, peakScale, leanRatio, spineScale)
    if (h > raw) raw = h
  }
  return Math.max(0, cliffMask * raw)
}

export function bergSummit(shape?: BergShape): { x: number; y: number; z: number } {
  const main = SPIRES[0]
  const peak = shape?.peakY ?? PEAK_Y
  const k = peak / PEAK_Y
  const radScale = (shape?.topRadius ?? TOP_RADIUS) / TOP_RADIUS
  const leanRatio = Math.tan(((shape?.spireLeanDeg ?? 13.4) * Math.PI) / 180) / Math.tan(TILT)
  return {
    x: main.bx * radScale + main.lx * leanRatio * k,
    y: peak,
    z: main.bz * radScale + main.lz * leanRatio * k,
  }
}

function aboveRadiusAt(y: number, theta: number, shape: BergShape): number {
  const r0 = waterlineRadiusAt(theta, shape)
  if (y <= shape.waterY) return r0
  const cos = Math.cos(theta)
  const sin = Math.sin(theta)
  const STEPS = 48
  let prevR = r0
  let ridgeR = 0
  let ridgeH = 0
  for (let i = 1; i <= STEPS; i++) {
    const r = r0 * (1 - i / STEPS)
    const h = bergHeightAt(cos * r, sin * r, shape)
    if (h > ridgeH) {
      ridgeH = h
      ridgeR = r
    }
    if (h >= y) {
      let a = r
      let b = prevR
      for (let k = 0; k < 8; k++) {
        const m = (a + b) * 0.5
        if (bergHeightAt(cos * m, sin * m, shape) >= y) a = m
        else b = m
      }
      return a
    }
    prevR = r
  }
  return ridgeR
}

export function bergSurfaceRadiusAt(y: number, theta: number, shape: BergShape = BERG_SHAPE): number {
  if (y === shape.waterY) return waterlineRadiusAt(theta, shape)
  return y > shape.waterY ? aboveRadiusAt(y, theta, shape) : keelRadiusAt(y, theta, shape)
}

export function bergSurfacePointAt(
  y: number,
  theta: number,
  shape: BergShape = BERG_SHAPE,
): { x: number; y: number; z: number } {
  const r = bergSurfaceRadiusAt(y, theta, shape)
  return { x: Math.cos(theta) * r, y, z: Math.sin(theta) * r }
}

// ── 安全包络 ──

const ENV_STEP = 3
const ENV_THETA = 48
const ENV_PAD = 8
const envelopeCache = new WeakMap<BergShape, Float32Array>()

function buildEnvelope(shape: BergShape): Float32Array {
  const count = Math.ceil((shape.peakY - shape.floorY) / ENV_STEP) + 1
  const raw = new Float32Array(count)
  for (let i = 0; i < count; i++) {
    const y = Math.min(shape.peakY, shape.floorY + i * ENV_STEP)
    let max = 0
    for (let k = 0; k < ENV_THETA; k++) {
      const r = bergSurfaceRadiusAt(y, (k / ENV_THETA) * Math.PI * 2, shape)
      if (r > max) max = r
    }
    raw[i] = max + ENV_PAD
  }
  const table = new Float32Array(count)
  for (let i = 0; i < count; i++) {
    let m = raw[i]
    if (i > 0 && raw[i - 1] > m) m = raw[i - 1]
    if (i + 1 < count && raw[i + 1] > m) m = raw[i + 1]
    table[i] = m
  }
  return table
}

export function bergRadiusAt(y: number, shape: BergShape = BERG_SHAPE): number {
  let envelope = envelopeCache.get(shape)
  if (!envelope) {
    envelope = buildEnvelope(shape)
    envelopeCache.set(shape, envelope)
  }
  const t = clamp((y - shape.floorY) / ENV_STEP, 0, envelope.length - 1)
  const i = Math.min(envelope.length - 2, Math.floor(t))
  const k = t - i
  return envelope[i] + (envelope[i + 1] - envelope[i]) * k
}

// ── 层级带 ──

export function clampTier(tierIndex: number, shape: BergShape = BERG_SHAPE): number {
  return Math.min(shape.aboveTiers + shape.belowTiers - 1, Math.max(0, Math.floor(tierIndex)))
}

export function tierBandY(tierIndex: number, shape: BergShape = BERG_SHAPE): number {
  const i = clampTier(tierIndex, shape)
  if (i < shape.aboveTiers) return shape.waterY + shape.aboveBand * (shape.aboveTiers - i - 0.5)
  return -(i - shape.aboveTiers + 0.5) * shape.belowBand
}

export function tierAtY(y: number, shape: BergShape = BERG_SHAPE): number {
  if (y > shape.waterY) {
    const k = Math.floor((shape.peakY - y) / shape.aboveBand)
    return clamp(k, 0, shape.aboveTiers - 1)
  }
  return shape.aboveTiers + clamp(Math.floor(-y / shape.belowBand), 0, shape.belowTiers - 1)
}

export function isTierAboveWater(tierIndex: number, shape: BergShape = BERG_SHAPE): boolean {
  return clampTier(tierIndex, shape) < shape.aboveTiers
}

export function depthMeters(y: number): number {
  return Math.max(0, Math.round(-y * 2))
}

export function createBergShape(opts: BergMorphOptions = {}): BergShape {
  const peakY = opts.peakHeight ?? PEAK_Y
  const topRadius = opts.topRadius ?? TOP_RADIUS
  const keelMaxRadius = opts.keelMaxRadius ?? KEEL_MAX_RADIUS
  const spireLeanDeg = opts.spireLean ?? 13.4
  const cleavageDepth = opts.cleavageDepth ?? 1

  const shape: BergShape = {
    waterY: WATER_Y,
    peakY,
    floorY: FLOOR_Y,
    topRadius,
    keelMaxRadius,
    keelWidestY: KEEL_WIDEST_Y,
    bottomRadius: BOTTOM_RADIUS,
    ellipseRatio: ELLIPSE_RATIO,
    lobes: LOBES,
    platformHeight: PLATFORM_HEIGHT,
    clearance: CLEARANCE,
    aboveSpan: ABOVE_SPAN,
    belowSpan: BELOW_SPAN,
    bandJitter: BAND_JITTER,
    maxY: peakY + 40,
    minY: FLOOR_Y + 6,
    margin: 4,
    spireLeanDeg,
    cleavageDepth,
    keelRadiusAt: (y) => keelProfileAt(y, shape),
    waterlineRadiusAt: (theta) => waterlineRadiusAt(theta, shape),
    heightAt: (x, z) => bergHeightAt(x, z, shape),
    summit: { x: 0, y: peakY, z: 0 },
    aboveBand: ABOVE_BAND,
    belowBand: BELOW_BAND,
    aboveTiers: ABOVE_TIERS,
    belowTiers: BELOW_TIERS,
  }
  shape.summit = bergSummit(shape)
  return shape
}

export const BERG_SHAPE: BergShape = createBergShape()

export { smoothstep }

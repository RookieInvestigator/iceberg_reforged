/**
 * bergShape —— 冰山形体（解析函数，**唯一真源**）。
 *
 * 形体由三部分组成，全部是解析的（不用噪声、不用旋转体）：
 *  1. 水线轮廓 `waterlineRadiusAt(θ)`：椭圆 + 三个方位上的凸瓣 → 从正上方看不是正圆；
 *  2. 水下龙骨 `keelRadiusAt(y)`：水线 → 最宽处 → 海床钝底的单调 Hermite 轮廓，
 *     叠加同相位的方位瓣 → 冰体随深度扭转；
 *  3. 水上峰体 `bergHeightAt(x, z)`：主峰（倾斜）+ 副峰 + 冰架平台的高度场，
 *     水线处与龙骨共用同一条边界曲线。
 *
 * 节点落位（bergLayout.ts）与网格生成（bergMesh.ts）都只从这里取形体，
 * 所以「节点贴着真实表面」是可验证的（见测试）。
 *
 * 纯数学：不依赖 three / DOM，可直接单测。
 *
 * 世界约定：水面 y = 0；y > 0 是水上冰峰，y < 0 是水下龙骨；单位为世界单位（1 单位 = 2 米）。
 */

/** 形体参数（测试可覆写；默认值就是这座冰山） */
export interface BergShape {
  /** 水面高度 */
  waterY: number
  /** 水上峰顶高度 */
  peakY: number
  /** 海床高度（冰体底） */
  floorY: number
  /** 水线处基准半径 */
  topRadius: number
  /** 龙骨最宽处的基准半径 */
  keelMaxRadius: number
  /** 龙骨最宽处的高度 */
  keelWidestY: number
  /** 海床处钝底半径（不是针尖） */
  bottomRadius: number
  /** 水线轮廓椭圆长短轴比 */
  ellipseRatio: number
  /** 方位瓣（凸出）的方位角与相对幅度 */
  lobes: ReadonlyArray<readonly [angle: number, amplitude: number]>
  /** 水上冰架平台高度 */
  platformHeight: number
  /** 节点净空（节点离冰体表面的最小距离） */
  clearance: number
  /** 水上节点可再向外飘的跨度 */
  aboveSpan: number
  /** 水下节点可再向外飘的跨度 */
  belowSpan: number
  /** 层级带内的高度抖动 */
  bandJitter: number
  /** 相机 / 节点允许的最高点 */
  maxY: number
  /** 相机 / 节点允许的最低点 */
  minY: number
  /** 边界余量 */
  margin: number
  /** 水下龙骨的轴对称基准半径（不含瓣） */
  keelRadiusAt: (y: number) => number
  /** 水线轮廓（方位 θ 的半径） */
  waterlineRadiusAt: (theta: number) => number
  /** 水上高度场 */
  heightAt: (x: number, z: number) => number
  /** 主峰峰顶（世界坐标） */
  summit: { x: number; y: number; z: number }
  /** 水上 tier 带高度 */
  aboveBand: number
  /** 水下 tier 带高度 */
  belowBand: number
  /** 水上 tier 数 */
  aboveTiers: number
  /** 水下 tier 数 */
  belowTiers: number
}

/** 水上 tier 数（tier 0..1） */
export const ABOVE_TIERS = 2
/** 水下 tier 数（tier 2..7） */
export const BELOW_TIERS = 6

/** 水上每个 tier 带的高度 */
export const ABOVE_BAND = 44
/** 水下每个 tier 带的高度 */
export const BELOW_BAND = 44

const WATER_Y = 0
const PEAK_Y = 96
const FLOOR_Y = -(BELOW_TIERS * BELOW_BAND)
const TOP_RADIUS = 104
const KEEL_MAX_RADIUS = 132
const KEEL_WIDEST_Y = -52
const BOTTOM_RADIUS = 34
const ELLIPSE_RATIO = 1.34
const PLATFORM_HEIGHT = 13
const CLEARANCE = 16
const ABOVE_SPAN = 54
const BELOW_SPAN = 78
const BAND_JITTER = 30

/** 水下龙骨的轴对称轮廓控制点 [y, 基准半径]（单调 Hermite 插值） */
const KEEL_KNOTS: ReadonlyArray<readonly [number, number]> = [
  [FLOOR_Y, BOTTOM_RADIUS],
  [FLOOR_Y * 0.9, 46],
  [FLOOR_Y * 0.78, 70],
  [FLOOR_Y * 0.6, 98],
  [FLOOR_Y * 0.42, 120],
  [FLOOR_Y * 0.26, 129],
  [KEEL_WIDEST_Y, KEEL_MAX_RADIUS],
  [-22, TOP_RADIUS + 16],
  [WATER_Y, TOP_RADIUS],
]

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp((x - e0) / (e1 - e0), 0, 1)
  return t * t * (3 - 2 * t)
}

/** 水下龙骨的轴对称基准半径（不含方位瓣） */
export function keelProfileAt(y: number, shape: BergShape = BERG_SHAPE): number {
  const k = KEEL_KNOTS
  const n = k.length
  if (y <= k[0][0]) return k[0][1]
  if (y >= k[n - 1][0]) return k[n - 1][1]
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
  return (
    (2 * t3 - 3 * t2 + 1) * r0 +
    (t3 - 2 * t2 + t) * h * m0 +
    (-2 * t3 + 3 * t2) * r1 +
    (t3 - t2) * h * m1
  )
}

const ELLIPSE_A = Math.sqrt(ELLIPSE_RATIO)
const ELLIPSE_B = 1 / ELLIPSE_A
/** 水线处椭圆主轴的方位（椭圆不随深度扭转太多，瓣才扭转） */
const ELLIPSE_PHASE = 0.6

/** 方位瓣：三个凸出（相位随高度轻微扭转 → 冰体不是旋转体） */
const LOBES: ReadonlyArray<readonly [number, number]> = [
  [0.35, 0.13],
  [2.35, 0.09],
  [4.4, 0.16],
]

function lobeFactor(theta: number, twist: number): number {
  let f = 0
  for (let i = 0; i < LOBES.length; i++) {
    const [angle, amp] = LOBES[i]
    const d = Math.cos(theta - angle - twist)
    // 只保留正向凸出（d > 0 的半边），让轮廓是「鼓起」而不是正弦波
    f += amp * (d > 0 ? d * d : 0)
  }
  return 1 + f
}

function ellipseFactor(theta: number, twist: number): number {
  const c = Math.cos(theta - twist)
  const s = Math.sin(theta - twist)
  return 1 / Math.sqrt((c / ELLIPSE_A) * (c / ELLIPSE_A) + (s / ELLIPSE_B) * (s / ELLIPSE_B))
}

/** 水线轮廓：方位 θ 上冰体与水面的交线半径 */
export function waterlineRadiusAt(theta: number, shape: BergShape = BERG_SHAPE): number {
  return shape.topRadius * ellipseFactor(theta, ELLIPSE_PHASE) * lobeFactor(theta, 0)
}

/**
 * 水下龙骨在 (y, θ) 的半径：轴对称轮廓 × 椭圆 × 瓣。
 * 椭圆的扭转从水线处的 ELLIPSE_PHASE 起随深度增加；瓣的扭转从 0 起（y = 0 时与水线轮廓重合，
 * 保证水线两侧是同一条曲线、没有台阶）。
 */
export function keelRadiusAt(y: number, theta: number, shape: BergShape = BERG_SHAPE): number {
  const ellipseTwist = ELLIPSE_PHASE + y * 0.0021
  const lobeTwist = y * 0.0021
  return shape.keelRadiusAt(y) * ellipseFactor(theta, ellipseTwist) * lobeFactor(theta, lobeTwist)
}

// ── 水上峰体 ──

interface Peak {
  bx: number
  bz: number
  /** 峰顶相对底部中心的偏移（倾斜） */
  lx: number
  lz: number
  h: number
  r: number
  /** 轮廓指数：<1 更尖，>1 更钝 */
  p: number
  /** 截面棱脊幅度（2 阶 / 3 阶） */
  m2: number
  m3: number
}

const TILT = (11 * Math.PI) / 180
const TILT_DIR = 0.52
const MAIN_LEAN = Math.tan(TILT) * PEAK_Y

const PEAKS: ReadonlyArray<Peak> = [
  { bx: 4, bz: -3, lx: Math.cos(TILT_DIR) * MAIN_LEAN, lz: Math.sin(TILT_DIR) * MAIN_LEAN, h: PEAK_Y, r: 66, p: 0.92, m2: 0.2, m3: 0.13 },
  { bx: -40, bz: 24, lx: -5, lz: 4, h: 60, r: 42, p: 1.25, m2: 0.16, m3: 0.1 },
  { bx: 16, bz: -40, lx: 3, lz: -5, h: 34, r: 44, p: 1.6, m2: 0.12, m3: 0.08 },
]

/** 单个峰体在 (x, z) 的高度：峰轴倾斜 → 用不动点迭代求「该高度上的轴心」 */
function peakHeightAt(pk: Peak, x: number, z: number): number {
  let s = 0
  let h = 0
  for (let i = 0; i < 6; i++) {
    const cx = pk.bx + pk.lx * s
    const cz = pk.bz + pk.lz * s
    const dx = x - cx
    const dz = z - cz
    const d = Math.hypot(dx, dz)
    const phi = Math.atan2(dz, dx)
    const lobes = 1 + pk.m2 * Math.cos(2 * phi + 0.9 + s * 2.2) + pk.m3 * Math.cos(3 * phi + 2.4 - s * 1.7)
    const k = 1 - d / (pk.r * lobes)
    h = k > 0 ? pk.h * Math.pow(k, pk.p) : 0
    s = h / pk.h
  }
  return h
}

/** 平台边缘带：占水线半径的比例（之外平台满高，之内一路陡降到水线） */
const PLATFORM_EDGE = 0.42

/** 水上高度场：(x, z) → 冰面高度（水线边界之外为 0） */
export function bergHeightAt(x: number, z: number, shape: BergShape = BERG_SHAPE): number {
  const r = Math.hypot(x, z)
  const r0 = waterlineRadiusAt(Math.atan2(z, x), shape)
  if (r >= r0) return 0
  // 平台边缘：越靠近水线越陡（冰架被浪切出的陡坎）；内侧满高，峰顶不被压低
  const mask = Math.pow(clamp((1 - r / r0) / PLATFORM_EDGE, 0, 1), 0.45)
  let raw = PLATFORM_HEIGHT
  for (let i = 0; i < PEAKS.length; i++) {
    const h = peakHeightAt(PEAKS[i], x, z)
    if (h > raw) raw = h
  }
  return Math.max(0, mask * raw)
}

/** 主峰峰顶（世界坐标）。默认参数不能用 BERG_SHAPE（它初始化时会调用本函数 → TDZ） */
export function bergSummit(shape?: BergShape): { x: number; y: number; z: number } {
  const main = PEAKS[0]
  const peak = shape?.peakY ?? PEAK_Y
  // 倾斜量按峰高换算（覆写形体的峰高时峰顶偏移同步变化）
  const k = peak / PEAK_Y
  return { x: main.bx + main.lx * k, y: peak, z: main.bz + main.lz * k }
}

/**
 * 水上：在方位 θ、高度 y 处，冰面的最外侧半径。
 * 该方位冰体够不到这个高度时返回山脊半径（节点会浮在山脊上方而不是陷进冰里）。
 */
function aboveRadiusAt(y: number, theta: number, shape: BergShape): number {
  const r0 = waterlineRadiusAt(theta, shape)
  if (y <= shape.waterY) return r0
  const cos = Math.cos(theta)
  const sin = Math.sin(theta)
  const STEPS = 36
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

/**
 * 真实表面半径（相对冰轴）。
 * - y == 水面：水线轮廓（两侧共用，保证连续）；
 * - y < 0：水下龙骨（椭圆 × 瓣）；
 * - y > 0：水上高度场在该高度、该方位的最外侧半径。
 */
export function bergSurfaceRadiusAt(y: number, theta: number, shape: BergShape = BERG_SHAPE): number {
  if (y === shape.waterY) return waterlineRadiusAt(theta, shape)
  return y > shape.waterY ? aboveRadiusAt(y, theta, shape) : keelRadiusAt(y, theta, shape)
}

/** 冰体表面点（世界坐标） */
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
const ENV_THETA = 40
/** 包络余量：覆盖采样间隔之间的极值，保证「宁可略大于真实表面」 */
const ENV_PAD = 5
const envelopeCache = new WeakMap<BergShape, Float32Array>()

function buildEnvelope(shape: BergShape): Float32Array {
  const count = Math.round((shape.peakY - shape.floorY) / ENV_STEP) + 1
  const table = new Float32Array(count)
  for (let i = 0; i < count; i++) {
    const y = shape.floorY + i * ENV_STEP
    let max = 0
    for (let k = 0; k < ENV_THETA; k++) {
      const r = bergSurfaceRadiusAt(y, (k / ENV_THETA) * Math.PI * 2, shape)
      if (r > max) max = r
    }
    table[i] = max + ENV_PAD
  }
  return table
}

/**
 * 给定 y 处冰山的安全包络半径：**不小于任何方位上的真实表面**。
 * 相机不穿模（cameraConstraint）与节点壳层下界都依赖它。
 */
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

/** tier 序号钳制到有效范围 */
export function clampTier(tierIndex: number, shape: BergShape = BERG_SHAPE): number {
  return Math.min(shape.aboveTiers + shape.belowTiers - 1, Math.max(0, Math.floor(tierIndex)))
}

/** tier 序号（0-based）→ 带中心 y */
export function tierBandY(tierIndex: number, shape: BergShape = BERG_SHAPE): number {
  const i = clampTier(tierIndex, shape)
  if (i < shape.aboveTiers) return shape.waterY + shape.aboveBand * (shape.aboveTiers - i - 0.5)
  return -(i - shape.aboveTiers + 0.5) * shape.belowBand
}

/** y → 所在层级序号（0-based） */
export function tierAtY(y: number, shape: BergShape = BERG_SHAPE): number {
  if (y > shape.waterY) {
    const k = Math.floor((shape.peakY - y) / shape.aboveBand)
    return clamp(k, 0, shape.aboveTiers - 1)
  }
  return shape.aboveTiers + clamp(Math.floor(-y / shape.belowBand), 0, shape.belowTiers - 1)
}

/** 该 tier 是否在水上 */
export function isTierAboveWater(tierIndex: number, shape: BergShape = BERG_SHAPE): boolean {
  return clampTier(tierIndex, shape) < shape.aboveTiers
}

/** y → 深度米数（1 单位 = 2 米，表显用） */
export function depthMeters(y: number): number {
  return Math.max(0, Math.round(-y * 2))
}

/** 默认形体（这座冰山） */
export const BERG_SHAPE: BergShape = {
  waterY: WATER_Y,
  peakY: PEAK_Y,
  floorY: FLOOR_Y,
  topRadius: TOP_RADIUS,
  keelMaxRadius: KEEL_MAX_RADIUS,
  keelWidestY: KEEL_WIDEST_Y,
  bottomRadius: BOTTOM_RADIUS,
  ellipseRatio: ELLIPSE_RATIO,
  lobes: LOBES,
  platformHeight: PLATFORM_HEIGHT,
  clearance: CLEARANCE,
  aboveSpan: ABOVE_SPAN,
  belowSpan: BELOW_SPAN,
  bandJitter: BAND_JITTER,
  maxY: PEAK_Y + 40,
  minY: FLOOR_Y + 6,
  margin: 4,
  keelRadiusAt: (y) => keelProfileAt(y),
  waterlineRadiusAt: (theta) => waterlineRadiusAt(theta),
  heightAt: (x, z) => bergHeightAt(x, z),
  summit: bergSummit(),  aboveBand: ABOVE_BAND,
  belowBand: BELOW_BAND,
  aboveTiers: ABOVE_TIERS,
  belowTiers: BELOW_TIERS,
}

export { smoothstep }

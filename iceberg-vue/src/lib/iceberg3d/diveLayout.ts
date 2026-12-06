import { mulberry32 } from './prng'

/**
 * 统一世界布局（cruise 水上环绕与 dive 水下潜航共用的**同一套坐标**）。
 *
 * 「同一座冰山，两种介质」：水面恒定在 y=0，一座冰山同时拥有水上冰峰与水下巨大躯干；
 * 词条节点按 tier 落带——浅层（tier 0..2）在水面之上、绕冰峰分布，深层（tier 3..7）
 * 在水面之下、绕躯干分布。因此：
 *  - cruise 看到/点到的是水面之上的那部分节点；
 *  - dive 潜航靠近/声呐锁定的是水面之下的那部分节点；
 *  - 两种介质之间可以互相「隔水相望」（跨介质聚焦时相机停在当前介质的一侧）。
 *
 * 纯逻辑模块：不依赖 three / DOM，可直接单测。
 */

/** 水面高度：整个世界的分界面 */
export const WATER_Y = 0

/** 水上每个 tier 带的高度 */
export const ABOVE_BAND_HEIGHT = 30
/** 水上层带数量（tier 0..2） */
export const ABOVE_TIER_COUNT = 3
/** 水下每个 tier 带的高度 */
export const DIVE_BAND_HEIGHT = 60
/** 水下层带数量（tier 3..7） */
export const BELOW_TIER_COUNT = 5
/** 数据 tier 总数（水上 + 水下） */
export const DIVE_TIER_COUNT = ABOVE_TIER_COUNT + BELOW_TIER_COUNT
/** 海床高度：最深一层带的下沿 */
export const DIVE_FLOOR_Y = -DIVE_BAND_HEIGHT * BELOW_TIER_COUNT
/** 世界半径（水下可航行范围） */
export const DIVE_WORLD_RADIUS = 520

/** 倒悬躯干：水线处半径 */
export const BERG_TOP_RADIUS = 150
/** 倒悬躯干尖端高度（= 海床） */
export const BERG_TIP_Y = DIVE_FLOOR_Y
/** 水上冰峰峰顶高度 */
export const BERG_PEAK_Y = 120
/** 水上冰峰在水线处的半径（远小于躯干：水面之下是宽阔的冰架） */
export const BERG_SPIRE_RADIUS = 46
/** 冰峰轮廓指数：<1 时山体更陡峭 */
export const BERG_SPIRE_POWER = 0.8

/** 节点壳层：水上（贴着冰峰表面向外的最小/最大距离） */
export const NODE_SHELL_ABOVE_MIN = 14
export const NODE_SHELL_ABOVE_SPAN = 34
/** 节点壳层：水下（贴着躯干表面向外的最小距离 / 最大跨度，逐层收敛） */
export const NODE_SHELL_BELOW_MIN = 28
export const NODE_SHELL_BELOW_SPAN = 160
export const NODE_SHELL_BELOW_STEP = 10
/** 节点实例缩放（几何体半径为 1） */
export const NODE_SCALE_MIN = 0.8
export const NODE_SCALE_SPAN = 0.9

/**
 * 给定 y 处冰山表面半径。
 * - y > 0：水上冰峰（从水线处 BERG_SPIRE_RADIUS 收尖到峰顶 BERG_PEAK_Y）；
 * - y <= 0：水下躯干（从水线处 BERG_TOP_RADIUS 线性收尖到 BERG_TIP_Y）。
 * 水线处存在台阶：水面之下是宽阔冰架，水面之上是较窄的冰峰。
 */
export function bergRadiusAt(y: number): number {
  if (y > WATER_Y) {
    if (y >= BERG_PEAK_Y) return 0
    return BERG_SPIRE_RADIUS * Math.pow(1 - y / BERG_PEAK_Y, BERG_SPIRE_POWER)
  }
  if (y <= BERG_TIP_Y) return 0
  return BERG_TOP_RADIUS * (1 - y / BERG_TIP_Y)
}

/** tier 序号钳制到有效范围 */
export function clampTier(tierIndex: number): number {
  return Math.min(DIVE_TIER_COUNT - 1, Math.max(0, Math.floor(tierIndex)))
}

/** tier 序号（0-based）→ 带中心 y */
export function tierBandY(tierIndex: number): number {
  const i = clampTier(tierIndex)
  if (i < ABOVE_TIER_COUNT) return (i + 0.5) * ABOVE_BAND_HEIGHT
  return -(i - ABOVE_TIER_COUNT + 0.5) * DIVE_BAND_HEIGHT
}

/** tier 序号所在带的高度（水上带矮、水下带高） */
export function tierBandHeight(tierIndex: number): number {
  return clampTier(tierIndex) < ABOVE_TIER_COUNT ? ABOVE_BAND_HEIGHT : DIVE_BAND_HEIGHT
}

/** id 字符串 → 32 位种子（与旧错落哈希同算法，保证跨页面一致的手感） */
export function idSeed(id: string): number {
  let h = 0
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) & 0xffffffff
  return h >>> 0
}

export interface DiveNodePos {
  x: number
  y: number
  z: number
  scale: number
}

/**
 * 词条在带内的确定性位置：贴着冰体表面向外的壳层（永不嵌入冰体），
 * y 在带内抖动。位置只由 id + tier 决定，跨模式/跨页面稳定。
 */
export function nodePosition(id: string, tierIndex: number): DiveNodePos {
  const rand = mulberry32(idSeed(id))
  const tier = clampTier(tierIndex)
  const above = tier < ABOVE_TIER_COUNT
  const band = tierBandHeight(tier)

  const y = tierBandY(tier) + (rand() - 0.5) * band * 0.7
  const angle = rand() * Math.PI * 2
  const shell = above
    ? NODE_SHELL_ABOVE_MIN + rand() * NODE_SHELL_ABOVE_SPAN
    : NODE_SHELL_BELOW_MIN + rand() * (NODE_SHELL_BELOW_SPAN - (tier - ABOVE_TIER_COUNT) * NODE_SHELL_BELOW_STEP)
  const radius = bergRadiusAt(y) + shell

  return {
    x: Math.cos(angle) * radius,
    y,
    z: Math.sin(angle) * radius,
    scale: NODE_SCALE_MIN + rand() * NODE_SCALE_SPAN,
  }
}

/** y → 深度米数（1 单位 = 2 米，表显用） */
export function depthMeters(y: number): number {
  return Math.max(0, Math.round(-y * 2))
}

/** y → 所在层级序号（0-based，钳制 0..DIVE_TIER_COUNT-1） */
export function tierAtY(y: number): number {
  if (y > WATER_Y) return Math.min(ABOVE_TIER_COUNT - 1, Math.max(0, Math.floor(y / ABOVE_BAND_HEIGHT)))
  return ABOVE_TIER_COUNT + Math.min(BELOW_TIER_COUNT - 1, Math.max(0, Math.floor(-y / DIVE_BAND_HEIGHT)))
}

/** 该 tier 的节点是否在水面之上（cruise 可直接点选的那部分） */
export function isTierAboveWater(tierIndex: number): boolean {
  return clampTier(tierIndex) < ABOVE_TIER_COUNT
}

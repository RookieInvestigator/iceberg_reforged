/**
 * 3D 冰山 —— 极地暮色 × 哑光板岩霜雪设计真源（WebGL 侧唯一）。
 *
 * 方向：**极地暮色渐入深海幽渊 + 哑光建筑板岩与霜雪冰岩**。
 * - 零全屏泛光（No Bloom）、零棱线荧光：完全依靠雕塑体面转折与极地侧逆光塑形；
 * - 水上极夜冷灰蓝暮色天穹，跨越海面平滑过渡至墨青深海雾效；
 * - 空间词条仅显示当前活跃层级的克制实色标点，仅焦点时显露直连邻域细线。
 */

export const PALETTE = {
  /** 极地暮色天空：天顶 / 地平线薄雾 */
  skyTop: '#111D2B',
  skyHorizon: '#567088',
  /** 深海幽渊水体：表层冷青 / 深渊近黑 */
  water: '#0C2132',
  waterDeep: '#03070E',
  /** 冰山哑光材质：受光霜雪 / 冰岩体色 / 背阴板岩 / 水线边缘高光 / 掠射薄雾 / 深水吸收 */
  iceFrost: '#DFE7EF',
  ice: '#788FA4',
  iceSlate: '#243546',
  iceEdge: '#A9C2D6',
  iceRim: '#C8DAE8',
  iceDeep: '#040B14',
  /** 空间标点与焦点邻域细线 */
  star: '#F4F7FA',
  thread: '#9AB2C7',
  /** 唯一强调色：站点橙（当前焦点 / hover / 活跃刻度） */
  accent: '#FF6A06',
  accentBright: '#FF9A3C',
} as const

export type PaletteKey = keyof typeof PALETTE

/**
 * 动效：临界阻尼弹簧家族
 */
export const MOTION = {
  spring: { stiffness: 170, damping: 26, mass: 1 },
  springCamera: { stiffness: 46, damping: 13.6, mass: 1 },
  springPreface: { stiffness: 112, damping: 23.2, mass: 1 },
  springSnappy: { stiffness: 260, damping: 30, mass: 1 },
  springEstablish: { stiffness: 16, damping: 8, mass: 1 },
  /** 滚轮下潜滑轨阻尼：丝滑且具雕塑惯性 */
  springScroll: { stiffness: 72, damping: 17.0, mass: 1 },
} as const

export type SpringConfig = { stiffness: number; damping: number; mass: number }

/** 色调映射与渲染参数（彻底关闭 Bloom 泛光） */
export const POST = {
  bloomStrength: 0,
  bloomRadius: 0,
  bloomThreshold: 1,
  exposure: 1.02,
} as const

/** 相机：视场角与距离范围 */
export const CAMERA = {
  fov: 36,
  near: 1,
  far: 2800,
  minDistance: 45,
  maxDistance: 960,
} as const

/** 空间锚点：屏幕空间恒定大小实色标点 */
export const STAR = {
  radiusMin: 2.1,
  radiusMax: 3.6,
  hoverScale: 1.45,
  focusScale: 1.75,
  pickRadius: 13,
  pickRadiusCoarse: 23,
} as const

/** 关联丝线：常态完全隐藏（webAlpha = 0），仅在聚焦词条时显示其直接邻域细线 */
export const THREAD = {
  webAlpha: 0,
  focusAlpha: 0.72,
} as const

export const FONT_MONO =
  '"JetBrains Mono", "SF Mono", ui-monospace, Menlo, Consolas, "Noto Sans SC", monospace'

export function cssVars(): Record<string, string> {
  return {
    '--berg-font-mono': FONT_MONO,
    '--berg-accent': PALETTE.accent,
    '--berg-accent-bright': PALETTE.accentBright,
    '--berg-ice-edge': PALETTE.iceEdge,
  }
}

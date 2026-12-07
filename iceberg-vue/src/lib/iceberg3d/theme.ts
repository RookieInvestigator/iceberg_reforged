/**
 * 3D 冰山 —— 设计真源（WebGL 侧唯一）。
 *
 * 方向：**暗玻璃冰山 + 发光词条**。
 * - 冰山是冷色的暗玻璃：体色接近背景，只有棱线与掠射边缘发亮 —— 它是「容器」，不是主角；
 * - 词条是画面里最亮的东西：按分类着色的小光点，亮度/大小由关联度决定；
 * - 「当前 / 锁定」用站点强调色（橙），与全站一致；冰蓝只属于冰与水；
 * - 界面层不另起一套颜色：文字透明度、圆角、缓动、字号全部走站点令牌
 *   （`--white-XX` / `--color-accent` / `--radius-*` / `--ease-*` / `--font-*`），
 *   本文件只导出 WebGL 需要的颜色与弹簧参数（canvas JS 颜色不在站点 CSS 令牌约束内）。
 *
 * 约束：材质 / 后处理只从这里取值，禁止在 shader 里写死颜色。
 */

/** WebGL 调色板（sRGB 十六进制） */
export const PALETTE = {
  /** 天空：顶 / 地平线 */
  skyTop: '#04060A',
  skyHorizon: '#0B1522',
  /** 水的身体：近 / 远 */
  water: '#07131E',
  waterDeep: '#020509',
  /** 冰体：体色（暗玻璃）/ 棱线 / 掠射边缘 / 深水衰减 */
  ice: '#070D15',
  iceEdge: '#6FB6EE',
  iceRim: '#B8DDFB',
  iceDeep: '#020509',
  /** 词条光点：默认色（无分类色时）与关联丝线 */
  star: '#FFFFFF',
  thread: '#BFD9F2',
  /** 唯一强调色：站点橙（当前 / 锁定 / hover） */
  accent: '#FF6A06',
  accentBright: '#FF9A3C',
} as const

export type PaletteKey = keyof typeof PALETTE

/**
 * 动效：统一用临界阻尼弹簧（相机、节点状态、指示器共用同一套手感）。
 * stiffness / damping / mass 供 JS 弹簧使用；CSS 过渡走站点 `--ease-*`。
 */
export const MOTION = {
  /** 默认：节点状态、指示器 */
  spring: { stiffness: 170, damping: 26, mass: 1 },
  /** 相机飞行：更重 */
  springCamera: { stiffness: 70, damping: 16.8, mass: 1 },
  /** 小元素：略快 */
  springSnappy: { stiffness: 260, damping: 30, mass: 1 },
  /** 开场推近：最慢最重的一档 */
  springEstablish: { stiffness: 14, damping: 7.5, mass: 1 },
} as const

export type SpringConfig = { stiffness: number; damping: number; mass: number }

/** 后处理：Bloom 只让光点与冰棱轻微溢出，不把整片画面糊成一片光 */
export const POST = {
  bloomStrength: 0.42,
  bloomRadius: 0.5,
  bloomThreshold: 0.72,
  exposure: 1.04,
} as const

/** 相机：视场角与距离范围（世界单位） */
export const CAMERA = {
  fov: 38,
  near: 1,
  far: 2600,
  minDistance: 70,
  maxDistance: 760,
} as const

/** 节点光点：像素尺寸（与视距无关，恒定屏幕大小） */
export const STAR = {
  /** 最小 / 最大半径（px） */
  radiusMin: 1.3,
  radiusMax: 3.4,
  /** hover / focus 时的放大倍数 */
  hoverScale: 1.5,
  focusScale: 1.9,
  /** 拾取命中半径（px，不含光点自身半径）：桌面 / 触屏 */
  pickRadius: 12,
  pickRadiusCoarse: 22,
} as const

/** 关联丝线：全量底网透明度 / 邻域高亮透明度 */
export const THREAD = {
  webAlpha: 0.028,
  focusAlpha: 0.8,
} as const

/** 等宽数字字体栈（界面层读数用；正文用站点 --font-sans） */
export const FONT_MONO =
  '"JetBrains Mono", "SF Mono", ui-monospace, Menlo, Consolas, "Noto Sans SC", monospace'

/** 生成 CSS 变量：界面层在根元素上一次性注入，只注入 WebGL 侧需要同步的量 */
export function cssVars(): Record<string, string> {
  return {
    '--berg-font-mono': FONT_MONO,
    '--berg-accent': PALETTE.accent,
    '--berg-accent-bright': PALETTE.accentBright,
    '--berg-ice-edge': PALETTE.iceEdge,
  }
}

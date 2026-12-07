/**
 * 3D 冰山 / 潜航 —— 设计真源（唯一）
 *
 * 方向：**精致 · 现代 · 极简**。
 * - 单色冷白 + 石墨近黑，只保留**一个**强调色（冰蓝），且只用于「当前 / 锁定 / hover」。
 * - 不用面板、边框、四角刻度、阴影卡片；信息靠留白、字重、字号、透明度分层。
 * - 动效是主角：全部由**临界阻尼弹簧**驱动，运镜有分镜（establish / orbit / descend / lockOn）。
 * - 环境预设可线性插值（cruise ↔ dive），模式切换是连续过渡而不是硬切。
 *
 * 约束：3D 材质/后处理与 Vue 界面层（通过 cssVars() 注入 CSS 变量）都只从这里取值，
 * 禁止硬编码颜色、字号、时长。
 */

/** 单色体系 + 唯一强调色 */
export const PALETTE = {
  /** 画布底色（石墨近黑） */
  bg: '#0A0B0D',
  bgSoft: '#111317',
  /** 主文字 / 冰体亮面 */
  ink: '#F3F5F7',
  inkDim: 'rgba(243, 245, 247, 0.56)',
  inkFaint: 'rgba(243, 245, 247, 0.28)',
  /** 发丝线（hairline） */
  hair: 'rgba(243, 245, 247, 0.14)',
  hairStrong: 'rgba(243, 245, 247, 0.32)',
  /** 唯一强调色：冰蓝 */
  accent: '#8FD3FF',
  accentSoft: 'rgba(143, 211, 255, 0.16)',
  /** 冰体明暗（单色阶，不做彩色次表面） */
  ice: '#E8EEF2',
  iceShade: '#9AA7B2',
  iceDeep: '#4B5761',
  /** 水下（仅亮度/雾的变化，不引入第二种色相） */
  water: '#0E1A22',
  waterDeep: '#070D12',
} as const

export type PaletteKey = keyof typeof PALETTE

/** 环境预设：underwater=0 水上，=1 水下；中间值用于模式切换的连续插值 */
export interface EnvPreset {
  underwater: number
  fogColor: string
  fogDensity: number
  skyTop: string
  skyHorizon: string
  sunColor: string
  sunIntensity: number
  ambientColor: string
  ambientIntensity: number
  /** 体积光（极简：默认 0） */
  beamColor: string
  beamIntensity: number
  /** 悬浮颗粒（极简：默认 0，最多极轻） */
  particles: number
  exposure: number
  bloomStrength: number
  vignette: number
  grain: number
}

export const ENV: { cruise: EnvPreset; dive: EnvPreset } = {
  cruise: {
    underwater: 0,
    fogColor: '#0B0D10',
    fogDensity: 0.0011,
    skyTop: '#08090B',
    skyHorizon: '#12151A',
    sunColor: '#FFFFFF',
    sunIntensity: 1.5,
    ambientColor: '#8A97A3',
    ambientIntensity: 0.62,
    beamColor: PALETTE.accent,
    beamIntensity: 0,
    particles: 0,
    exposure: 1.0,
    bloomStrength: 0.16,
    vignette: 0.16,
    grain: 0.018,
  },
  dive: {
    underwater: 1,
    fogColor: '#060A0E',
    fogDensity: 0.0052,
    skyTop: '#040608',
    skyHorizon: '#0A1016',
    sunColor: '#DCE9F2',
    sunIntensity: 0.75,
    ambientColor: '#4A5A66',
    ambientIntensity: 0.45,
    beamColor: PALETTE.accent,
    beamIntensity: 0,
    particles: 0,
    exposure: 0.94,
    bloomStrength: 0.2,
    vignette: 0.22,
    grain: 0.022,
  },
}

/** 线性插值两个环境预设（t: 0=cruise, 1=dive） */
export function lerpEnv(t: number): EnvPreset {
  const a = ENV.cruise
  const b = ENV.dive
  const k = Math.min(1, Math.max(0, t))
  const mix = (x: number, y: number) => x + (y - x) * k
  return {
    underwater: k,
    fogColor: mixHex(a.fogColor, b.fogColor, k),
    fogDensity: mix(a.fogDensity, b.fogDensity),
    skyTop: mixHex(a.skyTop, b.skyTop, k),
    skyHorizon: mixHex(a.skyHorizon, b.skyHorizon, k),
    sunColor: mixHex(a.sunColor, b.sunColor, k),
    sunIntensity: mix(a.sunIntensity, b.sunIntensity),
    ambientColor: mixHex(a.ambientColor, b.ambientColor, k),
    ambientIntensity: mix(a.ambientIntensity, b.ambientIntensity),
    beamColor: mixHex(a.beamColor, b.beamColor, k),
    beamIntensity: mix(a.beamIntensity, b.beamIntensity),
    particles: mix(a.particles, b.particles),
    exposure: mix(a.exposure, b.exposure),
    bloomStrength: mix(a.bloomStrength, b.bloomStrength),
    vignette: mix(a.vignette, b.vignette),
    grain: mix(a.grain, b.grain),
  }
}

function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace('#', '')
  const n = h.length === 3 ? h.split('').map((c) => c + c).join('') : h
  return [parseInt(n.slice(0, 2), 16), parseInt(n.slice(2, 4), 16), parseInt(n.slice(4, 6), 16)]
}

export function mixHex(a: string, b: string, t: number): string {
  const [ar, ag, ab] = hexToRgb(a)
  const [br, bg, bb] = hexToRgb(b)
  const k = Math.min(1, Math.max(0, t))
  const to = (x: number, y: number) => Math.round(x + (y - x) * k)
  return `#${[to(ar, br), to(ag, bg), to(ab, bb)].map((v) => v.toString(16).padStart(2, '0')).join('')}`
}

/**
 * 动效：统一用临界阻尼弹簧（3D 与 UI 共用同一套手感）。
 * - stiffness/damping/mass 供 JS 弹簧（相机、节点、指示器）使用
 * - dur* 与 ease* 供 CSS 过渡使用（近似同一条曲线）
 */
export const MOTION = {
  fast: 140,
  base: 260,
  slow: 520,
  /** 近似 expo-out：起步快、收尾极缓 */
  ease: 'cubic-bezier(0.16, 1, 0.3, 1)',
  easeInOut: 'cubic-bezier(0.76, 0, 0.24, 1)',
  /** 临界阻尼弹簧（默认）：不抖动、不回弹过头 */
  spring: { stiffness: 170, damping: 26, mass: 1 },
  /** 更"重"的相机弹簧 */
  springCamera: { stiffness: 90, damping: 20, mass: 1 },
  /** 指示器/小元素：略快 */
  springSnappy: { stiffness: 260, damping: 30, mass: 1 },
  /** 开场推近（establish 分镜）：最慢最重的一档，2% 收敛约 1.6s */
  springEstablish: { stiffness: 12, damping: 6.93, mass: 1 },
} as const

/** 弹簧配置（3D 引擎与界面层共用同一组参数） */
export type SpringConfig = { stiffness: number; damping: number; mass: number }

/** 极简排版：无面板、无边框、无圆角（除极小值），靠字号/字重/透明度分层 */
export const HUD = {
  fontSans: '"Inter", "PingFang SC", "HarmonyOS Sans SC", "Microsoft YaHei", system-ui, sans-serif',
  fontMono: '"JetBrains Mono", "SF Mono", ui-monospace, Menlo, Consolas, monospace',
  /** 小标签 */
  label: 10,
  /** 正文/读数 */
  readout: 13,
  /** 强调读数（深度等） */
  readoutLarge: 22,
  /** 标题 */
  title: 28,
  /** 字距：小标签用大写宽字距 */
  trackLabel: '0.16em',
  trackTitle: '-0.01em',
  hair: 1,
  radius: 2,
  gap: 12,
  pad: 20,
} as const

/** 生成 CSS 变量：界面层在根元素上一次性注入，禁止再硬编码颜色/字号/时长 */
export function cssVars(): Record<string, string> {
  const vars: Record<string, string> = {}
  for (const [k, v] of Object.entries(PALETTE)) {
    // `hair` 与 HUD.hair（1px 宽度）撞名：颜色单独发 --berg-hairline，--berg-hair 只表示宽度
    if (k === 'hair') vars['--berg-hairline'] = v
    else vars[`--berg-${k}`] = v
  }
  vars['--berg-font-sans'] = HUD.fontSans
  vars['--berg-font-mono'] = HUD.fontMono
  vars['--berg-fs-label'] = `${HUD.label}px`
  vars['--berg-fs-readout'] = `${HUD.readout}px`
  vars['--berg-fs-readout-lg'] = `${HUD.readoutLarge}px`
  vars['--berg-fs-title'] = `${HUD.title}px`
  vars['--berg-track-label'] = HUD.trackLabel
  vars['--berg-track-title'] = HUD.trackTitle
  vars['--berg-hair'] = `${HUD.hair}px`
  vars['--berg-radius'] = `${HUD.radius}px`
  vars['--berg-gap'] = `${HUD.gap}px`
  vars['--berg-pad'] = `${HUD.pad}px`
  vars['--berg-dur-fast'] = `${MOTION.fast}ms`
  vars['--berg-dur-base'] = `${MOTION.base}ms`
  vars['--berg-dur-slow'] = `${MOTION.slow}ms`
  vars['--berg-ease'] = MOTION.ease
  vars['--berg-ease-inout'] = MOTION.easeInOut
  return vars
}

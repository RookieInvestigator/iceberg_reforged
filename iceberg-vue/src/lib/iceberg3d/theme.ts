/**
 * 3D 冰山 / 潜航 —— 统一设计令牌（唯一真源）
 *
 * 「同一座冰山，两种介质」：cruise（水上环绕）与 dive（水下潜航）不是两套场景，
 * 而是同一台相机在水面上下的两种状态。所有颜色、环境预设、动效与仪表尺寸都从这里取值，
 * 3D 材质/后处理与 Vue 界面层（通过 cssVars() 注入 CSS 变量）共用同一套语言。
 *
 * 约束：
 * - 色彩只允许「深渊蓝黑 + 冰青白 + 琥珀强调」三族，禁止霓虹紫/彩虹渐变。
 * - 环境预设必须可线性插值（cruise ↔ dive），切换模式时连续过渡而不是硬切。
 * - 界面层禁止硬编码颜色/字号，一律用 --berg-* 变量。
 */

/** 色彩三族：深渊（底）、冰（主体）、琥珀（强调/声呐/目标） */
export const PALETTE = {
  abyss: '#05080d',
  abyssDeep: '#020409',
  water: '#0b2a3f',
  waterDeep: '#061826',
  ice: '#cfefff',
  iceMid: '#8fc7e6',
  iceDeep: '#3a6f8f',
  beam: '#7fd6ff',
  amber: '#ffb454',
  amberDim: '#b97a2e',
  text: '#e8f4fb',
  textDim: '#9db4c4',
  line: 'rgba(207, 239, 255, 0.18)',
  lineStrong: 'rgba(207, 239, 255, 0.38)',
  panel: 'rgba(5, 8, 13, 0.62)',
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
  /** 水下体积光柱强度（水上为 0） */
  beamColor: string
  beamIntensity: number
  /** 浮游颗粒密度（水上为 0） */
  particles: number
  exposure: number
  bloomStrength: number
  vignette: number
  grain: number
}

export const ENV: { cruise: EnvPreset; dive: EnvPreset } = {
  cruise: {
    underwater: 0,
    fogColor: '#0a1420',
    fogDensity: 0.0016,
    skyTop: '#04070c',
    skyHorizon: '#12283a',
    sunColor: '#ffe2bd',
    sunIntensity: 2.1,
    ambientColor: '#4f7fa6',
    ambientIntensity: 0.55,
    beamColor: PALETTE.beam,
    beamIntensity: 0,
    particles: 0,
    exposure: 1.05,
    bloomStrength: 0.55,
    vignette: 0.32,
    grain: 0.035,
  },
  dive: {
    underwater: 1,
    fogColor: '#04121d',
    fogDensity: 0.0085,
    skyTop: '#020409',
    skyHorizon: '#0a2233',
    sunColor: '#9fd8ff',
    sunIntensity: 0.9,
    ambientColor: '#1c4a66',
    ambientIntensity: 0.42,
    beamColor: PALETTE.beam,
    beamIntensity: 1.0,
    particles: 1,
    exposure: 0.98,
    bloomStrength: 0.8,
    vignette: 0.48,
    grain: 0.05,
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

/** 动效档位：全站（3D 补间与 CSS 过渡）只用这三档 */
export const MOTION = {
  fast: 120,
  base: 240,
  slow: 480,
  /** 统一的出场缓动（expo-out 近似） */
  ease: 'cubic-bezier(0.22, 1, 0.36, 1)',
  easeInOut: 'cubic-bezier(0.65, 0, 0.35, 1)',
} as const

/** 仪表（HUD）设计语言：细线框 + 等宽数字 + 角标刻度 */
export const HUD = {
  fontMono: '"JetBrains Mono", "SF Mono", ui-monospace, Menlo, Consolas, monospace',
  fontSans: '"Inter", "PingFang SC", "HarmonyOS Sans SC", "Microsoft YaHei", system-ui, sans-serif',
  radius: 10,
  stroke: 1,
  padX: 14,
  padY: 10,
  gap: 8,
  /** 角标刻度长度 */
  corner: 10,
  /** 数字读数字号（tabular-nums） */
  readout: 20,
  label: 11,
} as const

/** 生成 CSS 变量：界面层在根元素上一次性注入，禁止再硬编码颜色/字号/时长 */
export function cssVars(): Record<string, string> {
  const vars: Record<string, string> = {}
  for (const [k, v] of Object.entries(PALETTE)) {
    vars[`--berg-${k}`] = v
  }
  vars['--berg-font-mono'] = HUD.fontMono
  vars['--berg-font-sans'] = HUD.fontSans
  vars['--berg-radius'] = `${HUD.radius}px`
  vars['--berg-stroke'] = `${HUD.stroke}px`
  vars['--berg-pad-x'] = `${HUD.padX}px`
  vars['--berg-pad-y'] = `${HUD.padY}px`
  vars['--berg-gap'] = `${HUD.gap}px`
  vars['--berg-corner'] = `${HUD.corner}px`
  vars['--berg-readout'] = `${HUD.readout}px`
  vars['--berg-label'] = `${HUD.label}px`
  vars['--berg-dur-fast'] = `${MOTION.fast}ms`
  vars['--berg-dur-base'] = `${MOTION.base}ms`
  vars['--berg-dur-slow'] = `${MOTION.slow}ms`
  vars['--berg-ease'] = MOTION.ease
  vars['--berg-ease-inout'] = MOTION.easeInOut
  return vars
}

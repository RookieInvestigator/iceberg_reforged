import { ENV, PALETTE, mixHex, type EnvPreset } from './theme'
import { DIVE_FLOOR_Y, WATER_Y } from './diveLayout'

/**
 * 环境预设的零分配插值 + 深度调制。
 *
 * `theme.ts` 的 `lerpEnv(t)` 是唯一真源（每次调用返回新对象）；这里提供等价的
 * 「写入既有对象」版本，供渲染循环在模式切换的过渡帧里复用同一个 EnvPreset，
 * 避免每帧 new。测试锁定两者数值一致。
 */

export function createEnvState(): EnvPreset {
  return { ...ENV.cruise }
}

/** 与 theme.lerpEnv 等价，但写入 out（out 可与入参复用同一对象） */
export function lerpEnvInto(t: number, out: EnvPreset): EnvPreset {
  const k = Math.min(1, Math.max(0, t))
  const a = ENV.cruise
  const b = ENV.dive
  const mix = (x: number, y: number) => x + (y - x) * k

  out.underwater = k
  out.fogColor = mixHex(a.fogColor, b.fogColor, k)
  out.fogDensity = mix(a.fogDensity, b.fogDensity)
  out.skyTop = mixHex(a.skyTop, b.skyTop, k)
  out.skyHorizon = mixHex(a.skyHorizon, b.skyHorizon, k)
  out.sunColor = mixHex(a.sunColor, b.sunColor, k)
  out.sunIntensity = mix(a.sunIntensity, b.sunIntensity)
  out.ambientColor = mixHex(a.ambientColor, b.ambientColor, k)
  out.ambientIntensity = mix(a.ambientIntensity, b.ambientIntensity)
  out.beamColor = mixHex(a.beamColor, b.beamColor, k)
  out.beamIntensity = mix(a.beamIntensity, b.beamIntensity)
  out.particles = mix(a.particles, b.particles)
  out.exposure = mix(a.exposure, b.exposure)
  out.bloomStrength = mix(a.bloomStrength, b.bloomStrength)
  out.vignette = mix(a.vignette, b.vignette)
  out.grain = mix(a.grain, b.grain)
  return out
}

/** 深度比例：水面 = 0，海床 = 1（水面之上恒为 0） */
export function depthRatio(y: number): number {
  if (y >= WATER_Y) return 0
  return Math.min(1, Math.max(0, y / DIVE_FLOOR_Y))
}

/**
 * 深度调制：越深越暗（雾更浓、雾色趋向深水、主光与环境光衰减）。
 * 只改亮度与雾，**不引入第二种色相**；颜色仍然只来自 theme 的 PALETTE。
 * k=0 时是恒等变换，保证与预设连续衔接。
 */
export function deepenEnv(env: EnvPreset, k: number, out: EnvPreset): EnvPreset {
  const d = Math.min(1, Math.max(0, k))
  out.underwater = env.underwater
  out.fogColor = mixHex(env.fogColor, PALETTE.waterDeep, d * 0.5)
  out.fogDensity = env.fogDensity * (1 + d * 0.65)
  out.skyTop = env.skyTop
  out.skyHorizon = env.skyHorizon
  out.sunColor = env.sunColor
  out.sunIntensity = env.sunIntensity * (1 - d * 0.4)
  out.ambientColor = env.ambientColor
  out.ambientIntensity = env.ambientIntensity * (1 - d * 0.35)
  out.beamColor = env.beamColor
  out.beamIntensity = env.beamIntensity * (1 - d * 0.55)
  out.particles = env.particles
  out.exposure = env.exposure
  out.bloomStrength = env.bloomStrength
  out.vignette = Math.min(1, env.vignette * (1 + d * 0.35))
  out.grain = env.grain
  return out
}

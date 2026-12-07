import type { SpringConfig } from './theme'

/**
 * 弹簧积分器 —— 3D 侧**所有**动效（相机 / 节点 / 聚焦环 / 指示器）的唯一驱动。
 *
 * 为什么不用补间：补间是「时长 + 缓动曲线」的固定剧本，中途改目标必须重开一段，
 * 速度会从 0 重新起步（生硬）。弹簧是「当前位置 + 当前速度 + 目标」，任何时刻改目标
 * 都从当前速度继续，天然可打断、可连续衔接 —— 这正是 reel 级运镜的手感来源。
 *
 * 数值方案：**解析解**（不是欧拉积分）。欠阻尼 / 临界 / 过阻尼三种情形各用闭式解，
 * 因此帧率无关（16ms 与 33ms 的结果一致）、大步长不会发散，也不会因为 dt 抖动而抖动。
 * theme.MOTION 里的三档参数都贴着临界阻尼（ζ≈1），所以实际观感是「起步快、收尾极缓、无回弹」。
 *
 * 零分配：状态放在调用方的对象里（SpringState / Spring3），热路径不产生垃圾。
 */

export interface SpringState {
  value: number
  velocity: number
  target: number
}

/** 位置阈值：低于它且速度也足够小即视为收敛 */
const SETTLE_EPS = 1e-4
const SETTLE_VEL = 1e-3

export function createSpring(value = 0): SpringState {
  return { value, velocity: 0, target: value }
}

/** 阻尼比 ζ = c / (2√(km))：1 = 临界阻尼，<1 欠阻尼（有回弹），>1 过阻尼（更钝） */
export function dampingRatio(cfg: SpringConfig): number {
  return cfg.damping / (2 * Math.sqrt(cfg.stiffness * cfg.mass))
}

/** 固有角频率 ω₀ = √(k/m) */
export function springOmega(cfg: SpringConfig): number {
  return Math.sqrt(cfg.stiffness / Math.max(1e-6, cfg.mass))
}

/**
 * 推进一步（解析解，帧率无关）。
 * 收敛后直接吸附到 target 并清零速度，避免「永远差一点点」的尾部渲染。
 */
export function stepSpring(s: SpringState, cfg: SpringConfig, dt: number): void {
  if (dt <= 0) return
  const x0 = s.value - s.target
  const v0 = s.velocity
  if (Math.abs(x0) < SETTLE_EPS && Math.abs(v0) < SETTLE_VEL) {
    s.value = s.target
    s.velocity = 0
    return
  }

  const m = Math.max(1e-6, cfg.mass)
  const w0 = Math.sqrt(cfg.stiffness / m)
  const zeta = cfg.damping / (2 * Math.sqrt(cfg.stiffness * m))
  let x: number
  let v: number

  if (zeta < 0.9999) {
    // 欠阻尼：e^{-ζω₀t}(A·cos ω_d t + B·sin ω_d t)
    const a = zeta * w0
    const wd = w0 * Math.sqrt(1 - zeta * zeta)
    const e = Math.exp(-a * dt)
    const A = x0
    const B = (v0 + a * x0) / wd
    const c = Math.cos(wd * dt)
    const sn = Math.sin(wd * dt)
    x = e * (A * c + B * sn)
    v = e * ((B * wd - a * A) * c - (A * wd + a * B) * sn)
  } else if (zeta > 1.0001) {
    // 过阻尼：两个实指数
    const sq = Math.sqrt(zeta * zeta - 1)
    const r1 = -w0 * (zeta - sq)
    const r2 = -w0 * (zeta + sq)
    const A = (v0 - r2 * x0) / (r1 - r2)
    const B = x0 - A
    const e1 = Math.exp(r1 * dt)
    const e2 = Math.exp(r2 * dt)
    x = A * e1 + B * e2
    v = A * r1 * e1 + B * r2 * e2
  } else {
    // 临界阻尼：(A + B·t)·e^{-ω₀t}
    const e = Math.exp(-w0 * dt)
    const A = x0
    const B = v0 + w0 * x0
    x = (A + B * dt) * e
    v = (B - w0 * (A + B * dt)) * e
  }

  s.value = s.target + x
  s.velocity = v
}

/** 直落终值（减弱动效 / 初始化）：value = target = value，速度清零 */
export function snapSpring(s: SpringState, value: number): void {
  s.value = value
  s.target = value
  s.velocity = 0
}

/** 只改目标，保留当前速度（可打断、连续衔接的关键） */
export function retargetSpring(s: SpringState, target: number): void {
  s.target = target
}

export function isSpringSettled(s: SpringState, eps = SETTLE_EPS): boolean {
  return Math.abs(s.value - s.target) <= eps && Math.abs(s.velocity) <= SETTLE_VEL
}

/** 三分量弹簧（相机注视点 / 节点磁吸位移）：内部就是三个独立的一维弹簧 */
export class Spring3 {
  readonly x: SpringState
  readonly y: SpringState
  readonly z: SpringState

  constructor(x = 0, y = 0, z = 0) {
    this.x = { value: x, velocity: 0, target: x }
    this.y = { value: y, velocity: 0, target: y }
    this.z = { value: z, velocity: 0, target: z }
  }

  step(cfg: SpringConfig, dt: number): void {
    stepSpring(this.x, cfg, dt)
    stepSpring(this.y, cfg, dt)
    stepSpring(this.z, cfg, dt)
  }

  retarget(x: number, y: number, z: number): void {
    this.x.target = x
    this.y.target = y
    this.z.target = z
  }

  snap(x: number, y: number, z: number): void {
    snapSpring(this.x, x)
    snapSpring(this.y, y)
    snapSpring(this.z, z)
  }

  settled(): boolean {
    return isSpringSettled(this.x) && isSpringSettled(this.y) && isSpringSettled(this.z)
  }
}

/**
 * 最短角度差（-π..π）：柱坐标运镜用它保证「沿最短弧线」飞过去，而不是绕远路。
 */
export function shortestAngle(from: number, to: number): number {
  const TAU = Math.PI * 2
  let d = (to - from) % TAU
  if (d > Math.PI) d -= TAU
  else if (d < -Math.PI) d += TAU
  return d
}

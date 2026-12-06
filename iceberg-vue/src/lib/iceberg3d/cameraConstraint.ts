import * as THREE from 'three'
import { DIVE_FLOOR_Y, DIVE_WORLD_RADIUS, WATER_Y, bergRadiusAt } from './diveLayout'

/**
 * 统一相机约束（cruise 轨道环绕与 dive 自由潜航共用同一套规则）。
 *
 * 三条硬规则对两种介质同时成立：
 *  1. 世界边界：水平半径不超过 maxRadius；
 *  2. 不穿模：与冰体表面保持净空（净空按介质取值，水下躯干更宽）；
 *  3. 介质边界：cruise 永远在水面之上，dive 永远在水面之下。
 *
 * 纯数学（只用 three 的向量运算，不碰 DOM / WebGL），可直接单测。
 */

/** 相机在某一介质内允许活动的范围 */
export interface CameraBounds {
  minY: number
  maxY: number
  maxRadius: number
}

/** 水上环绕：永远在水面之上 */
export const CRUISE_BOUNDS: CameraBounds = {
  minY: 14,
  maxY: 430,
  maxRadius: 470,
}

/** 水下潜航：永远在水面之下，且不触底 */
export const DIVE_BOUNDS: CameraBounds = {
  minY: DIVE_FLOOR_Y + 12,
  maxY: -6,
  maxRadius: DIVE_WORLD_RADIUS - 40,
}

/** 模式切换途中：允许跨越水面，但仍然受世界边界与不穿模约束 */
export const TRANSITION_BOUNDS: CameraBounds = {
  minY: DIVE_BOUNDS.minY,
  maxY: CRUISE_BOUNDS.maxY,
  maxRadius: DIVE_BOUNDS.maxRadius,
}

/** 与冰体表面的最小净空（水上冰峰 / 水下躯干） */
export const BERG_CLEARANCE_ABOVE = 18
export const BERG_CLEARANCE_BELOW = 36

export function bergClearance(y: number): number {
  return y > WATER_Y ? BERG_CLEARANCE_ABOVE : BERG_CLEARANCE_BELOW
}

/**
 * 把相机位置投影回合法区域。返回是否发生了修正（未修正时向量保持原值）。
 * 半径为 0（正好在冰轴上）时沿 +X 推出，避免除零。
 */
export function constrainCameraPosition(pos: THREE.Vector3, bounds: CameraBounds): boolean {
  let changed = false

  const clampedY = Math.min(bounds.maxY, Math.max(bounds.minY, pos.y))
  if (clampedY !== pos.y) {
    pos.y = clampedY
    changed = true
  }

  const radial = Math.hypot(pos.x, pos.z)
  const minR = bergRadiusAt(pos.y) + bergClearance(pos.y)
  const maxR = Math.max(minR, bounds.maxRadius)
  if (radial < minR || radial > maxR) {
    const target = Math.min(maxR, Math.max(minR, radial))
    if (radial < 1e-4) {
      pos.x = target
      pos.z = 0
    } else {
      const k = target / radial
      pos.x *= k
      pos.z *= k
    }
    changed = true
  }

  return changed
}

/** 位置是否已经满足约束（不做修正，测试与断言用） */
export function isCameraPositionValid(pos: THREE.Vector3, bounds: CameraBounds): boolean {
  if (pos.y < bounds.minY || pos.y > bounds.maxY) return false
  const radial = Math.hypot(pos.x, pos.z)
  return radial >= bergRadiusAt(pos.y) + bergClearance(pos.y) - 1e-6 && radial <= bounds.maxRadius + 1e-6
}

/**
 * 统一阻尼曲线：cruise 的轨道阻尼与 dive 的速度/朝向阻尼都取自同一个常数，
 * 保证两种介质的手感一致（帧率无关的指数衰减）。
 */
export const RIG_DAMPING = 5.2

/** 帧率无关的指数阻尼系数：lerp(current, target, dampFactor(dt)) */
export function dampFactor(dt: number, lambda = RIG_DAMPING): number {
  return 1 - Math.exp(-lambda * Math.max(0, dt))
}

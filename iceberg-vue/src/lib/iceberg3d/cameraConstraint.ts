import * as THREE from 'three'
import { BERG_SHAPE, bergRadiusAt } from './bergShape'

/**
 * 相机约束（纯数学，只用 three 的向量运算，不碰 DOM / WebGL，可直接单测）。
 *
 * 两条硬规则：
 *  1. 不穿模：与冰体表面保持净空；
 *  2. 不掉到海床之下、不翻到冰体正上方（由 OrbitControls 的极角范围保证，这里只管高度下限）。
 */

/** 相机允许的活动范围 */
export interface CameraBounds {
  minY: number
  maxY: number
  maxRadius: number
}

export const CAMERA_BOUNDS: CameraBounds = {
  minY: BERG_SHAPE.minY + BERG_SHAPE.margin,
  maxY: BERG_SHAPE.maxY,
  maxRadius: 720,
}

/** 与冰体表面的最小净空 */
export const BERG_CLEARANCE = BERG_SHAPE.clearance

/**
 * 把相机位置投影回合法区域。返回是否发生了修正（未修正时向量保持原值）。
 * 半径为 0（正好在冰轴上）时沿 +X 推出，避免除零。
 */
export function constrainCameraPosition(pos: THREE.Vector3, bounds: CameraBounds = CAMERA_BOUNDS): boolean {
  let changed = false

  const clampedY = Math.min(bounds.maxY, Math.max(bounds.minY, pos.y))
  if (clampedY !== pos.y) {
    pos.y = clampedY
    changed = true
  }

  const radial = Math.hypot(pos.x, pos.z)
  const minR = bergRadiusAt(pos.y) + BERG_CLEARANCE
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
export function isCameraPositionValid(pos: THREE.Vector3, bounds: CameraBounds = CAMERA_BOUNDS): boolean {
  if (pos.y < bounds.minY || pos.y > bounds.maxY) return false
  const radial = Math.hypot(pos.x, pos.z)
  return radial >= bergRadiusAt(pos.y) + BERG_CLEARANCE - 1e-6 && radial <= bounds.maxRadius + 1e-6
}

/** 帧率无关的指数阻尼系数：lerp(current, target, dampFactor(dt)) */
export function dampFactor(dt: number, lambda: number): number {
  return 1 - Math.exp(-lambda * Math.max(0, dt))
}

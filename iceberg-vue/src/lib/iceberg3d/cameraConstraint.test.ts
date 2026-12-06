import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import {
  BERG_CLEARANCE_ABOVE,
  BERG_CLEARANCE_BELOW,
  CRUISE_BOUNDS,
  DIVE_BOUNDS,
  RIG_DAMPING,
  TRANSITION_BOUNDS,
  bergClearance,
  constrainCameraPosition,
  dampFactor,
  isCameraPositionValid,
} from './cameraConstraint'
import { BERG_TIP_Y, DIVE_FLOOR_Y, WATER_Y, bergRadiusAt } from './diveLayout'

const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z)

describe('cameraConstraint（统一相机约束）', () => {
  it('cruise 永远在水面之上：水下位置被推回水面以上', () => {
    const p = v(200, -80, 0)
    expect(constrainCameraPosition(p, CRUISE_BOUNDS)).toBe(true)
    expect(p.y).toBe(CRUISE_BOUNDS.minY)
    expect(p.y).toBeGreaterThan(WATER_Y)
    expect(isCameraPositionValid(p, CRUISE_BOUNDS)).toBe(true)
  })

  it('dive 永远在水面之下：水上位置被压回水面以下，且不触底', () => {
    const p = v(200, 90, 0)
    expect(constrainCameraPosition(p, DIVE_BOUNDS)).toBe(true)
    expect(p.y).toBe(DIVE_BOUNDS.maxY)
    expect(p.y).toBeLessThan(WATER_Y)

    const deep = v(200, DIVE_FLOOR_Y - 500, 0)
    constrainCameraPosition(deep, DIVE_BOUNDS)
    expect(deep.y).toBe(DIVE_BOUNDS.minY)
    expect(deep.y).toBeGreaterThan(DIVE_FLOOR_Y)
  })

  it('不穿模：进入冰体内部的位置被沿径向推出', () => {
    // 水下躯干内部
    const inside = v(10, -60, 0)
    expect(constrainCameraPosition(inside, DIVE_BOUNDS)).toBe(true)
    expect(Math.hypot(inside.x, inside.z)).toBeCloseTo(bergRadiusAt(-60) + BERG_CLEARANCE_BELOW, 6)

    // 水上冰峰内部
    const insideSpire = v(3, 40, 0)
    expect(constrainCameraPosition(insideSpire, CRUISE_BOUNDS)).toBe(true)
    expect(Math.hypot(insideSpire.x, insideSpire.z)).toBeCloseTo(bergRadiusAt(40) + BERG_CLEARANCE_ABOVE, 6)
  })

  it('正好在冰轴上（半径 0）时沿 +X 推出，不产生 NaN', () => {
    const p = v(0, -120, 0)
    constrainCameraPosition(p, DIVE_BOUNDS)
    expect(Number.isFinite(p.x)).toBe(true)
    expect(Number.isFinite(p.z)).toBe(true)
    expect(p.x).toBeGreaterThan(bergRadiusAt(-120))
    expect(p.z).toBe(0)
  })

  it('世界边界：超出水平半径被拉回', () => {
    const p = v(4000, -100, 0)
    expect(constrainCameraPosition(p, DIVE_BOUNDS)).toBe(true)
    expect(Math.hypot(p.x, p.z)).toBeCloseTo(DIVE_BOUNDS.maxRadius, 6)

    const above = v(0, 200, 4000)
    constrainCameraPosition(above, CRUISE_BOUNDS)
    expect(Math.hypot(above.x, above.z)).toBeCloseTo(CRUISE_BOUNDS.maxRadius, 6)
  })

  it('合法位置不被修改（返回 false）', () => {
    const p = v(260, -100, 40)
    const copy = p.clone()
    expect(constrainCameraPosition(p, DIVE_BOUNDS)).toBe(false)
    expect(p.equals(copy)).toBe(true)
    expect(isCameraPositionValid(p, DIVE_BOUNDS)).toBe(true)
  })

  it('过渡边界允许跨越水面，但仍受世界边界与不穿模约束', () => {
    expect(TRANSITION_BOUNDS.minY).toBe(DIVE_BOUNDS.minY)
    expect(TRANSITION_BOUNDS.maxY).toBe(CRUISE_BOUNDS.maxY)
    const p = v(5, 10, 0)
    constrainCameraPosition(p, TRANSITION_BOUNDS)
    expect(p.y).toBe(10) // 不强制介质
    expect(Math.hypot(p.x, p.z)).toBeGreaterThan(bergRadiusAt(10))
  })

  it('净空按介质取值：水下躯干比水上冰峰留得更多', () => {
    expect(bergClearance(10)).toBe(BERG_CLEARANCE_ABOVE)
    expect(bergClearance(-10)).toBe(BERG_CLEARANCE_BELOW)
    expect(BERG_CLEARANCE_BELOW).toBeGreaterThan(BERG_CLEARANCE_ABOVE)
  })

  it('冰体轮廓在海床收零：最深处仍留有净空', () => {
    expect(bergRadiusAt(BERG_TIP_Y)).toBe(0)
    const p = v(0, DIVE_BOUNDS.minY, 0)
    constrainCameraPosition(p, DIVE_BOUNDS)
    expect(Math.hypot(p.x, p.z)).toBeGreaterThan(0)
  })

  it('统一阻尼曲线：帧率无关、单调、趋近 1', () => {
    expect(dampFactor(0)).toBe(0)
    expect(dampFactor(0.016)).toBeGreaterThan(0)
    expect(dampFactor(0.016)).toBeLessThan(dampFactor(0.033))
    expect(dampFactor(10)).toBeCloseTo(1, 6)
    // 同一时间常数下，两帧 16ms 与一帧 32ms 的合成效果一致（指数衰减可交换）
    const two = 1 - (1 - dampFactor(0.016)) * (1 - dampFactor(0.016))
    expect(two).toBeCloseTo(dampFactor(0.032), 10)
    expect(RIG_DAMPING).toBeGreaterThan(0)
  })
})

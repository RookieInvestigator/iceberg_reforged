import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import {
  BERG_CLEARANCE,
  CAMERA_BOUNDS,
  constrainCameraPosition,
  dampFactor,
  isCameraPositionValid,
} from './cameraConstraint'
import { BERG_SHAPE, bergRadiusAt, bergSurfaceRadiusAt } from './bergShape'

const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z)

describe('cameraConstraint（相机约束）', () => {
  it('不穿模：进入冰体内部的位置被沿径向推出', () => {
    // 水下龙骨内部
    const inside = v(10, -80, 0)
    expect(constrainCameraPosition(inside)).toBe(true)
    expect(Math.hypot(inside.x, inside.z)).toBeCloseTo(bergRadiusAt(-80) + BERG_CLEARANCE, 6)

    // 水上冰峰内部
    const insideSpire = v(3, 30, 0)
    expect(constrainCameraPosition(insideSpire)).toBe(true)
    expect(Math.hypot(insideSpire.x, insideSpire.z)).toBeCloseTo(bergRadiusAt(30) + BERG_CLEARANCE, 6)
  })

  it('正好在冰轴上（半径 0）时沿 +X 推出，不产生 NaN', () => {
    const p = v(0, -120, 0)
    constrainCameraPosition(p)
    expect(Number.isFinite(p.x)).toBe(true)
    expect(Number.isFinite(p.z)).toBe(true)
    expect(p.x).toBeGreaterThan(bergRadiusAt(-120))
    expect(p.z).toBe(0)
  })

  it('高度下限：掉到海床之下的位置被拉回', () => {
    const p = v(200, BERG_SHAPE.floorY - 500, 0)
    expect(constrainCameraPosition(p)).toBe(true)
    expect(p.y).toBe(CAMERA_BOUNDS.minY)
    expect(p.y).toBeGreaterThan(BERG_SHAPE.floorY)
  })

  it('世界边界：超出水平半径被拉回', () => {
    const p = v(4000, -100, 0)
    expect(constrainCameraPosition(p)).toBe(true)
    expect(Math.hypot(p.x, p.z)).toBeCloseTo(CAMERA_BOUNDS.maxRadius, 6)
  })

  it('合法位置不被修改（返回 false）', () => {
    const p = v(300, -100, 40)
    const copy = p.clone()
    expect(constrainCameraPosition(p)).toBe(false)
    expect(p.equals(copy)).toBe(true)
    expect(isCameraPositionValid(p)).toBe(true)
  })

  it('冰体轮廓在海床是钝底：最深处仍留有净空', () => {
    expect(bergRadiusAt(BERG_SHAPE.floorY)).toBeGreaterThan(0)
    expect(bergRadiusAt(BERG_SHAPE.floorY)).toBeGreaterThanOrEqual(bergSurfaceRadiusAt(BERG_SHAPE.floorY, 0))
    const p = v(0, CAMERA_BOUNDS.minY, 0)
    constrainCameraPosition(p)
    expect(Math.hypot(p.x, p.z)).toBeGreaterThan(bergRadiusAt(p.y))
  })

  it('指数阻尼：帧率无关、单调、趋近 1', () => {
    expect(dampFactor(0, 5)).toBe(0)
    expect(dampFactor(0.016, 5)).toBeGreaterThan(0)
    expect(dampFactor(0.016, 5)).toBeLessThan(dampFactor(0.033, 5))
    expect(dampFactor(10, 5)).toBeCloseTo(1, 6)
    // 同一时间常数下，两帧 16ms 与一帧 32ms 的合成效果一致（指数衰减可交换）
    const two = 1 - (1 - dampFactor(0.016, 5)) * (1 - dampFactor(0.016, 5))
    expect(two).toBeCloseTo(dampFactor(0.032, 5), 10)
  })
})

import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { DivePilot } from './diveMode'
import { DIVE_BOUNDS, isCameraPositionValid } from './cameraConstraint'
import { WATER_Y, bergRadiusAt } from './diveLayout'

const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z)

describe('DivePilot（潜航运动学，无独立场景/相机）', () => {
  it('推进产生位移，且永远留在水面之下', () => {
    const pilot = new DivePilot()
    pilot.setPose(v(300, -60, 0), v(0, -60, 0))
    pilot.input.thrust = 1
    for (let i = 0; i < 120; i++) pilot.update(1 / 60, false)
    expect(pilot.position.distanceTo(v(300, -60, 0))).toBeGreaterThan(5)
    expect(pilot.position.y).toBeLessThan(WATER_Y)
    expect(isCameraPositionValid(pilot.position, DIVE_BOUNDS)).toBe(true)
  })

  it('无输入时速度指数衰减到 0（与 cruise 同一阻尼曲线）', () => {
    const pilot = new DivePilot()
    pilot.setPose(v(320, -80, 0), v(0, -80, 0))
    pilot.input.thrust = 1
    for (let i = 0; i < 30; i++) pilot.update(1 / 60, false)
    const speed = pilot.velocity.length()
    expect(speed).toBeGreaterThan(1)
    pilot.clearInput()
    for (let i = 0; i < 600; i++) pilot.update(1 / 60, false)
    expect(pilot.velocity.length()).toBeLessThan(0.05)
    expect(pilot.speedKn()).toBe(0)
  })

  it('竖直输入同样被约束在潜航范围内', () => {
    const pilot = new DivePilot()
    pilot.setPose(v(300, -100, 0), v(0, -100, 0))
    pilot.input.vertical = 1
    for (let i = 0; i < 300; i++) pilot.update(1 / 60, false)
    expect(pilot.position.y).toBeLessThanOrEqual(DIVE_BOUNDS.maxY)
    pilot.input.vertical = -1
    for (let i = 0; i < 600; i++) pilot.update(1 / 60, false)
    expect(pilot.position.y).toBeGreaterThanOrEqual(DIVE_BOUNDS.minY)
  })

  it('推进到冰体内部会被推出（不穿模）', () => {
    const pilot = new DivePilot()
    pilot.setPose(v(bergRadiusAt(-60) + 60, -60, 0), v(0, -60, 0))
    pilot.input.thrust = 1
    for (let i = 0; i < 600; i++) pilot.update(1 / 60, false)
    expect(Math.hypot(pilot.position.x, pilot.position.z)).toBeGreaterThan(bergRadiusAt(pilot.position.y))
    expect(isCameraPositionValid(pilot.position, DIVE_BOUNDS)).toBe(true)
  })

  it('聚焦飞行：指数逼近终点，减弱动效下一帧直落终值', () => {
    const pilot = new DivePilot()
    pilot.setPose(v(300, -60, 0), v(0, -60, 0))
    const target = v(220, -120, 40)
    const look = v(150, -120, 0)
    pilot.flyTo(target, look)
    expect(pilot.isFlying()).toBe(true)
    pilot.update(1 / 60, false)
    expect(pilot.position.distanceTo(target)).toBeGreaterThan(1)
    for (let i = 0; i < 400; i++) pilot.update(1 / 60, false)
    expect(pilot.isFlying()).toBe(false)
    expect(pilot.position.distanceTo(target)).toBeLessThan(0.3)

    const reduced = new DivePilot()
    reduced.setPose(v(300, -60, 0), v(0, -60, 0))
    reduced.flyTo(target, look)
    reduced.update(1 / 60, true)
    expect(reduced.isFlying()).toBe(false)
    expect(reduced.position.distanceTo(target)).toBeLessThan(1e-6)
  })

  it('锁定注视点：聚焦后镜头始终看着节点，一旦有操纵输入即解除', () => {
    const pilot = new DivePilot()
    pilot.setPose(v(300, -60, 0), v(0, -60, 0))
    const look = v(150, -120, 0)
    pilot.flyTo(v(220, -120, 40), look)
    pilot.setLookHold(look)
    for (let i = 0; i < 600; i++) pilot.update(1 / 60, false)
    expect(pilot.lookTarget.distanceTo(look)).toBeLessThan(0.2)

    // 有输入 → 解除锁定，视线回到前视方向（不再钉在节点上）
    pilot.input.thrust = 1
    for (let i = 0; i < 120; i++) pilot.update(1 / 60, false)
    expect(pilot.lookTarget.distanceTo(look)).toBeGreaterThan(1)
  })

  it('聚焦飞行途中同样不穿模', () => {
    const pilot = new DivePilot()
    pilot.setPose(v(300, -40, 0), v(0, -40, 0))
    // 终点在冰体另一侧：直线逼近会穿过冰体，约束必须把它推出去
    pilot.flyTo(v(-300, -40, 0), v(0, -40, 0))
    for (let i = 0; i < 200; i++) {
      pilot.update(1 / 60, false)
      expect(Math.hypot(pilot.position.x, pilot.position.z)).toBeGreaterThan(bergRadiusAt(pilot.position.y))
    }
  })

  it('clearInput 清零三轴输入', () => {
    const pilot = new DivePilot()
    pilot.input.thrust = 1
    pilot.input.yaw = -1
    pilot.input.vertical = 1
    pilot.clearInput()
    expect(pilot.input).toEqual({ thrust: 0, yaw: 0, vertical: 0 })
  })

  it('headingDeg 落在 0..359', () => {
    const pilot = new DivePilot()
    pilot.setPose(v(0, -60, 300), v(0, -60, 0))
    const heading = pilot.headingDeg()
    expect(heading).toBeGreaterThanOrEqual(0)
    expect(heading).toBeLessThan(360)
  })
})

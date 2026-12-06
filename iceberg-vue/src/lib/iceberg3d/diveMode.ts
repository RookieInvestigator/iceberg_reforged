import * as THREE from 'three'
import type { IcebergItem } from '../data'
import { DIVE_BOUNDS, RIG_DAMPING, bergClearance, constrainCameraPosition, dampFactor } from './cameraConstraint'
import { bergRadiusAt } from './diveLayout'

/**
 * 潜航驾驶（dive 的「运动学」部分）。
 *
 * 这里**不再有**独立的 scene / camera / 渲染路径：pilot 只负责把输入积分成
 * 「位置 + 注视点」，由引擎写进那台唯一的相机。约束（世界边界 / 不穿模 / 不出水面）
 * 与 cruise 共用 cameraConstraint，阻尼也取同一条指数曲线。
 */

/** 深潜 HUD 读数（界面层围绕它重做仪表；新增字段一律可选，旧界面可继续只读前 5 个） */
export interface DiveHud {
  depthM: number
  tierIndex: number
  speedKn: number
  sonarTitle: string | null
  sonarDistM: number | null
  /** 0 = 水上，1 = 水下：模式切换途中连续变化，界面可据此做仪表淡入 */
  underwater?: number
  /** 航向（度，0 = -Z 方向，顺时针为正） */
  headingDeg?: number
  /** 当前锁定的词条 id（无锁定为 null） */
  lockedId?: string | null
}

export interface DiveFocus {
  item: IcebergItem
  tierColor: number
}

/** 转向速率（弧度/秒） */
const TURN_RATE = 1.55
/** 推进加速度（单位/秒²）；终端速度 = ACCEL / RIG_DAMPING */
const ACCEL = 110
const VERTICAL_FACTOR = 0.72
/** 注视点平滑（同一指数曲线，更快的一档） */
const LOOK_DAMPING = 10
/** 聚焦飞行（同一指数曲线） */
const FOCUS_DAMPING = 5.5
/** 潜航时视线略微下压 */
const LOOK_PITCH = -0.06
const LOOK_DISTANCE = 45

interface FlightTarget {
  /** 起点（柱坐标：绕冰轴的角度 / 半径 / 高度） */
  fromAngle: number
  fromRadius: number
  fromY: number
  /** 终点（柱坐标） */
  toAngle: number
  toRadius: number
  toY: number
  fromLook: THREE.Vector3
  toLook: THREE.Vector3
  /** 逼近进度 0..1（每帧按同一指数曲线累进） */
  progress: number
}

const TAU = Math.PI * 2

/** 最短角度差（-π..π） */
function shortestAngle(from: number, to: number): number {
  let d = (to - from) % TAU
  if (d > Math.PI) d -= TAU
  else if (d < -Math.PI) d += TAU
  return d
}

export class DivePilot {
  readonly input = { thrust: 0, yaw: 0, vertical: 0 }
  /** 潜航器位置（世界坐标，引擎每帧拷贝到相机） */
  readonly position = new THREE.Vector3()
  /** 注视点（世界坐标） */
  readonly lookTarget = new THREE.Vector3()
  readonly velocity = new THREE.Vector3()
  yaw = 0

  private flight: FlightTarget | null = null
  private lookDir = new THREE.Vector3()
  private targetLook = new THREE.Vector3()
  private scratch = new THREE.Vector3()
  private holdLook = new THREE.Vector3()
  private holding = false

  /** 立即落位（模式切换的终点 / 减弱动效下的直落终值） */
  setPose(pos: THREE.Vector3, look: THREE.Vector3): void {
    this.flight = null
    this.velocity.set(0, 0, 0)
    this.position.copy(pos)
    constrainCameraPosition(this.position, DIVE_BOUNDS)
    this.lookTarget.copy(look)
    this.syncYaw(this.position, this.lookTarget)
  }

  /**
   * 飞向目标位姿（聚焦）：指数逼近，减弱动效下第一帧即到位。
   * 路径走**柱坐标**（绕冰轴的角度 + 半径 + 高度），保证绕开冰体而不是直线穿过去。
   */
  flyTo(pos: THREE.Vector3, look: THREE.Vector3): void {
    if (!this.flight) {
      this.flight = {
        fromAngle: 0,
        fromRadius: 0,
        fromY: 0,
        toAngle: 0,
        toRadius: 0,
        toY: 0,
        fromLook: new THREE.Vector3(),
        toLook: new THREE.Vector3(),
        progress: 0,
      }
    }
    const f = this.flight
    // 终点先过一遍统一约束，保证「可达」——否则路径会被约束卡住、永远飞不到
    this.scratch.copy(pos)
    constrainCameraPosition(this.scratch, DIVE_BOUNDS)
    f.fromAngle = Math.atan2(this.position.z, this.position.x)
    f.fromRadius = Math.hypot(this.position.x, this.position.z)
    f.fromY = this.position.y
    f.toAngle = Math.atan2(this.scratch.z, this.scratch.x)
    f.toRadius = Math.hypot(this.scratch.x, this.scratch.z)
    f.toY = this.scratch.y
    f.fromLook.copy(this.lookTarget)
    f.toLook.copy(look)
    f.progress = 0
    this.velocity.set(0, 0, 0)
    this.syncYaw(this.scratch, look)
  }

  isFlying(): boolean {
    return this.flight !== null
  }

  /**
   * 锁定注视点（聚焦后镜头始终看着目标节点；节点随冰体浮动时由引擎每帧刷新）。
   * 传入 null 或一旦有操纵输入即解除锁定，回到自由潜航的前视方向。
   */
  setLookHold(target: THREE.Vector3 | null): void {
    if (!target) {
      this.holding = false
      return
    }
    this.holdLook.copy(target)
    this.holding = true
  }

  cancelFlight(): void {
    this.flight = null
  }

  clearInput(): void {
    this.input.thrust = 0
    this.input.yaw = 0
    this.input.vertical = 0
  }

  /** 航速（节）：与旧实现同一换算 */
  speedKn(): number {
    return Math.round(this.velocity.length() * 0.6)
  }

  /** 航向（度）：0 = -Z，顺时针为正 */
  headingDeg(): number {
    const deg = (-this.yaw * 180) / Math.PI
    return ((Math.round(deg) % 360) + 360) % 360
  }

  update(dt: number, reducedMotion: boolean): void {
    const step = Math.min(0.1, Math.max(0.001, dt))

    if (this.flight) {
      const f = this.flight
      // 同一指数曲线累进：remaining *= (1 - k)；减弱动效下直接落到终值
      f.progress = reducedMotion ? 1 : f.progress + (1 - f.progress) * dampFactor(step, FOCUS_DAMPING)
      const p = f.progress
      const angle = f.fromAngle + shortestAngle(f.fromAngle, f.toAngle) * p
      const y = f.fromY + (f.toY - f.fromY) * p
      // 半径随高度收放：始终保持在冰体净空之外，路径不会穿模也不会被卡住
      const minRadius = bergRadiusAt(y) + bergClearance(y)
      const radius = Math.max(minRadius, f.fromRadius + (f.toRadius - f.fromRadius) * p)
      this.position.set(Math.cos(angle) * radius, y, Math.sin(angle) * radius)
      constrainCameraPosition(this.position, DIVE_BOUNDS)
      this.lookTarget.lerpVectors(f.fromLook, f.toLook, p)
      this.velocity.set(0, 0, 0)
      const dx = this.position.x - Math.cos(f.toAngle) * f.toRadius
      const dy = this.position.y - f.toY
      const dz = this.position.z - Math.sin(f.toAngle) * f.toRadius
      if (dx * dx + dy * dy + dz * dz < 0.0625) this.flight = null
      return
    }

    this.yaw -= this.input.yaw * TURN_RATE * step
    const fwdX = -Math.sin(this.yaw)
    const fwdZ = -Math.cos(this.yaw)

    if (this.input.thrust !== 0) {
      const a = this.input.thrust * ACCEL * step
      this.velocity.x += fwdX * a
      this.velocity.z += fwdZ * a
    }
    if (this.input.vertical !== 0) {
      this.velocity.y += this.input.vertical * ACCEL * VERTICAL_FACTOR * step
    }

    // 与 cruise 轨道阻尼同一条曲线（帧率无关）
    this.velocity.multiplyScalar(Math.exp(-RIG_DAMPING * step))
    this.position.addScaledVector(this.velocity, step)
    constrainCameraPosition(this.position, DIVE_BOUNDS)

    if (this.input.thrust !== 0 || this.input.yaw !== 0 || this.input.vertical !== 0) {
      this.holding = false
    }
    if (this.holding) {
      this.targetLook.copy(this.holdLook)
    } else {
      this.lookDir.set(fwdX, LOOK_PITCH, fwdZ).normalize()
      this.targetLook.copy(this.position).addScaledVector(this.lookDir, LOOK_DISTANCE)
    }
    this.lookTarget.lerp(this.targetLook, reducedMotion ? 1 : dampFactor(step, LOOK_DAMPING))
  }

  /** 让自由潜航的朝向与目标注视点一致（聚焦飞行结束后不会突然扭头） */
  private syncYaw(from: THREE.Vector3, to: THREE.Vector3): void {
    const dx = to.x - from.x
    const dz = to.z - from.z
    if (dx * dx + dz * dz < 1e-6) return
    this.yaw = Math.atan2(-dx, -dz)
  }
}

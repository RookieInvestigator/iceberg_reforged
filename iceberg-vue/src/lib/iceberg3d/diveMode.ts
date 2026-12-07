import * as THREE from 'three'
import type { IcebergItem } from '../data'
import { MOTION } from './theme'
import { Spring3, createSpring, isSpringSettled, shortestAngle, snapSpring, stepSpring } from './spring'
import { DIVE_BOUNDS, RIG_DAMPING, bergClearance, constrainCameraPosition, dampFactor } from './cameraConstraint'
import { bergRadiusAt } from './diveLayout'

/**
 * 潜航驾驶（dive 的「运动学」部分）。
 *
 * 这里**不再有**独立的 scene / camera / 渲染路径：pilot 只负责把输入积分成
 * 「位置 + 注视点」，由引擎写进那台唯一的相机。约束（世界边界 / 不穿模 / 不出水面）
 * 与 cruise 共用 cameraConstraint。
 *
 * 动效：自由潜航是「加速度 + 指数阻尼」（松手后动量平滑衰减）；
 * 聚焦飞行是**柱坐标弹簧**（角度按最短弧线收敛 → 绕开冰体而不是直线穿过去），
 * 可随时打断、保留当前速度；减弱动效下第一帧直落终值。
 */

/** 深潜 HUD 读数（界面层围绕它重做仪表；新增字段一律可选，旧界面可继续只读前 5 个） */
export interface DiveHud {
  depthM: number
  tierIndex: number
  speedKn: number
  sonarTitle: string | null
  sonarDistM: number | null
  /** 0 = 水上，1 = 水下：相机穿过水面线时连续变化，界面可据此做仪表淡入 */
  underwater?: number
  /** 航向（度，0 = -Z 方向，顺时针为正） */
  headingDeg?: number
  /** 当前锁定的词条 id（无锁定为 null） */
  lockedId?: string | null
  /** 当前 hover 的词条 id（无 hover 为 null） */
  hoverId?: string | null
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
/** 潜航时视线略微下压 */
const LOOK_PITCH = -0.06
const LOOK_DISTANCE = 45

export class DivePilot {
  readonly input = { thrust: 0, yaw: 0, vertical: 0 }
  /** 潜航器位置（世界坐标，引擎每帧拷贝到相机） */
  readonly position = new THREE.Vector3()
  /** 注视点（世界坐标） */
  readonly lookTarget = new THREE.Vector3()
  readonly velocity = new THREE.Vector3()
  yaw = 0

  // 聚焦飞行：柱坐标弹簧（角度 / 半径 / 高度）+ 注视点弹簧
  private flying = false
  private angle = createSpring(0)
  private radius = createSpring(0)
  private height = createSpring(0)
  private lookSpring = new Spring3()

  private lookDir = new THREE.Vector3()
  private targetLook = new THREE.Vector3()
  private holdLook = new THREE.Vector3()
  private holding = false
  private scratch = new THREE.Vector3()

  /** 立即落位（模式切换的终点 / 减弱动效下的直落终值） */
  setPose(pos: THREE.Vector3, look: THREE.Vector3): void {
    this.flying = false
    this.velocity.set(0, 0, 0)
    this.position.copy(pos)
    constrainCameraPosition(this.position, DIVE_BOUNDS)
    this.lookTarget.copy(look)
    this.syncSprings()
    this.syncYaw(this.position, this.lookTarget)
  }

  private syncSprings(): void {
    snapSpring(this.angle, Math.atan2(this.position.z, this.position.x))
    snapSpring(this.radius, Math.hypot(this.position.x, this.position.z))
    snapSpring(this.height, this.position.y)
    this.lookSpring.snap(this.lookTarget.x, this.lookTarget.y, this.lookTarget.z)
  }

  /**
   * 飞向目标位姿（聚焦）：柱坐标弹簧，可随时打断；
   * 减弱动效下第一帧即到位。
   */
  flyTo(pos: THREE.Vector3, look: THREE.Vector3): void {
    // 终点先过一遍统一约束，保证「可达」——否则路径会被约束卡住、永远飞不到
    this.scratch.copy(pos)
    constrainCameraPosition(this.scratch, DIVE_BOUNDS)
    if (!this.flying) this.syncSprings()

    const targetAngle = Math.atan2(this.scratch.z, this.scratch.x)
    this.angle.target = this.angle.value + shortestAngle(this.angle.value, targetAngle)
    this.radius.target = Math.hypot(this.scratch.x, this.scratch.z)
    this.height.target = this.scratch.y
    this.lookSpring.retarget(look.x, look.y, look.z)
    this.flying = true
    this.velocity.set(0, 0, 0)
    this.syncYaw(this.scratch, look)
  }

  isFlying(): boolean {
    return this.flying
  }

  /**
   * 锁定注视点（聚焦后镜头始终看着目标节点；节点随冰体变化时由引擎每帧刷新）。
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
    this.flying = false
  }

  clearInput(): void {
    this.input.thrust = 0
    this.input.yaw = 0
    this.input.vertical = 0
  }

  /** 航速（节） */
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

    if (this.flying) {
      if (reducedMotion) {
        snapSpring(this.angle, this.angle.target)
        snapSpring(this.radius, this.radius.target)
        snapSpring(this.height, this.height.target)
        this.lookSpring.snap(
          this.lookSpring.x.target,
          this.lookSpring.y.target,
          this.lookSpring.z.target,
        )
      } else {
        stepSpring(this.angle, MOTION.springCamera, step)
        stepSpring(this.radius, MOTION.springCamera, step)
        stepSpring(this.height, MOTION.springCamera, step)
        this.lookSpring.step(MOTION.springCamera, step)
      }

      const y = this.height.value
      // 半径随高度收放：始终保持在冰体净空之外，路径不会穿模也不会被卡住
      const minRadius = bergRadiusAt(y) + bergClearance(y)
      const radius = Math.max(minRadius, this.radius.value)
      const angle = this.angle.value
      this.position.set(Math.cos(angle) * radius, y, Math.sin(angle) * radius)
      constrainCameraPosition(this.position, DIVE_BOUNDS)
      this.lookTarget.set(this.lookSpring.x.value, this.lookSpring.y.value, this.lookSpring.z.value)
      this.velocity.set(0, 0, 0)

      if (
        isSpringSettled(this.angle, 1e-4) &&
        isSpringSettled(this.radius, 1e-3) &&
        isSpringSettled(this.height, 1e-3) &&
        this.lookSpring.settled()
      ) {
        this.flying = false
      }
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

    // 与 cruise 轨道阻尼同一条曲线（帧率无关）：松手后动量平滑衰减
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

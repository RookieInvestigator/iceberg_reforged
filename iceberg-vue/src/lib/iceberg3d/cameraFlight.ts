import * as THREE from 'three'
import type { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { MOTION, type SpringConfig } from './theme'
import { Spring3, createSpring, isSpringSettled, shortestAngle, snapSpring, stepSpring } from './spring'
import { BERG_SHAPE, bergRadiusAt, type BergShape } from './bergShape'

/**
 * 相机分镜（establish / orbit / lockOn 共用同一套弹簧状态）。
 *
 * 关键设计：相机位姿用**柱坐标弹簧**（绕冰轴的角度 / 半径 / 高度）驱动，而不是
 * 「起点 → 终点」的补间。于是：
 *  - 角度按最短弧线收敛 → 镜头沿弧线绕过去，不会直线穿过冰体；
 *  - 任何时刻改目标都保留当前速度 → 可打断、可连续衔接；
 *  - 半径下限 = 冰体表面 + 净空 → 路径永远不穿模；
 *  - 减弱动效下每帧直接落到终值。
 */

/** 相机构图偏移（像素）：让出详情面板的位置 */
export interface FocusComposition {
  x: number
  y: number
}

/** 构图偏移上限：桌面把目标推向面板对侧（横向），窄屏把目标上移到可见区中心（纵向） */
const DESKTOP_OFFSET_RATIO = 0.08
const DESKTOP_MAX_OFFSET = 96
const NARROW_WIDTH = 640

/** 聚焦机位距离：让目标光点连同它的邻域落在一个舒服的取景里 */
export const FOCUS_DISTANCE_MIN = 86
export const FOCUS_DISTANCE_MAX = 150

/**
 * 聚焦构图偏移（纯函数，单测覆盖）。
 *
 * - 底部面板遮挡时（移动端竖屏详情面板从底部升起）：把目标上移到**可见区中心**；
 * - 侧边面板（桌面）：只把目标微微推向面板对侧，不做完整居中；
 * - 无遮挡：不偏移。
 */
export function resolveFocusComposition(
  width: number,
  height: number,
  coveredHeight = 0,
): FocusComposition {
  if (coveredHeight > 0 && height > 0) {
    return { x: 0, y: Math.min(coveredHeight, height) / 2 }
  }
  if (width > NARROW_WIDTH) {
    return { x: Math.min(width * DESKTOP_OFFSET_RATIO, DESKTOP_MAX_OFFSET), y: 0 }
  }
  return { x: 0, y: 0 }
}

/** 聚焦机位距离（纯函数）：窄屏再近一档（竖屏可见区只有画面上方一条） */
export function resolveFocusDistance(width: number): number {
  return width <= NARROW_WIDTH ? FOCUS_DISTANCE_MIN : FOCUS_DISTANCE_MAX
}

export interface FlyOptions {
  /** 弹簧档位：默认 MOTION.springCamera；开场推近用 MOTION.springEstablish */
  cfg?: SpringConfig
}

export class CameraFlight {
  isFocusMode = false
  /** 当前注视点（引擎每帧读它写 lookPoint / controls.target） */
  readonly look = new THREE.Vector3()

  private preFocusPos = new THREE.Vector3()
  private preFocusLook = new THREE.Vector3()
  private hasPreFocus = false

  // 柱坐标位姿弹簧
  private angle = createSpring(0)
  private radius = createSpring(200)
  private height = createSpring(80)
  private lookSpring = new Spring3()
  // 构图偏移（像素）与开场视差（弧度）
  private offsetX = createSpring(0)
  private offsetY = createSpring(0)
  private parallax = createSpring(0)
  private offsetActive = false

  private cfg: SpringConfig = MOTION.springCamera
  private active = false
  private viewWidth = 1
  private viewHeight = 1
  private scratch = new THREE.Vector3()
  private readonly shape: BergShape

  constructor(
    private camera: THREE.PerspectiveCamera,
    private controls: OrbitControls,
    private container: HTMLElement,
    /** 底部详情面板遮挡的高度（像素）；桌面侧边面板返回 0 */
    private getCoveredHeight: () => number = () => 0,
    shape: BergShape = BERG_SHAPE,
  ) {
    this.shape = shape
  }

  private measure(): { width: number; height: number } {
    const rect = this.container.getBoundingClientRect()
    this.viewWidth = Math.max(1, rect.width)
    this.viewHeight = Math.max(1, rect.height)
    return rect
  }

  private resolveComposition(width: number, height: number): FocusComposition {
    return resolveFocusComposition(width, height, this.getCoveredHeight())
  }

  /** 立即落位（初始化 / 减弱动效 / 交接给 OrbitControls 之前） */
  snapTo(pos: THREE.Vector3, look: THREE.Vector3): void {
    snapSpring(this.angle, Math.atan2(pos.z, pos.x))
    snapSpring(this.radius, Math.hypot(pos.x, pos.z))
    snapSpring(this.height, pos.y)
    this.lookSpring.snap(look.x, look.y, look.z)
    this.look.copy(look)
    this.active = false
    this.applyPose()
  }

  /** 若当前不在飞行中，从实际相机位姿同步弹簧起点，彻底消除起步跳变 */
  syncFromCurrent(pos: THREE.Vector3, look: THREE.Vector3): void {
    if (this.active) return
    snapSpring(this.angle, Math.atan2(pos.z, pos.x))
    snapSpring(this.radius, Math.hypot(pos.x, pos.z))
    snapSpring(this.height, pos.y)
    this.lookSpring.snap(look.x, look.y, look.z)
    this.look.copy(look)
  }

  /**
   * 飞向目标位姿（可随时打断：只改目标，速度保留）。
   * 角度按最短弧线收敛，半径下限保证不穿模。
   */
  flyTo(pos: THREE.Vector3, look: THREE.Vector3, opts: FlyOptions = {}): void {
    this.cfg = opts.cfg ?? MOTION.springCamera
    const targetAngle = Math.atan2(pos.z, pos.x)
    this.angle.target = this.angle.value + shortestAngle(this.angle.value, targetAngle)
    this.radius.target = Math.hypot(pos.x, pos.z)
    this.height.target = pos.y
    this.lookSpring.retarget(look.x, look.y, look.z)
    this.active = true
  }

  /** 打断飞行：位姿弹簧停在当前值（保留构图偏移），把镜头交还给调用方 */
  interrupt(): void {
    this.active = false
    snapSpring(this.angle, this.angle.value)
    snapSpring(this.radius, this.radius.value)
    snapSpring(this.height, this.height.value)
    snapSpring(this.parallax, this.parallax.value)
    this.lookSpring.snap(this.lookSpring.x.value, this.lookSpring.y.value, this.lookSpring.z.value)
  }

  /** 开场视差：给角度弹簧叠加一个会自己收敛到 0 的偏移（弧度） */
  setParallax(radians: number): void {
    snapSpring(this.parallax, radians)
    this.parallax.target = 0
    this.active = true
  }

  /** lockOn：从冰山外侧沿最短弧线靠近目标，并让出详情面板的位置 */
  focus(target: THREE.Vector3): void {
    if (!this.isFocusMode) {
      this.preFocusPos.copy(this.camera.position)
      this.preFocusLook.copy(this.look)
      this.hasPreFocus = true
    }
    this.isFocusMode = true
    this.controls.enabled = false

    const { width, height } = this.measure()
    const distance = resolveFocusDistance(width)

    // 从冰山外侧观察目标，并略微抬高机位以保留空间纵深
    this.scratch.set(target.x, 0, target.z)
    if (this.scratch.lengthSq() < 1e-6) this.scratch.set(0, 0, 1)
    this.scratch.normalize()
    const endPos = this.scratch.multiplyScalar(distance).add(target)
    endPos.y += distance * 0.18

    this.flyTo(endPos, target, { cfg: MOTION.springCamera })

    const offset = this.resolveComposition(width, height)
    this.offsetX.target = offset.x
    this.offsetY.target = offset.y
    this.offsetActive = true
  }

  /** 退出聚焦：沿弧线飞回聚焦前的机位，构图偏移同步收回 */
  exit(): void {
    if (!this.isFocusMode) return
    this.isFocusMode = false
    this.controls.enabled = false
    if (this.hasPreFocus) this.flyTo(this.preFocusPos, this.preFocusLook)
    this.offsetX.target = 0
    this.offsetY.target = 0
    this.offsetActive = true
  }

  /** 每帧推进（引擎调用）。减弱动效下直落终值。 */
  update(dt: number, reducedMotion: boolean): void {
    if (!this.active && !this.offsetActive) return
    if (reducedMotion) {
      if (this.active) {
        snapSpring(this.angle, this.angle.target)
        snapSpring(this.radius, this.radius.target)
        snapSpring(this.height, this.height.target)
        snapSpring(this.parallax, 0)
        this.lookSpring.snap(this.lookSpring.x.target, this.lookSpring.y.target, this.lookSpring.z.target)
        this.active = false
        this.applyPose()
      }
      snapSpring(this.offsetX, this.offsetX.target)
      snapSpring(this.offsetY, this.offsetY.target)
      this.applyOffsets()
      this.finishOffsets()
      return
    }

    const stepDt = Math.min(dt, 0.033)
    if (this.active) {
      stepSpring(this.angle, this.cfg, stepDt)
      stepSpring(this.radius, this.cfg, stepDt)
      stepSpring(this.height, this.cfg, stepDt)
      stepSpring(this.parallax, this.cfg, stepDt)
      this.lookSpring.step(this.cfg, stepDt)
      this.applyPose()

      this.active =
        !isSpringSettled(this.angle, 1e-4) ||
        !isSpringSettled(this.radius, 1e-3) ||
        !isSpringSettled(this.height, 1e-3) ||
        !this.lookSpring.settled() ||
        !isSpringSettled(this.parallax, 1e-5)
    }

    if (this.offsetActive) {
      stepSpring(this.offsetX, MOTION.spring, stepDt)
      stepSpring(this.offsetY, MOTION.spring, stepDt)
      this.applyOffsets()
      this.finishOffsets()
    }
  }

  /** 把位姿弹簧写进相机 */
  private applyPose(): void {
    const angle = this.angle.value + this.parallax.value
    const y = this.height.value
    const minRadius = bergRadiusAt(y, this.shape) + this.shape.clearance
    const radius = Math.max(minRadius, this.radius.value)
    this.camera.position.set(Math.cos(angle) * radius, y, Math.sin(angle) * radius)

    this.look.set(this.lookSpring.x.value, this.lookSpring.y.value, this.lookSpring.z.value)
    this.camera.lookAt(this.look)
  }

  /** 把构图偏移写进相机（面板让位） */
  private applyOffsets(): void {
    const ox = this.offsetX.value
    const oy = this.offsetY.value
    if (Math.abs(ox) > 0.01 || Math.abs(oy) > 0.01) {
      this.camera.setViewOffset(this.viewWidth, this.viewHeight, ox, oy, this.viewWidth, this.viewHeight)
    } else {
      this.camera.clearViewOffset()
    }
  }

  private finishOffsets(): void {
    if (!this.offsetActive) return
    if (isSpringSettled(this.offsetX) && isSpringSettled(this.offsetY)) {
      this.applyOffsets()
      this.offsetActive = false
    }
  }

  /** 构图偏移是否还在变化（引擎据此判断要不要出图） */
  isComposing(): boolean {
    return this.offsetActive
  }

  /** resize 后恢复构图偏移（移动端竖直让位 / 桌面横向让位） */
  restoreFocusComposition(): void {
    if (!this.isFocusMode) return
    const { width, height } = this.container.getBoundingClientRect()
    this.viewWidth = Math.max(1, width)
    this.viewHeight = Math.max(1, height)
    const offset = this.resolveComposition(this.viewWidth, this.viewHeight)
    this.offsetX.target = offset.x
    this.offsetY.target = offset.y
    this.offsetActive = true
  }

  isFlying(): boolean {
    return this.active
  }

  /** 清理：停止弹簧、清构图偏移、把控制器交还给引擎 */
  kill(): void {
    this.active = false
    this.offsetActive = false
    this.isFocusMode = false
    snapSpring(this.offsetX, 0)
    snapSpring(this.offsetY, 0)
    snapSpring(this.parallax, 0)
    this.camera.clearViewOffset()
    this.controls.enabled = true
  }
}

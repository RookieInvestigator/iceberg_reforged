import * as THREE from 'three'
import type { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import type { IcebergItem } from '../data'
import { MOTION, type SpringConfig } from './theme'
import { Spring3, createSpring, isSpringSettled, shortestAngle, snapSpring, stepSpring } from './spring'
import {
  CRUISE_BOUNDS,
  TRANSITION_BOUNDS,
  bergClearance,
  constrainCameraPosition,
  type CameraBounds,
} from './cameraConstraint'
import { bergRadiusAt } from './diveLayout'

/**
 * 相机分镜（establish / orbit / descend / lockOn 共用同一套弹簧状态）。
 *
 * 关键设计：相机位姿用**柱坐标弹簧**（绕冰轴的角度 / 半径 / 高度）驱动，而不是
 * 「起点 → 终点」的补间。于是：
 *  - 角度按最短弧线收敛 → 镜头沿弧线绕过去，不会直线穿过冰体；
 *  - 任何时刻改目标都保留当前速度 → 可打断、可连续衔接（descend 途中 lockOn 也不会跳帧）；
 *  - 半径下限 = 冰体表面 + 净空 → 路径永远不穿模；
 *  - 减弱动效下每帧直接落到终值。
 *
 * 纯函数（resolveFocusComposition / resolveFocusDistance）保持不变，供界面与单测复用。
 */

/** 桌面端右侧面板让位：把目标推离画面中心，最多 76px */
const DESKTOP_OFFSET_RATIO = 0.07
const DESKTOP_MAX_OFFSET = 76
/** 窄屏（与 Iceberg3DView 的底部面板断点一致）：不做横向偏移 */
const NARROW_WIDTH = 640

/** 聚焦机位距离 = 节点基准缩放 × 该比例 */
export const FOCUS_DISTANCE_RATIO = 20
export const FOCUS_DISTANCE_MIN = 12
export const FOCUS_DISTANCE_MAX = 46
/** 竖屏可见区只有画面上方一条，机位再近一档 */
const NARROW_DISTANCE_FACTOR = 0.75

/** 相机构图偏移：正值 x 让画面内容左移，正值 y 让画面内容上移（setViewOffset 像素语义） */
export interface FocusComposition {
  x: number
  y: number
}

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

/** 聚焦机位距离（纯函数）：随节点尺度缩放，窄屏再近一档 */
export function resolveFocusDistance(baseScale: number, width: number): number {
  const base = Math.min(FOCUS_DISTANCE_MAX, Math.max(FOCUS_DISTANCE_MIN, baseScale * FOCUS_DISTANCE_RATIO))
  return width <= NARROW_WIDTH ? base * NARROW_DISTANCE_FACTOR : base
}

/** 聚焦态数据：词条 + 世界坐标 + 基准缩放 + 层级色（供 UI/URL 使用） */
export interface FocusState {
  item: IcebergItem
  worldPos: THREE.Vector3
  baseScale: number
  tierColor: number
}

export interface FlyOptions {
  /** 弹簧档位：默认 MOTION.springCamera；开场推近用 MOTION.springEstablish */
  cfg?: SpringConfig
  /** 终值位姿要满足的介质边界（默认允许跨越水面的过渡边界） */
  bounds?: CameraBounds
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

  constructor(
    private camera: THREE.PerspectiveCamera,
    private controls: OrbitControls,
    private container: HTMLElement,
    /** 底部详情面板遮挡的高度（像素）；桌面侧边面板返回 0 */
    private getCoveredHeight: () => number = () => 0,
  ) {}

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

  /**
   * 飞向目标位姿（可随时打断：只改目标，速度保留）。
   * 角度按最短弧线收敛，半径下限保证不穿模。
   */
  flyTo(pos: THREE.Vector3, look: THREE.Vector3, opts: FlyOptions = {}): void {
    this.cfg = opts.cfg ?? MOTION.springCamera
    // 终值必须落在目标介质的合法区域内；飞行途中用允许跨越水面的过渡边界
    this.scratch.copy(pos)
    constrainCameraPosition(this.scratch, opts.bounds ?? TRANSITION_BOUNDS)

    const targetAngle = Math.atan2(this.scratch.z, this.scratch.x)
    this.angle.target = this.angle.value + shortestAngle(this.angle.value, targetAngle)
    this.radius.target = Math.hypot(this.scratch.x, this.scratch.z)
    this.height.target = this.scratch.y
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
  focus(target: FocusState): void {
    if (!this.isFocusMode) {
      this.preFocusPos.copy(this.camera.position)
      this.preFocusLook.copy(this.look)
      this.hasPreFocus = true
    }
    this.isFocusMode = true
    this.controls.enabled = false

    const { width, height } = this.measure()
    const distance = resolveFocusDistance(target.baseScale, width)

    // 从冰山外侧观察目标，并略微抬高机位以保留空间纵深
    this.scratch.copy(target.worldPos)
    if (this.scratch.lengthSq() === 0) this.scratch.set(0, 0, 1)
    this.scratch.normalize()
    const endPos = this.scratch.multiplyScalar(distance).add(target.worldPos)
    endPos.y += distance * 0.28

    this.flyTo(endPos, target.worldPos, { cfg: MOTION.springCamera, bounds: CRUISE_BOUNDS })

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
    if (this.hasPreFocus) this.flyTo(this.preFocusPos, this.preFocusLook, { bounds: CRUISE_BOUNDS })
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

    if (this.active) {
      stepSpring(this.angle, this.cfg, dt)
      stepSpring(this.radius, this.cfg, dt)
      stepSpring(this.height, this.cfg, dt)
      stepSpring(this.parallax, this.cfg, dt)
      this.lookSpring.step(this.cfg, dt)
      this.applyPose()

      this.active =
        !isSpringSettled(this.angle, 1e-4) ||
        !isSpringSettled(this.radius, 1e-3) ||
        !isSpringSettled(this.height, 1e-3) ||
        !this.lookSpring.settled() ||
        !isSpringSettled(this.parallax, 1e-5)
    }

    if (this.offsetActive) {
      stepSpring(this.offsetX, MOTION.spring, dt)
      stepSpring(this.offsetY, MOTION.spring, dt)
      this.applyOffsets()
      this.finishOffsets()
    }
  }

  /** 把位姿弹簧写进相机 */
  private applyPose(): void {
    const angle = this.angle.value + this.parallax.value
    const y = this.height.value
    const minRadius = bergRadiusAt(y) + bergClearance(y)
    const radius = Math.max(minRadius, this.radius.value)
    this.camera.position.set(Math.cos(angle) * radius, y, Math.sin(angle) * radius)
    constrainCameraPosition(this.camera.position, TRANSITION_BOUNDS)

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

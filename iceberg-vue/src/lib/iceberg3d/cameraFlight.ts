import * as THREE from 'three'
import type { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { isTweening, killTweensOf, to } from './tween'
import type { IcebergItem } from '../data'
import { prefersReducedMotion } from '../motion'

/** reduced-motion：镜头飞行动画改为瞬移（style 审计动效覆盖） */

/** 桌面端右侧面板让位：把目标推离画面中心，最多 76px */
const DESKTOP_OFFSET_RATIO = 0.07
const DESKTOP_MAX_OFFSET = 76
/** 窄屏（与 Iceberg3DView 的底部面板断点一致）：不做横向偏移 */
const NARROW_WIDTH = 640

/** 聚焦机位距离 = 节点基准缩放 × 该比例（节点几何体半径为 1，世界尺度下的取景比例） */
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
 * - 底部面板遮挡时（移动端竖屏详情面板从底部升起）：把目标上移到**可见区中心**，
 *   偏移量正好是遮挡高度的一半，否则目标会停在画面正中、被面板盖住；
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

/**
 * 聚焦相机：沿弧线靠近目标，用视锥偏移为详情面板让位（桌面横向、移动端竖直），
 * 并加入方向自适应的克制 Dutch angle。退出时完整恢复水平构图。
 *
 * 终值位姿会经过统一相机约束（不穿模 / 不出当前介质），因此跨介质聚焦时
 * 镜头会停在当前介质一侧、隔着水面看目标，而不是穿到另一种介质里去。
 */
export class CameraFlight {
  isFocusMode = false

  private preFocusCamPos = new THREE.Vector3()
  private preFocusTarget = new THREE.Vector3()
  private tweenObj = { p: 0 }
  private currentRoll = 0
  private focusRoll = 0

  // 补间过程用到的量全部预分配：onUpdate 每帧零 new
  private startCamPos = new THREE.Vector3()
  private endCamPos = new THREE.Vector3()
  private startTarget = new THREE.Vector3()
  private endTarget = new THREE.Vector3()
  private side = new THREE.Vector3()
  private scratch = new THREE.Vector3()
  private startOffset = { x: 0, y: 0 }
  private endOffset = { x: 0, y: 0 }
  private startRoll = 0
  private arcRadius = 0
  private viewWidth = 1
  private viewHeight = 1

  constructor(
    private camera: THREE.PerspectiveCamera,
    private controls: OrbitControls,
    private container: HTMLElement,
    /** 底部详情面板遮挡的高度（像素）；桌面侧边面板返回 0 */
    private getCoveredHeight: () => number = () => 0,
    /** 统一相机约束（可选）：把终值位姿投影回当前介质的合法区域 */
    private constrain?: (pos: THREE.Vector3) => void,
  ) {}

  /** 当前取景偏移；未启用 view offset 时为 0 */
  private currentOffset(): FocusComposition {
    const view = this.camera.view
    if (!view || !view.enabled) return { x: 0, y: 0 }
    return { x: view.offsetX, y: view.offsetY }
  }

  /** 按画布尺寸 + 面板遮挡计算目标构图偏移 */
  private resolveComposition(width: number, height: number): FocusComposition {
    return resolveFocusComposition(width, height, this.getCoveredHeight())
  }

  private applyRoll(roll: number) {
    this.currentRoll = roll
    if (Math.abs(roll) > 0.00001) this.camera.rotateZ(roll)
  }

  private measure(): { width: number; height: number } {
    const rect = this.container.getBoundingClientRect()
    this.viewWidth = Math.max(1, rect.width)
    this.viewHeight = Math.max(1, rect.height)
    return rect
  }

  /** 聚焦：从任意位置沿弧线飞入目标。 */
  focus(target: FocusState) {
    if (!this.isFocusMode) {
      this.preFocusCamPos.copy(this.camera.position)
      this.preFocusTarget.copy(this.controls.target)
    }
    this.isFocusMode = true
    this.controls.enabled = false

    this.endTarget.copy(target.worldPos)
    this.startCamPos.copy(this.camera.position)
    this.startTarget.copy(this.controls.target)
    const startOffset = this.currentOffset()
    this.startOffset.x = startOffset.x
    this.startOffset.y = startOffset.y
    this.startRoll = this.currentRoll

    const { width, height } = this.measure()
    const distance = resolveFocusDistance(target.baseScale, width)

    // 从冰山外侧观察目标，并略微抬高机位以保留空间纵深。
    this.scratch.copy(this.endTarget)
    if (this.scratch.lengthSq() === 0) this.scratch.set(0, 0, 1)
    this.scratch.normalize()
    this.endCamPos.copy(this.endTarget).addScaledVector(this.scratch, distance)
    this.endCamPos.y += distance * 0.28
    this.constrain?.(this.endCamPos)

    const endOffset = this.resolveComposition(width, height)
    this.endOffset.x = endOffset.x
    this.endOffset.y = endOffset.y
    const rollDirection = this.endTarget.x >= 0 ? -1 : 1
    this.focusRoll = THREE.MathUtils.degToRad(5.2) * rollDirection

    // 非直线飞入：横向弧线和轻微抬升让镜头靠近过程更自然。
    this.scratch.subVectors(this.endCamPos, this.startCamPos)
    const dirLength = this.scratch.length()
    if (dirLength > 1e-4) this.scratch.multiplyScalar(1 / dirLength)
    this.side.crossVectors(this.scratch, THREE.Object3D.DEFAULT_UP).normalize()
    this.arcRadius = dirLength * 0.18

    killTweensOf(this.tweenObj)
    this.tweenObj.p = 0
    to(this.tweenObj, {
      p: 1,
      duration: prefersReducedMotion() ? 0.01 : 1.25,
      ease: 'power3.inOut',
      onUpdate: () => {
        const p = this.tweenObj.p
        const easedRoll = THREE.MathUtils.smoothstep(p, 0.18, 1)
        const arc = Math.sin(p * Math.PI)
        this.camera.position.lerpVectors(this.startCamPos, this.endCamPos, p)
        this.camera.position.addScaledVector(this.side, arc * this.arcRadius)
        this.camera.position.y += arc * this.arcRadius * 0.45
        this.controls.target.lerpVectors(this.startTarget, this.endTarget, p)
        this.camera.lookAt(this.controls.target)
        this.applyRoll(THREE.MathUtils.lerp(this.startRoll, this.focusRoll, easedRoll))
        this.camera.setViewOffset(
          this.viewWidth,
          this.viewHeight,
          THREE.MathUtils.lerp(this.startOffset.x, this.endOffset.x, p),
          THREE.MathUtils.lerp(this.startOffset.y, this.endOffset.y, p),
          this.viewWidth,
          this.viewHeight,
        )
      },
      onComplete: () => {
        this.controls.enabled = true
        this.controls.update()
        this.applyFocusRoll()
      },
    })
  }

  /** 退出聚焦：沿平滑路径飞回，并同步撤销偏移与镜头倾斜。 */
  exit() {
    if (!this.isFocusMode) return
    this.isFocusMode = false
    this.controls.enabled = false

    this.startCamPos.copy(this.camera.position)
    this.startTarget.copy(this.controls.target)
    const startOffset = this.currentOffset()
    this.startOffset.x = startOffset.x
    this.startOffset.y = startOffset.y
    this.startRoll = this.currentRoll
    this.endCamPos.copy(this.preFocusCamPos)
    this.endTarget.copy(this.preFocusTarget)
    this.constrain?.(this.endCamPos)
    this.measure()

    killTweensOf(this.tweenObj)
    this.tweenObj.p = 0
    to(this.tweenObj, {
      p: 1,
      duration: prefersReducedMotion() ? 0.01 : 1.05,
      ease: 'power3.inOut',
      onUpdate: () => {
        const p = this.tweenObj.p
        this.camera.position.lerpVectors(this.startCamPos, this.endCamPos, p)
        this.controls.target.lerpVectors(this.startTarget, this.endTarget, p)
        this.camera.lookAt(this.controls.target)
        this.applyRoll(THREE.MathUtils.lerp(this.startRoll, 0, p))
        this.camera.setViewOffset(
          this.viewWidth,
          this.viewHeight,
          this.startOffset.x * (1 - p),
          this.startOffset.y * (1 - p),
          this.viewWidth,
          this.viewHeight,
        )
      },
      onComplete: () => {
        this.currentRoll = 0
        this.focusRoll = 0
        this.camera.clearViewOffset()
        this.controls.enabled = true
        this.controls.update()
      },
    })
  }

  /** OrbitControls.update() 会重建相机朝向；聚焦态每次更新后重新施加 roll。 */
  applyFocusRoll() {
    if (!this.isFocusMode || this.isFlying()) return
    this.camera.rotateZ(this.focusRoll)
    this.currentRoll = this.focusRoll
  }

  /** resize 后恢复构图偏移（含移动端竖直让位）和 Dutch angle。 */
  restoreFocusComposition() {
    if (!this.isFocusMode || this.isFlying()) return
    const { width, height } = this.container.getBoundingClientRect()
    const offset = this.resolveComposition(width, height)
    if (offset.x === 0 && offset.y === 0) this.camera.clearViewOffset()
    else this.camera.setViewOffset(width, height, offset.x, offset.y, width, height)
    this.camera.lookAt(this.controls.target)
    this.applyFocusRoll()
  }

  isFlying(): boolean {
    return isTweening(this.tweenObj)
  }

  /** 清理：杀 tween、清偏移、恢复水平镜头与控制器。 */
  kill() {
    killTweensOf(this.tweenObj)
    this.currentRoll = 0
    this.focusRoll = 0
    this.camera.clearViewOffset()
    this.controls.enabled = true
  }
}

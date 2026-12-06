import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { fromTo, isTweening, killAllTweens, killTweensOf, to } from './tween'
import type { IcebergData } from '../data'
import { NEW_MARK_WINDOW_DAYS } from '../filterStore'
import { mulberry32, ValueNoise3D, fbm } from './prng'
import {
  createAccentMaterial,
  createBeamMaterial,
  createBergUniforms,
  createGemMaterial,
  createIceMaterial,
  createParticleMaterial,
  createSkyMaterial,
  createWaterMaterial,
  type BergUniforms,
} from './materials'
import { MAX_POST_PIXEL_RATIO, createPostChain, type PostChain } from './postfx'
import { pickInstance, getInstanceWorldPos, type RingData, type PickHit } from './picking'
import { reportError } from '../report'
import { CameraFlight, resolveFocusDistance, type FocusState } from './cameraFlight'
import { DivePilot, type DiveHud, type DiveFocus } from './diveMode'
import {
  BERG_CLEARANCE_BELOW,
  CRUISE_BOUNDS,
  DIVE_BOUNDS,
  RIG_DAMPING,
  constrainCameraPosition,
} from './cameraConstraint'
import {
  BERG_PEAK_Y,
  BERG_SPIRE_RADIUS,
  BERG_TIP_Y,
  BERG_TOP_RADIUS,
  WATER_Y,
  bergRadiusAt,
  clampTier,
  depthMeters,
  nodePosition,
  tierAtY,
} from './diveLayout'
import { SONAR_RANGE, pickSonarTarget, sonarDistanceMeters, type SonarNode } from './sonar'
import { MOTION, PALETTE, type EnvPreset } from './theme'
import { createEnvState, deepenEnv, depthRatio, lerpEnvInto } from './env'
import { prefersReducedMotion } from '../motion'

export type { FocusState } from './cameraFlight'
export type { DiveHud, DiveFocus } from './diveMode'
export type Iceberg3DMode = 'cruise' | 'dive'

/**
 * ════════════════════════════════════════════════════════════════════════
 *  Iceberg3DEngine —— 对外 API 清单（界面层只依赖这里列出的东西）
 * ════════════════════════════════════════════════════════════════════════
 *
 * 【概念】同一座冰山，两种介质：cruise（水上环绕）与 dive（水下潜航）共用
 *   同一个 THREE.Scene / 同一台 PerspectiveCamera / 同一条后处理链；
 *   setMode() 只是把相机沿平滑路径送过水面，同时用 theme.lerpEnv 连续插值环境。
 *
 * 【构造】new Iceberg3DEngine(options: EngineOptions)
 *   container: HTMLElement            画布容器（引擎自己创建并挂载 canvas）
 *   data: IcebergData                 数据（tierOrder / tiers / categoryColors）
 *   mode?: 'cruise' | 'dive'          初始模式，默认 'cruise'
 *   onFocusChange: (focus: FocusState | null) => void   聚焦/退出聚焦（UI 与 URL 同步）
 *   onDiveHud?: (hud: DiveHud) => void                  仪表读数（约 8Hz，cruise 与 dive 都上报）
 *   onReady: () => void               首帧渲染完成（隐藏 loading）
 *   onError: () => void               WebGL 不可用 / 上下文丢失 / 渲染异常
 *   onContextRestored?: () => void    WebGL 上下文恢复
 *   onModeChange?: (mode: Iceberg3DMode) => void        引擎内部触发的模式变化（当前不会触发，
 *                                       预留：跨介质聚焦将来若改为自动换介质，界面需要同步）
 *
 * 【方法】
 *   static supportsWebGL2(): boolean
 *   init(): void
 *   setMode(mode: Iceberg3DMode): void          不换场景，相机穿水 + 环境插值过渡（MOTION.slow）
 *   focusById(id: string | null): boolean       聚焦词条（null = 退出聚焦）；两种介质都可用，
 *                                               跨介质时相机停在当前介质一侧隔水相望
 *   openSonar(): boolean                        仅 dive：锁定声呐量程内最近的水下节点
 *   setDiveInput(patch: Partial<{thrust,yaw,vertical:number}>): void
 *   clearDiveInput(): void
 *   pause(): void / resume(): void              页面隐藏 / keep-alive 失活时停渲染循环
 *   dispose(): void
 *
 * 【只读属性】
 *   focusedId: string | null
 *   currentMode: Iceberg3DMode
 *
 * 【类型】
 *   Iceberg3DMode = 'cruise' | 'dive'
 *   FocusState = { item: IcebergItem; worldPos: THREE.Vector3; baseScale: number; tierColor: number }
 *   DiveHud = { depthM; tierIndex; speedKn; sonarTitle; sonarDistM;
 *               underwater?; headingDeg?; lockedId? }   ← 后三个为新增可选字段
 *
 * 【界面层需要知道的行为】
 *   - 指针交互由引擎自己处理：cruise 拖拽环绕/滚轮缩放、点击或 hover 聚焦；
 *     dive 拖拽不改变视角（用 setDiveInput 操纵），点击节点同样聚焦。
 *   - 词条节点按 tier 分层：tier 0..2 在水面之上（cruise 直接可点），
 *     tier 3..7 在水面之下（dive 靠近 / 声呐锁定）。两种介质下所有词条都可聚焦。
 *   - prefers-reduced-motion 下环境性持续动效全停，但所有用户驱动的交互仍会出图。
 *   - 软件渲染（SwiftShader/llvmpipe）自动降档：DPR 锁 1、关闭 Bloom，色调保持一致。
 * ════════════════════════════════════════════════════════════════════════
 */

export interface EngineOptions {
  container: HTMLElement
  data: IcebergData
  mode?: Iceberg3DMode
  /** 聚焦状态变化（聚焦 / 退出聚焦），供 UI 与 URL 同步 */
  onFocusChange: (focus: FocusState | null) => void
  /** 仪表读数变化（cruise 与 dive 都上报，约 8Hz） */
  onDiveHud?: (hud: DiveHud) => void
  /** 首帧渲染完成（隐藏 loading） */
  onReady: () => void
  /** WebGL 不可用 / 上下文丢失 */
  onError: () => void
  /** WebGL 上下文恢复 */
  onContextRestored?: () => void
  /** 引擎内部触发的模式变化（预留） */
  onModeChange?: (mode: Iceberg3DMode) => void
}

const SOFTWARE_RENDERER_RE = /SwiftShader|llvmpipe|Software|Microsoft Basic Render/i
/** 布局种子：固定值保证每次加载布局一致 */
const SEED = 20260801
/** 聚焦环相对节点基准缩放的倍数（节点几何体半径 2.1） */
const FOCUS_RING_SCALE = 8
/** 聚焦环的最小屏幕占比：远距离（跨介质隔水相望）时按相机距离放大 */
const FOCUS_RING_DISTANCE_RATIO = 0.09
/** 过渡路径中段向外鼓出的目标半径：保证穿水时不会擦到水下冰架 */
const SHELF_CLEAR_RADIUS = BERG_TOP_RADIUS + BERG_CLEARANCE_BELOW + 8
/**
 * 雾密度按世界尺度归一：theme 里的 fogDensity 是按「参考世界半径 ≈ 260」写的（单位 1/世界单位），
 * 本世界的可航行半径是 520，直接用会把水下能见度压到 100 单位以内；这里统一乘 0.5，
 * 颜色与相对强度仍然完全来自 theme。
 */
const FOG_WORLD_SCALE = 0.5
/** 节点悬停 / 聚焦的强调色（琥珀 = 目标） */
const ACCENT_HEX = parseInt(PALETTE.amber.slice(1), 16)
const ICE_HEX = parseInt(PALETTE.ice.slice(1), 16)
const ICE_MID_HEX = parseInt(PALETTE.iceMid.slice(1), 16)
const ICE_DEEP_HEX = parseInt(PALETTE.iceDeep.slice(1), 16)
const ABYSS_HEX = parseInt(PALETTE.abyss.slice(1), 16)
const AMBER_HEX = ACCENT_HEX

/** 聚焦追踪目标：用全局词条实例身份持续更新光环世界位置。 */
interface FocusTarget {
  ring: RingData
  id: number
}

function mixHexInt(a: number, b: number, t: number): number {
  const k = Math.min(1, Math.max(0, t))
  const mix = (shift: number) => {
    const x = (a >> shift) & 0xff
    const y = (b >> shift) & 0xff
    return Math.round(x + (y - x) * k) & 0xff
  }
  return (mix(16) << 16) | (mix(8) << 8) | mix(0)
}

function isSoftwareWebGLRenderer(renderer: THREE.WebGLRenderer): boolean {
  try {
    const gl = renderer.getContext()
    const ext = gl.getExtension('WEBGL_debug_renderer_info')
    const raw = ext
      ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || '')
      : String(gl.getParameter(gl.RENDERER) || '')
    return SOFTWARE_RENDERER_RE.test(raw)
  } catch {
    return false
  }
}

/** 统一的出场缓动（三次 in-out）：过渡帧里由循环自己施加，补间只用线性 */
function easeInOut(t: number): number {
  const k = Math.min(1, Math.max(0, t))
  return k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2
}

export class Iceberg3DEngine {
  static supportsWebGL2(): boolean {
    try {
      const canvas = document.createElement('canvas')
      return !!canvas.getContext('webgl2')
    } catch {
      return false
    }
  }

  get focusedId(): string | null {
    return this.currentFocusItemId
  }

  get currentMode(): Iceberg3DMode {
    return this.mode
  }

  private container: HTMLElement
  private data: IcebergData
  private mode: Iceberg3DMode
  private onFocusChange: (focus: FocusState | null) => void
  private onDiveHud?: (hud: DiveHud) => void
  private onReady: () => void
  private onError: () => void
  private onContextRestoredCb?: () => void
  private onModeChangeCb?: (mode: Iceberg3DMode) => void

  private renderer!: THREE.WebGLRenderer
  private scene!: THREE.Scene
  private camera!: THREE.PerspectiveCamera
  private controls!: OrbitControls
  private post!: PostChain
  private uniforms: BergUniforms = createBergUniforms()
  private softwareRenderer = false
  private coarsePointer = false
  private timer = new THREE.Timer()
  private lastElapsed = 0
  private flight!: CameraFlight
  private pilot = new DivePilot()
  private animationId = 0
  private renderPaused = false
  private disposed = false
  private dirty = true
  private introTweenActive = false
  /** 上一帧是否有补间在跑：补间结束后的下一帧必须再出一帧，保证终值被渲染 */
  private wasAnimating = false
  private readyFired = false

  // 出图快照：相机 / 聚焦光环 / 环境与上次出图时不同即重绘。
  private lastCamPos = new THREE.Vector3()
  private lastCamQuat = new THREE.Quaternion()
  private lastCamTarget = new THREE.Vector3()
  private lastCamAspect = 0
  private lastViewOffset = { enabled: false, x: 0, y: 0 }
  private lastRingVisible = false
  private lastRingPos = new THREE.Vector3()
  private lastRingQuat = new THREE.Quaternion()
  private lastRingScale = 0

  // 环境：预设插值（过渡）+ 深度调制（潜航）。端点预设只在构造时算一次。
  private envState: EnvPreset = createEnvState()
  private envCruise: EnvPreset = lerpEnvInto(0, createEnvState())
  private envDive: EnvPreset = lerpEnvInto(1, createEnvState())
  private lastDepthK = -1
  private appliedFog = ''
  private appliedSkyTop = ''
  private appliedSkyHorizon = ''
  private appliedSun = ''
  private appliedAmbient = ''
  private appliedBeam = ''
  private fogColor = new THREE.Color()
  private sunColor = new THREE.Color()
  private ambientColor = new THREE.Color()
  private beamColor = new THREE.Color()

  // 模式过渡
  private transitionActive = false
  private transObj = { t: 0 }
  private transFromPos = new THREE.Vector3()
  private transFromLook = new THREE.Vector3()
  private transToPos = new THREE.Vector3()
  private transToLook = new THREE.Vector3()
  private transBulge = 0
  private lookPoint = new THREE.Vector3()
  private cruisePose = { pos: new THREE.Vector3(), target: new THREE.Vector3() }

  private bergGroup!: THREE.Group
  private rings: RingData[] = []
  /** 潜航声呐候选：只有水面之下的节点 */
  private diveSonarNodes: SonarNode[] = []
  private itemIndex = new Map<string, { ring: RingData; id: number }>()
  private floatingIce: THREE.InstancedMesh | null = null
  private floatingIceSeeds: Float32Array = new Float32Array(0)
  private stars: THREE.Points | null = null
  private starMaterial: THREE.PointsMaterial | null = null
  private particleMaterials: THREE.ShaderMaterial[] = []

  private gemGeos: THREE.BufferGeometry[] = []
  private focusRing!: THREE.Group
  private sonarRing!: THREE.Mesh
  private sonarRingObj = { s: 0, o: 0 }
  private focusTarget: FocusTarget | null = null
  private focusWorldPos = new THREE.Vector3()
  private currentFocusState: FocusState | null = null
  private lastFocusY = 0
  private currentFocusInstance: PickHit | null = null
  private currentHoverInstance: PickHit | null = null
  private currentFocusItemId: string | null = null

  private raycaster = new THREE.Raycaster()
  private mouse = new THREE.Vector2()
  private needsPick = false
  private pointerInside = false
  private nextHoverPickElapsed = 0

  // perf：拾取位移阈值 —— pointermove 微动（<4px）不触发全量射线扫描
  private lastPickX = 0
  private lastPickY = 0
  private hasPickPos = false

  // 交互状态：区分拖拽与点击
  private pointerDownPos = new THREE.Vector2()
  private _dragVec = new THREE.Vector2()
  private isPointerDown = false
  private isDragging = false
  private lastInteractionElapsed = 0
  private hudElapsed = 0

  // 聚焦光环的补间目标
  private ringPosObj = { x: 0, y: 0, z: 0 }
  private ringScaleObj = { s: 0 }
  private ringPosAnimating = false
  private scratchColor = new THREE.Color()
  private scratchWorldPos = new THREE.Vector3()
  private scratchVec = new THREE.Vector3()
  private scratchVec2 = new THREE.Vector3()
  private scratchHeading = new THREE.Vector3()
  private scratchDummy = new THREE.Object3D()

  // 资源追踪（dispose 时统一清理）
  private trackedGeos: THREE.BufferGeometry[] = []
  private trackedMats: THREE.Material[] = []
  private trackedMeshes: THREE.InstancedMesh[] = []

  constructor(options: EngineOptions) {
    this.container = options.container
    this.data = options.data
    this.mode = options.mode ?? 'cruise'
    this.onFocusChange = options.onFocusChange
    this.onDiveHud = options.onDiveHud
    this.onReady = options.onReady
    this.onError = options.onError
    this.onContextRestoredCb = options.onContextRestored
    this.onModeChangeCb = options.onModeChange
  }

  private markDirty = () => {
    this.dirty = true
  }

  /** 相机 / 聚焦光环 / 环境相对上次出图是否有变化（用户驱动的任何变化都靠它触发一次渲染） */
  private detectVisualChange(): void {
    const view = this.camera.view
    const viewEnabled = !!view && view.enabled
    const offsetX = view && view.enabled ? view.offsetX : 0
    const offsetY = view && view.enabled ? view.offsetY : 0
    if (
      this.lastCamPos.distanceToSquared(this.camera.position) > 1e-12 ||
      1 - Math.abs(this.lastCamQuat.dot(this.camera.quaternion)) > 1e-9 ||
      this.lastCamTarget.distanceToSquared(this.lookPoint) > 1e-12 ||
      this.lastCamAspect !== this.camera.aspect ||
      this.lastViewOffset.enabled !== viewEnabled ||
      this.lastViewOffset.x !== offsetX ||
      this.lastViewOffset.y !== offsetY
    ) {
      this.dirty = true
    }

    const ring = this.focusRing
    if (
      this.lastRingVisible !== ring.visible ||
      this.lastRingPos.distanceToSquared(ring.position) > 1e-12 ||
      1 - Math.abs(this.lastRingQuat.dot(ring.quaternion)) > 1e-9 ||
      this.lastRingScale !== ring.scale.x
    ) {
      this.dirty = true
    }
  }

  /** 出图后记录当前相机 / 光环 / 环境状态，作为下一帧的脏判定基线 */
  private snapshotVisualState(): void {
    const view = this.camera.view
    const viewEnabled = !!view && view.enabled
    this.lastCamPos.copy(this.camera.position)
    this.lastCamQuat.copy(this.camera.quaternion)
    this.lastCamTarget.copy(this.lookPoint)
    this.lastCamAspect = this.camera.aspect
    this.lastViewOffset.enabled = viewEnabled
    this.lastViewOffset.x = view && view.enabled ? view.offsetX : 0
    this.lastViewOffset.y = view && view.enabled ? view.offsetY : 0
    this.lastRingVisible = this.focusRing.visible
    this.lastRingPos.copy(this.focusRing.position)
    this.lastRingQuat.copy(this.focusRing.quaternion)
    this.lastRingScale = this.focusRing.scale.x
  }

  // ── 初始化 ──

  /** 保证只有一条 rAF 循环：先取消仍在排队的旧回调再启动，避免双循环失控 */
  private restartLoop(): void {
    if (this.animationId) {
      cancelAnimationFrame(this.animationId)
      this.animationId = 0
    }
    this.animate()
  }

  init(): void {
    const rect = this.container.getBoundingClientRect()
    const width = Math.max(1, rect.width)
    const height = Math.max(1, rect.height)
    this.coarsePointer =
      typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches

    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.coarsePointer,
      alpha: false,
      powerPreference: 'high-performance',
    })

    this.softwareRenderer = isSoftwareWebGLRenderer(this.renderer)
    const dpr = this.softwareRenderer ? 1 : Math.min(window.devicePixelRatio || 1, this.coarsePointer ? 1.75 : 2)
    this.renderer.setPixelRatio(dpr)
    this.renderer.setSize(width, height)
    this.renderer.setClearColor(0x000000, 1)
    this.renderer.outputColorSpace = THREE.SRGBColorSpace
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping
    this.renderer.toneMappingExposure = 1.0
    this.container.appendChild(this.renderer.domElement)
    this.renderer.domElement.addEventListener('webglcontextlost', this.onContextLost)
    this.renderer.domElement.addEventListener('webglcontextrestored', this.onContextRestored)

    this.scene = new THREE.Scene()
    this.scene.background = null
    this.scene.fog = new THREE.FogExp2(0x000000, 0.001)

    this.camera = new THREE.PerspectiveCamera(45, width / height, 1, 2600)
    this.camera.position.set(120, 80, 190)

    this.controls = new OrbitControls(this.camera, this.renderer.domElement)
    this.controls.enableDamping = true
    // 与潜航同一条指数阻尼曲线（换算成 OrbitControls 的每帧系数）
    this.controls.dampingFactor = 1 - Math.exp(-RIG_DAMPING / 60)
    this.controls.maxDistance = 560
    this.controls.minDistance = 44
    this.controls.enablePan = true
    this.controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.ROTATE }
    this.controls.target.set(0, 40, 0)
    this.controls.addEventListener('change', this.markDirty)

    this.flight = new CameraFlight(
      this.camera,
      this.controls,
      this.container,
      () => this.measureCoveredHeight(),
      (pos) => constrainCameraPosition(pos, CRUISE_BOUNDS),
    )

    this.buildSky()
    this.buildBerg()
    this.buildWater()
    this.buildBeams()
    this.buildNodes()
    this.buildFloatingIce()
    this.buildParticles()
    this.buildStars()
    this.buildFocusRing()

    this.post = createPostChain({
      renderer: this.renderer,
      scene: this.scene,
      camera: this.camera,
      width,
      height,
      pixelRatio: this.softwareRenderer ? 1 : Math.min(dpr, MAX_POST_PIXEL_RATIO),
      bloom: !this.softwareRenderer,
    })
    this.updateParticleScale(height)

    // 初始位姿：dive 直接落在浅水，cruise 从深空推近（减弱动效下直接到位）
    this.cruisePose.pos.copy(this.camera.position)
    this.cruisePose.target.copy(this.controls.target)
    if (this.mode === 'dive') {
      this.pilot.setPose(this.diveEntryPose(this.scratchVec), this.scratchVec2.set(0, -48, 0))
      this.applyPilotPose()
      this.controls.enabled = false
      this.container.style.cursor = 'crosshair'
    } else {
      this.container.style.cursor = 'grab'
      if (!prefersReducedMotion()) {
        const introFrom = new THREE.Vector3(200, 140, 320)
        this.introTweenActive = true
        fromTo(
          this.camera.position,
          { x: introFrom.x, y: introFrom.y, z: introFrom.z },
          {
            x: 120,
            y: 80,
            z: 190,
            duration: 2.2,
            ease: 'power2.out',
            onUpdate: () => {
              this.dirty = true
            },
            onComplete: () => {
              this.introTweenActive = false
              this.dirty = true
            },
          },
        )
      }
    }

    this.applyEnv(this.mode === 'dive' ? this.envDive : this.envCruise)
    if (this.mode === 'dive') {
      Object.assign(this.envState, this.envDive)
      this.lastDepthK = depthRatio(this.camera.position.y)
      deepenEnv(this.envDive, this.lastDepthK, this.envState)
      this.applyEnv(this.envState)
    } else {
      Object.assign(this.envState, this.envCruise)
    }

    this.container.addEventListener('pointerdown', this.onPointerDown)
    this.container.addEventListener('pointermove', this.onPointerMove)
    this.container.addEventListener('pointerup', this.onPointerUp)
    this.container.addEventListener('pointerleave', this.onPointerLeave)
    this.container.addEventListener('pointercancel', this.onPointerCancel)
    window.addEventListener('resize', this.onResize)

    this.animate()
  }

  // ── 场景构建（全部进同一个 scene） ──

  private buildSky(): void {
    const geo = new THREE.SphereGeometry(2200, 32, 16)
    const mat = createSkyMaterial(this.uniforms)
    const sky = new THREE.Mesh(geo, mat)
    sky.frustumCulled = false
    sky.renderOrder = -10
    this.trackedGeos.push(geo)
    this.trackedMats.push(mat)
    this.scene.add(sky)
  }

  /** 冰山：水下躯干（倒悬锥）+ 水上冰峰，同一材质、同一顶点色带（峰顶冰白 → 深渊蓝黑） */
  private buildBerg(): void {
    this.bergGroup = new THREE.Group()
    const iceMaterial = createIceMaterial(this.uniforms)
    this.trackedMats.push(iceMaterial)

    const noise = new ValueNoise3D(SEED ^ 0x1ce)
    const cTop = new THREE.Color(ICE_HEX)
    const cMid = new THREE.Color(ICE_MID_HEX)
    const cDeep = new THREE.Color(ICE_DEEP_HEX)
    const cAbyss = new THREE.Color(ABYSS_HEX)
    const tmp = new THREE.Color()
    const colorAt = (y: number): THREE.Color => {
      if (y > WATER_Y) return tmp.copy(cMid).lerp(cTop, Math.min(1, y / BERG_PEAK_Y))
      const k = Math.min(1, Math.max(0, -y / -BERG_TIP_Y))
      return k < 0.5 ? tmp.copy(cMid).lerp(cDeep, k * 2) : tmp.copy(cDeep).lerp(cAbyss, (k - 0.5) * 2)
    }

    const buildLathe = (
      rows: number,
      radial: number,
      yFrom: number,
      yTo: number,
      radiusAt: (y: number) => number,
      noiseAmp: number,
      noiseFreq: number,
      capTop: boolean,
    ): THREE.BufferGeometry => {
      const positions: number[] = []
      const colors: number[] = []
      const indices: number[] = []
      for (let r = 0; r <= rows; r++) {
        const y = yFrom + ((yTo - yFrom) * r) / rows
        const base = radiusAt(y)
        const c = colorAt(y)
        for (let s = 0; s < radial; s++) {
          const a = (s / radial) * Math.PI * 2
          const x = Math.cos(a) * base
          const z = Math.sin(a) * base
          const n = 1 + fbm(noise, x * noiseFreq, y * noiseFreq * 1.3, z * noiseFreq, 3) * noiseAmp
          positions.push(x * n, y + fbm(noise, z * noiseFreq, x * noiseFreq, y * noiseFreq, 2) * noiseAmp * 6, z * n)
          colors.push(c.r, c.g, c.b)
        }
      }
      for (let r = 0; r < rows; r++) {
        for (let s = 0; s < radial; s++) {
          const a = r * radial + s
          const b = r * radial + ((s + 1) % radial)
          const c = (r + 1) * radial + s
          const d = (r + 1) * radial + ((s + 1) % radial)
          indices.push(a, c, b, b, c, d)
        }
      }
      if (capTop) {
        // 顶盖：把水线处的躯干封口（从水面上看是水面之下宽阔的冰架）
        const centerIndex = positions.length / 3
        const c = colorAt(yFrom)
        positions.push(0, yFrom, 0)
        colors.push(c.r, c.g, c.b)
        for (let s = 0; s < radial; s++) indices.push(centerIndex, s, (s + 1) % radial)
      }
      const geo = new THREE.BufferGeometry()
      geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
      geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
      geo.setIndex(indices)
      geo.computeVertexNormals()
      return geo
    }

    // 水下躯干：从冰架（y=-2）一路收尖到海床
    const trunkGeo = buildLathe(
      46,
      40,
      -2,
      BERG_TIP_Y,
      (y) => Math.max(0.4, bergRadiusAt(y)),
      0.12,
      0.012,
      true,
    )
    this.trackedGeos.push(trunkGeo)
    this.bergGroup.add(new THREE.Mesh(trunkGeo, iceMaterial))

    // 水上冰峰：从水面之下一点点起势，收尖到峰顶
    const spireGeo = buildLathe(
      24,
      28,
      -6,
      BERG_PEAK_Y,
      (y) => (y > WATER_Y ? bergRadiusAt(y) : BERG_SPIRE_RADIUS * 1.02),
      0.16,
      0.03,
      false,
    )
    this.trackedGeos.push(spireGeo)
    this.bergGroup.add(new THREE.Mesh(spireGeo, iceMaterial))

    this.scene.add(this.bergGroup)
  }

  private buildWater(): void {
    const geo = new THREE.CircleGeometry(2000, 72)
    geo.rotateX(-Math.PI / 2)
    const mat = createWaterMaterial(this.uniforms)
    const water = new THREE.Mesh(geo, mat)
    water.position.y = WATER_Y
    water.renderOrder = 1
    water.frustumCulled = false
    this.trackedGeos.push(geo)
    this.trackedMats.push(mat)
    this.scene.add(water)
  }

  /** 水下体积光柱：每根两片交叉窄条，沿折射后的日光方向斜插向深处 */
  private buildBeams(): void {
    const rng = mulberry32(SEED ^ 0x7be)
    const count = 18
    const positions: number[] = []
    const uvs: number[] = []
    const phases: number[] = []
    const indices: number[] = []
    const dir = new THREE.Vector3(0.24, -1, 0.18).normalize()
    const sideA = new THREE.Vector3(1, 0, 0)
    const sideB = new THREE.Vector3(0, 0, 1)

    for (let i = 0; i < count; i++) {
      const angle = (i / count) * Math.PI * 2 + rng() * 0.5
      const radius = 70 + rng() * 300
      const cx = Math.cos(angle) * radius
      const cz = Math.sin(angle) * radius
      const length = 180 + rng() * 140
      const width = 10 + rng() * 22
      const phase = rng()
      for (const side of [sideA, sideB]) {
        const base = positions.length / 3
        const topX = cx - dir.x * 4
        const topZ = cz - dir.z * 4
        const bottomX = cx + dir.x * length
        const bottomY = WATER_Y + dir.y * length
        const bottomZ = cz + dir.z * length
        positions.push(
          topX - side.x * width * 0.4, WATER_Y, topZ - side.z * width * 0.4,
          topX + side.x * width * 0.4, WATER_Y, topZ + side.z * width * 0.4,
          bottomX - side.x * width, bottomY, bottomZ - side.z * width,
          bottomX + side.x * width, bottomY, bottomZ + side.z * width,
        )
        uvs.push(0, 0, 1, 0, 0, 1, 1, 1)
        phases.push(phase, phase, phase, phase)
        indices.push(base, base + 2, base + 1, base + 1, base + 2, base + 3)
      }
    }

    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
    geo.setAttribute('aPhase', new THREE.Float32BufferAttribute(phases, 1))
    geo.setIndex(indices)
    const mat = createBeamMaterial(this.uniforms)
    const beams = new THREE.Mesh(geo, mat)
    beams.frustumCulled = false
    beams.renderOrder = 2
    this.trackedGeos.push(geo)
    this.trackedMats.push(mat)
    this.scene.add(beams)
  }

  /** 词条节点：每层 3 个共享几何的 InstancedMesh + 1 个隐形命中球（picking 的身份键） */
  private buildNodes(): void {
    this.gemGeos.push(
      new THREE.OctahedronGeometry(2.1, 0),
      new THREE.DodecahedronGeometry(2.1, 0),
      new THREE.IcosahedronGeometry(2.1, 0),
    )
    this.gemGeos.forEach((g) => this.trackedGeos.push(g))

    const hitGeo = new THREE.SphereGeometry(1, 8, 8)
    this.trackedGeos.push(hitGeo)
    const hitMat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false })
    this.trackedMats.push(hitMat)

    const gemMat = createGemMaterial(this.uniforms)
    this.trackedMats.push(gemMat)

    const categoryColors: Record<string, number> = {}
    if (this.data.categoryColors) {
      for (const [cat, hex] of Object.entries(this.data.categoryColors)) {
        categoryColors[cat] = parseInt(hex.replace('#', ''), 16) || 0xffffff
      }
    }

    const tierOrder = this.data.tierOrder || Object.keys(this.data.tiers)
    const defaultColor = new THREE.Color()
    const dummy = this.scratchDummy
    const rng = mulberry32(SEED ^ 0x9e5)
    const newCutoff = Date.now() / 1000 - NEW_MARK_WINDOW_DAYS * 24 * 60 * 60

    tierOrder.forEach((tierName, ti) => {
      const items = this.data.tiers[tierName] || []
      const count = items.length
      if (count === 0) return
      const tierIndex = clampTier(ti)

      const orbitGroup = new THREE.Group()
      const visibleMeshes = this.gemGeos.map((geo) => {
        const mesh = new THREE.InstancedMesh(geo, gemMat, count)
        orbitGroup.add(mesh)
        return mesh
      })
      const hiddenHitMesh = new THREE.InstancedMesh(hitGeo, hitMat, count)
      hiddenHitMesh.visible = false
      visibleMeshes.forEach((m) => this.trackedMeshes.push(m))
      this.trackedMeshes.push(hiddenHitMesh)

      const scales: number[] = []
      const colors: number[] = []
      const brightColors: number[] = []
      const newFlags: boolean[] = []
      const visibleItemIds: number[][] = [[], [], []]
      const geoCounts = [0, 0, 0]

      items.forEach((item, i) => {
        const p = nodePosition(item.id, tierIndex)
        const isNew = (item.modifiedAt || 0) >= newCutoff
        const catColor = categoryColors[item.category] || 0xffffff
        // 统一色彩语言：常态节点压进冰青族，最近修改的节点带琥珀强调（保留一点类别色相）
        const muted = mixHexInt(catColor, ICE_MID_HEX, 0.82)
        const accent = mixHexInt(catColor, AMBER_HEX, 0.6)
        newFlags.push(isNew)
        colors.push(isNew ? accent : muted)
        brightColors.push(catColor)
        scales.push(p.scale)

        dummy.position.set(p.x, p.y, p.z)
        dummy.rotation.set(rng() * Math.PI, rng() * Math.PI, rng() * Math.PI)
        dummy.scale.set(p.scale * (0.6 + rng() * 0.9), p.scale * (0.3 + rng() * 0.8), p.scale * (0.6 + rng() * 0.9))
        dummy.updateMatrix()

        const geoIdx = i % 3
        const localIdx = geoCounts[geoIdx]
        visibleMeshes[geoIdx].setMatrixAt(localIdx, dummy.matrix)
        defaultColor.setHex(isNew ? accent : muted)
        if (isNew) defaultColor.addScalar(1)
        visibleMeshes[geoIdx].setColorAt(localIdx, defaultColor)
        visibleItemIds[geoIdx][localIdx] = i
        geoCounts[geoIdx]++

        dummy.rotation.set(0, 0, 0)
        dummy.scale.setScalar(p.scale * 2.6)
        dummy.updateMatrix()
        hiddenHitMesh.setMatrixAt(i, dummy.matrix)

        if (p.y < WATER_Y - 4) {
          // 声呐只认水面之下的节点
          this.diveSonarNodes.push({ id: item.id, title: item.title, x: p.x, y: p.y, z: p.z })
        }
        this.itemIndex.set(item.id, { ring: null as unknown as RingData, id: i })
      })

      for (let gi = 0; gi < 3; gi++) {
        for (let ui = geoCounts[gi]; ui < count; ui++) {
          dummy.position.set(0, 0, 0)
          dummy.scale.setScalar(0)
          dummy.updateMatrix()
          visibleMeshes[gi].setMatrixAt(ui, dummy.matrix)
        }
        visibleMeshes[gi].count = geoCounts[gi]
        visibleMeshes[gi].instanceMatrix.needsUpdate = true
        if (visibleMeshes[gi].instanceColor) {
          ;(visibleMeshes[gi].instanceColor as THREE.InstancedBufferAttribute).needsUpdate = true
        }
        visibleMeshes[gi].computeBoundingSphere()
      }
      hiddenHitMesh.instanceMatrix.needsUpdate = true
      hiddenHitMesh.computeBoundingSphere()

      const ring: RingData = {
        hitMesh: hiddenHitMesh,
        items,
        group: orbitGroup,
        baseScales: scales,
        colors,
        brightColors,
        newFlags,
        visibleMeshes,
        visibleItemIds,
      }
      this.rings.push(ring)
      for (const item of items) {
        const entry = this.itemIndex.get(item.id)
        if (entry) entry.ring = ring
      }
      this.bergGroup.add(orbitGroup)
    })
  }

  /** 碎冰：水面附近漂浮的小冰块（环境性动效，减弱动效下静止） */
  private buildFloatingIce(): void {
    const count = this.coarsePointer ? 14 : 22
    const geo = new THREE.OctahedronGeometry(1, 0)
    const mat = createIceMaterial(this.uniforms)
    // 冰体材质读的是顶点色：整块碎冰用同一个冰青色
    const vertexCount = geo.attributes.position.count
    const colors = new Float32Array(vertexCount * 3)
    const c = new THREE.Color(ICE_MID_HEX)
    for (let i = 0; i < vertexCount; i++) {
      colors[i * 3] = c.r
      colors[i * 3 + 1] = c.g
      colors[i * 3 + 2] = c.b
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3))
    const mesh = new THREE.InstancedMesh(geo, mat, count)
    mesh.frustumCulled = false
    const rng = mulberry32(SEED ^ 0x4c3)
    this.floatingIceSeeds = new Float32Array(count * 6)
    for (let i = 0; i < count; i++) {
      const angle = rng() * Math.PI * 2
      const dist = BERG_SPIRE_RADIUS + 26 + rng() * 190
      this.floatingIceSeeds[i * 6] = Math.cos(angle) * dist
      this.floatingIceSeeds[i * 6 + 1] = (rng() - 0.3) * 5
      this.floatingIceSeeds[i * 6 + 2] = Math.sin(angle) * dist
      this.floatingIceSeeds[i * 6 + 3] = 1.6 + rng() * 5.5
      this.floatingIceSeeds[i * 6 + 4] = rng() * Math.PI * 2
      this.floatingIceSeeds[i * 6 + 5] = 0.2 + rng() * 0.5
    }
    this.trackedGeos.push(geo)
    this.trackedMats.push(mat)
    this.trackedMeshes.push(mesh)
    this.floatingIce = mesh
    this.scene.add(mesh)
    this.updateFloatingIce(0)
  }

  private updateFloatingIce(elapsed: number): void {
    const mesh = this.floatingIce
    if (!mesh) return
    const seeds = this.floatingIceSeeds
    const dummy = this.scratchDummy
    for (let i = 0; i < mesh.count; i++) {
      const base = i * 6
      const phase = seeds[base + 4]
      const speed = seeds[base + 5]
      dummy.position.set(seeds[base], seeds[base + 1] + Math.sin(elapsed * speed + phase) * 0.9, seeds[base + 2])
      dummy.rotation.set(phase + elapsed * speed * 0.12, phase * 2 + elapsed * speed * 0.2, phase)
      dummy.scale.set(seeds[base + 3], seeds[base + 3] * 0.55, seeds[base + 3] * 0.85)
      dummy.updateMatrix()
      mesh.setMatrixAt(i, dummy.matrix)
    }
    mesh.instanceMatrix.needsUpdate = true
  }

  private buildParticles(): void {
    const rng = mulberry32(SEED ^ 0x3c1)
    const build = (count: number, box: number, color: string, size: number, aboveWater: boolean) => {
      const positions = new Float32Array(count * 3)
      for (let i = 0; i < count; i++) {
        positions[i * 3] = rng() * box
        positions[i * 3 + 1] = rng() * box
        positions[i * 3 + 2] = rng() * box
      }
      const geo = new THREE.BufferGeometry()
      geo.setAttribute('position', new THREE.BufferAttribute(positions, 3))
      const mat = createParticleMaterial(this.uniforms, { color, size, box, aboveWater })
      const points = new THREE.Points(geo, mat)
      points.frustumCulled = false
      points.renderOrder = 3
      this.trackedGeos.push(geo)
      this.trackedMats.push(mat)
      this.particleMaterials.push(mat)
      this.scene.add(points)
    }
    // 水下浮游颗粒（跟随相机环绕）与水上冰尘
    build(this.coarsePointer ? 260 : 420, 150, PALETTE.iceMid, 1.1, false)
    build(this.coarsePointer ? 140 : 240, 190, PALETTE.ice, 0.5, true)
  }

  private updateParticleScale(height: number): void {
    const scale = (height * this.renderer.getPixelRatio()) / (2 * Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2)))
    for (const mat of this.particleMaterials) mat.uniforms.uPixelScale.value = scale
  }

  private buildStars(): void {
    const count = this.coarsePointer ? 420 : 700
    const positions = new Float32Array(count * 3)
    const colors = new Float32Array(count * 3)
    const rng = mulberry32(SEED ^ 0x5a7)
    const color = new THREE.Color()

    for (let i = 0; i < count; i++) {
      const theta = rng() * Math.PI * 2
      const phi = Math.acos(rng())
      const r = 1500 + rng() * 400
      positions[i * 3] = r * Math.sin(phi) * Math.cos(theta)
      positions[i * 3 + 1] = r * Math.cos(phi)
      positions[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta)

      const warm = rng() < 0.08
      if (warm) color.setHex(AMBER_HEX)
      else color.setHex(rng() < 0.5 ? ICE_MID_HEX : ICE_HEX)
      const brightness = 0.5 + rng() * 0.5
      colors[i * 3] = color.r * brightness
      colors[i * 3 + 1] = color.g * brightness
      colors[i * 3 + 2] = color.b * brightness
    }

    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3))
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3))
    const mat = new THREE.PointsMaterial({
      size: 3.2,
      vertexColors: true,
      transparent: true,
      opacity: 0.85,
      sizeAttenuation: true,
      depthWrite: false,
      fog: false,
    })
    const stars = new THREE.Points(geo, mat)
    stars.frustumCulled = false
    stars.renderOrder = -5
    this.trackedGeos.push(geo)
    this.trackedMats.push(mat)
    this.stars = stars
    this.starMaterial = mat
    this.scene.add(stars)
  }

  /** 聚焦环（琥珀 = 目标）：进主场景、走同一条后处理链，不再单独开一个 scene 叠加 */
  private buildFocusRing(): void {
    const group = new THREE.Group()
    const mat = createAccentMaterial({ opacity: 0.95 })
    this.trackedMats.push(mat)

    const half = 0.62
    const corner = 0.26
    const thick = 0.05

    const addCorner = (sx: number, sy: number) => {
      const hGeo = new THREE.BoxGeometry(corner, thick, 0.02)
      const h = new THREE.Mesh(hGeo, mat)
      h.position.set(sx * (half - corner / 2), sy * (half - thick / 2), 0)
      h.renderOrder = 999
      group.add(h)
      this.trackedGeos.push(hGeo)

      const vGeo = new THREE.BoxGeometry(thick, corner, 0.02)
      const v = new THREE.Mesh(vGeo, mat)
      v.position.set(sx * (half - thick / 2), sy * (half - corner / 2), 0)
      v.renderOrder = 999
      group.add(v)
      this.trackedGeos.push(vGeo)
    }

    addCorner(-1, 1)
    addCorner(1, 1)
    addCorner(-1, -1)
    addCorner(1, -1)

    this.focusRing = group
    this.focusRing.renderOrder = 999
    this.focusRing.visible = false
    this.scene.add(this.focusRing)

    // 声呐脉冲：锁定目标时向外扩散的琥珀环
    const pingGeo = new THREE.RingGeometry(0.86, 1, 48)
    const pingMat = createAccentMaterial({ opacity: 0, additive: true })
    this.sonarRing = new THREE.Mesh(pingGeo, pingMat)
    this.sonarRing.renderOrder = 998
    this.sonarRing.visible = false
    this.sonarRing.frustumCulled = false
    this.trackedGeos.push(pingGeo)
    this.trackedMats.push(pingMat)
    this.scene.add(this.sonarRing)
  }

  // ── 环境 ──

  /** 把 env 预设写进雾 / 天空 / 光照 / 光柱 / 颗粒 / 后处理（颜色字符串只在变化时解析） */
  private applyEnv(env: EnvPreset): void {
    if (env.fogColor !== this.appliedFog) {
      this.fogColor.set(env.fogColor)
      this.appliedFog = env.fogColor
    }
    if (env.sunColor !== this.appliedSun) {
      this.sunColor.set(env.sunColor)
      this.appliedSun = env.sunColor
    }
    if (env.ambientColor !== this.appliedAmbient) {
      this.ambientColor.set(env.ambientColor)
      this.appliedAmbient = env.ambientColor
    }
    if (env.beamColor !== this.appliedBeam) {
      this.beamColor.set(env.beamColor)
      this.appliedBeam = env.beamColor
    }
    if (env.skyTop !== this.appliedSkyTop) {
      this.uniforms.uSkyTop.value.set(env.skyTop)
      this.appliedSkyTop = env.skyTop
    }
    if (env.skyHorizon !== this.appliedSkyHorizon) {
      this.uniforms.uSkyHorizon.value.set(env.skyHorizon)
      this.appliedSkyHorizon = env.skyHorizon
    }

    const u = this.uniforms
    const fog = this.scene.fog as THREE.FogExp2
    fog.color.copy(this.fogColor)
    fog.density = env.fogDensity * FOG_WORLD_SCALE
    u.uFogColorSky.value.copy(this.fogColor)
    u.uUnderwater.value = env.underwater
    u.uSunColor.value.copy(this.sunColor).multiplyScalar(env.sunIntensity)
    u.uAmbient.value.copy(this.ambientColor).multiplyScalar(env.ambientIntensity)
    u.uBeamColor.value.copy(this.beamColor)
    u.uBeamIntensity.value = env.beamIntensity
    u.uParticles.value = env.particles

    if (this.starMaterial) this.starMaterial.opacity = 0.85 * (1 - env.underwater)
    if (this.stars) this.stars.visible = env.underwater < 0.98

    this.post.setGrade(env.bloomStrength, env.vignette, env.grain, env.exposure)
    this.renderer.toneMappingExposure = env.exposure
    // 环境是画面的一部分：任何一次环境写入都要出图
    this.dirty = true
  }

  // ── 模式切换（同一台相机穿水 + 环境连续插值） ──

  /** 潜航入口位姿：沿当前方位角下潜到浅水，正对冰体 */
  private diveEntryPose(out: THREE.Vector3): THREE.Vector3 {
    const angle = Math.atan2(this.camera.position.z, this.camera.position.x)
    const y = -44
    const r = bergRadiusAt(y) + 112
    out.set(Math.cos(angle) * r, y, Math.sin(angle) * r)
    constrainCameraPosition(out, DIVE_BOUNDS)
    return out
  }

  setMode(nextMode: Iceberg3DMode): void {
    if (this.disposed || this.mode === nextMode) return

    const hadFocus = this.currentFocusItemId !== null
    this.flight?.exit()
    this.flight?.kill()
    this.pilot.clearInput()
    this.pilot.setLookHold(null)

    this.focusTarget = null
    this.currentFocusState = null
    this.currentFocusItemId = null
    if (this.currentFocusInstance) {
      const prev = this.currentFocusInstance
      this.currentFocusInstance = null
      this.setInstanceHoverColor(prev, false)
    }
    this.unhighlight()
    this.currentHoverInstance = null
    if (this.focusRing) {
      killTweensOf(this.ringPosObj)
      killTweensOf(this.ringScaleObj)
      this.ringPosAnimating = false
      this.focusRing.visible = false
    }
    if (this.sonarRing) {
      killTweensOf(this.sonarRingObj)
      this.sonarRing.visible = false
    }

    // 起点：当前相机位姿
    this.transFromPos.copy(this.camera.position)
    this.transFromLook.copy(this.lookPoint)
    if (this.mode === 'cruise') {
      this.cruisePose.pos.copy(this.camera.position)
      this.cruisePose.target.copy(this.controls.target)
    }

    this.mode = nextMode
    this.controls.enabled = false
    this.controls.autoRotate = false

    if (nextMode === 'dive') {
      this.diveEntryPose(this.transToPos)
      this.transToLook.set(0, -52, 0)
    } else {
      this.transToPos.copy(this.cruisePose.pos)
      this.transToLook.copy(this.cruisePose.target)
      constrainCameraPosition(this.transToPos, CRUISE_BOUNDS)
    }

    // 路径中段向外鼓出：保证穿过水面时不会擦到水下冰架
    const fromR = Math.hypot(this.transFromPos.x, this.transFromPos.z)
    const toR = Math.hypot(this.transToPos.x, this.transToPos.z)
    this.transBulge = Math.max(0, SHELF_CLEAR_RADIUS - Math.min(fromR, toR))

    this.transitionActive = true
    killTweensOf(this.transObj)
    this.transObj.t = 0
    to(this.transObj, {
      t: 1,
      duration: prefersReducedMotion() ? 0.01 : MOTION.slow / 1000,
      ease: 'none',
      onUpdate: () => {
        this.dirty = true
      },
      onComplete: () => {
        this.finishTransition()
      },
    })

    this.container.style.cursor = nextMode === 'dive' ? 'crosshair' : 'grab'
    // 模式切换必须出图（切回轨道模式后不能停在上一帧）
    this.dirty = true

    if (hadFocus) this.onFocusChange(null)
    this.emitDiveHud()
    this.onModeChangeCb?.(nextMode)
  }

  private finishTransition(): void {
    this.transitionActive = false
    if (this.mode === 'dive') {
      this.pilot.setPose(this.transToPos, this.transToLook)
      this.applyPilotPose()
      this.controls.enabled = false
    } else {
      this.camera.position.copy(this.transToPos)
      this.controls.target.copy(this.transToLook)
      this.lookPoint.copy(this.transToLook)
      this.controls.enabled = true
      this.controls.update()
    }
    // 过渡期间点中的节点：落地后再把镜头送过去
    if (this.currentFocusState) this.moveCameraToFocus()
    this.dirty = true
  }

  private applyPilotPose(): void {
    this.camera.position.copy(this.pilot.position)
    this.lookPoint.copy(this.pilot.lookTarget)
    this.camera.lookAt(this.lookPoint)
  }

  setDiveInput(patch: Partial<{ thrust: number; yaw: number; vertical: number }>): void {
    if (patch.thrust !== undefined) this.pilot.input.thrust = patch.thrust
    if (patch.yaw !== undefined) this.pilot.input.yaw = patch.yaw
    if (patch.vertical !== undefined) this.pilot.input.vertical = patch.vertical
  }

  clearDiveInput(): void {
    this.pilot.clearInput()
  }

  openSonar(): boolean {
    if (this.mode !== 'dive' || this.transitionActive) return false
    const target = this.findSonarTarget()
    if (!target) return false
    const entry = this.itemIndex.get(target.id)
    if (!entry || !entry.ring) return false
    this.focusNode(entry.ring, entry.id, null)
    this.pingSonar()
    return true
  }

  private findSonarTarget(): SonarNode | null {
    const cam = this.camera.position
    const contact = pickSonarTarget(
      this.diveSonarNodes,
      cam.x,
      cam.y - this.bergGroup.position.y,
      cam.z,
      SONAR_RANGE,
    )
    return contact ? contact.node : null
  }

  private pingSonar(): void {
    const ring = this.sonarRing
    if (!ring) return
    ring.visible = true
    ring.position.copy(this.focusWorldPos)
    ring.quaternion.copy(this.camera.quaternion)
    killTweensOf(this.sonarRingObj)
    this.sonarRingObj.s = 1
    this.sonarRingObj.o = 0.9
    ring.scale.setScalar(1)
    ;(ring.material as THREE.MeshBasicMaterial).opacity = 0.9
    to(this.sonarRingObj, {
      s: 14,
      o: 0,
      duration: prefersReducedMotion() ? 0.01 : (MOTION.slow * 2) / 1000,
      ease: 'power2.out',
      onUpdate: () => {
        ring.scale.setScalar(this.sonarRingObj.s)
        ;(ring.material as THREE.MeshBasicMaterial).opacity = this.sonarRingObj.o
        this.dirty = true
      },
      onComplete: () => {
        ring.visible = false
        this.dirty = true
      },
    })
  }

  // ── 拾取与高亮 ──

  private updateHover(): void {
    if (!this.container) return
    const rect = this.container.getBoundingClientRect()
    const hit = pickInstance(
      this.rings,
      this.raycaster,
      this.camera,
      this.mouse,
      rect,
      this.coarsePointer,
    )
    if (hit) {
      if (
        !this.currentHoverInstance ||
        this.currentHoverInstance.mesh !== hit.mesh ||
        this.currentHoverInstance.id !== hit.id
      ) {
        this.unhighlight()
        this.currentHoverInstance = hit
        this.setInstanceHoverColor(hit, true)
        this.dirty = true
      }
      this.container.style.cursor = 'crosshair'
    } else {
      if (this.currentHoverInstance) {
        this.unhighlight()
        this.currentHoverInstance = null
        this.dirty = true
      }
      this.container.style.cursor =
        this.mode === 'dive' ? 'crosshair' : this.flight.isFocusMode ? 'pointer' : 'grab'
    }
  }

  private setInstanceHoverColor(hit: PickHit, active: boolean): void {
    const isFocused =
      this.currentFocusInstance?.mesh === hit.mesh && this.currentFocusInstance.id === hit.id
    const highlighted = active || isFocused
    const mapData = this.rings.find((ring) => ring.hitMesh === hit.mesh)
    if (!mapData) return
    const geometryIndex = hit.id % 3
    const localIndex = Math.floor(hit.id / 3)
    const mesh = mapData.visibleMeshes[geometryIndex]
    // 目标态统一用琥珀强调色（不再用类别原色，避免彩虹撞色）
    this.scratchColor.setHex(highlighted ? ACCENT_HEX : hit.color)
    if (highlighted) {
      this.scratchColor.addScalar(2)
    } else if (mapData.newFlags[hit.id]) {
      this.scratchColor.addScalar(1)
    }
    mesh.setColorAt(localIndex, this.scratchColor)
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
  }

  private unhighlight(): void {
    if (this.currentHoverInstance) this.setInstanceHoverColor(this.currentHoverInstance, false)
  }

  // ── 聚焦 / 退出 ──

  private focusNode(ring: RingData, itemIndex: number, hit: PickHit | null): void {
    if (this.currentHoverInstance) {
      this.unhighlight()
      this.currentHoverInstance = null
    }
    if (this.currentFocusInstance) {
      const previousFocus = this.currentFocusInstance
      this.currentFocusInstance = null
      this.setInstanceHoverColor(previousFocus, false)
    }

    this.bergGroup.updateMatrixWorld(true)
    const worldPos = getInstanceWorldPos(ring.hitMesh, itemIndex, ring.group, this.scratchWorldPos)
    const baseScale = ring.baseScales[itemIndex]
    const item = ring.items[itemIndex]

    this.focusTarget = { ring, id: itemIndex }
    this.focusWorldPos.copy(worldPos)
    this.lastFocusY = worldPos.y
    this.currentFocusItemId = item.id

    if (hit) {
      this.currentFocusInstance = hit
      this.setInstanceHoverColor(hit, true)
    }

    const focus: FocusState = {
      item,
      worldPos: worldPos.clone(),
      baseScale,
      tierColor: ring.brightColors[itemIndex] || 0xffffff,
    }
    this.currentFocusState = focus

    this.showFocusRing(worldPos, baseScale)
    this.controls.autoRotate = false
    // 模式切换途中先把状态立起来（光环 + 面板），镜头等落到新介质后再飞过去
    if (!this.transitionActive) this.moveCameraToFocus()

    this.dirty = true
    this.onFocusChange(focus)
    this.emitDiveHud()
  }

  /** 按当前介质把镜头送到当前聚焦节点（cruise 走弧线飞行，dive 走柱坐标绕行） */
  private moveCameraToFocus(): void {
    const focus = this.currentFocusState
    if (!focus) return
    const worldPos = this.focusWorldPos
    if (this.mode === 'dive') {
      // 潜航聚焦：停在目标外侧（跨介质时停在水面之下、隔着水看目标）
      this.scratchVec.set(worldPos.x, 0, worldPos.z)
      if (this.scratchVec.lengthSq() < 1e-4) this.scratchVec.set(0, 0, 1)
      this.scratchVec.normalize()
      const distance = resolveFocusDistance(focus.baseScale, this.container.getBoundingClientRect().width)
      this.scratchVec2.copy(worldPos).addScaledVector(this.scratchVec, distance)
      this.scratchVec2.y += distance * 0.2
      this.pilot.flyTo(this.scratchVec2, worldPos)
      this.pilot.setLookHold(worldPos)
    } else {
      this.flight.focus(focus)
    }
  }

  private focusFromPick(hit: PickHit): void {
    const mapData = this.rings.find((r) => r.hitMesh === hit.mesh)
    if (!mapData) return
    this.focusNode(mapData, hit.id, hit)
  }

  private showFocusRing(worldPos: THREE.Vector3, baseScale: number): void {
    const wasVisible = this.focusRing.visible
    const oldPos = this.scratchVec.copy(this.focusRing.position)
    this.focusRing.visible = true
    this.focusRing.quaternion.copy(this.camera.quaternion)
    // 基准缩放只记下来：每帧按「节点尺寸 vs 相机距离」取大者，
    // 这样跨介质隔水相望时光环也读得出来，镜头贴近后又回到贴合节点的大小。
    this.focusRing.userData.baseScale = baseScale

    killTweensOf(this.ringPosObj)
    killTweensOf(this.ringScaleObj)
    this.ringPosObj.x = oldPos.x
    this.ringPosObj.y = oldPos.y
    this.ringPosObj.z = oldPos.z

    if (prefersReducedMotion()) {
      // 减弱动效：不播过渡，直接落到终值并出图
      this.ringPosObj.x = worldPos.x
      this.ringPosObj.y = worldPos.y
      this.ringPosObj.z = worldPos.z
      this.focusRing.position.copy(worldPos)
      this.ringPosAnimating = false
      this.ringScaleObj.s = 1
      this.dirty = true
      return
    }

    this.ringPosAnimating = true
    to(this.ringPosObj, {
      x: worldPos.x,
      y: worldPos.y,
      z: worldPos.z,
      duration: wasVisible ? 0.45 : 0.01,
      ease: 'power2.out',
      onUpdate: () => {
        this.focusRing.position.set(this.ringPosObj.x, this.ringPosObj.y, this.ringPosObj.z)
        this.dirty = true
      },
      onComplete: () => {
        this.ringPosAnimating = false
        this.dirty = true
      },
    })

    this.ringScaleObj.s = wasVisible ? 1 : 0
    to(this.ringScaleObj, {
      s: 1,
      duration: wasVisible ? 0.01 : 0.55,
      ease: wasVisible ? 'power2.out' : 'back.out(1.4)',
      onUpdate: () => {
        this.dirty = true
      },
      onComplete: () => {
        this.dirty = true
      },
    })
  }

  private exitFocus(): void {
    if (this.currentFocusItemId === null && !this.flight.isFocusMode) return
    if (this.mode === 'cruise') this.flight.exit()
    this.pilot.cancelFlight()
    this.pilot.setLookHold(null)
    this.focusTarget = null
    this.currentFocusState = null
    this.currentFocusItemId = null
    if (this.currentFocusInstance) {
      const previousFocus = this.currentFocusInstance
      this.currentFocusInstance = null
      this.setInstanceHoverColor(previousFocus, false)
    }

    killTweensOf(this.ringPosObj)
    this.ringPosAnimating = false
    killTweensOf(this.ringScaleObj)

    if (prefersReducedMotion()) {
      // 减弱动效：不播收起过渡，直接隐藏并出图
      this.ringScaleObj.s = 0
      this.focusRing.scale.setScalar(0)
      this.focusRing.visible = false
    } else {
      this.ringScaleObj.s = 1
      to(this.ringScaleObj, {
        s: 0,
        duration: MOTION.base / 1000,
        ease: 'power2.in',
        onUpdate: () => {
          this.dirty = true
        },
        onComplete: () => {
          this.focusRing.visible = false
          this.dirty = true
        },
      })
    }

    this.dirty = true
    this.onFocusChange(null)
    this.emitDiveHud()
  }

  focusById(id: string | null): boolean {
    if (!id) {
      this.exitFocus()
      return true
    }
    if (id === this.currentFocusItemId) return true
    const entry = this.itemIndex.get(id)
    if (!entry || !entry.ring) return false
    this.focusNode(entry.ring, entry.id, null)
    return true
  }

  // ── HUD ──

  /** 相机方位角（0° = 正北 -Z，顺时针）：cruise 下仪表罗盘用，环绕时实时变化 */
  private cameraHeadingDeg(): number {
    const f = this.camera.getWorldDirection(this.scratchHeading)
    const deg = Math.atan2(f.x, -f.z) * (180 / Math.PI)
    return (deg + 360) % 360
  }

  private emitDiveHud(): void {
    if (!this.onDiveHud || !this.camera) return
    const cam = this.camera.position
    const target = this.mode === 'dive' ? this.findSonarTarget() : null
    const hud: DiveHud = {
      depthM: depthMeters(cam.y),
      tierIndex: tierAtY(cam.y),
      speedKn: this.mode === 'dive' ? this.pilot.speedKn() : 0,
      sonarTitle: target ? target.title : null,
      sonarDistM: target ? sonarDistanceMeters(this.camera.position.distanceTo(this.sonarNodePos(target))) : null,
      underwater: this.envState.underwater,
      headingDeg: this.mode === 'dive' ? this.pilot.headingDeg() : this.cameraHeadingDeg(),
      lockedId: this.currentFocusItemId,
    }
    this.onDiveHud(hud)
  }

  private sonarNodePos(node: SonarNode): THREE.Vector3 {
    return this.scratchVec2.set(node.x, node.y + this.bergGroup.position.y, node.z)
  }

  // ── 交互事件 ──

  private updatePointerNdc(e: PointerEvent) {
    const rect = this.container.getBoundingClientRect()
    const w = Math.max(1, rect.width)
    const h = Math.max(1, rect.height)
    this.mouse.x = ((e.clientX - rect.left) / w) * 2 - 1
    this.mouse.y = -((e.clientY - rect.top) / h) * 2 + 1
  }

  private onPointerDown = (e: PointerEvent) => {
    if (this.disposed) return
    this.pointerInside = true
    this.updatePointerNdc(e)
    this.pointerDownPos.set(e.clientX, e.clientY)
    this.isPointerDown = true
    this.isDragging = false
    if (this.mode === 'dive') {
      this.pilot.cancelFlight()
      return
    }
    this.controls.autoRotate = false
    this.lastInteractionElapsed = this.timer.getElapsed()
    this.dirty = true
  }

  private onPointerMove = (e: PointerEvent) => {
    if (this.disposed || !this.container) return
    this.pointerInside = true
    if (
      this.isPointerDown &&
      this.pointerDownPos.distanceTo(this._dragVec.set(e.clientX, e.clientY)) > 5
    ) {
      this.isDragging = true
    }
    if (this.isDragging) {
      this.unhighlight()
      this.currentHoverInstance = null
      this.container.style.cursor = this.mode === 'dive' ? 'crosshair' : this.flight.isFocusMode ? 'pointer' : 'grab'
      this.dirty = true
      return
    }
    if (this.coarsePointer) return
    this.updatePointerNdc(e)
    if (this.hasPickPos && Math.abs(e.clientX - this.lastPickX) < 4 && Math.abs(e.clientY - this.lastPickY) < 4) return
    this.lastPickX = e.clientX
    this.lastPickY = e.clientY
    this.hasPickPos = true
    this.needsPick = false
    this.nextHoverPickElapsed = this.timer.getElapsed() + 1 / 20
    this.updateHover()
  }

  private onPointerUp = (e: PointerEvent) => {
    if (this.disposed) return
    this.updatePointerNdc(e)
    this.isPointerDown = false
    if (this.isDragging) {
      this.isDragging = false
      return
    }
    const rect = this.container.getBoundingClientRect()
    const hit = pickInstance(
      this.rings,
      this.raycaster,
      this.camera,
      this.mouse,
      rect,
      this.coarsePointer,
    )
    if (hit) {
      this.focusFromPick(hit)
      return
    }
    if (this.currentFocusItemId === null) return
    if (this.mode === 'cruise' && this.flight.isFlying()) return
    this.exitFocus()
  }

  private onPointerLeave = () => {
    this.pointerInside = false
    this.isPointerDown = false
    this.isDragging = false
    this.needsPick = false
    if (this.currentHoverInstance) {
      this.unhighlight()
      this.currentHoverInstance = null
      this.dirty = true
    }
    if (this.container) {
      this.container.style.cursor =
        this.mode === 'dive' ? 'crosshair' : this.flight.isFocusMode ? 'pointer' : 'grab'
    }
  }

  private onPointerCancel = () => {
    this.isPointerDown = false
    this.isDragging = false
    this.pointerDownPos.set(0, 0)
    this.onPointerLeave()
  }

  // ── 渲染循环 ──

  private animate = () => {
    this.animationId = 0
    if (this.renderPaused || this.disposed) return
    this.timer.update()
    const elapsed = this.timer.getElapsed()
    const dt = Math.max(0.001, elapsed - this.lastElapsed)
    this.lastElapsed = elapsed
    const reduced = prefersReducedMotion()

    // 1) 相机 + 环境：过渡 / 环绕 / 潜航三条路径写同一台相机
    if (this.transitionActive) {
      const p = easeInOut(this.transObj.t)
      this.camera.position.lerpVectors(this.transFromPos, this.transToPos, p)
      if (this.transBulge > 0) {
        const bulge = Math.sin(p * Math.PI) * this.transBulge
        const radial = Math.hypot(this.camera.position.x, this.camera.position.z)
        if (radial > 1e-4) {
          const k = (radial + bulge) / radial
          this.camera.position.x *= k
          this.camera.position.z *= k
        }
      }
      this.lookPoint.lerpVectors(this.transFromLook, this.transToLook, p)
      this.camera.lookAt(this.lookPoint)
      lerpEnvInto(p, this.envState)
      this.applyEnv(this.envState)
    } else if (this.mode === 'dive') {
      this.pilot.update(dt, reduced)
      this.applyPilotPose()
      // 潜航环境 = dive 预设 + 深度调制（越深越蓝越暗）；只在深度真的变了才重算
      const k = depthRatio(this.camera.position.y)
      if (Math.abs(k - this.lastDepthK) > 0.002) {
        this.lastDepthK = k
        deepenEnv(this.envDive, k, this.envState)
        this.applyEnv(this.envState)
      }
    } else {
      if (this.controls.enabled && !this.flight.isFlying()) {
        this.controls.update()
        // 统一约束：环绕同样不能穿模、不能翻到水面以下
        if (constrainCameraPosition(this.camera.position, CRUISE_BOUNDS)) {
          this.camera.lookAt(this.controls.target)
        }
        this.flight.applyFocusRoll()
      }
      this.lookPoint.copy(this.controls.target)
      if (this.envState.underwater !== 0) {
        Object.assign(this.envState, this.envCruise)
        this.lastDepthK = -1
        this.applyEnv(this.envState)
      }
    }

    // 2) hover 拾取（节流到 20Hz）
    if (
      this.needsPick ||
      (!this.coarsePointer && this.pointerInside && !this.isDragging && elapsed >= this.nextHoverPickElapsed)
    ) {
      this.needsPick = false
      this.nextHoverPickElapsed = elapsed + 1 / 20
      this.updateHover()
    }

    // 3) 环境性持续动效（减弱动效下全停）
    if (!reduced) {
      this.bergGroup.position.y = Math.sin(elapsed * 0.3) * 1.2
      this.updateFloatingIce(elapsed)
      this.uniforms.uTime.value = elapsed
      this.post.setSeed((elapsed * 37) % 512)

      if (!this.flight.isFocusMode && this.mode === 'cruise') {
        if (!this.controls.autoRotate && elapsed - this.lastInteractionElapsed > 6) {
          this.controls.autoRotate = true
          this.controls.autoRotateSpeed = 0.4
        }
      } else if (this.controls.autoRotate) {
        this.controls.autoRotate = false
      }
      this.dirty = true
    } else if (this.controls.autoRotate) {
      this.controls.autoRotate = false
    }

    // 4) 聚焦追踪：节点随冰体浮动，光环 / 相机目标 / 潜航注视点跟着走
    const target = this.focusTarget
    if (target) {
      // 冰体组每帧都在浮动：先把组的世界矩阵刷新，再取节点的世界坐标
      this.bergGroup.updateMatrixWorld(true)
      getInstanceWorldPos(target.ring.hitMesh, target.id, target.ring.group, this.focusWorldPos)
      const dy = this.focusWorldPos.y - this.lastFocusY
      if (Math.abs(dy) > 1e-5) {
        this.lastFocusY = this.focusWorldPos.y
        if (this.mode === 'cruise' && !this.flight.isFlying()) {
          this.camera.position.y += dy
          this.controls.target.y += dy
          this.lookPoint.y += dy
        }
        this.dirty = true
      }
      if (this.mode === 'dive') this.pilot.setLookHold(this.focusWorldPos)
    }

    if (this.focusRing.visible && target) {
      if (!this.ringPosAnimating && !isTweening(this.ringPosObj)) {
        this.focusRing.position.copy(this.focusWorldPos)
      }
      this.focusRing.quaternion.copy(this.camera.quaternion)
      // 光环尺寸 = max(节点尺寸, 相机距离 × 系数) × 出场进度：远处也读得出来，贴近后贴合节点
      const baseScale = (this.focusRing.userData.baseScale as number) || 1
      const camDistance = this.camera.position.distanceTo(this.focusWorldPos)
      this.focusRing.scale.setScalar(
        Math.max(baseScale * FOCUS_RING_SCALE, camDistance * FOCUS_RING_DISTANCE_RATIO) *
          this.ringScaleObj.s,
      )
    }
    if (this.sonarRing.visible) this.sonarRing.quaternion.copy(this.camera.quaternion)

    // 5) HUD（约 8Hz）
    this.hudElapsed += dt
    if (this.hudElapsed >= 0.12) {
      this.hudElapsed = 0
      // 两种模式都上报：cruise 的罗盘/当前层要随环绕实时变化
      this.emitDiveHud()
    }

    const activeTweens =
      this.flight.isFlying() ||
      this.transitionActive ||
      this.ringPosAnimating ||
      isTweening(this.ringPosObj) ||
      isTweening(this.ringScaleObj) ||
      isTweening(this.sonarRingObj) ||
      this.introTweenActive

    // 用户驱动的任何状态变化（拖拽 / 缩放 / 聚焦补间终值 / resize）都兜底成一次重绘
    this.detectVisualChange()

    // 补间刚结束的那一帧也必须出图：终值由补间回调写入，但回调不一定都置 dirty
    const shouldRender = this.dirty || activeTweens || this.wasAnimating
    this.wasAnimating = activeTweens

    if (shouldRender) {
      this.dirty = false
      try {
        this.post.render()
      } catch (error) {
        this.renderPaused = true
        reportError('iceberg3d', error, { phase: 'render-loop' })
        this.onError()
        return
      }
      this.snapshotVisualState()
      if (!this.readyFired) {
        this.readyFired = true
        this.onReady()
      }
    }

    this.animationId = requestAnimationFrame(this.animate)
  }

  // ── 生命周期 ──

  private measureCoveredHeight(): number {
    const container = this.container
    if (!container) return 0
    const panel = container.parentElement?.querySelector<HTMLElement>('.detail-panel')
    if (!panel) return 0
    const containerRect = container.getBoundingClientRect()
    if (containerRect.height <= 0) return 0
    const panelRect = panel.getBoundingClientRect()
    if (panelRect.height <= 0) return 0
    const isBottomPanel =
      panelRect.width >= containerRect.width * 0.9 && panelRect.height < containerRect.height * 0.9
    return isBottomPanel ? Math.min(panelRect.height, containerRect.height) : 0
  }

  private onResize = () => {
    if (this.disposed || !this.renderer) return
    const rect = this.container.getBoundingClientRect()
    const width = Math.max(1, rect.width)
    const height = Math.max(1, rect.height)
    this.renderer.setSize(width, height)
    this.post.setSize(width, height)
    this.camera.aspect = width / height
    this.camera.updateProjectionMatrix()
    this.updateParticleScale(height)
    this.flight.restoreFocusComposition()
    this.dirty = true
  }

  private onContextLost = (e: Event) => {
    e.preventDefault()
    this.renderPaused = true
    cancelAnimationFrame(this.animationId)
    this.onError()
  }

  private onContextRestored = () => {
    if (this.disposed) return
    this.renderPaused = false
    this.dirty = true
    this.onContextRestoredCb?.()
    this.restartLoop()
  }

  pause(): void {
    if (this.disposed) return
    this.renderPaused = true
    cancelAnimationFrame(this.animationId)
  }

  resume(): void {
    if (this.disposed || !this.renderer) return
    if (this.renderPaused) {
      this.renderPaused = false
      this.dirty = true
      this.restartLoop()
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    cancelAnimationFrame(this.animationId)
    this.flight?.kill()
    killAllTweens()
    this.ringPosAnimating = false
    window.removeEventListener('resize', this.onResize)
    this.controls?.removeEventListener('change', this.markDirty)

    if (this.container) {
      this.container.removeEventListener('pointerdown', this.onPointerDown)
      this.container.removeEventListener('pointermove', this.onPointerMove)
      this.container.removeEventListener('pointerup', this.onPointerUp)
      this.container.removeEventListener('pointerleave', this.onPointerLeave)
      this.container.removeEventListener('pointercancel', this.onPointerCancel)
    }
    if (this.renderer?.domElement) {
      this.renderer.domElement.removeEventListener('webglcontextlost', this.onContextLost)
      this.renderer.domElement.removeEventListener('webglcontextrestored', this.onContextRestored)
      if (this.renderer.domElement.parentElement === this.container) {
        this.container.removeChild(this.renderer.domElement)
      }
    }

    this.trackedMeshes.forEach((m) => m.dispose())
    this.trackedGeos.forEach((g) => g.dispose())
    this.trackedMats.forEach((m) => m.dispose())
    this.post?.dispose()
    this.renderer?.dispose()
    this.scene?.clear()
    this.controls?.dispose()
  }
}

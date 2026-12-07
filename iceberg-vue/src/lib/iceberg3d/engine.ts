import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import type { IcebergData } from '../data'
import { NEW_MARK_WINDOW_DAYS } from '../filterStore'
import { ValueNoise3D, fbm } from './prng'
import {
  createBergUniforms,
  createIceMaterial,
  createNodeMaterial,
  createPingMaterial,
  createSkyMaterial,
  createWaterLineMaterial,
  type BergUniforms,
} from './materials'
import { MAX_POST_PIXEL_RATIO, createPostChain, type PostChain } from './postfx'
import { getNodeWorldPos, pickNode, type NodeLayer, type PickHit } from './picking'
import { reportError } from '../report'
import { CameraFlight, resolveFocusDistance, type FocusState } from './cameraFlight'
import { DivePilot, type DiveHud, type DiveFocus } from './diveMode'
import { CRUISE_BOUNDS, DIVE_BOUNDS, RIG_DAMPING, constrainCameraPosition } from './cameraConstraint'
import {
  ABOVE_BAND_HEIGHT,
  ABOVE_TIER_COUNT,
  BELOW_TIER_COUNT,
  BERG_PEAK_Y,
  BERG_SPIRE_RADIUS,
  BERG_TIP_Y,
  DIVE_BAND_HEIGHT,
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
import { createSpring, isSpringSettled, stepSpring, type SpringState } from './spring'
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
 *   setMode() 只是让相机沿弹簧路径穿过水面线，环境由「相机相对水面的高度」连续插值。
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
 *   onModeChange?: (mode: Iceberg3DMode) => void        引擎内部触发的模式变化（预留）
 *
 * 【方法】
 *   static supportsWebGL2(): boolean
 *   init(): void
 *   setMode(mode: Iceberg3DMode): void          不换场景，相机穿水 + 环境连续过渡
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
 *               underwater?; headingDeg?; lockedId?; hoverId? }
 *
 * 【界面层需要知道的行为】
 *   - 指针交互由引擎自己处理：cruise 拖拽环绕/滚轮缩放、点击或 hover 聚焦；
 *     dive 拖拽不改变视角（用 setDiveInput 操纵），点击节点同样聚焦。
 *   - 词条节点按 tier 分层：tier 0..2 在水面之上（cruise 直接可点），
 *     tier 3..7 在水面之下（dive 靠近 / 声呐锁定）。两种介质下所有词条都可聚焦。
 *   - 所有运镜都是弹簧：可打断、可连续衔接，不锁输入。
 *   - prefers-reduced-motion 下环境性持续动效全停、所有补间直落终值，
 *     但所有用户驱动的交互仍会出图。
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
/**
 * 雾密度按世界尺度归一：theme 里的 fogDensity 按「参考世界半径 ≈ 260」写（单位 1/世界单位），
 * 本世界可航行半径是 520，直接用会把水下能见度压到 100 单位以内；这里统一乘 0.5，
 * 颜色与相对强度仍然完全来自 theme。
 */
const FOG_WORLD_SCALE = 0.5
/** 相机穿过水面线时环境过渡的半带宽（世界单位）：水面之上 6 → 0，水面之下 6 → 1 */
const MEDIUM_BAND = 6
/** 潜航入口深度 */
const DIVE_ENTRY_Y = -44
/** 镜头「呼吸」幅度（世界单位），仅在穿水过程中存在 */
const BREATH_AMPLITUDE = 1.1
/** 空闲多久后开始极慢的环绕漂移（秒） */
const IDLE_ORBIT_DELAY = 8
/** hover 拾取节流（秒） */
const HOVER_PICK_INTERVAL = 1 / 20
/** HUD 上报间隔（秒，约 8Hz） */
const HUD_INTERVAL = 0.12
/** 节点状态变化的错峰延迟范围（秒）：20–40ms */
const STAGGER_MIN = 0.02
const STAGGER_STEP = 0.005
/** 磁性吸附的最大像素位移 */
const MAGNET_MAX_PX = 6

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

/** 词条节点层：数据 + 实例缓冲 + 每个节点的弹簧状态（全部预分配） */
interface NodeLayerRuntime extends NodeLayer {
  /** 实例属性：基准位置 */
  posAttr: THREE.InstancedBufferAttribute
  /** 实例属性数组：(hover, focus, dim, ripple) */
  state: Float32Array
  /** 实例属性：(hover, focus, dim, ripple) */
  stateAttr: THREE.InstancedBufferAttribute
  /** 实例属性：磁性吸附位移 */
  pullAttr: THREE.InstancedBufferAttribute
  /** (hover, focus, dim) 的目标值 */
  targets: Float32Array
  /** (hover, focus, dim) 的速度 */
  velocities: Float32Array
  /** 磁性吸附目标（3 个一组） */
  pullTargets: Float32Array
  /** 磁性吸附速度（3 个一组） */
  pullVelocities: Float32Array
  /** 弹簧起跑时刻（错峰）：未到点之前不推进该节点的弹簧 */
  gate: Float32Array
  mesh: THREE.Mesh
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
  private readyFired = false
  /** 上一帧是否有动画在跑：结束后的下一帧必须再出一帧，保证终值被渲染 */
  private wasAnimating = false

  // 出图快照：相机 / 节点状态 / 环相对上次出图时不同即重绘
  private lastCamPos = new THREE.Vector3()
  private lastCamQuat = new THREE.Quaternion()
  private lastCamTarget = new THREE.Vector3()
  private lastCamAspect = 0
  private lastViewOffset = { enabled: false, x: 0, y: 0 }
  private lastNodeVersion = -1
  private lastPingVisible = false
  private lastPingProgress = -1
  private nodeVersion = 0

  // 环境：预设插值（按相机相对水面的高度）+ 深度调制（潜航）
  private envState: EnvPreset = createEnvState()
  private lastMedium = -1
  private lastDepthK = -1
  private appliedFog = ''
  private appliedSkyTop = ''
  private appliedSkyHorizon = ''
  private appliedSun = ''
  private appliedAmbient = ''
  private fogColor = new THREE.Color()
  private sunColor = new THREE.Color()
  private ambientColor = new THREE.Color()

  private lookPoint = new THREE.Vector3()
  private cruisePose = { pos: new THREE.Vector3(), target: new THREE.Vector3() }
  private descending = false
  private breathAmp = 0

  private bergGroup!: THREE.Group
  private bergMeshes: THREE.Mesh[] = []
  private layers: NodeLayerRuntime[] = []
  /** 潜航声呐候选：只有水面之下的节点 */
  private diveSonarNodes: SonarNode[] = []
  private itemIndex = new Map<string, { layer: NodeLayerRuntime; id: number }>()
  private nodesActive = false

  private pingMesh!: THREE.Mesh
  private pingProgress = 1
  private pingActive = false

  private focusLayer: NodeLayerRuntime | null = null
  private focusId = -1
  private focusWorldPos = new THREE.Vector3()
  private currentFocusState: FocusState | null = null
  private currentFocusItemId: string | null = null
  private currentHoverLayer: NodeLayerRuntime | null = null
  private currentHoverId = -1
  private currentHoverItemId: string | null = null

  private raycaster = new THREE.Raycaster()
  private mouse = new THREE.Vector2()
  private needsPick = false
  private pointerInside = false
  private nextHoverPickElapsed = 0
  private pointerPx = new THREE.Vector2()

  // perf：拾取位移阈值 —— pointermove 微动（<4px）不触发拾取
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

  private springScratch: SpringState = createSpring(0)
  private scratchWorldPos = new THREE.Vector3()
  private scratchVec = new THREE.Vector3()
  private scratchVec2 = new THREE.Vector3()
  private scratchRight = new THREE.Vector3()
  private scratchUp = new THREE.Vector3()
  private scratchHeading = new THREE.Vector3()

  // 资源追踪（dispose 时统一清理）
  private trackedGeos: THREE.BufferGeometry[] = []
  private trackedMats: THREE.Material[] = []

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

  /** 相机 / 节点 / 脉冲相对上次出图是否有变化（用户驱动的任何变化都靠它触发一次渲染） */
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
      this.lastViewOffset.y !== offsetY ||
      this.lastNodeVersion !== this.nodeVersion ||
      this.lastPingVisible !== this.pingMesh.visible ||
      this.lastPingProgress !== this.pingProgress
    ) {
      this.dirty = true
    }
  }

  /** 出图后记录当前状态，作为下一帧的脏判定基线 */
  private snapshotVisualState(): void {
    const view = this.camera.view
    this.lastCamPos.copy(this.camera.position)
    this.lastCamQuat.copy(this.camera.quaternion)
    this.lastCamTarget.copy(this.lookPoint)
    this.lastCamAspect = this.camera.aspect
    this.lastViewOffset.enabled = !!view && view.enabled
    this.lastViewOffset.x = view && view.enabled ? view.offsetX : 0
    this.lastViewOffset.y = view && view.enabled ? view.offsetY : 0
    this.lastNodeVersion = this.nodeVersion
    this.lastPingVisible = this.pingMesh.visible
    this.lastPingProgress = this.pingProgress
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
    // 与潜航同一条指数阻尼曲线（换算成 OrbitControls 的每帧系数）：松手后动量平滑衰减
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
    )

    this.buildSky()
    this.buildBerg()
    this.buildWaterLine()
    this.buildDepthScale()
    this.buildNodes()
    this.buildPing()

    this.post = createPostChain({
      renderer: this.renderer,
      scene: this.scene,
      camera: this.camera,
      width,
      height,
      pixelRatio: this.softwareRenderer ? 1 : Math.min(dpr, MAX_POST_PIXEL_RATIO),
      bloom: !this.softwareRenderer,
    })
    this.updatePixelMetrics(height)

    // 初始位姿：dive 直接落在浅水；cruise 走 establish 分镜（缓慢推近 + 极轻微视差）
    this.cruisePose.pos.copy(this.camera.position)
    this.cruisePose.target.copy(this.controls.target)
    this.lookPoint.copy(this.controls.target)
    if (this.mode === 'dive') {
      this.pilot.setPose(this.diveEntryPose(this.scratchVec), this.scratchVec2.set(0, -48, 0))
      this.applyPilotPose()
      this.controls.enabled = false
      this.container.style.cursor = 'crosshair'
    } else {
      this.container.style.cursor = 'grab'
      this.flight.snapTo(this.camera.position, this.controls.target)
      if (!prefersReducedMotion()) {
        // establish：从更远处缓慢推近，同时角度弹簧带一点视差
        this.scratchVec.set(180, 128, 300)
        this.flight.snapTo(this.scratchVec, this.controls.target)
        this.flight.flyTo(this.cruisePose.pos, this.cruisePose.target, {
          cfg: MOTION.springEstablish,
          bounds: CRUISE_BOUNDS,
        })
        this.flight.setParallax(-0.07)
        this.controls.enabled = false
      }
    }

    this.applyEnvFromCamera(true)

    this.container.addEventListener('pointerdown', this.onPointerDown, { capture: true })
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

  /**
   * 冰山：建筑感多面体（低多边形 + 平面着色 + 干净切面）。
   * 水下躯干（倒悬锥 + 水线处的冰架顶盖）与水上冰峰共用同一材质、同一单色阶顶点色。
   * 环与环之间交错半格 → 三角格是「结构线」而不是四边形的对角线，棱线干净。
   */
  private buildBerg(): void {
    this.bergGroup = new THREE.Group()
    const iceMaterial = createIceMaterial(this.uniforms)
    this.trackedMats.push(iceMaterial)

    const noise = new ValueNoise3D(SEED ^ 0x1ce)
    const cIce = new THREE.Color(PALETTE.ice)
    const cShade = new THREE.Color(PALETTE.iceShade)
    const cDeep = new THREE.Color(PALETTE.iceDeep)
    const tmp = new THREE.Color()

    const colorAt = (y: number): THREE.Color => {
      if (y > WATER_Y) return tmp.copy(cShade).lerp(cIce, Math.min(1, y / BERG_PEAK_Y))
      const k = Math.min(1, Math.max(0, -y / -BERG_TIP_Y))
      return tmp.copy(cShade).lerp(cDeep, k)
    }

    const buildFaceted = (
      rows: number,
      radial: number,
      yFrom: number,
      yTo: number,
      radiusAt: (y: number) => number,
      noiseAmp: number,
      noiseFreq: number,
      capTop: boolean,
    ): THREE.BufferGeometry => {
      const ringVerts = (rows + 1) * radial
      const px = new Float32Array(ringVerts * 3)
      for (let r = 0; r <= rows; r++) {
        const y = yFrom + ((yTo - yFrom) * r) / rows
        const base = radiusAt(y)
        const offset = (r % 2) * 0.5
        for (let s = 0; s < radial; s++) {
          const a = ((s + offset) / radial) * Math.PI * 2
          const x = Math.cos(a) * base
          const z = Math.sin(a) * base
          const n = 1 + fbm(noise, x * noiseFreq, y * noiseFreq * 1.4, z * noiseFreq, 2) * noiseAmp
          const i = (r * radial + s) * 3
          px[i] = x * n
          px[i + 1] = y + fbm(noise, z * noiseFreq, x * noiseFreq, y * noiseFreq, 2) * noiseAmp * 5
          px[i + 2] = z * n
        }
      }

      const positions: number[] = []
      const colors: number[] = []
      const bary: number[] = []
      const pushTri = (ia: number, ib: number, ic: number) => {
        positions.push(px[ia], px[ia + 1], px[ia + 2], px[ib], px[ib + 1], px[ib + 2], px[ic], px[ic + 1], px[ic + 2])
        bary.push(1, 0, 0, 0, 1, 0, 0, 0, 1)
        // 每个切面一个颜色（取面心高度）：切面干净，不做逐顶点渐变
        colorAt((px[ia + 1] + px[ib + 1] + px[ic + 1]) / 3)
        for (let k = 0; k < 3; k++) colors.push(tmp.r, tmp.g, tmp.b)
      }

      for (let r = 0; r < rows; r++) {
        for (let s = 0; s < radial; s++) {
          const s1 = (s + 1) % radial
          const a = (r * radial + s) * 3
          const b = (r * radial + s1) * 3
          const c = ((r + 1) * radial + s) * 3
          const d = ((r + 1) * radial + s1) * 3
          pushTri(a, b, c)
          pushTri(c, b, d)
        }
      }

      if (capTop) {
        // 顶盖：把水线处的躯干封口（从水面上看是水面之下宽阔的冰架）
        for (let s = 0; s < radial; s++) {
          const s1 = (s + 1) % radial
          const a = s * 3
          const b = s1 * 3
          positions.push(0, yFrom, 0, px[b], px[b + 1], px[b + 2], px[a], px[a + 1], px[a + 2])
          bary.push(1, 0, 0, 0, 1, 0, 0, 0, 1)
          colorAt(yFrom)
          for (let k = 0; k < 3; k++) colors.push(tmp.r, tmp.g, tmp.b)
        }
      }

      const geo = new THREE.BufferGeometry()
      geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
      geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
      geo.setAttribute('aBary', new THREE.Float32BufferAttribute(bary, 3))
      return geo
    }

    // 水下躯干：从冰架（y=-2）一路收尖到海床
    const trunkGeo = buildFaceted(
      13,
      14,
      -2,
      BERG_TIP_Y,
      (y) => Math.max(0.5, bergRadiusAt(y)),
      0.1,
      0.011,
      true,
    )
    this.trackedGeos.push(trunkGeo)
    const trunk = new THREE.Mesh(trunkGeo, iceMaterial)
    this.bergMeshes.push(trunk)
    this.bergGroup.add(trunk)

    // 水上冰峰：从水面之下一点点起势，收尖到峰顶
    const spireGeo = buildFaceted(
      8,
      11,
      -6,
      BERG_PEAK_Y,
      (y) => (y > WATER_Y ? bergRadiusAt(y) : BERG_SPIRE_RADIUS * 1.02),
      0.12,
      0.028,
      false,
    )
    this.trackedGeos.push(spireGeo)
    const spire = new THREE.Mesh(spireGeo, iceMaterial)
    this.bergMeshes.push(spire)
    this.bergGroup.add(spire)

    this.scene.add(this.bergGroup)
  }

  /** 水面 = 一条发丝线：覆盖全屏的三角形，按像素解析求地平线（1px 等效） */
  private buildWaterLine(): void {
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3))
    const mat = createWaterLineMaterial(this.uniforms)
    const line = new THREE.Mesh(geo, mat)
    line.frustumCulled = false
    line.renderOrder = 5
    this.trackedGeos.push(geo)
    this.trackedMats.push(mat)
    this.scene.add(line)
  }

  /** 垂直刻度：每个 tier 带边界一圈发丝线（单色、极淡），深度只靠它 + 雾 + 亮度表达 */
  private buildDepthScale(): void {
    const SEGMENTS = 96
    const positions: number[] = []
    const addRing = (y: number, shell: number) => {
      const radius = bergRadiusAt(y) + shell
      for (let s = 0; s < SEGMENTS; s++) {
        const a0 = (s / SEGMENTS) * Math.PI * 2
        const a1 = ((s + 1) / SEGMENTS) * Math.PI * 2
        positions.push(
          Math.cos(a0) * radius, y, Math.sin(a0) * radius,
          Math.cos(a1) * radius, y, Math.sin(a1) * radius,
        )
      }
    }
    for (let i = 1; i <= ABOVE_TIER_COUNT; i++) addRing(i * ABOVE_BAND_HEIGHT, 24)
    for (let i = 1; i < BELOW_TIER_COUNT; i++) addRing(-i * DIVE_BAND_HEIGHT, 44)

    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
    const mat = new THREE.LineBasicMaterial({
      color: new THREE.Color(PALETTE.ink),
      transparent: true,
      opacity: 0.14,
      depthWrite: false,
      fog: true,
    })
    const rings = new THREE.LineSegments(geo, mat)
    rings.frustumCulled = false
    rings.renderOrder = 2
    this.trackedGeos.push(geo)
    this.trackedMats.push(mat)
    this.scene.add(rings)
  }

  /** 词条节点：每层一个实例化网格（屏幕空间圆点 + hover 扩散环 + 聚焦环） */
  private buildNodes(): void {
    const nodeMaterial = createNodeMaterial(this.uniforms)
    this.trackedMats.push(nodeMaterial)

    const categoryColors: Record<string, number> = {}
    if (this.data.categoryColors) {
      for (const [cat, hex] of Object.entries(this.data.categoryColors)) {
        categoryColors[cat] = parseInt(hex.replace('#', ''), 16) || 0xffffff
      }
    }

    const tierOrder = this.data.tierOrder || Object.keys(this.data.tiers)
    const newCutoff = Date.now() / 1000 - NEW_MARK_WINDOW_DAYS * 24 * 60 * 60

    tierOrder.forEach((tierName, ti) => {
      const items = this.data.tiers[tierName] || []
      const count = items.length
      if (count === 0) return
      const tierIndex = clampTier(ti)

      const positions = new Float32Array(count * 3)
      const pulls = new Float32Array(count * 3)
      const state = new Float32Array(count * 4)
      const sizes = new Float32Array(count)
      const baseScales: number[] = []
      const newFlags: boolean[] = []

      items.forEach((item, i) => {
        const p = nodePosition(item.id, tierIndex)
        const isNew = (item.modifiedAt || 0) >= newCutoff
        positions[i * 3] = p.x
        positions[i * 3 + 1] = p.y
        positions[i * 3 + 2] = p.z
        sizes[i] = isNew ? 1.3 : 1
        baseScales.push(p.scale)
        newFlags.push(isNew)

        if (p.y < WATER_Y - 4) {
          // 声呐只认水面之下的节点
          this.diveSonarNodes.push({ id: item.id, title: item.title, x: p.x, y: p.y, z: p.z })
        }
      })

      const geo = new THREE.InstancedBufferGeometry()
      geo.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3))
      geo.setIndex([0, 1, 2, 0, 2, 3])
      const posAttr = new THREE.InstancedBufferAttribute(positions, 3)
      const stateAttr = new THREE.InstancedBufferAttribute(state, 4)
      const pullAttr = new THREE.InstancedBufferAttribute(pulls, 3)
      stateAttr.setUsage(THREE.DynamicDrawUsage)
      pullAttr.setUsage(THREE.DynamicDrawUsage)
      geo.setAttribute('aPos', posAttr)
      geo.setAttribute('aState', stateAttr)
      geo.setAttribute('aPull', pullAttr)
      geo.setAttribute('aSize', new THREE.InstancedBufferAttribute(sizes, 1))
      geo.instanceCount = count
      this.trackedGeos.push(geo)

      const mesh = new THREE.Mesh(geo, nodeMaterial)
      mesh.frustumCulled = false
      mesh.renderOrder = 10

      const group = new THREE.Group()
      group.add(mesh)
      this.bergGroup.add(group)

      const layer: NodeLayerRuntime = {
        items,
        group,
        positions,
        pulls,
        baseScales,
        newFlags,
        tierIndex,
        posAttr,
        state,
        stateAttr,
        pullAttr,
        targets: new Float32Array(count * 3),
        velocities: new Float32Array(count * 3),
        pullTargets: new Float32Array(count * 3),
        pullVelocities: new Float32Array(count * 3),
        gate: new Float32Array(count),
        mesh,
      }
      this.layers.push(layer)
      for (let i = 0; i < items.length; i++) {
        this.itemIndex.set(items[i].id, { layer, id: i })
      }
    })
  }

  /** 声呐脉冲：单个屏幕空间细环（只在锁定目标时出现） */
  private buildPing(): void {
    const geo = new THREE.PlaneGeometry(2, 2)
    const mat = createPingMaterial(this.uniforms)
    this.pingMesh = new THREE.Mesh(geo, mat)
    this.pingMesh.frustumCulled = false
    this.pingMesh.renderOrder = 20
    this.pingMesh.visible = false
    this.trackedGeos.push(geo)
    this.trackedMats.push(mat)
    this.scene.add(this.pingMesh)
  }

  /** 像素度量：节点圆点 / 环 / 水面线都按 CSS 像素取尺寸 */
  private updatePixelMetrics(height: number): void {
    const tanHalf = Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2))
    this.uniforms.uPixelScale.value = (2 * tanHalf) / Math.max(1, height)
    this.uniforms.uLinePx.value = Math.max(1, this.renderer.getPixelRatio())
  }

  // ── 环境 ──

  /** 相机相对水面的高度 → 介质比例（0 水上 / 1 水下），穿水时连续变化 */
  private mediumRatio(): number {
    const y = this.camera.position.y
    return Math.min(1, Math.max(0, (WATER_Y + MEDIUM_BAND - y) / (MEDIUM_BAND * 2)))
  }

  /** 环境 = 介质插值（预设）+ 深度调制（越深越暗）；只在真的变了才重算 */
  private applyEnvFromCamera(force = false): void {
    const medium = this.mediumRatio()
    const depthK = depthRatio(this.camera.position.y)
    if (
      !force &&
      Math.abs(medium - this.lastMedium) < 0.002 &&
      Math.abs(depthK - this.lastDepthK) < 0.002
    ) {
      return
    }
    this.lastMedium = medium
    this.lastDepthK = depthK
    lerpEnvInto(medium, this.envState)
    if (medium > 0) deepenEnv(this.envState, depthK, this.envState)
    this.applyEnv(this.envState)
  }

  /** 把 env 预设写进雾 / 天空 / 光照 / 后处理（颜色字符串只在变化时解析） */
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

    this.post.setGrade(env.bloomStrength, env.vignette, env.grain, env.exposure)
    this.renderer.toneMappingExposure = env.exposure
    // 环境是画面的一部分：任何一次环境写入都要出图
    this.dirty = true
  }

  // ── 模式切换（同一台相机穿水 + 环境连续插值） ──

  /** 潜航入口位姿：沿当前方位角下潜到浅水，正对冰体 */
  private diveEntryPose(out: THREE.Vector3): THREE.Vector3 {
    const angle = Math.atan2(this.camera.position.z, this.camera.position.x)
    const y = DIVE_ENTRY_Y
    const r = bergRadiusAt(y) + 112
    out.set(Math.cos(angle) * r, y, Math.sin(angle) * r)
    constrainCameraPosition(out, DIVE_BOUNDS)
    return out
  }

  setMode(nextMode: Iceberg3DMode): void {
    if (this.disposed || this.mode === nextMode) return

    const hadFocus = this.currentFocusItemId !== null
    this.clearFocusState()
    // 丢弃聚焦构图偏移：模式切换后镜头要重新走一遍分镜
    this.flight.kill()

    if (this.mode === 'cruise') {
      this.cruisePose.pos.copy(this.camera.position)
      this.cruisePose.target.copy(this.lookPoint)
    }

    this.mode = nextMode
    this.controls.enabled = false
    this.controls.autoRotate = false
    this.descending = true
    this.breathAmp = prefersReducedMotion() ? 0 : 1

    if (nextMode === 'dive') {
      this.diveEntryPose(this.scratchVec)
      this.scratchVec2.set(0, -52, 0)
      this.flight.flyTo(this.scratchVec, this.scratchVec2, { bounds: DIVE_BOUNDS })
    } else {
      this.flight.flyTo(this.cruisePose.pos, this.cruisePose.target, { bounds: CRUISE_BOUNDS })
    }

    this.container.style.cursor = nextMode === 'dive' ? 'crosshair' : 'grab'
    // 模式切换必须出图（切回轨道模式后不能停在上一帧）
    this.dirty = true

    if (hadFocus) this.onFocusChange(null)
    this.emitDiveHud()
    this.onModeChangeCb?.(nextMode)
  }

  /** 镜头飞行结束：把相机交给当前介质的控制器 */
  private handOffCamera(): void {
    this.descending = false
    if (this.mode === 'dive') {
      this.pilot.setPose(this.camera.position, this.lookPoint)
      if (this.focusLayer) this.pilot.setLookHold(this.focusWorldPos)
      this.controls.enabled = false
    } else {
      this.controls.target.copy(this.lookPoint)
      this.controls.enabled = true
      this.controls.update()
    }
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
    if (this.mode !== 'dive' || this.flight.isFlying()) return false
    const target = this.findSonarTarget()
    if (!target) return false
    const entry = this.itemIndex.get(target.id)
    if (!entry) return false
    this.focusNode(entry.layer, entry.id)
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
    const ring = this.pingMesh
    if (!ring) return
    if (prefersReducedMotion()) {
      // 减弱动效：脉冲直落终值（终值即不可见）
      this.pingActive = false
      this.pingProgress = 1
      ring.visible = false
      this.dirty = true
      return
    }
    ring.visible = true
    ring.position.copy(this.focusWorldPos)
    this.pingProgress = 0
    this.pingActive = true
    this.dirty = true
  }

  // ── 拾取与 hover ──

  private updateHover(): void {
    if (!this.container) return
    const rect = this.container.getBoundingClientRect()
    const hit = pickNode(this.layers, this.camera, this.mouse, rect, {
      radiusPx: this.coarsePointer ? 22 : 13,
      dotPx: this.uniforms.uDotPx.value,
      occluders: this.bergMeshes,
      raycaster: this.raycaster,
    })

    if (hit) {
      const layer = hit.layer as NodeLayerRuntime
      if (this.currentHoverLayer !== layer || this.currentHoverId !== hit.id) {
        this.hoverOff()
        this.currentHoverLayer = layer
        this.currentHoverId = hit.id
        this.currentHoverItemId = layer.items[hit.id].id
        this.hoverOn(layer, hit.id)
        this.dirty = true
      }
      this.updateMagnet(hit, rect)
      this.container.style.cursor = 'crosshair'
    } else {
      if (this.currentHoverLayer) {
        this.hoverOff()
        this.dirty = true
      }
      this.container.style.cursor = this.mode === 'dive' ? 'crosshair' : 'grab'
    }
  }

  /** 磁性吸附：hover 中的节点朝指针方向轻微靠拢（最多 MAGNET_MAX_PX 像素） */
  private updateMagnet(hit: PickHit, rect: { width: number; height: number }): void {
    const layer = hit.layer as NodeLayerRuntime
    const base = hit.id * 3
    getNodeWorldPos(layer, hit.id, this.scratchWorldPos)
    this.scratchVec.copy(this.scratchWorldPos).project(this.camera)
    const cx = (this.scratchVec.x * 0.5 + 0.5) * rect.width
    const cy = (-this.scratchVec.y * 0.5 + 0.5) * rect.height
    let dx = this.pointerPx.x - cx
    let dy = this.pointerPx.y - cy
    const len = Math.hypot(dx, dy)
    if (len > MAGNET_MAX_PX) {
      const k = MAGNET_MAX_PX / len
      dx *= k
      dy *= k
    }
    const scale = this.uniforms.uPixelScale.value * Math.max(0.001, hit.depth)
    this.scratchRight.setFromMatrixColumn(this.camera.matrixWorld, 0)
    this.scratchUp.setFromMatrixColumn(this.camera.matrixWorld, 1)
    layer.pullTargets[base] = (this.scratchRight.x * dx - this.scratchUp.x * dy) * scale
    layer.pullTargets[base + 1] = (this.scratchRight.y * dx - this.scratchUp.y * dy) * scale
    layer.pullTargets[base + 2] = (this.scratchRight.z * dx - this.scratchUp.z * dy) * scale
    this.nodesActive = true
  }

  /** hover 进入：只点亮 hover 通道；被隔离的节点暂时解除隔离（其余通道不动） */
  private hoverOn(layer: NodeLayerRuntime, id: number): void {
    const base = id * 3
    layer.targets[base] = 1
    layer.gate[id] = 0
    if (!(this.focusLayer === layer && this.focusId === id)) layer.targets[base + 2] = 0
    this.nodesActive = true
    this.triggerRipple(layer, id)
  }

  /** hover 离开：熄灭 hover、收回磁吸位移，并恢复 focus isolation */
  private hoverOff(): void {
    const layer = this.currentHoverLayer
    const id = this.currentHoverId
    if (layer && id >= 0) {
      const base = id * 3
      layer.targets[base] = 0
      layer.gate[id] = 0
      layer.pullTargets[base] = 0
      layer.pullTargets[base + 1] = 0
      layer.pullTargets[base + 2] = 0
      if (this.focusLayer && !(this.focusLayer === layer && this.focusId === id)) {
        layer.targets[base + 2] = 1
      }
      this.nodesActive = true
    }
    this.currentHoverLayer = null
    this.currentHoverId = -1
    this.currentHoverItemId = null
  }

  // ── 节点状态（弹簧 + 错峰） ──

  /** 设置某个节点的 (hover, focus, dim) 目标；delay 为错峰延迟（秒） */
  private setNodeTarget(
    layer: NodeLayerRuntime,
    id: number,
    hover: number,
    focus: number,
    dim: number,
    delay = 0,
  ): void {
    const base = id * 3
    layer.targets[base] = hover
    layer.targets[base + 1] = focus
    layer.targets[base + 2] = dim
    if (delay > 0) layer.gate[id] = this.timer.getElapsed() + delay
    this.nodesActive = true
  }

  private triggerRipple(layer: NodeLayerRuntime, id: number): void {
    if (prefersReducedMotion()) return
    layer.state[id * 4 + 3] = 0
    this.nodesActive = true
  }

  /** 错峰延迟：20–40ms，按节点序号打散，避免所有节点同时跳 */
  private staggerDelay(index: number): number {
    return STAGGER_MIN + ((index * 7) % 5) * STAGGER_STEP
  }

  /** 推进全部节点弹簧（零分配；只有真的有节点在动时才写缓冲） */
  private updateNodes(dt: number, elapsed: number, reduced: boolean): void {
    if (!this.nodesActive) return
    let active = false
    let changed = false
    const s = this.springScratch
    const snappy = MOTION.springSnappy
    const base = MOTION.spring

    for (let l = 0; l < this.layers.length; l++) {
      const layer = this.layers[l]
      const count = layer.items.length
      const state = layer.state
      const targets = layer.targets
      const velocities = layer.velocities
      const pulls = layer.pulls
      const pullTargets = layer.pullTargets
      const pullVelocities = layer.pullVelocities
      const gate = layer.gate

      for (let i = 0; i < count; i++) {
        const sb = i * 4
        const tb = i * 3

        // 错峰：未到起跑时刻的节点先不动
        if (elapsed < gate[i]) {
          active = true
          continue
        }

        for (let c = 0; c < 3; c++) {
          const v = state[sb + c]
          const t = targets[tb + c]
          const vel = velocities[tb + c]
          if (reduced) {
            if (v !== t || vel !== 0) {
              state[sb + c] = t
              velocities[tb + c] = 0
              changed = true
            }
            continue
          }
          if (Math.abs(v - t) < 1e-5 && Math.abs(vel) < 1e-5) continue
          s.value = v
          s.velocity = vel
          s.target = t
          stepSpring(s, c === 2 ? base : snappy, dt)
          state[sb + c] = s.value
          velocities[tb + c] = s.velocity
          changed = true
          if (!isSpringSettled(s)) active = true
        }

        // 磁性吸附位移
        for (let c = 0; c < 3; c++) {
          const v = pulls[tb + c]
          const t = pullTargets[tb + c]
          const vel = pullVelocities[tb + c]
          if (reduced) {
            if (v !== t || vel !== 0) {
              pulls[tb + c] = t
              pullVelocities[tb + c] = 0
              changed = true
            }
            continue
          }
          if (Math.abs(v - t) < 1e-5 && Math.abs(vel) < 1e-5) continue
          s.value = v
          s.velocity = vel
          s.target = t
          stepSpring(s, snappy, dt)
          pulls[tb + c] = s.value
          pullVelocities[tb + c] = s.velocity
          changed = true
          if (!isSpringSettled(s)) active = true
        }

        // hover 扩散环
        const ripple = state[sb + 3]
        if (ripple < 1) {
          const next = reduced ? 1 : Math.min(1, ripple + dt / 0.62)
          state[sb + 3] = next
          changed = true
          if (next < 1) active = true
        }
      }

      if (changed) {
        layer.stateAttr.needsUpdate = true
        layer.pullAttr.needsUpdate = true
      }
    }

    if (changed) {
      this.nodeVersion++
      this.dirty = true
    }
    this.nodesActive = active
  }

  // ── 聚焦 / 退出 ──

  private focusNode(layer: NodeLayerRuntime, itemIndex: number): void {
    if (this.currentHoverLayer) this.hoverOff()

    this.bergGroup.updateMatrixWorld(true)
    const worldPos = getNodeWorldPos(layer, itemIndex, this.scratchWorldPos)
    const baseScale = layer.baseScales[itemIndex]
    const item = layer.items[itemIndex]

    this.focusLayer = layer
    this.focusId = itemIndex
    this.focusWorldPos.copy(worldPos)
    this.currentFocusItemId = item.id

    // focus isolation：当前词条点亮并画出聚焦环，其余节点淡出（错峰 20–40ms）
    for (let l = 0; l < this.layers.length; l++) {
      const target = this.layers[l]
      const count = target.items.length
      for (let i = 0; i < count; i++) {
        const isFocus = target === layer && i === itemIndex
        this.setNodeTarget(target, i, 0, isFocus ? 1 : 0, isFocus ? 0 : 1, this.staggerDelay(i))
      }
    }

    const focus: FocusState = {
      item,
      worldPos: worldPos.clone(),
      baseScale,
      tierColor: this.categoryColorOf(item.category),
    }
    this.currentFocusState = focus

    this.moveCameraToFocus()
    this.dirty = true
    this.onFocusChange(focus)
    this.emitDiveHud()
  }

  private categoryColorOf(category: string): number {
    const hex = this.data.categoryColors?.[category]
    if (!hex) return 0xffffff
    return parseInt(hex.replace('#', ''), 16) || 0xffffff
  }

  /** 按当前介质把镜头送到当前聚焦节点（可打断：飞行途中改目标只是换个弹簧目标） */
  private moveCameraToFocus(): void {
    const focus = this.currentFocusState
    if (!focus) return
    const worldPos = this.focusWorldPos
    const distance = resolveFocusDistance(focus.baseScale, this.container.getBoundingClientRect().width)

    if (this.mode === 'dive') {
      // 潜航聚焦：停在目标外侧（跨介质时停在水面之下、隔着水看目标）
      this.scratchVec.set(worldPos.x, 0, worldPos.z)
      if (this.scratchVec.lengthSq() < 1e-4) this.scratchVec.set(0, 0, 1)
      this.scratchVec.normalize()
      this.scratchVec2.copy(worldPos).addScaledVector(this.scratchVec, distance)
      this.scratchVec2.y += distance * 0.2
      if (this.flight.isFlying()) {
        // 穿水途中点中：直接改写飞行目标，镜头连续过渡到新机位
        this.flight.flyTo(this.scratchVec2, worldPos, { bounds: DIVE_BOUNDS })
      } else {
        this.pilot.flyTo(this.scratchVec2, worldPos)
        this.pilot.setLookHold(worldPos)
      }
    } else {
      // 轨道聚焦：沿最短弧线靠近 + 让出详情面板（飞行途中点中也只是改写弹簧目标）
      this.flight.focus(focus)
    }
  }

  private clearFocusState(): void {
    this.focusLayer = null
    this.focusId = -1
    this.currentFocusState = null
    this.currentFocusItemId = null
    this.hoverOff()
    // 所有节点回到常态（错峰）
    for (let l = 0; l < this.layers.length; l++) {
      const layer = this.layers[l]
      for (let i = 0; i < layer.items.length; i++) {
        this.setNodeTarget(layer, i, 0, 0, 0, this.staggerDelay(i))
      }
    }
    if (this.pingMesh) {
      this.pingActive = false
      this.pingProgress = 1
      this.pingMesh.visible = false
    }
  }

  private exitFocus(): void {
    if (this.currentFocusItemId === null && !this.flight.isFocusMode) return
    if (this.mode === 'cruise' && !this.descending) this.flight.exit()
    this.pilot.cancelFlight()
    this.pilot.setLookHold(null)
    this.clearFocusState()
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
    if (!entry) return false
    this.focusNode(entry.layer, entry.id)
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
      hoverId: this.currentHoverItemId,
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
    this.pointerPx.set(e.clientX - rect.left, e.clientY - rect.top)
    this.mouse.x = (this.pointerPx.x / w) * 2 - 1
    this.mouse.y = -(this.pointerPx.y / h) * 2 + 1
  }

  private onPointerDown = (e: PointerEvent) => {
    if (this.disposed) return
    this.pointerInside = true
    this.updatePointerNdc(e)
    this.pointerDownPos.set(e.clientX, e.clientY)
    this.isPointerDown = true
    this.isDragging = false
    this.lastInteractionElapsed = this.timer.getElapsed()
    if (this.mode === 'dive') {
      this.pilot.cancelFlight()
      return
    }
    this.controls.autoRotate = false
    // 不锁输入：lockOn 飞行途中按下指针就把镜头交还给轨道控制器（穿水途中不打断）
    if (this.flight.isFlying() && !this.descending) {
      this.flight.interrupt()
      this.controls.target.copy(this.lookPoint)
      this.controls.enabled = true
    }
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
      if (this.currentHoverLayer) {
        this.hoverOff()
        this.dirty = true
      }
      this.container.style.cursor = this.mode === 'dive' ? 'crosshair' : 'grab'
      return
    }
    if (this.coarsePointer) return
    this.updatePointerNdc(e)
    if (this.hasPickPos && Math.abs(e.clientX - this.lastPickX) < 4 && Math.abs(e.clientY - this.lastPickY) < 4) return
    this.lastPickX = e.clientX
    this.lastPickY = e.clientY
    this.hasPickPos = true
    this.needsPick = false
    this.nextHoverPickElapsed = this.timer.getElapsed() + HOVER_PICK_INTERVAL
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
    const hit = pickNode(this.layers, this.camera, this.mouse, rect, {
      radiusPx: this.coarsePointer ? 22 : 13,
      dotPx: this.uniforms.uDotPx.value,
      occluders: this.bergMeshes,
      raycaster: this.raycaster,
    })
    if (hit) {
      this.focusNode(hit.layer as NodeLayerRuntime, hit.id)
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
    if (this.currentHoverLayer) {
      this.hoverOff()
      this.dirty = true
    }
    if (this.container) {
      this.container.style.cursor = this.mode === 'dive' ? 'crosshair' : 'grab'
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
    const dt = Math.min(0.1, Math.max(0.001, elapsed - this.lastElapsed))
    this.lastElapsed = elapsed
    const reduced = prefersReducedMotion()

    // 1) 相机：飞行（establish / descend / lockOn）> 潜航 > 轨道环绕
    const flying = this.flight.isFlying()
    if (flying || this.flight.isComposing()) {
      this.flight.update(dt, reduced)
      if (this.flight.isFlying()) {
        this.lookPoint.copy(this.flight.look)
        // 穿水途中的极轻微「呼吸」
        if (this.breathAmp > 0.001 && !reduced) {
          this.camera.position.y += Math.sin(elapsed * 2.1) * BREATH_AMPLITUDE * this.breathAmp
        }
      } else if (flying) {
        this.handOffCamera()
      }
    } else if (this.mode === 'dive') {
      this.pilot.update(dt, reduced)
      this.applyPilotPose()
    } else {
      if (this.controls.enabled) {
        this.controls.update()
        // 统一约束：环绕同样不能穿模、不能翻到水面以下
        if (constrainCameraPosition(this.camera.position, CRUISE_BOUNDS)) {
          this.camera.lookAt(this.controls.target)
        }
      }
      this.lookPoint.copy(this.controls.target)
    }
    if (this.descending) this.breathAmp = Math.max(0, this.breathAmp - dt * 0.8)
    this.camera.updateMatrixWorld()

    // 2) 环境：只由相机相对水面的高度决定（穿水时连续过渡）
    this.applyEnvFromCamera()
    this.uniforms.uProjInv.value.copy(this.camera.projectionMatrixInverse)
    this.uniforms.uCamWorld.value.copy(this.camera.matrixWorld)

    // 3) hover 拾取（节流到 20Hz）
    if (
      this.needsPick ||
      (!this.coarsePointer && this.pointerInside && !this.isDragging && elapsed >= this.nextHoverPickElapsed)
    ) {
      this.needsPick = false
      this.nextHoverPickElapsed = elapsed + HOVER_PICK_INTERVAL
      this.updateHover()
    }

    // 4) 节点弹簧（hover / focus / 隔离 / 磁吸 / 扩散环）
    this.updateNodes(dt, elapsed, reduced)

    // 5) 声呐脉冲
    if (this.pingActive) {
      this.pingProgress = Math.min(1, this.pingProgress + dt / ((MOTION.slow * 2) / 1000))
      ;(this.pingMesh.material as THREE.ShaderMaterial).uniforms.uProgress.value = this.pingProgress
      this.pingMesh.position.copy(this.focusWorldPos)
      if (this.pingProgress >= 1) {
        this.pingActive = false
        this.pingMesh.visible = false
      }
      this.dirty = true
    }

    // 6) 环境性持续动效（减弱动效下全停）
    if (!reduced) {
      this.uniforms.uTime.value = elapsed
      this.post.setSeed((elapsed * 37) % 512)
      if (!this.flight.isFocusMode && this.mode === 'cruise' && !this.flight.isFlying()) {
        if (!this.controls.autoRotate && elapsed - this.lastInteractionElapsed > IDLE_ORBIT_DELAY) {
          this.controls.autoRotate = true
          this.controls.autoRotateSpeed = 0.35
        }
      } else if (this.controls.autoRotate) {
        this.controls.autoRotate = false
      }
      this.dirty = true
    } else if (this.controls.autoRotate) {
      this.controls.autoRotate = false
    }

    // 7) 聚焦追踪：潜航时注视点跟着节点走
    if (this.focusLayer && this.mode === 'dive') this.pilot.setLookHold(this.focusWorldPos)

    // 8) HUD（约 8Hz，两种模式都上报）
    this.hudElapsed += dt
    if (this.hudElapsed >= HUD_INTERVAL) {
      this.hudElapsed = 0
      this.emitDiveHud()
    }

    const activeAnimations =
      this.flight.isFlying() ||
      this.flight.isComposing() ||
      this.pilot.isFlying() ||
      this.nodesActive ||
      this.pingActive

    // 用户驱动的任何状态变化（拖拽 / 缩放 / 聚焦终值 / resize）都兜底成一次重绘
    this.detectVisualChange()

    // 动画刚结束的那一帧也必须出图：终值由回调写入，但回调不一定都置 dirty
    const shouldRender = this.dirty || activeAnimations || this.wasAnimating
    this.wasAnimating = activeAnimations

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
    this.updatePixelMetrics(height)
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
    window.removeEventListener('resize', this.onResize)
    this.controls?.removeEventListener('change', this.markDirty)

    if (this.container) {
      this.container.removeEventListener('pointerdown', this.onPointerDown, { capture: true })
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

    this.trackedGeos.forEach((g) => g.dispose())
    this.trackedMats.forEach((m) => m.dispose())
    this.post?.dispose()
    this.renderer?.dispose()
    this.scene?.clear()
    this.controls?.dispose()
  }
}

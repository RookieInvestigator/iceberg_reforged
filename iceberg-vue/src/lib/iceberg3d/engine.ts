import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import {
  buildBergAdjacency,
  decodeBergEdges,
  decodeBergNodes,
  type BergGraphPayload,
  type BergNode,
} from './bergGraph'
import { buildBergBlocks, type BergBlockData } from './bergBlocks'
import { BERG_SHAPE, bergRadiusAt, createBergShape, smoothstep, tierAtY, type BergShape } from './bergShape'
import { progressForY, sampleDivePose } from './diveTimeline'
import {
  createBergUniforms,
  createBlockMaterial,
  createCausticShaftMaterial,
  createIceMaps,
  createWaterPlaneMaterial,
  type BergUniforms,
  type ProceduralIceMaps,
} from './materials'
import { createPostChain, type PostChain } from './postfx'
import { CameraFlight } from './cameraFlight'
import { pickNextStageShard, type StageDirection, type StageShardCandidate } from './stageKeyboard'
import { CAMERA, MOTION, PALETTE, POST, type SpringConfig } from './theme'
import { createSpring, isSpringSettled, stepSpring, type SpringState } from './spring'
import {
  DEFAULT_BERG_PARAMS,
  clampBergParams,
  cloneBergParams,
  type BergTuningParams,
} from './tuning'
import { prefersReducedMotion } from '../motion'
import { reportError } from '../report'

/**
 * ════════════════════════════════════════════════════════════════════════
 *  BergScene —— 碎冰解构 Motion Page 引擎
 *
 *  三态剧场状态机：
 *   - 'berg'：完整雕塑冰山，滚轮螺旋下潜 / 自由 3D 环绕，悬停冰块沿法线浮凸；
 *   - 'shattered'：首次点击冰块 → 无关冰块高速飞出视口外，中心主碎片与数枚邻域碎片
 *     悬浮中央舞台，与压在背后的巨型衬线词条标题构成三明治景深构图；
 *   - 'reading'：二次点击中心碎片 → 滑出实色阅读抽屉（点击邻域碎片则直接重解构切换）。
 * ════════════════════════════════════════════════════════════════════════
 */

export type BergPhase = 'berg' | 'shattered' | 'reading'

export type BergReadingLayout = 'split' | 'showcase'

export interface HoverScreenPos {
  x: number
  y: number
}

export interface StageShardProjection {
  id: string
  x: number
  y: number
  scale: number
  isFocal: boolean
  hovered: boolean
}

import { mulberry32 } from './prng'

export interface BergSceneOptions {
  container: HTMLElement
  graph: BergGraphPayload
  colorOf: (id: string) => string
  onPhaseChange?: (phase: BergPhase, focalId: string | null) => void
  onStageShardsChange?: (shards: StageShardProjection[]) => void
  onHoverChange?: (id: string | null, pos: HoverScreenPos | null) => void
  onSubmergeChange?: (submerge: number) => void
  onDiveProgressChange?: (progress: number) => void
  onOrbitModeChange?: (orbit: boolean) => void
  isPointOnHeroTitle?: (clientX: number, clientY: number) => boolean
  onHeroTitleHover?: (hovered: boolean) => void
  onHeroTitlePressChange?: (pressed: boolean) => void
  onHeroTitleClick?: () => void
  onPrefaceDismiss?: () => void
  onReady: () => void
  onError: () => void
  onContextRestored?: () => void
  skipOpeningReveal?: boolean
  abyssFishUrl?: string
}

const SOFTWARE_RENDERER_RE = /SwiftShader|llvmpipe|Software|Microsoft Basic Render/i
const SEED = 20260801
const HOVER_PICK_INTERVAL = 1 / 28
const WHEEL_SENSITIVITY = 0.00021
const TOUCH_SENSITIVITY = 0.00058
const MAX_NEIGHBOR_SHARDS = 6

const SPRING_SHATTER: SpringConfig = { stiffness: 152, damping: 23.2, mass: 1 }
const SPRING_ASSEMBLE: SpringConfig = { stiffness: 96, damping: 19.6, mass: 1 }
const SPRING_STAGE: SpringConfig = { stiffness: 112, damping: 21.1, mass: 1 }
const SPRING_STAGE_CAM: SpringConfig = { stiffness: 52, damping: 14.5, mass: 1 }

interface BlockRuntime {
  data: BergBlockData
  mesh: THREE.Mesh
  entryIndex: number
  // 动力学目标（世界坐标偏移 + 目标欧拉旋转 + 目标缩放）
  pos: THREE.Vector3
  velPos: THREE.Vector3
  targetPos: THREE.Vector3
  rot: THREE.Vector3
  velRot: THREE.Vector3
  targetRot: THREE.Vector3
  scale: number
  velScale: number
  targetScale: number
  hoverSpring: SpringState
  delayUntil: number
  role: 'berg' | 'scatter' | 'focal' | 'neighbor'
  shardSlot: number
  stagePos: THREE.Vector3
  stageRot: THREE.Vector3
  stageScale: number
  stageOffsetR: number
  stageOffsetU: number
  stageOffsetZ: number
  floatPhase: number
  restHidden: boolean
  localAxisA: THREE.Vector3
  localAxisB: THREE.Vector3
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

export class BergScene {
  static supportsWebGL2(): boolean {
    try {
      const canvas = document.createElement('canvas')
      return !!canvas.getContext('webgl2')
    } catch {
      return false
    }
  }

  get focusedId(): string | null {
    return this.currentFocalId
  }

  get currentPhase(): BergPhase {
    return this.phase
  }

  private container: HTMLElement
  private onPhaseChange?: (phase: BergPhase, focalId: string | null) => void
  private onStageShardsChange?: (shards: StageShardProjection[]) => void
  private onHoverChange?: (id: string | null, pos: HoverScreenPos | null) => void
  private onSubmergeChange?: (submerge: number) => void
  private onDiveProgressChange?: (progress: number) => void
  private onOrbitModeChange?: (orbit: boolean) => void
  private isPointOnHeroTitle?: (clientX: number, clientY: number) => boolean
  private onHeroTitleHover?: (hovered: boolean) => void
  private onHeroTitlePressChange?: (pressed: boolean) => void
  private onHeroTitleClick?: () => void
  private onPrefaceDismiss?: () => void
  private onReady: () => void
  private onError: () => void
  private onContextRestoredCb?: () => void
  private skipOpeningReveal = false
  private openingRevealPending = false
  private abyssFishUrl?: string

  private renderer!: THREE.WebGLRenderer
  private scene!: THREE.Scene
  private fog = new THREE.FogExp2(PALETTE.waterDeep, 0.00018)
  private fogSkyColor = new THREE.Color('#20344A')
  private fogAbyssColor = new THREE.Color(PALETTE.waterDeep)
  private keyDirScratch = new THREE.Vector3()
  private camera!: THREE.PerspectiveCamera
  private controls!: OrbitControls
  private post!: PostChain
  private envRT: THREE.WebGLRenderTarget | null = null
  private uniforms: BergUniforms = createBergUniforms()
  private softwareRenderer = false
  private coarsePointer = false
  private timer = new THREE.Timer()
  private lastElapsed = 0
  private flight!: CameraFlight
  private animationId = 0
  private softwareTimer = 0
  private resizeObserver: ResizeObserver | null = null
  private renderPaused = false
  private disposed = false
  private dirty = true
  private readyFired = false
  private wasAnimating = false

  // 光照
  private hemiLight!: THREE.HemisphereLight
  private keyLight!: THREE.DirectionalLight
  private rimLight!: THREE.DirectionalLight
  private underFillLight!: THREE.DirectionalLight

  // 材质三档 + 碎裂态类别晶棱缓存
  private colorOf: (id: string) => string
  private iceMaps: ProceduralIceMaps | null = null
  private matNormal!: THREE.MeshPhysicalMaterial
  private matHover!: THREE.MeshPhysicalMaterial
  private matFocus!: THREE.MeshPhysicalMaterial
  private shardMats = new Map<string, THREE.MeshPhysicalMaterial>()

  // ── 运动与三态舞台状态 ──
  private phase: BergPhase = 'berg'
  private orbitMode = false
  private scrollSpring: SpringState = createSpring(0)
  private parallaxX: SpringState = createSpring(0)
  private parallaxY: SpringState = createSpring(0)
  private shatterSpring: SpringState = createSpring(0)
  private offsetX: SpringState = createSpring(0)
  private offsetY: SpringState = createSpring(0)
  private stageBaseCamPos = new THREE.Vector3()
  private stageCamStartPos = new THREE.Vector3()
  private stageCamSpring: SpringState = createSpring(1)
  private stageBaseRight = new THREE.Vector3(1, 0, 0)
  private stageBaseUp = new THREE.Vector3(0, 1, 0)
  private lastSubmergeReported = -1
  private lastDiveReported = -1
  private currentBankAngle = 0
  private currentFov: number = CAMERA.fov
  private heroTitleHovered = false
  private heroTitlePressed = false
  private prefaceMode = false
  private tuning: BergTuningParams = cloneBergParams(DEFAULT_BERG_PARAMS)
  private currentShape: BergShape = BERG_SHAPE
  private morphRebuildTimer = 0
  private waterTime = 0
  private bergAutoYaw = 0
  private springShatter: SpringConfig = { ...SPRING_SHATTER }
  private springAssemble: SpringConfig = { ...SPRING_ASSEMBLE }
  private springStage: SpringConfig = { ...SPRING_STAGE }
  private particleUniforms: {
    uTime: { value: number }
    uShatter: { value: number }
    uPixelRatio: { value: number }
    uParticleOpacity: { value: number }
  } | null = null
  private touchStartX = 0
  private touchStartY = 0
  private touchLastY = 0
  private touchActive = false
  /** 本次触摸是否产生过明显位移（用于区分轻点与滑动，避免滑动被当成退出点击） */
  private touchMoved = false
  /** 刚进入第三幕的短暂保护期（秒）：期间忽略退出点击，防手指落下/抬起被误判为点背景 */
  private readingGuardUntil = 0

  // 数据与块阵
  private nodes: BergNode[] = []
  private nodeTiers!: Uint8Array
  private indexById = new Map<string, number>()
  private adjacency: Array<Array<{ to: number; w: number }>> = []
  private blocks: BlockRuntime[] = []
  private blockMeshes: THREE.Mesh[] = []
  private blockGroup = new THREE.Group()
  private defaultBlockEntries: number[] = []
  private blocksAnimating = false
  private geoBubbleGroups: Array<{
    lines: THREE.LineSegments
    offsetAttr: THREE.InstancedBufferAttribute
    quatAttr: THREE.InstancedBufferAttribute
    scaleAttr: THREE.InstancedBufferAttribute
    opacityAttr: THREE.InstancedBufferAttribute
    bubbles: Array<{
      startY: number
      endY: number
      orbitR: number
      ang0: number
      orbitSpeed: number
      riseRate: number
      risePhase: number
      baseScale: number
      rot0: [number, number, number]
      rotSpeed: [number, number, number]
      maxOpacity: number
    }>
  }> = []
  private geoBubbleUniforms: {
    uShatter: { value: number }
    uSubmerge: { value: number }
    uFogColor: { value: THREE.Color }
    uFogDensity: { value: number }
  } | null = null
  private geoBubbleEuler = new THREE.Euler()
  private geoBubbleQuat = new THREE.Quaternion()
  private abyssFishes: Array<{
    mesh: THREE.Mesh
    orbitR: number
    baseY: number
    ang0: number
    speed: number
    bobAmp: number
    bobFreq: number
    phase: number
  }> = []

  // 交互聚焦状态
  private focalBlockIndex = -1
  private focalEntryIndex = -1
  private currentFocalId: string | null = null
  private neighborBlockMap = new Map<number, number>() // blockIndex -> nodeIndex
  private hoverBlockIndex = -1
  private currentHoverId: string | null = null
  private keyboardHoverLock = false
  private stageTitleFloatPhase = 1.1
  private titlePos = new THREE.Vector3()
  private titleVel = new THREE.Vector3()
  private titleTargetPos = new THREE.Vector3()
  private titleScaleSpring: SpringState = createSpring(0.92)
  private readingFocalAnchorPos = new THREE.Vector3()
  private readingLayout: BergReadingLayout = 'showcase'
  private readingSwapState: {
    phase: 'out' | 'in'
    elapsed: number
    targetEntryIndex: number
    dir: -1 | 1
  } | null = null
  private searchFilter: ReadonlySet<string> | null = null

  private lookPoint = new THREE.Vector3()
  private raycaster = new THREE.Raycaster()
  private mouse = new THREE.Vector2()
  private intersections: THREE.Intersection[] = []
  private pointerInside = false
  private nextHoverPickElapsed = 0
  private pointerPx = new THREE.Vector2()
  private lastPickX = 0
  private lastPickY = 0
  private hasPickPos = false
  private pointerDownPos = new THREE.Vector2()
  private _dragVec = new THREE.Vector2()
  private isPointerDown = false
  private isDragging = false

  // 临时向量复用
  private camForward = new THREE.Vector3()
  private camRight = new THREE.Vector3()
  private camUp = new THREE.Vector3()
  private scratchVec = new THREE.Vector3()
  private scratchLook = new THREE.Vector3()
  private scratchProj = new THREE.Vector3()
  private scratchAxis = new THREE.Vector3()
  private scratchSegA = new THREE.Vector3()
  private scratchSegB = new THREE.Vector3()
  private scratchQuat = new THREE.Quaternion()
  private scratchEuler = new THREE.Euler()
  private scratchSpring = createSpring(0)

  private trackedGeos: THREE.BufferGeometry[] = []
  private trackedMats: THREE.Material[] = []
  private trackedTextures: THREE.Texture[] = []

  constructor(options: BergSceneOptions) {
    this.container = options.container
    this.colorOf = options.colorOf
    this.onPhaseChange = options.onPhaseChange
    this.onStageShardsChange = options.onStageShardsChange
    this.onHoverChange = options.onHoverChange
    this.onSubmergeChange = options.onSubmergeChange
    this.onDiveProgressChange = options.onDiveProgressChange
    this.onOrbitModeChange = options.onOrbitModeChange
    this.isPointOnHeroTitle = options.isPointOnHeroTitle
    this.onHeroTitleHover = options.onHeroTitleHover
    this.onHeroTitlePressChange = options.onHeroTitlePressChange
    this.onHeroTitleClick = options.onHeroTitleClick
    this.onPrefaceDismiss = options.onPrefaceDismiss
    this.onReady = options.onReady
    this.onError = options.onError
    this.onContextRestoredCb = options.onContextRestored
    this.skipOpeningReveal = Boolean(options.skipOpeningReveal)
    this.abyssFishUrl = options.abyssFishUrl

    this.nodes = decodeBergNodes(options.graph)
    this.nodeTiers = new Uint8Array(this.nodes.length)
    for (let i = 0; i < this.nodes.length; i++) {
      this.nodeTiers[i] = tierAtY(this.nodes[i].y)
    }
    const edges = decodeBergEdges(options.graph, this.nodes.length)
    this.adjacency = buildBergAdjacency(edges, this.nodes.length)
    this.nodes.forEach((nd, i) => this.indexById.set(nd.id, i))
  }

  private markDirty = () => {
    this.dirty = true
  }

  private onControlsStart = () => {
    if (this.flight?.isFlying()) this.flight.interrupt()
    this.dirty = true
  }

  // ── 帧调度 ──

  private clearScheduledFrame(): void {
    if (this.animationId) {
      cancelAnimationFrame(this.animationId)
      this.animationId = 0
    }
    if (this.softwareTimer) {
      window.clearTimeout(this.softwareTimer)
      this.softwareTimer = 0
    }
  }

  private restartLoop(): void {
    this.clearScheduledFrame()
    this.animate()
  }

  private scheduleNextFrame(): void {
    if (this.renderPaused || this.disposed) return
    if (this.softwareRenderer) {
      try {
        const gl = this.renderer.getContext() as WebGL2RenderingContext
        if (typeof gl.fenceSync === 'function') {
          const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)
          gl.flush()
          if (sync) gl.deleteSync(sync)
        }
      } catch {
        // ignore
      }
      this.softwareTimer = window.setTimeout(() => {
        this.softwareTimer = 0
        if (!this.renderPaused && !this.disposed) {
          this.animationId = requestAnimationFrame(this.animate)
        }
      }, 80)
      return
    }
    this.animationId = requestAnimationFrame(this.animate)
  }

  init(): void {
    const rect = this.container.getBoundingClientRect()
    const width = Math.max(1, rect.width)
    const height = Math.max(1, rect.height)
    this.coarsePointer =
      typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches

    // 透明前景 WebGL 画布：让极地渐层与巨型词条标题置于底层，碎冰真实悬浮遮挡文字
    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.coarsePointer,
      alpha: true,
      powerPreference: 'high-performance',
    })

    this.softwareRenderer = isSoftwareWebGLRenderer(this.renderer)
    const dpr = this.softwareRenderer
      ? 1
      : Math.min(window.devicePixelRatio || 1, this.coarsePointer ? 1.75 : 2)
    this.renderer.setPixelRatio(dpr)
    this.renderer.setSize(width, height)
    this.renderer.setClearColor(0x000000, 0)
    this.renderer.outputColorSpace = THREE.SRGBColorSpace
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping
    this.renderer.toneMappingExposure = POST.exposure
    const domEl = this.renderer.domElement
    domEl.style.display = 'block'
    domEl.style.width = '100%'
    domEl.style.height = '100%'
    domEl.style.touchAction = 'none'
    domEl.style.userSelect = 'none'
    domEl.draggable = false
    this.container.appendChild(domEl)
    domEl.addEventListener('webglcontextlost', this.onContextLost)
    domEl.addEventListener('webglcontextrestored', this.onContextRestored)

    this.scene = new THREE.Scene()
    this.scene.fog = this.fog

    const pmrem = new THREE.PMREMGenerator(this.renderer)
    pmrem.compileEquirectangularShader()
    const roomEnv = new RoomEnvironment()
    this.envRT = pmrem.fromScene(roomEnv, 0.04)
    this.scene.environment = this.envRT.texture
    this.scene.environmentIntensity = this.tuning.envIntensity
    roomEnv.dispose()
    pmrem.dispose()

    const initialPose = sampleDivePose(0)
    const useOpeningGlide = !this.skipOpeningReveal && !prefersReducedMotion()
    this.openingRevealPending = useOpeningGlide
    this.camera = new THREE.PerspectiveCamera(CAMERA.fov, width / height, CAMERA.near, CAMERA.far)
    this.camera.position.set(
      initialPose.cameraX + (useOpeningGlide ? 24 : 0),
      initialPose.cameraY + (useOpeningGlide ? 34 : 0),
      initialPose.cameraZ + (useOpeningGlide ? 92 : 0),
    )

    this.controls = new OrbitControls(this.camera, domEl)
    this.controls.enableDamping = true
    this.controls.dampingFactor = this.tuning.orbitDamping
    this.controls.enableRotate = true
    this.controls.enablePan = true
    this.controls.screenSpacePanning = true
    this.controls.rotateSpeed = 0.88
    this.controls.panSpeed = 0.92
    this.controls.zoomSpeed = 0.95
    this.controls.minAzimuthAngle = -Infinity
    this.controls.maxAzimuthAngle = Infinity
    this.controls.minPolarAngle = 0.015
    this.controls.maxPolarAngle = Math.PI - 0.015
    this.controls.minDistance = 24
    this.controls.maxDistance = 1350
    this.controls.mouseButtons = {
      LEFT: THREE.MOUSE.ROTATE,
      MIDDLE: THREE.MOUSE.DOLLY,
      RIGHT: THREE.MOUSE.PAN,
    }
    this.controls.touches = {
      ONE: THREE.TOUCH.ROTATE,
      TWO: THREE.TOUCH.DOLLY_PAN,
    }
    this.controls.enableZoom = false
    this.controls.target.set(initialPose.lookX, initialPose.lookY + (useOpeningGlide ? 16 : 0), initialPose.lookZ)
    // 始终保持 OrbitControls 监听启用，确保第一下拖动旋转/平移零延迟响应
    this.controls.enabled = true
    this.controls.addEventListener('change', this.markDirty)
    this.controls.addEventListener('start', this.onControlsStart)

    this.flight = new CameraFlight(
      this.camera,
      this.controls,
      this.container,
      () => 0,
    )

    this.buildLights()
    this.buildBlocks()
    this.buildWaterPlane()
    this.buildCausticShafts()
    this.buildParticles(dpr)
    this.buildGeoBubbles()
    this.buildAbyssFish()
    this.assignDefaultEntries()
    this.applyParams(this.tuning)

    this.renderer.compile(this.scene, this.camera)

    this.post = createPostChain({
      renderer: this.renderer,
      scene: this.scene,
      camera: this.camera,
      width,
      height,
      pixelRatio: dpr,
      bloom: false,
    })

    this.lookPoint.set(initialPose.lookX, initialPose.lookY + (useOpeningGlide ? 16 : 0), initialPose.lookZ)
    this.scratchVec.copy(this.camera.position)
    this.flight.snapTo(this.scratchVec, this.lookPoint)
    this.syncAtmosphere()

    this.container.style.cursor = 'grab'
    this.container.addEventListener('pointerdown', this.onPointerDown, { capture: true })
    this.container.addEventListener('pointermove', this.onPointerMove)
    this.container.addEventListener('pointerup', this.onPointerUp)
    this.container.addEventListener('pointerleave', this.onPointerLeave)
    this.container.addEventListener('pointercancel', this.onPointerCancel)
    this.container.addEventListener('wheel', this.onWheel, { passive: false })
    this.container.addEventListener('touchstart', this.onTouchStart, { passive: true })
    this.container.addEventListener('touchmove', this.onTouchMove, { passive: false })
    this.container.addEventListener('touchend', this.onTouchEnd, { passive: true })
    window.addEventListener('resize', this.onResize)
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.onResize())
      this.resizeObserver.observe(this.container)
    }

    this.animate()
  }

  // ── 场景构建 ──

  private buildLights(): void {
    this.hemiLight = new THREE.HemisphereLight(0xd9b09a, 0x102744, 0.82)
    this.scene.add(this.hemiLight)

    this.keyLight = new THREE.DirectionalLight(0xffede0, 2.45)
    this.keyLight.position.set(220, 250, 185)
    this.scene.add(this.keyLight)

    this.rimLight = new THREE.DirectionalLight(0xff8442, 0.92)
    this.rimLight.position.set(-240, 115, -210)
    this.scene.add(this.rimLight)

    this.underFillLight = new THREE.DirectionalLight(0x21588f, 0.72)
    this.underFillLight.position.set(70, -320, 130)
    this.scene.add(this.underFillLight)
  }

  private computeBlockCapsule(posArr: Float32Array): { a: THREE.Vector3; b: THREE.Vector3 } {
    const vertCount = (posArr.length / 3) | 0
    let idxA = 0
    let maxD2 = -1
    const x0 = posArr[0] ?? 0
    const y0 = posArr[1] ?? 0
    const z0 = posArr[2] ?? 0
    for (let v = 1; v < vertCount; v++) {
      const dx = posArr[v * 3] - x0
      const dy = posArr[v * 3 + 1] - y0
      const dz = posArr[v * 3 + 2] - z0
      const d2 = dx * dx + dy * dy + dz * dz
      if (d2 > maxD2) {
        maxD2 = d2
        idxA = v
      }
    }
    let idxB = idxA
    maxD2 = -1
    const ax = posArr[idxA * 3] ?? 0
    const ay = posArr[idxA * 3 + 1] ?? 0
    const az = posArr[idxA * 3 + 2] ?? 0
    for (let v = 0; v < vertCount; v++) {
      const dx = posArr[v * 3] - ax
      const dy = posArr[v * 3 + 1] - ay
      const dz = posArr[v * 3 + 2] - az
      const d2 = dx * dx + dy * dy + dz * dz
      if (d2 > maxD2) {
        maxD2 = d2
        idxB = v
      }
    }
    return {
      a: new THREE.Vector3(ax, ay, az),
      b: new THREE.Vector3(
        posArr[idxB * 3] ?? 0,
        posArr[idxB * 3 + 1] ?? 0,
        posArr[idxB * 3 + 2] ?? 0,
      ),
    }
  }

  private createBlockGeo(b: BergBlockData): THREE.BufferGeometry {
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.Float32BufferAttribute(b.positions, 3))
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(b.normals, 3))
    geo.setAttribute('aRestPos', new THREE.Float32BufferAttribute(b.restPos, 3))
    geo.setAttribute('aRestNorm', new THREE.Float32BufferAttribute(b.restNorm, 3))
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(b.uvs, 2))
    geo.computeBoundingSphere()
    return geo
  }

  private buildBlocks(): void {
    const maxAniso = this.softwareRenderer ? 1 : this.renderer.capabilities.getMaxAnisotropy()
    const maps = createIceMaps(maxAniso)
    this.iceMaps = maps
    this.trackedTextures.push(maps.roughnessMap, maps.normalMap)

    this.matNormal = createBlockMaterial(this.uniforms, maps, 'normal')
    this.matHover = createBlockMaterial(this.uniforms, maps, 'hover')
    this.matFocus = createBlockMaterial(this.uniforms, maps, 'focus')
    this.trackedMats.push(this.matNormal, this.matHover, this.matFocus)

    const rawBlocks = buildBergBlocks(SEED, this.currentShape)
    this.scene.add(this.blockGroup)

    for (let i = 0; i < rawBlocks.length; i++) {
      const b = rawBlocks[i]
      const geo = this.createBlockGeo(b)
      this.trackedGeos.push(geo)

      const mesh = new THREE.Mesh(geo, this.matNormal)
      mesh.position.set(b.centroid[0], b.centroid[1], b.centroid[2])
      mesh.userData.blockIndex = i
      this.blockGroup.add(mesh)
      this.blockMeshes.push(mesh)

      const capsule = this.computeBlockCapsule(b.positions)

      this.blocks.push({
        data: b,
        mesh,
        entryIndex: -1,
        pos: new THREE.Vector3(b.centroid[0], b.centroid[1], b.centroid[2]),
        velPos: new THREE.Vector3(),
        targetPos: new THREE.Vector3(b.centroid[0], b.centroid[1], b.centroid[2]),
        rot: new THREE.Vector3(),
        velRot: new THREE.Vector3(),
        targetRot: new THREE.Vector3(),
        scale: 1,
        velScale: 0,
        targetScale: 1,
        hoverSpring: createSpring(0),
        delayUntil: 0,
        role: 'berg',
        shardSlot: -1,
        stagePos: new THREE.Vector3(b.centroid[0], b.centroid[1], b.centroid[2]),
        stageRot: new THREE.Vector3(),
        stageScale: 1,
        stageOffsetR: 0,
        stageOffsetU: 0,
        stageOffsetZ: 0,
        floatPhase: (i * 1.6180339) % (Math.PI * 2),
        restHidden: false,
        localAxisA: capsule.a,
        localAxisB: capsule.b,
      })
    }
  }

  private buildWaterPlane(): void {
    const planeGeo = new THREE.RingGeometry(42, 1200, 96, 1)
    planeGeo.rotateX(-Math.PI / 2)
    const planeMat = createWaterPlaneMaterial(this.uniforms)
    const planeMesh = new THREE.Mesh(planeGeo, planeMat)
    planeMesh.position.y = 0
    planeMesh.renderOrder = 4
    this.trackedGeos.push(planeGeo)
    this.trackedMats.push(planeMat)
    this.scene.add(planeMesh)
  }

  private buildCausticShafts(): void {
    if (this.softwareRenderer) return
    const shaftMat = createCausticShaftMaterial(this.uniforms)
    this.trackedMats.push(shaftMat)

    const outerGeo = new THREE.CylinderGeometry(96, 176, 196, 36, 1, true)
    const outerMesh = new THREE.Mesh(outerGeo, shaftMat)
    outerMesh.position.set(0, -104, 0)
    outerMesh.renderOrder = 2
    outerMesh.frustumCulled = false
    this.trackedGeos.push(outerGeo)
    this.scene.add(outerMesh)

    const innerGeo = new THREE.CylinderGeometry(72, 130, 152, 28, 1, true)
    const innerMesh = new THREE.Mesh(innerGeo, shaftMat)
    innerMesh.position.set(4, -84, -6)
    innerMesh.rotation.y = 0.7
    innerMesh.renderOrder = 2
    innerMesh.frustumCulled = false
    this.trackedGeos.push(innerGeo)
    this.scene.add(innerMesh)
  }

  /**
   * 极简极地微雪 / 深海悬浮雪粒（参照 Three.js `webgl_points_sprites`）：
   * 稀疏分布在冰山外围，水上带淡淡余烬暖霜色、水下化为冷钴海雪，进入第二幕碎裂态时干净退隐。
   */
  private buildParticles(dpr: number): void {
    const count = 320
    const rand = mulberry32(SEED ^ 0x9e3779b9)
    const positions = new Float32Array(count * 3)
    const scales = new Float32Array(count)
    const phases = new Float32Array(count)

    for (let i = 0; i < count; i++) {
      const y = -408 + rand() * 612
      const ang = rand() * Math.PI * 2
      const baseR = 112 + rand() * 310
      positions[i * 3] = Math.cos(ang) * baseR
      positions[i * 3 + 1] = y
      positions[i * 3 + 2] = Math.sin(ang) * baseR
      scales[i] = 1.6 + rand() * 2.8
      phases[i] = rand() * Math.PI * 2
    }

    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3))
    geo.setAttribute('aScale', new THREE.BufferAttribute(scales, 1))
    geo.setAttribute('aPhase', new THREE.BufferAttribute(phases, 1))

    this.particleUniforms = {
      uTime: this.uniforms.uTime,
      uShatter: this.uniforms.uShatter,
      uPixelRatio: { value: dpr },
      uParticleOpacity: { value: this.tuning.particleOpacity },
    }

    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: this.particleUniforms,
      vertexShader: /* glsl */ `
        attribute float aScale;
        attribute float aPhase;
        uniform float uTime;
        uniform float uPixelRatio;
        varying float vWorldY;
        varying float vAlpha;

        void main() {
          vec3 p = position;
          p.x += sin(uTime * 0.24 + aPhase) * 7.5;
          p.z += cos(uTime * 0.21 + aPhase * 1.3) * 7.5;
          p.y += sin(uTime * 0.16 + aPhase * 0.7) * 5.0;
          vWorldY = p.y;
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          float dist = max(60.0, -mv.z);
          vAlpha = smoothstep(820.0, 220.0, dist);
          gl_PointSize = clamp(aScale * uPixelRatio * (340.0 / dist), 1.0, 7.5);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uShatter;
        uniform float uParticleOpacity;
        varying float vWorldY;
        varying float vAlpha;

        void main() {
          if (uParticleOpacity < 0.005) discard;
          vec2 c = gl_PointCoord - 0.5;
          float d = length(c);
          if (d > 0.5) discard;
          float soft = smoothstep(0.5, 0.12, d);
          float act1Mask = 1.0 - smoothstep(0.0, 0.42, uShatter);
          float underwater = smoothstep(10.0, -24.0, vWorldY);
          vec3 skyMote = vec3(1.0, 0.85, 0.74);
          vec3 abyssMote = vec3(0.42, 0.69, 0.96);
          vec3 col = mix(skyMote, abyssMote, underwater);
          float alpha = soft * vAlpha * act1Mask * mix(0.24, 0.34, underwater) * uParticleOpacity;
          gl_FragColor = vec4(col, alpha);
        }
      `,
    })

    const points = new THREE.Points(geo, mat)
    points.frustumCulled = false
    points.renderOrder = 3
    this.trackedGeos.push(geo)
    this.trackedMats.push(mat)
    this.scene.add(points)
  }

  /**
   * 3D 场景水下几何轮廓气泡（InstancedBufferGeometry + LineSegments）：
   * 仅在水线以下（y < -2）出现，汇集三角锥、三轴环绕球体、立方体与八面体线框轮廓，
   * 随镜头潜入水下渐显，沿龙骨外围持续向上浮升、轻轻摇曳翻滚并在接近水面或周期末梢渐隐消散。
   */
  private buildGeoBubbles(): void {
    type BubbleSpec = {
      startY: number
      endY: number
      orbitR: number
      ang0: number
      orbitSpeed: number
      riseRate: number
      risePhase: number
      baseScale: number
      rot0: [number, number, number]
      rotSpeed: [number, number, number]
      maxOpacity: number
      color: THREE.Color
    }

    const totalCount = 38
    const rand = mulberry32(SEED ^ 0x4b72e19d)
    const palette = [
      new THREE.Color('#F4F8FC'),
      new THREE.Color('#CBE5FC'),
      new THREE.Color('#7AB3E6'),
      new THREE.Color('#FF6A06'),
    ]

    const shapeKinds = ['tetra', 'sphere', 'cube', 'octa'] as const
    const buckets: Record<(typeof shapeKinds)[number], BubbleSpec[]> = {
      tetra: [],
      sphere: [],
      cube: [],
      octa: [],
    }

    for (let i = 0; i < totalCount; i++) {
      const t = (i + 0.5) / totalCount
      const midY = -48 - t * 324 + (rand() - 0.5) * 16
      const riseSpan = 72 + rand() * 36
      const startY = Math.max(-392, midY - riseSpan * 0.55)
      const endY = Math.min(-6, startY + riseSpan)
      const hullR = bergRadiusAt(midY, this.currentShape)
      const orbitR = hullR + 24 + rand() * 76
      const ang0 = i * 2.399963 + (rand() - 0.5) * 0.45
      const orbitSpeed = (rand() > 0.5 ? 1 : -1) * (0.022 + rand() * 0.048)
      const riseRate = 0.085 + rand() * 0.07
      const risePhase = rand()
      const isAccent = i % 9 === 4
      const baseScale = isAccent ? 2.6 + rand() * 2.0 : 3.4 + rand() * 5.4
      const color = isAccent ? palette[3] : palette[i % 3]
      const kind = shapeKinds[i % shapeKinds.length]

      buckets[kind].push({
        startY,
        endY,
        orbitR,
        ang0,
        orbitSpeed,
        riseRate,
        risePhase,
        baseScale,
        rot0: [rand() * Math.PI * 2, rand() * Math.PI * 2, rand() * Math.PI * 2],
        rotSpeed: [(rand() - 0.5) * 0.52, (rand() - 0.5) * 0.58, (rand() - 0.5) * 0.48],
        maxOpacity: isAccent ? 0.34 : 0.16 + rand() * 0.14,
        color,
      })
    }

    this.geoBubbleUniforms = {
      uShatter: this.uniforms.uShatter,
      uSubmerge: this.uniforms.uSubmerge,
      uFogColor: { value: this.fog.color },
      uFogDensity: { value: this.fog.density },
    }

    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      depthTest: true,
      uniforms: this.geoBubbleUniforms,
      vertexShader: /* glsl */ `
        attribute vec3 aOffset;
        attribute vec4 aQuat;
        attribute float aScale;
        attribute vec3 aColor;
        attribute float aOpacity;
        uniform float uShatter;
        varying vec3 vColor;
        varying float vAlpha;
        varying float vFogDist;
        varying float vWorldY;

        void main() {
          float act1Mask = 1.0 - smoothstep(0.0, 0.32, uShatter);
          vAlpha = aOpacity * act1Mask;
          vColor = aColor;
          if (vAlpha < 0.004 || aScale <= 0.001) {
            vFogDist = 0.0;
            vWorldY = 0.0;
            gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
            return;
          }
          vec3 p = position * aScale;
          vec3 qv = aQuat.xyz;
          vec3 t = 2.0 * cross(qv, p);
          vec3 worldPos = p + aQuat.w * t + cross(qv, t) + aOffset;
          vWorldY = worldPos.y;
          vec4 mvPos = modelViewMatrix * vec4(worldPos, 1.0);
          vFogDist = length(mvPos.xyz);
          gl_Position = projectionMatrix * mvPos;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uFogColor;
        uniform float uFogDensity;
        varying vec3 vColor;
        varying float vAlpha;
        varying float vFogDist;
        varying float vWorldY;

        void main() {
          float underwaterClip = smoothstep(-2.0, -14.0, vWorldY);
          float alpha = vAlpha * underwaterClip;
          if (alpha < 0.005) discard;
          float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * vFogDist * vFogDist);
          vec3 finalCol = mix(vColor, uFogColor, clamp(fogFactor * 0.85, 0.0, 1.0));
          gl_FragColor = vec4(finalCol, clamp(alpha, 0.0, 0.42));
        }
      `,
    })
    this.trackedMats.push(mat)

    const buildBaseOutline = (kind: (typeof shapeKinds)[number]): THREE.BufferGeometry => {
      if (kind === 'sphere') {
        const radius = 0.56
        const segments = 36
        const positions = new Float32Array(3 * segments * 2 * 3)
        let ptr = 0
        for (let ring = 0; ring < 3; ring++) {
          for (let s = 0; s < segments; s++) {
            const a0 = (s / segments) * Math.PI * 2
            const a1 = ((s + 1) / segments) * Math.PI * 2
            const c0 = Math.cos(a0) * radius
            const s0 = Math.sin(a0) * radius
            const c1 = Math.cos(a1) * radius
            const s1 = Math.sin(a1) * radius
            if (ring === 0) {
              positions[ptr++] = c0
              positions[ptr++] = s0
              positions[ptr++] = 0
              positions[ptr++] = c1
              positions[ptr++] = s1
              positions[ptr++] = 0
            } else if (ring === 1) {
              positions[ptr++] = c0
              positions[ptr++] = 0
              positions[ptr++] = s0
              positions[ptr++] = c1
              positions[ptr++] = 0
              positions[ptr++] = s1
            } else {
              positions[ptr++] = 0
              positions[ptr++] = c0
              positions[ptr++] = s0
              positions[ptr++] = 0
              positions[ptr++] = c1
              positions[ptr++] = s1
            }
          }
        }
        const geo = new THREE.BufferGeometry()
        geo.setAttribute('position', new THREE.BufferAttribute(positions, 3))
        return geo
      }
      const solid =
        kind === 'tetra'
          ? new THREE.TetrahedronGeometry(0.78, 0)
          : kind === 'octa'
            ? new THREE.OctahedronGeometry(0.72, 0)
            : new THREE.BoxGeometry(0.95, 0.95, 0.95)
      const edges = new THREE.EdgesGeometry(solid, 15)
      solid.dispose()
      return edges
    }

    this.geoBubbleGroups = []
    for (const kind of shapeKinds) {
      const specs = buckets[kind]
      const n = specs.length
      if (n === 0) continue

      const baseGeo = buildBaseOutline(kind)
      const posAttr = baseGeo.getAttribute('position') as THREE.BufferAttribute
      const instGeo = new THREE.InstancedBufferGeometry()
      instGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(posAttr.array), 3))
      baseGeo.dispose()
      instGeo.computeBoundingSphere()
      instGeo.instanceCount = n

      const colors = new Float32Array(n * 3)
      const offsets = new Float32Array(n * 3)
      const quats = new Float32Array(n * 4)
      const scales = new Float32Array(n)
      const opacities = new Float32Array(n)

      for (let i = 0; i < n; i++) {
        const s = specs[i]
        colors[i * 3] = s.color.r
        colors[i * 3 + 1] = s.color.g
        colors[i * 3 + 2] = s.color.b
        quats[i * 4 + 3] = 1
      }

      const offsetAttr = new THREE.InstancedBufferAttribute(offsets, 3)
      offsetAttr.setUsage(THREE.DynamicDrawUsage)
      const quatAttr = new THREE.InstancedBufferAttribute(quats, 4)
      quatAttr.setUsage(THREE.DynamicDrawUsage)
      const scaleAttr = new THREE.InstancedBufferAttribute(scales, 1)
      scaleAttr.setUsage(THREE.DynamicDrawUsage)
      const colorAttr = new THREE.InstancedBufferAttribute(colors, 3)
      const opacityAttr = new THREE.InstancedBufferAttribute(opacities, 1)
      opacityAttr.setUsage(THREE.DynamicDrawUsage)

      instGeo.setAttribute('aOffset', offsetAttr)
      instGeo.setAttribute('aQuat', quatAttr)
      instGeo.setAttribute('aScale', scaleAttr)
      instGeo.setAttribute('aColor', colorAttr)
      instGeo.setAttribute('aOpacity', opacityAttr)

      const lines = new THREE.LineSegments(instGeo, mat)
      lines.frustumCulled = false
      lines.renderOrder = 3
      this.trackedGeos.push(instGeo)
      this.scene.add(lines)

      this.geoBubbleGroups.push({
        lines,
        offsetAttr,
        quatAttr,
        scaleAttr,
        opacityAttr,
        bubbles: specs.map(({ color: _color, ...rest }) => rest),
      })
    }
  }

  private stepGeoBubbles(elapsed: number, reduced: boolean): void {
    if (this.geoBubbleGroups.length === 0) return

    if (this.geoBubbleUniforms) {
      this.geoBubbleUniforms.uFogColor.value.copy(this.fog.color)
      this.geoBubbleUniforms.uFogDensity.value = this.fog.density
    }

    const submergeGate = smoothstep(0.12, 0.45, this.uniforms.uSubmerge.value)
    const hidden = this.uniforms.uShatter.value >= 0.35 || submergeGate <= 0.004
    for (let g = 0; g < this.geoBubbleGroups.length; g++) {
      this.geoBubbleGroups[g].lines.visible = !hidden
    }
    if (hidden || this.phase !== 'berg') return

    const camY = this.camera.position.y
    const lookY = this.lookPoint.y
    const focusY = camY * 0.55 + lookY * 0.45
    const windowRadius = this.orbitMode ? 260 : 210
    const euler = this.geoBubbleEuler
    const quat = this.geoBubbleQuat

    for (let g = 0; g < this.geoBubbleGroups.length; g++) {
      const group = this.geoBubbleGroups[g]
      const offsets = group.offsetAttr.array as Float32Array
      const quats = group.quatAttr.array as Float32Array
      const scales = group.scaleAttr.array as Float32Array
      const ops = group.opacityAttr.array as Float32Array

      for (let i = 0; i < group.bubbles.length; i++) {
        const b = group.bubbles[i]
        const cycle = reduced ? 0.5 : (b.risePhase + elapsed * b.riseRate) % 1
        const risePulse = Math.sin(cycle * Math.PI)
        const worldY = b.startY + cycle * (b.endY - b.startY)
        const distY = Math.abs(worldY - focusY)
        const camWindow = 1 - smoothstep(windowRadius * 0.25, windowRadius, distY)
        const opacity = b.maxOpacity * risePulse * camWindow * submergeGate
        ops[i] = opacity

        if (opacity < 0.004 || worldY >= -2) {
          scales[i] = 0
          continue
        }

        const idx = g * 16 + i
        const ang = b.ang0 + (reduced ? 0 : elapsed * b.orbitSpeed)
        const swayR = reduced ? 0 : Math.sin(elapsed * 0.8 + idx) * 3.8
        const r = b.orbitR + swayR
        offsets[i * 3] = Math.cos(ang) * r
        offsets[i * 3 + 1] = worldY
        offsets[i * 3 + 2] = Math.sin(ang) * r

        euler.set(
          b.rot0[0] + (reduced ? 0 : elapsed * b.rotSpeed[0]),
          b.rot0[1] + (reduced ? 0 : elapsed * b.rotSpeed[1]),
          b.rot0[2] + (reduced ? 0 : elapsed * b.rotSpeed[2]),
        )
        quat.setFromEuler(euler)
        quats[i * 4] = quat.x
        quats[i * 4 + 1] = quat.y
        quats[i * 4 + 2] = quat.z
        quats[i * 4 + 3] = quat.w

        scales[i] = b.baseScale * (reduced ? 1 : 0.48 + 0.52 * risePulse)
      }

      group.offsetAttr.needsUpdate = true
      group.quatAttr.needsUpdate = true
      group.scaleAttr.needsUpdate = true
      group.opacityAttr.needsUpdate = true
    }
  }

  /** 极小概率出现的海底游鱼彩蛋（从素材 iceberg-fish.svg 提取单条游鱼并逐条独立游弋） */
  private buildAbyssFish(): void {
    const url = this.abyssFishUrl
    if (!url || typeof fetch !== 'function' || typeof Image === 'undefined' || typeof document === 'undefined') return

    void fetch(url)
      .then((res) => (res.ok ? res.text() : ''))
      .then((svgText) => {
        if (this.disposed || !this.scene || !svgText) return
        let fishMarkup = ''
        if (typeof DOMParser !== 'undefined') {
          const doc = new DOMParser().parseFromString(svgText, 'image/svg+xml')
          const firstFishGroup = doc.getElementById('画板11')?.querySelector('g') || doc.querySelector('svg > g > g > g')
          if (firstFishGroup) fishMarkup = firstFishGroup.innerHTML
        }
        if (!fishMarkup) return

        const singleSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="46 76 446 222" style="fill-rule:evenodd;clip-rule:evenodd;stroke-linejoin:round;stroke-miterlimit:2;">${fishMarkup}</svg>`
        const img = new Image()
        img.decoding = 'async'
        img.onload = () => {
          if (this.disposed || !this.scene) return
          const canvas = document.createElement('canvas')
          canvas.width = 512
          canvas.height = 256
          const ctx = canvas.getContext('2d')
          if (!ctx) return
          ctx.clearRect(0, 0, canvas.width, canvas.height)
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height)

          const tex = new THREE.CanvasTexture(canvas)
          tex.colorSpace = THREE.SRGBColorSpace
          tex.minFilter = THREE.LinearMipmapLinearFilter
          tex.magFilter = THREE.LinearFilter
          tex.needsUpdate = true
          this.trackedTextures.push(tex)

          const geo = new THREE.PlaneGeometry(38, 19, 20, 4)
          this.trackedGeos.push(geo)

          const configs = [
            { orbitR: 136, baseY: -336, ang0: 0.92, speed: 0.068, scale: 1.0, bobAmp: 7, bobFreq: 0.44, phase: 0.0 },
            { orbitR: 168, baseY: -312, ang0: 1.38, speed: 0.052, scale: 0.78, bobAmp: 5, bobFreq: 0.56, phase: 1.9 },
            { orbitR: 184, baseY: -362, ang0: 0.55, speed: -0.048, scale: 0.88, bobAmp: 6, bobFreq: 0.38, phase: 3.4 },
            { orbitR: 148, baseY: -278, ang0: 2.85, speed: 0.074, scale: 0.72, bobAmp: 5.5, bobFreq: 0.52, phase: 4.7 },
            { orbitR: 196, baseY: -348, ang0: 4.55, speed: -0.056, scale: 1.08, bobAmp: 8, bobFreq: 0.4, phase: 2.6 },
          ]

          for (const cfg of configs) {
            const mat = new THREE.ShaderMaterial({
              transparent: true,
              depthWrite: false,
              side: THREE.DoubleSide,
              uniforms: {
                uMap: { value: tex },
                uTime: this.uniforms.uTime,
                uSubmerge: this.uniforms.uSubmerge,
                uShatter: this.uniforms.uShatter,
                uPhase: { value: cfg.phase },
                uSwimRate: { value: Math.abs(cfg.speed) * 40 },
              },
              vertexShader: /* glsl */ `
                uniform float uTime;
                uniform float uPhase;
                uniform float uSwimRate;
                varying vec2 vUv;
                void main() {
                  vUv = uv;
                  vec3 p = position;
                  float tailWeight = uv.x * uv.x;
                  p.z += sin(uv.x * 6.5 - uTime * uSwimRate + uPhase) * 3.1 * tailWeight;
                  p.y += cos(uv.x * 4.0 - uTime * (uSwimRate * 0.55) + uPhase) * 0.75 * tailWeight;
                  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
                }
              `,
              fragmentShader: /* glsl */ `
                uniform sampler2D uMap;
                uniform float uTime;
                uniform float uSubmerge;
                uniform float uShatter;
                uniform float uPhase;
                varying vec2 vUv;
                void main() {
                  float mask = texture2D(uMap, vUv).a;
                  if (mask < 0.04) discard;
                  float depthVis = smoothstep(0.32, 0.82, uSubmerge);
                  float act1Mask = 1.0 - smoothstep(0.0, 0.36, uShatter);
                  float shimmer = 0.28 + 0.22 * sin(uTime * 0.9 + uPhase + vUv.x * 4.5 + vUv.y * 2.5);
                  vec3 col = mix(vec3(0.08, 0.2, 0.34), vec3(0.58, 0.84, 1.0), shimmer);
                  float alpha = mask * depthVis * act1Mask * 0.66;
                  if (alpha < 0.005) discard;
                  gl_FragColor = vec4(col, alpha);
                }
              `,
            })

            const mesh = new THREE.Mesh(geo, mat)
            mesh.position.set(Math.cos(cfg.ang0) * cfg.orbitR, cfg.baseY, Math.sin(cfg.ang0) * cfg.orbitR)
            mesh.scale.setScalar(cfg.scale)
            mesh.renderOrder = 3
            mesh.frustumCulled = false
            this.trackedMats.push(mat)
            this.scene.add(mesh)
            this.abyssFishes.push({
              mesh,
              orbitR: cfg.orbitR,
              baseY: cfg.baseY,
              ang0: cfg.ang0,
              speed: cfg.speed,
              bobAmp: cfg.bobAmp,
              bobFreq: cfg.bobFreq,
              phase: cfg.phase,
            })
          }
          this.dirty = true
        }
        img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(singleSvg)}`
      })
      .catch(() => {
        // 忽略彩蛋素材加载异常
      })
  }

  /** 按层级与方位将词条动态编排映射至对应深度的冰山块面 */
  private assignDefaultEntries(): void {
    const blocksByTier: number[][] = Array.from({ length: 8 }, () => [])
    const nodesByTier: number[][] = Array.from({ length: 8 }, () => [])

    for (let i = 0; i < this.blocks.length; i++) {
      blocksByTier[this.blocks[i].data.tierIndex]?.push(i)
    }
    for (let i = 0; i < this.nodes.length; i++) {
      nodesByTier[this.nodeTiers[i]]?.push(i)
    }

    this.defaultBlockEntries = new Array(this.blocks.length).fill(0)
    for (let t = 0; t < 8; t++) {
      const bList = blocksByTier[t]
      const nList = nodesByTier[t]
      if (!bList.length || !nList.length) continue

      // 保证本层每一个词条至少绑定到 1 枚碎片（富余块面按权重复用高连接度词条），并按方位角就近落位
      const ordered = [...nList].sort((a, b) => this.nodes[b].w - this.nodes[a].w)
      const picked: number[] = []
      for (let k = 0; k < bList.length; k++) {
        picked.push(ordered[k % ordered.length])
      }
      picked.sort(
        (a, b) => Math.atan2(this.nodes[a].z, this.nodes[a].x) - Math.atan2(this.nodes[b].z, this.nodes[b].x),
      )
      bList.sort((a, b) => this.blocks[a].data.azimuth - this.blocks[b].data.azimuth)

      for (let k = 0; k < bList.length; k++) {
        const entryIdx = picked[k]
        this.defaultBlockEntries[bList[k]] = entryIdx
        this.blocks[bList[k]].entryIndex = entryIdx
      }
    }
  }

  private restoreDefaultEntries(): void {
    for (let i = 0; i < this.blocks.length; i++) {
      this.blocks[i].entryIndex = this.defaultBlockEntries[i] ?? 0
    }
  }

  // ── 碎裂散场与重组核心动力学 ──

  private computeCameraBasis(): void {
    this.camera.updateMatrixWorld()
    this.camForward.set(0, 0, -1).applyQuaternion(this.camera.quaternion).normalize()
    this.camRight.set(1, 0, 0).applyQuaternion(this.camera.quaternion).normalize()
    this.camUp.set(0, 1, 0).applyQuaternion(this.camera.quaternion).normalize()
  }

  private findBestBlockForEntry(entryIndex: number, exclude: Set<number>): number {
    // 优先找本身已绑定的块
    for (let i = 0; i < this.blocks.length; i++) {
      if (!exclude.has(i) && this.blocks[i].entryIndex === entryIndex) return i
    }
    // 否则在同层级挑选方位最接近且未被占用的块面
    const nd = this.nodes[entryIndex]
    const tier = this.nodeTiers[entryIndex]
    const theta = Math.atan2(nd.z, nd.x)
    let best = -1
    let bestScore = Infinity
    for (let i = 0; i < this.blocks.length; i++) {
      if (exclude.has(i)) continue
      const tierDiff = Math.abs(this.blocks[i].data.tierIndex - tier)
      let dTheta = Math.abs(this.blocks[i].data.azimuth - theta)
      if (dTheta > Math.PI) dTheta = Math.PI * 2 - dTheta
      const score = tierDiff * 4 + dTheta
      if (score < bestScore) {
        bestScore = score
        best = i
      }
    }
    return best >= 0 ? best : 0
  }

  private enterShattered(
    entryIndex: number,
    clickedBlockIndex = -1,
  ): void {
    const prevPhase = this.phase
    this.readingSwapState = null
    this.uniforms.uFocusOpacity.value = 1
    this.phase = 'shattered'
    this.prefaceMode = false
    this.clearHover()
    this.flight.interrupt()
    this.controls.enabled = false
    this.shatterSpring.target = 1

    // 取消阅读偏移（若从阅读中重解构切换）
    this.offsetX.target = 0
    this.offsetY.target = 0

    // 从搜索或深层跳转过来时，先把相机基准对齐到较有景深的极地角度
    if (prevPhase === 'berg' && clickedBlockIndex < 0) {
      const targetTier = this.nodeTiers[entryIndex]
      const progress = Math.max(0.12, Math.min(0.95, (targetTier + 0.8) / 8))
      const pose = sampleDivePose(progress)
      this.camera.position.set(pose.cameraX, pose.cameraY, pose.cameraZ)
      this.lookPoint.set(pose.lookX, pose.lookY, pose.lookZ)
      this.camera.lookAt(this.lookPoint)
      this.camera.updateMatrixWorld()
    }

    if (prevPhase === 'berg') {
      this.stageCamStartPos.copy(this.camera.position)
      this.computeCameraBasis()
      this.stageBaseCamPos
        .copy(this.camera.position)
        .addScaledVector(this.camForward, -24)
        .addScaledVector(this.camRight, 12)
        .addScaledVector(this.camUp, 6)
      this.camera.position.copy(this.stageBaseCamPos)
      this.camera.lookAt(this.lookPoint)
      this.camera.updateMatrixWorld()
      this.computeCameraBasis()
      this.stageBaseRight.copy(this.camRight)
      this.stageBaseUp.copy(this.camUp)
      this.stageCamSpring = createSpring(0)
      this.stageCamSpring.target = 1
      this.parallaxX.value = Math.max(-4.5, Math.min(4.5, this.parallaxX.value * 40))
      this.parallaxX.target = this.mouse.x * 4.4 * this.tuning.parallaxAmount
      this.parallaxY.value = Math.max(-3, Math.min(3, this.parallaxY.value * 0.6))
      this.parallaxY.target = this.mouse.y * 2.8 * this.tuning.parallaxAmount
    } else {
      const savedPos = this.camera.position.clone()
      this.camera.position.copy(this.stageBaseCamPos)
      this.camera.lookAt(this.lookPoint)
      this.camera.updateMatrixWorld()
      this.computeCameraBasis()
      this.stageBaseRight.copy(this.camRight)
      this.stageBaseUp.copy(this.camUp)
      this.camera.position.copy(savedPos)
      this.camera.lookAt(this.lookPoint)
      this.camera.updateMatrixWorld()
      this.stageCamSpring.value = 1
      this.stageCamSpring.target = 1
      this.stageCamSpring.velocity = 0
    }

    const usedBlocks = new Set<number>()
    let focalBlock = clickedBlockIndex
    if (focalBlock < 0 || focalBlock >= this.blocks.length) {
      focalBlock = this.findBestBlockForEntry(entryIndex, usedBlocks)
    }
    usedBlocks.add(focalBlock)
    this.blocks[focalBlock].entryIndex = entryIndex

    this.focalBlockIndex = focalBlock
    this.focalEntryIndex = entryIndex
    if (prevPhase === 'berg') {
      this.stageTitleFloatPhase = this.blocks[focalBlock].floatPhase
    }
    this.currentFocalId = this.nodes[entryIndex].id
    this.uniforms.uFocusCat.value.set(this.colorOf(this.currentFocalId))

    // 挑选最多 MAX_NEIGHBOR_SHARDS 个高权重邻域碎片
    this.neighborBlockMap.clear()
    const neighbors = (this.adjacency[entryIndex] || []).slice(0, MAX_NEIGHBOR_SHARDS)
    const neighborBlocks: number[] = []
    for (const nb of neighbors) {
      const nbBlock = this.findBestBlockForEntry(nb.to, usedBlocks)
      usedBlocks.add(nbBlock)
      this.blocks[nbBlock].entryIndex = nb.to
      this.neighborBlockMap.set(nbBlock, nb.to)
      neighborBlocks.push(nbBlock)
    }

    // 舞台锚点与视锥比例（根据相机 FOV 与视口宽高比精确排布碎片）
    const STAGE_DIST = this.tuning.stageDistance
    const camPos = this.stageBaseCamPos
    const stageCenter = new THREE.Vector3().copy(camPos).addScaledVector(this.camForward, STAGE_DIST)
    const focalRest = this.blocks[focalBlock].data.centroid
    const now = this.timer.getElapsed()

    const rect = this.container.getBoundingClientRect()
    const aspect = Math.max(0.5, rect.width / Math.max(1, rect.height))
    const visH = 2 * STAGE_DIST * Math.tan(THREE.MathUtils.degToRad(this.camera.fov * 0.5))
    const visW = visH * aspect
    const isNarrow = rect.width <= 680

    const editorialSlots: ReadonlyArray<[number, number, number]> = isNarrow
      ? [
          [-0.29, 0.25, 5],
          [0.29, 0.22, -5],
          [-0.27, -0.24, -7],
          [0.28, -0.25, 7],
          [-0.08, 0.35, -9],
          [0.10, -0.35, 3],
        ]
      : [
          [-0.31, 0.24, 6],
          [0.31, 0.22, -5],
          [-0.34, -0.21, -8],
          [0.32, -0.23, 8],
          [-0.14, -0.34, -10],
          [0.15, 0.33, -4],
        ]

    for (let i = 0; i < this.blocks.length; i++) {
      const b = this.blocks[i]
      const prevRole = b.role
      const wasParkedOffscreen = prevPhase !== 'berg' && b.restHidden && (prevRole === 'scatter' || prevRole === 'neighbor')
      const baseRadius = Math.max(7, b.mesh.geometry.boundingSphere?.radius ?? 14)

      if (i === focalBlock) {
        b.mesh.visible = true
        b.restHidden = false
        b.role = 'focal'
        b.shardSlot = 0
        b.mesh.material = this.matFocus
        b.targetPos.copy(stageCenter)
        b.targetRot.set(0.22, -0.3, 0.14)
        // 黄金中景雕塑尺寸（~13.8 单位半径，约视高 30%），既具晶体量感又充分透出背后巨型词条
        b.targetScale = Math.max(0.48, Math.min(1.45, (isNarrow ? 10.6 : 13.8) / baseRadius))
        b.stagePos.copy(b.targetPos)
        b.stageRot.copy(b.targetRot)
        b.stageScale = b.targetScale
        this.titleTargetPos.copy(stageCenter)
        this.titleScaleSpring.target = 0.92
        if (prevPhase === 'berg') {
          this.titlePos.copy(stageCenter)
          this.titleVel.set(0, 0, 0)
          this.titleScaleSpring.value = 0.92
          this.titleScaleSpring.velocity = 0
        }

        const dx = b.targetPos.x - b.pos.x
        const dy = b.targetPos.y - b.pos.y
        const dz = b.targetPos.z - b.pos.z
        this.scratchVec.set(dx, dy, dz)
        const chordRight = this.scratchVec.dot(this.camRight)
        const chordUp = this.scratchVec.dot(this.camUp)
        const chordLen = Math.hypot(chordRight, chordUp) || 1
        const swirlR = -chordUp / chordLen
        const swirlU = chordRight / chordLen
        b.velPos
          .set(0, 0, 0)
          .addScaledVector(this.camRight, swirlR * 85)
          .addScaledVector(this.camUp, swirlU * 85 + 32)
          .addScaledVector(this.camForward, -46)
        b.velRot.set(0.8, -1.2, 0.6)
        b.delayUntil = now
      } else if (this.neighborBlockMap.has(i)) {
        const slot = neighborBlocks.indexOf(i)
        b.mesh.visible = true
        b.restHidden = false
        b.role = 'neighbor'
        b.shardSlot = slot
        b.mesh.material = this.getShardMaterial(b.entryIndex)

        const [fx, fy, fz] = editorialSlots[slot % editorialSlots.length]
        const jx = (((slot * 7) % 5) - 2) * 0.012
        const jy = (((slot * 11) % 5) - 2) * 0.012
        const rx = (fx + jx) * visW
        const ry = (fy + jy) * visH
        b.stageOffsetR = rx
        b.stageOffsetU = ry
        b.stageOffsetZ = fz

        const radScale = this.tuning.shatterRadius
        b.targetPos
          .copy(stageCenter)
          .addScaledVector(this.camRight, rx * radScale)
          .addScaledVector(this.camUp, ry * radScale)
          .addScaledVector(this.camForward, fz)
        b.targetRot.set((slot % 3) * 0.45 - 0.4, slot * 0.7 + 0.4, (slot % 2 ? 1 : -1) * 0.35)
        // 关联悬浮棱晶尺寸（~8.4 单位半径，约视高 18%）
        b.targetScale = Math.max(0.32, Math.min(0.92, (isNarrow ? 6.4 : 8.4) / baseRadius))
        b.stagePos.copy(b.targetPos)
        b.stageRot.copy(b.targetRot)
        b.stageScale = b.targetScale

        const dirLen = Math.hypot(rx, ry) || 1
        const dirR = rx / dirLen
        const dirU = ry / dirLen
        const swirlSign = slot % 2 === 0 ? 1 : -1
        const tangR = -dirU * swirlSign
        const tangU = dirR * swirlSign
        b.velPos
          .set(0, 0, 0)
          .addScaledVector(this.camRight, dirR * 74 + tangR * 124)
          .addScaledVector(this.camUp, dirU * 74 + tangU * 124)
          .addScaledVector(this.camForward, -38 - (slot % 3) * 14)
        b.velRot.set(swirlSign * 1.4, (slot % 3 ? 1.8 : -1.5), -swirlSign * 1.2)
        b.delayUntil = now + 0.028 + slot * 0.032
      } else if (wasParkedOffscreen) {
        // 已停稳在视口外的无关碎块保持休眠，避免重复唤醒 430 个网格
        b.role = 'scatter'
        b.shardSlot = -1
        b.mesh.visible = false
        b.restHidden = true
      } else if (prevPhase !== 'berg' && prevRole === 'scatter') {
        // 仍在飞离屏幕途中的无关碎块继续奔向原目标
        b.role = 'scatter'
        b.shardSlot = -1
      } else {
        // 无关冰块：沿冲击波波形辐射飞出屏幕，兼顾前景掠过与纵深张力
        b.mesh.visible = true
        b.restHidden = false
        b.role = 'scatter'
        b.shardSlot = -1
        b.mesh.material = this.matNormal

        const rx = b.data.centroid[0] - focalRest[0]
        const ry = b.data.centroid[1] - focalRest[1]
        const rz = b.data.centroid[2] - focalRest[2]
        const distFromFocal = Math.hypot(rx, ry, rz)

        this.scratchVec.set(
          b.pos.x - focalRest[0],
          b.pos.y - focalRest[1],
          b.pos.z - focalRest[2],
        )
        let projR = this.scratchVec.dot(this.camRight)
        let projU = this.scratchVec.dot(this.camUp)
        const len2d = Math.hypot(projR, projU)
        if (len2d < 1e-2) {
          const ang = (i * 2.399963) % (Math.PI * 2)
          projR = Math.cos(ang)
          projU = Math.sin(ang)
        } else {
          projR /= len2d
          projU /= len2d
        }

        const spinSign = i % 2 === 0 ? 1 : -1
        const tangR = -projU * spinSign
        const tangU = projR * spinSign

        // 近焦点碎块前景掠镜爆发，外围碎块向深处离心甩飞，构建立体视差张力
        const isForegroundBurst = i % 3 === 0 && distFromFocal < 210
        const blastDist = (560 + (i % 7) * 76 + (distFromFocal < 110 ? 150 : 0)) * this.tuning.shatterRadius
        const swirlDist = (68 + (i % 5) * 24) * this.tuning.shatterRadius
        const depthPush = isForegroundBurst ? 82 + (i % 4) * 24 : -115 - (i % 5) * 38

        b.targetPos
          .copy(b.pos)
          .addScaledVector(this.camRight, projR * blastDist + tangR * swirlDist)
          .addScaledVector(this.camUp, projU * blastDist + tangU * swirlDist)
          .addScaledVector(this.camForward, depthPush)
        b.targetRot.set(
          ((i % 5) - 2) * 2.1,
          ((i % 7) - 3) * 1.9,
          ((i % 3) - 1) * 2.4,
        )
        b.targetScale = isForegroundBurst ? 0.52 : 0.44

        const burstSpeed = (isForegroundBurst ? 560 : 410) + (i % 6) * 48
        const curlSpeed = 140 + (i % 4) * 26
        b.velPos
          .set(0, 0, 0)
          .addScaledVector(this.camRight, projR * burstSpeed + tangR * curlSpeed)
          .addScaledVector(this.camUp, projU * burstSpeed + tangU * curlSpeed)
          .addScaledVector(this.camForward, depthPush * 1.35)
        b.velRot.set(
          ((i % 5) - 2) * 2.8,
          ((i % 7) - 3) * 2.5,
          spinSign * (2.6 + (i % 3) * 1.1),
        )
        b.delayUntil = now + Math.min(0.22, distFromFocal * 0.00058)
      }
    }

    this.blocksAnimating = true
    this.dirty = true
    this.emitStageShards()
    this.onPhaseChange?.(this.phase, this.currentFocalId)
  }

  private applyReadingStageLayout(snapHiddenNeighbors = false): void {
    if (!this.container || this.focalBlockIndex < 0) return
    const rect = this.container.getBoundingClientRect()
    const w = Math.max(1, rect.width)
    const h = Math.max(1, rect.height)
    const aspect = Math.max(0.5, w / h)
    const isStacked = w <= 760
    const isShowcase = !isStacked && this.readingLayout === 'showcase'
    const STAGE_DIST = this.tuning.stageDistance
    const visH = 2 * STAGE_DIST * Math.tan(THREE.MathUtils.degToRad((35.5 + this.tuning.fovOffset) * 0.5))
    const visW = visH * aspect

    const savedPos = this.camera.position.clone()
    this.camera.position.copy(this.stageBaseCamPos)
    this.camera.lookAt(this.lookPoint)
    this.camera.updateMatrixWorld()
    this.computeCameraBasis()
    this.camera.position.copy(savedPos)
    this.camera.lookAt(this.lookPoint)
    this.camera.updateMatrixWorld()

    const stageCenter = new THREE.Vector3().copy(this.stageBaseCamPos).addScaledVector(this.camForward, STAGE_DIST)
    const now = this.timer.getElapsed()

    const focal = this.blocks[this.focalBlockIndex]
    if (focal) {
      const baseRadius = Math.max(7, focal.mesh.geometry.boundingSphere?.radius ?? 14)
      focal.mesh.visible = true
      focal.restHidden = false
      // 桌面左右排版与手机统一阅读态：碎片居上、标题居下分离无遮挡；仅桌面展台模式保持居中叠映
      const fx = isShowcase ? 0 : isStacked ? 0 : -0.245 * visW
      const fy = isShowcase ? 0.165 * visH : isStacked ? 0.29 * visH : 0.145 * visH
      const fz = isShowcase ? -2 : isStacked ? -6 : -4
      const titleFy = isShowcase ? fy : isStacked ? 0.145 * visH : -0.155 * visH
      focal.targetPos
        .copy(stageCenter)
        .addScaledVector(this.camRight, fx)
        .addScaledVector(this.camUp, fy)
        .addScaledVector(this.camForward, fz)
      this.readingFocalAnchorPos.copy(focal.targetPos)
      this.titleTargetPos
        .copy(stageCenter)
        .addScaledVector(this.camRight, fx)
        .addScaledVector(this.camUp, titleFy)
        .addScaledVector(this.camForward, fz)
      this.titleScaleSpring.target = this.getTargetTitleScale(w)
      focal.targetRot.set(0.18, -0.42, 0.1)
      const desiredR = isShowcase ? 12.6 : isStacked ? 5.4 : 9.8
      focal.targetScale = Math.max(0.36, Math.min(isShowcase ? 1.42 : 1.24, desiredR / baseRadius))
      focal.delayUntil = now
    }

    const exitSpan = Math.max(visW, visH) * 0.96
    for (const nbIdx of this.neighborBlockMap.keys()) {
      const nb = this.blocks[nbIdx]
      if (!nb) continue
      const rel = this.scratchVec.copy(nb.stagePos).sub(stageCenter)
      let projR = rel.dot(this.camRight)
      let projU = rel.dot(this.camUp)
      const len = Math.hypot(projR, projU)
      if (len < 1e-3) {
        projR = nb.shardSlot % 2 === 0 ? -1 : 1
        projU = 0.35
      } else {
        projR /= len
        projU /= len
      }
      nb.targetPos
        .copy(stageCenter)
        .addScaledVector(this.camRight, projR * exitSpan)
        .addScaledVector(this.camUp, projU * exitSpan)
        .addScaledVector(this.camForward, -45)
      nb.targetRot.set(
        nb.stageRot.x + (nb.shardSlot % 2 ? 0.9 : -0.9),
        nb.stageRot.y + 1.1,
        nb.stageRot.z - 0.8,
      )
      nb.targetScale = 0.25
      nb.delayUntil = now + (nb.shardSlot % 3) * 0.018
      if (snapHiddenNeighbors && nb.role === 'neighbor') {
        nb.pos.copy(nb.targetPos)
        nb.velPos.set(0, 0, 0)
        nb.rot.copy(nb.targetRot)
        nb.velRot.set(0, 0, 0)
        nb.scale = nb.targetScale
        nb.velScale = 0
        nb.restHidden = true
        nb.mesh.visible = false
      }
    }
  }

  private updateStageCameraBasis(): void {
    const savedPos = this.camera.position.clone()
    this.camera.position.copy(this.stageBaseCamPos)
    this.camera.lookAt(this.lookPoint)
    this.camera.updateMatrixWorld()
    this.computeCameraBasis()
    this.camera.position.copy(savedPos)
    this.camera.lookAt(this.lookPoint)
    this.camera.updateMatrixWorld()
  }

  private applyReadingOutMotion(dir: -1 | 1): void {
    const focal = this.blocks[this.focalBlockIndex]
    if (!focal) return
    this.updateStageCameraBasis()
    focal.targetPos
      .copy(this.readingFocalAnchorPos)
      .addScaledVector(this.camRight, -dir * 92)
      .addScaledVector(this.camUp, -10)
      .addScaledVector(this.camForward, 16)
    focal.velPos
      .set(0, 0, 0)
      .addScaledVector(this.camRight, -dir * 320)
      .addScaledVector(this.camUp, -36)
      .addScaledVector(this.camForward, 56)
    focal.targetRot.set(focal.targetRot.x + 0.2, focal.targetRot.y - dir * 0.85, focal.targetRot.z + dir * 0.25)
    focal.velRot.set(0.4, -dir * 2.2, dir * 0.9)
    focal.targetScale *= 0.8
  }

  private getTargetTitleScale(viewportWidth: number): number {
    if (this.phase === 'shattered') return 0.92
    if (viewportWidth <= 760) return 0.74
    if (this.readingLayout === 'showcase') return 1
    return 0.45
  }

  private switchReadingEntry(entryIndex: number, dir: -1 | 1 = 1): void {
    if (this.phase !== 'reading') return
    this.clearHover()
    this.focalEntryIndex = entryIndex
    this.currentFocalId = this.nodes[entryIndex].id
    this.uniforms.uFocusCat.value.set(this.colorOf(this.currentFocalId))

    if (prefersReducedMotion()) {
      this.readingSwapState = null
      this.completeReadingFocalSwap(entryIndex, dir, true)
      this.uniforms.uFocusOpacity.value = 1
      this.blocksAnimating = true
      this.dirty = true
      this.emitStageShards()
      this.onPhaseChange?.('reading', this.currentFocalId)
      return
    }

    if (!this.readingSwapState) {
      this.readingSwapState = { phase: 'out', elapsed: 0, targetEntryIndex: entryIndex, dir }
      this.applyReadingOutMotion(dir)
    } else if (this.readingSwapState.phase === 'out') {
      this.readingSwapState.targetEntryIndex = entryIndex
      this.readingSwapState.dir = dir
    } else {
      const inRatio = Math.min(1, this.readingSwapState.elapsed / 0.26)
      this.readingSwapState = {
        phase: 'out',
        elapsed: (1 - inRatio) * 0.23,
        targetEntryIndex: entryIndex,
        dir,
      }
      this.applyReadingOutMotion(dir)
    }

    this.blocksAnimating = true
    this.dirty = true
    this.emitStageShards()
    this.onPhaseChange?.('reading', this.currentFocalId)
  }

  private completeReadingFocalSwap(targetEntryIndex: number, dir: -1 | 1 = 1, instant = false): void {
    const prevFocalIdx = this.focalBlockIndex
    const usedBlocks = new Set<number>()
    const nextFocalIdx = this.findBestBlockForEntry(targetEntryIndex, usedBlocks)
    usedBlocks.add(nextFocalIdx)

    if (prevFocalIdx >= 0 && prevFocalIdx !== nextFocalIdx) {
      const oldB = this.blocks[prevFocalIdx]
      oldB.role = 'scatter'
      oldB.shardSlot = -1
      oldB.restHidden = true
      oldB.mesh.visible = false
      oldB.mesh.material = this.matNormal
      oldB.scale = 1
      oldB.velScale = 0
    }

    for (const prevNb of this.neighborBlockMap.keys()) {
      if (prevNb === nextFocalIdx) continue
      const nb = this.blocks[prevNb]
      if (!nb) continue
      nb.role = 'scatter'
      nb.shardSlot = -1
      nb.restHidden = true
      nb.mesh.visible = false
      nb.mesh.material = this.matNormal
    }
    this.neighborBlockMap.clear()

    const savedPos = this.camera.position.clone()
    this.camera.position.copy(this.stageBaseCamPos)
    this.camera.lookAt(this.lookPoint)
    this.camera.updateMatrixWorld()
    this.computeCameraBasis()
    this.camera.position.copy(savedPos)
    this.camera.lookAt(this.lookPoint)
    this.camera.updateMatrixWorld()

    const STAGE_DIST = this.tuning.stageDistance
    const stageCenter = new THREE.Vector3().copy(this.stageBaseCamPos).addScaledVector(this.camForward, STAGE_DIST)
    const rect = this.container.getBoundingClientRect()
    const aspect = Math.max(0.5, rect.width / Math.max(1, rect.height))
    const visH = 2 * STAGE_DIST * Math.tan(THREE.MathUtils.degToRad(this.camera.fov * 0.5))
    const visW = visH * aspect
    const isNarrow = rect.width <= 680
    const editorialSlots: ReadonlyArray<[number, number, number]> = isNarrow
      ? [
          [-0.29, 0.25, 5],
          [0.29, 0.22, -5],
          [-0.27, -0.24, -7],
          [0.28, -0.25, 7],
          [-0.08, 0.35, -9],
          [0.10, -0.35, 3],
        ]
      : [
          [-0.31, 0.24, 6],
          [0.31, 0.22, -5],
          [-0.34, -0.21, -8],
          [0.32, -0.23, 8],
          [-0.14, -0.34, -10],
          [0.15, 0.33, -4],
        ]

    const focal = this.blocks[nextFocalIdx]
    const focalRadius = Math.max(7, focal.mesh.geometry.boundingSphere?.radius ?? 14)
    focal.entryIndex = targetEntryIndex
    focal.role = 'focal'
    focal.shardSlot = 0
    focal.restHidden = false
    focal.mesh.visible = true
    focal.mesh.material = this.matFocus
    focal.stagePos.copy(stageCenter)
    focal.stageRot.set(0.22, -0.3, 0.14)
    focal.stageScale = Math.max(0.48, Math.min(1.45, (isNarrow ? 10.6 : 13.8) / focalRadius))
    this.focalBlockIndex = nextFocalIdx

    const neighbors = (this.adjacency[targetEntryIndex] || []).slice(0, MAX_NEIGHBOR_SHARDS)
    const radScale = this.tuning.shatterRadius
    for (let slot = 0; slot < neighbors.length; slot++) {
      const nbEntry = neighbors[slot].to
      const nbIdx = this.findBestBlockForEntry(nbEntry, usedBlocks)
      usedBlocks.add(nbIdx)
      const nb = this.blocks[nbIdx]
      nb.entryIndex = nbEntry
      nb.role = 'neighbor'
      nb.shardSlot = slot
      nb.mesh.material = this.getShardMaterial(nbEntry)
      this.neighborBlockMap.set(nbIdx, nbEntry)

      const [fx, fy, fz] = editorialSlots[slot % editorialSlots.length]
      const jx = (((slot * 7) % 5) - 2) * 0.012
      const jy = (((slot * 11) % 5) - 2) * 0.012
      const rx = (fx + jx) * visW
      const ry = (fy + jy) * visH
      nb.stageOffsetR = rx
      nb.stageOffsetU = ry
      nb.stageOffsetZ = fz
      nb.stagePos
        .copy(stageCenter)
        .addScaledVector(this.camRight, rx * radScale)
        .addScaledVector(this.camUp, ry * radScale)
        .addScaledVector(this.camForward, fz)
      nb.stageRot.set((slot % 3) * 0.45 - 0.4, slot * 0.7 + 0.4, (slot % 2 ? 1 : -1) * 0.35)
      const nbRadius = Math.max(7, nb.mesh.geometry.boundingSphere?.radius ?? 14)
      nb.stageScale = Math.max(0.32, Math.min(0.92, (isNarrow ? 6.4 : 8.4) / nbRadius))
    }

    this.applyReadingStageLayout(true)

    if (instant) {
      focal.pos.copy(focal.targetPos)
      focal.rot.copy(focal.targetRot)
      focal.scale = focal.targetScale
      focal.velPos.set(0, 0, 0)
    } else {
      focal.pos
        .copy(focal.targetPos)
        .addScaledVector(this.camRight, dir * 88)
        .addScaledVector(this.camUp, 10)
        .addScaledVector(this.camForward, -16)
      focal.rot.set(focal.targetRot.x - 0.18, focal.targetRot.y + dir * 0.85, focal.targetRot.z - dir * 0.25)
      focal.scale = focal.targetScale * 0.8
      focal.velPos
        .set(0, 0, 0)
        .addScaledVector(this.camRight, -dir * 60)
        .addScaledVector(this.camUp, -8)
    }
    focal.velRot.set(0, 0, 0)
    focal.velScale = 0
  }

  private stepReadingSwap(dt: number): void {
    const state = this.readingSwapState
    if (!state) return
    state.elapsed += dt
    const OUT_DUR = 0.23
    const IN_DUR = 0.26

    if (state.phase === 'out') {
      const p = Math.min(1, state.elapsed / OUT_DUR)
      this.uniforms.uFocusOpacity.value = Math.max(0, 1 - Math.pow(p, 2.5))
      if (p >= 1) {
        this.completeReadingFocalSwap(state.targetEntryIndex, state.dir)
        this.uniforms.uFocusOpacity.value = 0
        this.readingSwapState = {
          phase: 'in',
          elapsed: 0,
          targetEntryIndex: state.targetEntryIndex,
          dir: state.dir,
        }
      }
      return
    }

    const p = Math.min(1, state.elapsed / IN_DUR)
    this.uniforms.uFocusOpacity.value = Math.min(1, p * 1.8)
    if (p >= 1) {
      this.uniforms.uFocusOpacity.value = 1
      this.readingSwapState = null
    }
  }

  private enterReading(): void {
    if (this.phase !== 'shattered' || !this.currentFocalId) return
    this.phase = 'reading'
    this.clearHover()
    this.offsetX.target = 0
    this.offsetY.target = 0
    // 保护期：进入第三幕的这一次手势抬起、以及紧随其后的轻点，都不应立刻退出阅读。
    this.readingGuardUntil = this.timer.getElapsed() + 0.6

    this.applyReadingStageLayout()

    this.blocksAnimating = true
    this.dirty = true
    this.emitStageShards()
    this.onPhaseChange?.('reading', this.currentFocalId)
  }

  exitReading(): void {
    if (this.phase !== 'reading') return
    if (this.readingSwapState) {
      if (this.readingSwapState.phase === 'out') {
        this.completeReadingFocalSwap(this.readingSwapState.targetEntryIndex, this.readingSwapState.dir, true)
      }
      this.readingSwapState = null
      this.uniforms.uFocusOpacity.value = 1
    }
    this.phase = 'shattered'
    this.clearHover()
    this.offsetX.target = 0
    this.offsetY.target = 0

    const now = this.timer.getElapsed()
    const focal = this.blocks[this.focalBlockIndex]
    if (focal) {
      focal.targetPos.copy(focal.stagePos)
      focal.targetRot.copy(focal.stageRot)
      focal.targetScale = focal.stageScale
      focal.delayUntil = now
      this.titleTargetPos.copy(focal.stagePos)
      this.titleScaleSpring.target = 0.92
    }

    for (const nbIdx of this.neighborBlockMap.keys()) {
      const nb = this.blocks[nbIdx]
      if (!nb) continue
      nb.mesh.visible = true
      nb.restHidden = false
      nb.targetPos.copy(nb.stagePos)
      nb.targetRot.copy(nb.stageRot)
      nb.targetScale = nb.stageScale
      nb.delayUntil = now + 0.015 + nb.shardSlot * 0.02
    }

    this.blocksAnimating = true
    this.dirty = true
    this.emitStageShards()
    this.onPhaseChange?.('shattered', this.currentFocalId)
  }

  reassemble(): void {
    if (this.phase === 'berg') return
    this.readingSwapState = null
    this.uniforms.uFocusOpacity.value = 1
    this.phase = 'berg'
    this.clearHover()
    this.focalBlockIndex = -1
    this.focalEntryIndex = -1
    this.currentFocalId = null
    this.neighborBlockMap.clear()
    this.restoreDefaultEntries()

    this.shatterSpring.target = 0
    this.offsetX.target = 0
    this.offsetY.target = 0

    const now = this.timer.getElapsed()
    for (let i = 0; i < this.blocks.length; i++) {
      const b = this.blocks[i]
      const cx = b.data.centroid[0]
      const cy = b.data.centroid[1]
      const cz = b.data.centroid[2]
      b.role = 'berg'
      b.shardSlot = -1
      b.restHidden = false
      b.mesh.visible = true
      b.mesh.material = this.matNormal
      b.targetPos.set(cx, cy, cz)
      b.targetRot.set(0, 0, 0)
      b.targetScale = 1

      const dx = cx - b.pos.x
      const dy = cy - b.pos.y
      const dz = cz - b.pos.z
      const dist = Math.hypot(dx, dy, dz)
      if (dist > 4) {
        const tx = -dz
        const tz = dx
        const tLen = Math.hypot(tx, tz) || 1
        const swirlSpeed = Math.min(280, dist * 0.56)
        b.velPos.set((tx / tLen) * swirlSpeed, dy * 0.24, (tz / tLen) * swirlSpeed)
        b.velRot.set(((i % 5) - 2) * 1.4, 2.2 + (i % 3) * 0.8, ((i % 3) - 1) * 1.4)
      } else {
        b.velPos.set(0, 0, 0)
        b.velRot.set(0, 0, 0)
      }
      b.velScale = 0

      const tierDelay = (7 - b.data.tierIndex) * 0.014
      const azimuthWave = (b.data.azimuth / (Math.PI * 2)) * 0.08
      b.delayUntil = now + tierDelay + azimuthWave
    }

    this.controls.enabled = true
    this.controls.enableZoom = this.orbitMode

    if (!this.orbitMode) {
      this.parallaxX.value = this.mouse.x * 0.032 * this.tuning.parallaxAmount
      this.parallaxX.target = this.mouse.x * 0.048 * this.tuning.parallaxAmount
      this.parallaxY.value = this.mouse.y * 3.2 * this.tuning.parallaxAmount
      this.parallaxY.target = this.mouse.y * 4.8 * this.tuning.parallaxAmount
      const pose = sampleDivePose(this.scrollSpring.value, this.parallaxX.target, this.parallaxY.target)
      this.flight.syncFromCurrent(this.camera.position, this.lookPoint)
      this.scratchVec.set(pose.cameraX, pose.cameraY, pose.cameraZ)
      this.scratchLook.set(pose.lookX, pose.lookY, pose.lookZ)
      this.flight.flyTo(this.scratchVec, this.scratchLook, { cfg: MOTION.springCamera })
    }

    this.blocksAnimating = true
    this.dirty = true
    this.onStageShardsChange?.([])
    this.onPhaseChange?.('berg', null)
  }

  setReadingLayout(layout: BergReadingLayout): void {
    if (this.readingLayout === layout) return
    this.readingLayout = layout
    if (this.phase === 'reading') {
      this.applyReadingStageLayout()
      this.blocksAnimating = true
      this.dirty = true
      this.emitStageShards()
    }
  }

  focusById(id: string | null, opts?: { preserveReading?: boolean; direction?: -1 | 1 }): boolean {
    if (!id) {
      this.reassemble()
      return true
    }
    const idx = this.indexById.get(id)
    if (idx === undefined) return false
    if (opts?.preserveReading && this.phase === 'reading') {
      if (this.currentFocalId === id) return true
      this.switchReadingEntry(idx, opts.direction ?? 1)
      return true
    }
    if (this.phase === 'shattered' && this.currentFocalId === id) {
      this.enterReading()
      return true
    }
    this.enterShattered(idx)
    return true
  }

  stepStageSelection(dir: StageDirection): string | null {
    if (this.phase !== 'shattered' || !this.container) return null
    const rect = this.container.getBoundingClientRect()
    const w = Math.max(1, rect.width)
    const h = Math.max(1, rect.height)
    const candidates: StageShardCandidate[] = []
    const idToBlock = new Map<string, number>()

    const addCandidate = (blockIdx: number, isFocal: boolean) => {
      if (blockIdx < 0 || blockIdx >= this.blocks.length) return
      const b = this.blocks[blockIdx]
      const nd = this.nodes[b.entryIndex]
      if (!nd) return
      b.mesh.getWorldPosition(this.scratchProj)
      this.scratchProj.project(this.camera)
      candidates.push({
        id: nd.id,
        x: (this.scratchProj.x * 0.5 + 0.5) * w,
        y: (-this.scratchProj.y * 0.5 + 0.5) * h,
        isFocal,
      })
      idToBlock.set(nd.id, blockIdx)
    }

    addCandidate(this.focalBlockIndex, true)
    for (const nbBlockIdx of this.neighborBlockMap.keys()) {
      addCandidate(nbBlockIdx, false)
    }

    const activeId =
      this.hoverBlockIndex >= 0
        ? this.nodes[this.blocks[this.hoverBlockIndex]?.entryIndex]?.id ?? this.currentFocalId
        : this.currentFocalId

    const nextId = pickNextStageShard(candidates, activeId, dir)
    if (!nextId) return null
    const targetBlock = idToBlock.get(nextId)
    if (targetBlock === undefined) return null
    this.setKeyboardHoveredBlock(targetBlock)
    return nextId
  }

  confirmStageSelection(): boolean {
    if (this.phase !== 'shattered') return false
    if (this.hoverBlockIndex >= 0 && this.neighborBlockMap.has(this.hoverBlockIndex)) {
      const nextEntry = this.neighborBlockMap.get(this.hoverBlockIndex)!
      this.enterShattered(nextEntry, this.hoverBlockIndex)
      return true
    }
    this.enterReading()
    return true
  }

  setOrbitMode(enabled: boolean): void {
    if (this.orbitMode === enabled) return
    this.orbitMode = enabled
    this.prefaceMode = false
    this.onOrbitModeChange?.(enabled)
    if (this.phase !== 'berg') {
      this.reassemble()
    }
    if (enabled) {
      this.flight.interrupt()
      this.currentBankAngle = 0
      this.camera.up.set(0, 1, 0)
      this.controls.target.copy(this.lookPoint)
      this.controls.enabled = true
      this.controls.enableRotate = true
      this.controls.enablePan = true
      this.controls.screenSpacePanning = true
      this.controls.enableZoom = true
      this.controls.update()
    } else {
      this.controls.enabled = true
      this.controls.enableZoom = false
      const nearest = progressForY(this.lookPoint.y)
      this.scrollSpring.value = nearest
      this.scrollSpring.target = nearest
      this.scrollSpring.velocity = 0
      const pose = sampleDivePose(nearest, this.parallaxX.value, this.parallaxY.value)
      this.flight.syncFromCurrent(this.camera.position, this.lookPoint)
      this.scratchVec.set(pose.cameraX, pose.cameraY, pose.cameraZ)
      this.scratchLook.set(pose.lookX, pose.lookY, pose.lookZ)
      this.flight.flyTo(this.scratchVec, this.scratchLook, { cfg: MOTION.springCamera })
    }
    this.dirty = true
  }

  private getPrefacePose(): { pos: THREE.Vector3; look: THREE.Vector3 } {
    const rect = this.container.getBoundingClientRect()
    const isStacked = rect.width <= 760
    const az = isStacked ? 1.25 : 1.42
    const rad = isStacked ? 560 : 534
    const camY = isStacked ? 66 : 30
    const pos = new THREE.Vector3(Math.cos(az) * rad, camY, Math.sin(az) * rad)
    const look = isStacked ? new THREE.Vector3(4, -56, 4) : new THREE.Vector3(132, 82, -14)
    return { pos, look }
  }

  setPrefaceMode(enabled: boolean): void {
    if (this.prefaceMode === enabled) return
    this.prefaceMode = enabled
    if (this.phase !== 'berg') {
      this.prefaceMode = false
      return
    }
    this.flight.syncFromCurrent(this.camera.position, this.lookPoint)
    if (enabled) {
      this.clearHover()
      this.setHeroHover(false)
      this.orbitMode = false
      this.onOrbitModeChange?.(false)
      // 保持 OrbitControls 指针追踪开启，拖拽时可直接接管自由视角而不丢首帧拖动
      this.controls.enabled = true
      this.controls.enableZoom = false
      const { pos, look } = this.getPrefacePose()
      this.flight.flyTo(pos, look, { cfg: MOTION.springPreface })
    } else {
      this.controls.enabled = true
      this.controls.enableZoom = this.orbitMode
      const pose = sampleDivePose(this.scrollSpring.value, this.parallaxX.value, this.parallaxY.value)
      this.scratchVec.set(pose.cameraX, pose.cameraY, pose.cameraZ)
      this.scratchLook.set(pose.lookX, pose.lookY, pose.lookZ)
      this.flight.flyTo(this.scratchVec, this.scratchLook, { cfg: MOTION.springPreface })
    }
    this.dirty = true
  }

  setSearchFilter(ids: ReadonlySet<string> | null): void {
    this.searchFilter = ids
    if (!ids || ids.size === 0 || this.phase !== 'berg') return
    for (let i = 0; i < this.nodes.length; i++) {
      if (ids.has(this.nodes[i].id)) {
        const tier = this.nodeTiers[i]
        if (!this.orbitMode) {
          this.scrollSpring.target = Math.max(0.08, Math.min(0.95, (tier + 0.5) / 8))
        }
        break
      }
    }
  }

  resetView(): void {
    if (this.phase !== 'berg') this.reassemble()
    this.prefaceMode = false
    this.orbitMode = false
    this.onOrbitModeChange?.(false)
    this.controls.enabled = true
    this.controls.enableZoom = false
    this.scrollSpring.target = 0
    const pose = sampleDivePose(0)
    this.flight.syncFromCurrent(this.camera.position, this.lookPoint)
    this.scratchVec.set(pose.cameraX, pose.cameraY, pose.cameraZ)
    this.scratchLook.set(pose.lookX, pose.lookY, pose.lookZ)
    this.flight.flyTo(this.scratchVec, this.scratchLook, { cfg: MOTION.springCamera })
    this.dirty = true
  }

  getParams(): BergTuningParams {
    return cloneBergParams(this.tuning)
  }

  applyParams(partial: Partial<BergTuningParams>): void {
    const prevRadius = this.tuning.shatterRadius
    const prevStageDist = this.tuning.stageDistance
    const prevSeam = this.tuning.seamGap
    const prevMorphKey = `${this.tuning.peakHeight}|${this.tuning.topRadius}|${this.tuning.keelMaxRadius}|${this.tuning.spireLean}|${this.tuning.cleavageDepth}`

    this.tuning = clampBergParams(partial, this.tuning)
    const t = this.tuning

    this.uniforms.uIceFrost.value.set(t.frostColor)
    this.uniforms.uIceBody.value.set(t.bodyColor)
    this.uniforms.uIceSlate.value.set(t.slateColor)
    this.uniforms.uIceRim.value.set(t.rimColor)
    this.uniforms.uWater.value.set(t.waterColor)
    this.uniforms.uWaterDeep.value.set(t.waterDeepColor)
    this.uniforms.uAbsorb.value = t.absorbRate
    this.uniforms.uWaterOpacity.value = t.waterOpacity
    this.uniforms.uFrostOffset.value = t.frostLineOffset
    this.uniforms.uFresnelPower.value = t.fresnelPower
    this.uniforms.uSubsurface.value = t.subsurfaceStrength
    this.uniforms.uClearcoat.value = t.clearcoatGloss
    this.uniforms.uCaustics.value = this.softwareRenderer ? 0 : t.causticsIntensity
    if (this.particleUniforms) {
      this.particleUniforms.uParticleOpacity.value = t.particleOpacity
    }

    const applyBlockMat = (m: THREE.MeshPhysicalMaterial, isNormal: boolean) => {
      m.roughness = isNormal ? t.roughness : Math.max(0.08, t.roughness - 0.1)
      m.metalness = t.metalness
      m.normalScale.set(t.normalStrength, t.normalStrength)
      const cc = Math.max(0, Math.min(1, t.clearcoatGloss * 0.78))
      m.clearcoat = isNormal ? cc : Math.max(cc, Math.min(1, t.clearcoatGloss * 0.92))
      m.clearcoatRoughness = Math.max(0.06, Math.min(0.45, 0.28 - t.clearcoatGloss * 0.14))
      m.envMapIntensity = isNormal ? t.envIntensity : Math.min(1.2, t.envIntensity + 0.18)
    }
    if (this.matNormal) applyBlockMat(this.matNormal, true)
    if (this.matHover) applyBlockMat(this.matHover, false)
    if (this.matFocus) applyBlockMat(this.matFocus, false)
    this.shardMats.forEach((m) => applyBlockMat(m, false))

    if (this.renderer) {
      this.renderer.toneMappingExposure = t.exposure
    }
    if (this.scene) {
      this.scene.environmentIntensity = t.envIntensity
    }
    if (this.controls) {
      this.controls.dampingFactor = t.orbitDamping
    }
    if (this.keyLight) {
      const az = THREE.MathUtils.degToRad(t.keyAzimuth)
      const el = THREE.MathUtils.degToRad(t.keyElevation)
      const dist = 380
      const horiz = Math.cos(el) * dist
      this.keyLight.position.set(Math.cos(az) * horiz, Math.sin(el) * dist, Math.sin(az) * horiz)
    }

    const shK = t.shatterStiffness
    this.springShatter = { stiffness: shK, damping: 2 * 0.941 * Math.sqrt(shK), mass: 1 }
    const stK = shK * (112 / 152)
    this.springStage = { stiffness: stK, damping: 2 * 0.997 * Math.sqrt(stK), mass: 1 }
    const asK = t.assembleStiffness
    this.springAssemble = { stiffness: asK, damping: 2 * Math.sqrt(asK), mass: 1 }

    const nextMorphKey = `${t.peakHeight}|${t.topRadius}|${t.keelMaxRadius}|${t.spireLean}|${t.cleavageDepth}`
    if (nextMorphKey !== prevMorphKey && this.blocks.length > 0) {
      this.scheduleMorphRebuild()
    }

    if (Math.abs(t.seamGap - prevSeam) > 1e-4) {
      this.blocksAnimating = true
    }

    if (
      this.phase === 'shattered' &&
      (Math.abs(t.shatterRadius - prevRadius) > 1e-4 || Math.abs(t.stageDistance - prevStageDist) > 1e-2)
    ) {
      this.refreshShatteredSpread()
    } else if (this.phase === 'reading' && Math.abs(t.stageDistance - prevStageDist) > 1e-2) {
      this.applyReadingStageLayout()
      this.blocksAnimating = true
    }

    if (this.scene && this.camera) {
      this.syncAtmosphere()
    }
    this.dirty = true
  }

  private scheduleMorphRebuild(): void {
    if (this.morphRebuildTimer) {
      window.clearTimeout(this.morphRebuildTimer)
    }
    this.morphRebuildTimer = window.setTimeout(() => {
      this.morphRebuildTimer = 0
      if (!this.disposed) this.rebuildBergMorphology()
    }, 95)
  }

  private rebuildBergMorphology(): void {
    if (this.disposed || !this.blocks.length) return
    const t = this.tuning
    const nextShape = createBergShape({
      peakHeight: t.peakHeight,
      topRadius: t.topRadius,
      keelMaxRadius: t.keelMaxRadius,
      spireLean: t.spireLean,
      cleavageDepth: t.cleavageDepth,
    })
    this.currentShape = nextShape
    const rawBlocks = buildBergBlocks(SEED, nextShape)
    const now = this.timer.getElapsed()
    const oldGeoSet = new Set<THREE.BufferGeometry>()
    const n = Math.min(this.blocks.length, rawBlocks.length)

    for (let i = 0; i < n; i++) {
      const b = this.blocks[i]
      const raw = rawBlocks[i]
      oldGeoSet.add(b.mesh.geometry)
      const newGeo = this.createBlockGeo(raw)
      b.mesh.geometry = newGeo
      this.trackedGeos.push(newGeo)
      b.data = raw

      const capsule = this.computeBlockCapsule(raw.positions)
      b.localAxisA.copy(capsule.a)
      b.localAxisB.copy(capsule.b)

      if (this.phase === 'berg' && b.role === 'berg') {
        b.targetPos.set(raw.centroid[0], raw.centroid[1], raw.centroid[2])
        b.delayUntil = now
      }
    }

    if (oldGeoSet.size > 0) {
      this.trackedGeos = this.trackedGeos.filter((g) => !oldGeoSet.has(g))
      oldGeoSet.forEach((g) => g.dispose())
    }

    this.blocksAnimating = true
    this.dirty = true
  }

  resetParams(): void {
    this.applyParams(DEFAULT_BERG_PARAMS)
  }

  private refreshShatteredSpread(): void {
    const savedPos = this.camera.position.clone()
    this.camera.position.copy(this.stageBaseCamPos)
    this.camera.lookAt(this.lookPoint)
    this.camera.updateMatrixWorld()
    this.computeCameraBasis()
    this.camera.position.copy(savedPos)
    this.camera.lookAt(this.lookPoint)
    this.camera.updateMatrixWorld()

    const stageDist = this.tuning.stageDistance
    const stageCenter = new THREE.Vector3().copy(this.stageBaseCamPos).addScaledVector(this.camForward, stageDist)
    const focal = this.blocks[this.focalBlockIndex]
    if (focal) {
      focal.targetPos.copy(stageCenter)
      focal.stagePos.copy(stageCenter)
    }

    const radScale = this.tuning.shatterRadius
    for (const nbIdx of this.neighborBlockMap.keys()) {
      const b = this.blocks[nbIdx]
      if (!b) continue
      b.targetPos
        .copy(stageCenter)
        .addScaledVector(this.camRight, b.stageOffsetR * radScale)
        .addScaledVector(this.camUp, b.stageOffsetU * radScale)
        .addScaledVector(this.camForward, b.stageOffsetZ)
      b.stagePos.copy(b.targetPos)
    }
    this.blocksAnimating = true
  }

  // ── 块面动力学步进 ──

  private stepBlocks(dt: number, elapsed: number, reduced: boolean): void {
    const anyHoverOrShard = this.phase !== 'berg' || this.hoverBlockIndex >= 0
    if (!this.blocksAnimating && !anyHoverOrShard) return

    let stillActive = false
    const cfg = this.phase === 'berg' ? this.springAssemble : this.springShatter
    const s = this.scratchSpring

    for (let i = 0; i < this.blocks.length; i++) {
      const b = this.blocks[i]
      if (b.restHidden && (b.role === 'scatter' || (this.phase === 'reading' && b.role === 'neighbor'))) continue

      // 悬停弹簧（仅常态悬浮或碎片悬浮触发微浮凸）
      if (reduced) {
        b.hoverSpring.value = b.hoverSpring.target
        b.hoverSpring.velocity = 0
      } else if (!isSpringSettled(b.hoverSpring, 1e-3) || b.hoverSpring.value !== b.hoverSpring.target) {
        stepSpring(b.hoverSpring, MOTION.springSnappy, dt)
        stillActive = true
      }

      if (!reduced && elapsed < b.delayUntil) {
        stillActive = true
        continue
      }

      const useCfg = b.role === 'focal' || b.role === 'neighbor' ? this.springStage : cfg

      // 位置 / 旋转 / 缩放三路临界阻尼弹簧
      if (reduced) {
        b.pos.copy(b.targetPos)
        b.velPos.set(0, 0, 0)
        b.rot.copy(b.targetRot)
        b.velRot.set(0, 0, 0)
        b.scale = b.targetScale
        b.velScale = 0
      } else {
        const stepVec = (cur: THREE.Vector3, vel: THREE.Vector3, tgt: THREE.Vector3) => {
          for (const axis of ['x', 'y', 'z'] as const) {
            if (Math.abs(cur[axis] - tgt[axis]) < 0.015 && Math.abs(vel[axis]) < 0.015) {
              cur[axis] = tgt[axis]
              vel[axis] = 0
              continue
            }
            s.value = cur[axis]
            s.velocity = vel[axis]
            s.target = tgt[axis]
            stepSpring(s, useCfg, dt)
            cur[axis] = s.value
            vel[axis] = s.velocity
            stillActive = true
          }
        }
        stepVec(b.pos, b.velPos, b.targetPos)
        stepVec(b.rot, b.velRot, b.targetRot)

        if (Math.abs(b.scale - b.targetScale) >= 1e-3 || Math.abs(b.velScale) >= 1e-3) {
          s.value = b.scale
          s.velocity = b.velScale
          s.target = b.targetScale
          stepSpring(s, useCfg, dt)
          b.scale = s.value
          b.velScale = s.velocity
          stillActive = true
        }
      }

      // 飞散离屏块稳定后隐去渲染以保持 120fps
      if (
        (b.role === 'scatter' || (this.phase === 'reading' && b.role === 'neighbor')) &&
        Math.abs(b.pos.x - b.targetPos.x) < 1 &&
        Math.abs(b.pos.y - b.targetPos.y) < 1 &&
        Math.abs(b.pos.z - b.targetPos.z) < 1
      ) {
        b.restHidden = true
        b.mesh.visible = false
        continue
      }

      // 写回网格矩阵
      const hBoost = b.hoverSpring.value
      const norm = b.data.outwardNormal
      let px = b.pos.x
      let py = b.pos.y
      let pz = b.pos.z

      if (this.phase === 'berg' && hBoost > 1e-3) {
        const lift = this.tuning.hoverLift
        px += norm[0] * hBoost * lift
        py += norm[1] * hBoost * lift
        pz += norm[2] * hBoost * lift
      } else if (this.phase !== 'berg' && hBoost > 1e-3) {
        const lift = this.tuning.hoverLift * 1.66
        px -= this.camForward.x * hBoost * lift
        py -= this.camForward.y * hBoost * lift
        pz -= this.camForward.z * hBoost * lift
      }

      // 碎裂态下的优雅微浮沉与缓慢自转
      let rx = b.rot.x
      let ry = b.rot.y
      let rz = b.rot.z
      if (!reduced && (b.role === 'focal' || (b.role === 'neighbor' && this.phase === 'shattered'))) {
        const fScale = this.tuning.floatAmplitude
        const fSpeed = this.tuning.floatSpeed
        const fTime = elapsed * fSpeed
        const floatAmp = (b.role === 'focal' ? 1.0 : 1.5) * fScale
        py += Math.sin(fTime * 0.85 + b.floatPhase) * floatAmp
        px += Math.cos(fTime * 0.62 + b.floatPhase) * (floatAmp * 0.42)
        ry += Math.sin(fTime * 0.42 + b.floatPhase) * (b.role === 'focal' ? 0.16 : 0.22) * fScale
        rx += Math.cos(fTime * 0.36 + b.floatPhase) * 0.1 * fScale
        stillActive = true
      }

      b.mesh.position.set(px, py, pz)
      this.scratchEuler.set(rx, ry, rz)
      b.mesh.quaternion.setFromEuler(this.scratchEuler)
      const seam = this.phase === 'berg' ? this.tuning.seamGap : 1
      const sc = b.scale * (1 + hBoost * (this.phase === 'berg' ? 0.03 : 0.18)) * seam
      b.mesh.scale.setScalar(sc)
    }

    if (this.phase !== 'berg') {
      if (reduced) {
        this.titlePos.copy(this.titleTargetPos)
        this.titleVel.set(0, 0, 0)
        this.titleScaleSpring.value = this.titleScaleSpring.target
        this.titleScaleSpring.velocity = 0
      } else {
        for (const axis of ['x', 'y', 'z'] as const) {
          if (Math.abs(this.titlePos[axis] - this.titleTargetPos[axis]) < 0.015 && Math.abs(this.titleVel[axis]) < 0.015) {
            this.titlePos[axis] = this.titleTargetPos[axis]
            this.titleVel[axis] = 0
          } else {
            s.value = this.titlePos[axis]
            s.velocity = this.titleVel[axis]
            s.target = this.titleTargetPos[axis]
            stepSpring(s, this.springStage, dt)
            this.titlePos[axis] = s.value
            this.titleVel[axis] = s.velocity
            stillActive = true
          }
        }
        if (
          Math.abs(this.titleScaleSpring.value - this.titleScaleSpring.target) >= 5e-4 ||
          Math.abs(this.titleScaleSpring.velocity) >= 5e-4
        ) {
          stepSpring(this.titleScaleSpring, this.springStage, dt)
          stillActive = true
        } else {
          this.titleScaleSpring.value = this.titleScaleSpring.target
          this.titleScaleSpring.velocity = 0
        }
      }
    }

    this.blocksAnimating = stillActive
    if (stillActive || anyHoverOrShard) this.dirty = true
  }

  // ── 精准几何块面射线拾取 ──

  private pickBlockAtMouse(): number {
    this.raycaster.setFromCamera(this.mouse, this.camera)
    this.intersections.length = 0
    this.raycaster.intersectObjects(this.blockMeshes, false, this.intersections)
    for (let i = 0; i < this.intersections.length; i++) {
      const idx = this.intersections[i].object.userData.blockIndex as number | undefined
      if (idx === undefined) continue
      const b = this.blocks[idx]
      if (this.phase === 'shattered' && b.role !== 'focal' && b.role !== 'neighbor') continue
      if (this.phase === 'reading' && b.role !== 'focal') continue
      return idx
    }

    // 第二/三幕：细长或侧向悬浮碎片额外提供沿主轴的胶囊碰撞箱，极大提升悬停与点击容错
    if (this.phase !== 'berg') {
      let bestIdx = -1
      let bestScore = Infinity
      const checkShard = (idx: number) => {
        if (idx < 0 || idx >= this.blocks.length) return
        const b = this.blocks[idx]
        if (!b.mesh.visible) return
        b.mesh.updateMatrixWorld()
        this.scratchSegA.copy(b.localAxisA).applyMatrix4(b.mesh.matrixWorld)
        this.scratchSegB.copy(b.localAxisB).applyMatrix4(b.mesh.matrixWorld)
        const dist = Math.sqrt(this.raycaster.ray.distanceSqToSegment(this.scratchSegA, this.scratchSegB))
        const hitRadius = b.role === 'focal' ? 6.6 : 5.4
        if (dist <= hitRadius) {
          const score = dist / hitRadius
          if (score < bestScore) {
            bestScore = score
            bestIdx = idx
          }
        }
      }
      checkShard(this.focalBlockIndex)
      if (this.phase === 'shattered') {
        for (const nbIdx of this.neighborBlockMap.keys()) {
          checkShard(nbIdx)
        }
      }
      return bestIdx
    }

    return -1
  }

  private projectBlockScreen(blockIdx: number): HoverScreenPos | null {
    if (blockIdx < 0 || !this.container) return null
    const rect = this.container.getBoundingClientRect()
    this.blocks[blockIdx].mesh.getWorldPosition(this.scratchProj)
    this.scratchProj.project(this.camera)
    if (this.scratchProj.z < -1 || this.scratchProj.z > 1) return null
    return {
      x: (this.scratchProj.x * 0.5 + 0.5) * rect.width,
      y: (-this.scratchProj.y * 0.5 + 0.5) * rect.height,
    }
  }

  private getShardMaterial(entryIndex: number): THREE.MeshPhysicalMaterial {
    const id = this.nodes[entryIndex]?.id || ''
    const hex = this.colorOf(id)
    let mat = this.shardMats.get(hex)
    if (!mat) {
      mat = createBlockMaterial(this.uniforms, this.iceMaps ?? undefined, 'shard', hex)
      mat.roughness = Math.max(0.08, this.tuning.roughness - 0.1)
      mat.metalness = this.tuning.metalness
      mat.normalScale.set(this.tuning.normalStrength, this.tuning.normalStrength)
      const cc = Math.max(0, Math.min(1, this.tuning.clearcoatGloss * 0.92))
      mat.clearcoat = cc
      mat.clearcoatRoughness = Math.max(0.06, Math.min(0.45, 0.28 - this.tuning.clearcoatGloss * 0.14))
      mat.envMapIntensity = Math.min(1.2, this.tuning.envIntensity + 0.18)
      this.shardMats.set(hex, mat)
      this.trackedMats.push(mat)
    }
    return mat
  }

  private clearHover(): void {
    this.keyboardHoverLock = false
    if (this.hoverBlockIndex >= 0) {
      const prev = this.blocks[this.hoverBlockIndex]
      prev.hoverSpring.target = 0
      prev.mesh.material =
        prev.role === 'focal'
          ? this.matFocus
          : prev.role === 'neighbor'
            ? this.getShardMaterial(prev.entryIndex)
            : this.matNormal
      this.blocksAnimating = true
      this.dirty = true
    }
    this.hoverBlockIndex = -1
    this.currentHoverId = null
    this.onHoverChange?.(null, null)
  }

  private setKeyboardHoveredBlock(blockIdx: number): void {
    if (blockIdx < 0 || blockIdx >= this.blocks.length) return
    const b = this.blocks[blockIdx]
    const entryId = this.nodes[b.entryIndex]?.id || null
    if (this.hoverBlockIndex !== blockIdx) {
      this.clearHover()
      this.hoverBlockIndex = blockIdx
      this.currentHoverId = entryId
      b.hoverSpring.target = 1
      if (entryId) this.uniforms.uHoverCat.value.set(this.colorOf(entryId))
      if (b.role !== 'focal') b.mesh.material = this.matHover
    }
    this.keyboardHoverLock = true
    this.onHoverChange?.(this.currentHoverId, this.projectBlockScreen(blockIdx))
    this.emitStageShards()
    this.blocksAnimating = true
    this.dirty = true
  }

  private setHeroHover(hovered: boolean): void {
    if (this.heroTitleHovered === hovered) return
    this.heroTitleHovered = hovered
    this.onHeroTitleHover?.(hovered)
  }

  private setHeroPressed(pressed: boolean): void {
    if (this.heroTitlePressed === pressed) return
    this.heroTitlePressed = pressed
    this.onHeroTitlePressChange?.(pressed)
  }

  private updateHover(clientX?: number, clientY?: number): void {
    if (!this.container) return
    const idx = this.pickBlockAtMouse()
    if (idx >= 0) {
      this.setHeroHover(false)
      const b = this.blocks[idx]
      const entryId = this.nodes[b.entryIndex]?.id || null
      if (this.hoverBlockIndex !== idx) {
        this.clearHover()
        this.hoverBlockIndex = idx
        this.currentHoverId = entryId
        b.hoverSpring.target = 1
        if (entryId) this.uniforms.uHoverCat.value.set(this.colorOf(entryId))
        if (b.role !== 'focal') b.mesh.material = this.matHover
        this.blocksAnimating = true
        this.dirty = true
      }
      this.onHoverChange?.(this.currentHoverId, this.projectBlockScreen(idx))
      this.container.style.cursor = 'pointer'
    } else {
      if (this.hoverBlockIndex >= 0) {
        this.clearHover()
      }
      const onTitle =
        this.phase === 'berg' &&
        clientX !== undefined &&
        clientY !== undefined &&
        Boolean(this.isPointOnHeroTitle?.(clientX, clientY))
      this.setHeroHover(onTitle)
      this.container.style.cursor = onTitle ? 'pointer' : this.phase === 'berg' ? 'grab' : 'default'
    }
  }

  // ── 氛围与视口同步 ──

  private syncAtmosphere(): void {
    const camY = this.camera.position.y
    const submerge = smoothstep(44, -62, camY)
    this.uniforms.uSubmerge.value = submerge
    if (Math.abs(submerge - this.lastSubmergeReported) > 0.004) {
      this.lastSubmergeReported = submerge
      this.onSubmergeChange?.(submerge)
    }

    const diveProgress =
      this.phase === 'berg' && !this.orbitMode
        ? this.scrollSpring.value
        : Math.max(0, Math.min(1, (54 - camY) / (54 + 344)))
    if (Math.abs(diveProgress - this.lastDiveReported) > 0.001) {
      this.lastDiveReported = diveProgress
      this.onDiveProgressChange?.(diveProgress)
    }

    // 碎裂态自动提升冰面照明；跨水面下潜期间光强、色温与水下雾效做宽幅渐进过渡
    const sh = this.shatterSpring.value
    const coldMix = submerge * (1 - sh)
    this.keyLight.intensity = this.tuning.keyIntensity * (1 - 0.42 * coldMix) + 0.26 * sh
    this.hemiLight.intensity = this.tuning.hemiIntensity * (1 - 0.28 * coldMix)
    this.rimLight.intensity = this.tuning.rimIntensity * (1 - 0.36 * coldMix) + 0.44 * sh
    this.underFillLight.intensity = this.tuning.underFillIntensity + 0.46 * submerge

    this.keyLight.color.set(this.tuning.frostColor).lerp(this.fogSkyColor.set('#FFF0E2'), 0.2)
    this.rimLight.color.set(this.tuning.rimColor).lerp(this.fogAbyssColor.set(this.tuning.waterColor), 0.16 * coldMix)
    this.underFillLight.color.set(this.tuning.waterColor).lerp(this.fogAbyssColor.set('#2B74B8'), 0.45)

    this.keyDirScratch
      .copy(this.keyLight.position)
      .normalize()
      .transformDirection(this.camera.matrixWorldInverse)
    this.uniforms.uKeyDirView.value.copy(this.keyDirScratch)

    this.fogSkyColor.set('#20344A').lerp(this.fogAbyssColor.set(this.tuning.waterColor), 0.25)
    this.fogAbyssColor.set(this.tuning.waterDeepColor).lerp(this.fogSkyColor, 0.14)
    this.fog.color.copy(this.fogSkyColor).lerp(this.fogAbyssColor, submerge)
    const baseFog = (0.00018 + submerge * 0.00192) * this.tuning.fogDensity
    this.fog.density = this.softwareRenderer ? 0 : baseFog * (1 - sh)
  }

  // ── 输入事件 ──

  private onWheel = (e: WheelEvent) => {
    if (this.disposed || this.phase !== 'berg') return
    if (this.prefaceMode) {
      this.setPrefaceMode(false)
      this.onPrefaceDismiss?.()
    }
    if (e.ctrlKey || e.metaKey) {
      if (!this.orbitMode) this.setOrbitMode(true)
      return
    }
    if (this.orbitMode) return
    e.preventDefault()
    if (this.flight.isFlying()) this.flight.interrupt()
    const delta = e.deltaMode === 1 ? e.deltaY * 32 : e.deltaMode === 2 ? e.deltaY * 320 : e.deltaY
    this.scrollSpring.target = Math.max(0, Math.min(1, this.scrollSpring.target + delta * WHEEL_SENSITIVITY))
    this.dirty = true
  }

  private onTouchStart = (e: TouchEvent) => {
    if (this.disposed) return
    if (this.phase === 'berg' && e.touches.length >= 2) {
      this.touchActive = false
      if (!this.orbitMode) this.setOrbitMode(true)
      return
    }
    if (e.touches.length !== 1) {
      this.touchActive = false
      return
    }
    this.touchStartX = e.touches[0].clientX
    this.touchStartY = e.touches[0].clientY
    this.touchLastY = e.touches[0].clientY
    this.touchActive = true
    this.touchMoved = false
  }

  private onTouchMove = (e: TouchEvent) => {
    if (this.disposed || !this.touchActive || e.touches.length !== 1) return
    const x = e.touches[0].clientX
    const y = e.touches[0].clientY
    // 无论哪个阶段都记录位移：第三幕据此区分「轻点退出」与「滑动阅读」，避免误触退出。
    if (Math.hypot(x - this.touchStartX, y - this.touchStartY) > 10) this.touchMoved = true
    if (this.orbitMode || this.phase !== 'berg') return
    const dxTotal = x - this.touchStartX
    const dyTotal = y - this.touchStartY
    if (Math.abs(dxTotal) > 10 && Math.abs(dxTotal) > Math.abs(dyTotal) * 1.15) {
      this.touchActive = false
      this.setOrbitMode(true)
      return
    }
    const dy = this.touchLastY - y
    this.touchLastY = y
    if (Math.abs(dy) > 1) {
      e.preventDefault()
      if (this.flight.isFlying()) this.flight.interrupt()
      this.scrollSpring.target = Math.max(0, Math.min(1, this.scrollSpring.target + dy * TOUCH_SENSITIVITY))
      this.dirty = true
    }
  }

  private onTouchEnd = () => {
    this.touchActive = false
  }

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
    if (this.phase === 'berg' && this.orbitMode && this.flight.isFlying()) {
      this.flight.interrupt()
    }
    if (
      this.phase === 'berg' &&
      e.button === 0 &&
      !this.orbitMode &&
      !this.prefaceMode &&
      this.pickBlockAtMouse() < 0 &&
      Boolean(this.isPointOnHeroTitle?.(e.clientX, e.clientY))
    ) {
      this.setHeroPressed(true)
    } else {
      this.setHeroPressed(false)
    }
    this.dirty = true
  }

  private onPointerMove = (e: PointerEvent) => {
    if (this.disposed || !this.container) return
    this.pointerInside = true
    this.updatePointerNdc(e)

    if (!this.isPointerDown && !this.coarsePointer) {
      const pScale = this.tuning.parallaxAmount
      if (this.phase === 'berg' && !this.orbitMode) {
        this.parallaxX.target = this.mouse.x * 0.048 * pScale
        this.parallaxY.target = this.mouse.y * 4.8 * pScale
        this.dirty = true
      } else if (this.phase !== 'berg') {
        this.parallaxX.target = this.mouse.x * 4.4 * pScale
        this.parallaxY.target = this.mouse.y * 2.8 * pScale
        this.dirty = true
      }
    }

    // 触屏（coarsePointer）的拖拽/旋转一律交给 onTouchMove 判定：
    // 单指纵向滑动是下潜，横向滑动才是旋转。若在这里用 5px 阈值抢先 setOrbitMode，
    // 会把纵向滑动也判成旋转，onTouchMove 又因 orbitMode 直接 return —— 手机上就再也下滚不了。
    if (
      this.isPointerDown &&
      !this.coarsePointer &&
      this.phase === 'berg' &&
      this.pointerDownPos.distanceTo(this._dragVec.set(e.clientX, e.clientY)) > 5
    ) {
      this.isDragging = true
      if (this.prefaceMode) {
        this.prefaceMode = false
        this.onPrefaceDismiss?.()
      }
      if (!this.orbitMode) {
        this.setOrbitMode(true)
      }
    }

    if (this.isDragging) {
      this.setHeroPressed(false)
      this.setHeroHover(false)
      this.clearHover()
      this.container.style.cursor = 'grabbing'
      return
    }
    if (this.coarsePointer) return
    if (this.hasPickPos && Math.abs(e.clientX - this.lastPickX) < 3 && Math.abs(e.clientY - this.lastPickY) < 3) return
    this.keyboardHoverLock = false
    this.lastPickX = e.clientX
    this.lastPickY = e.clientY
    this.hasPickPos = true
    this.nextHoverPickElapsed = this.timer.getElapsed() + HOVER_PICK_INTERVAL
    this.updateHover(e.clientX, e.clientY)
  }

  private onPointerUp = (e: PointerEvent) => {
    if (this.disposed) return
    this.updatePointerNdc(e)
    this.isPointerDown = false
    const wasPressed = this.heroTitlePressed
    this.setHeroPressed(false)
    if (this.isDragging) {
      this.isDragging = false
      this.container.style.cursor = this.phase === 'berg' ? 'grab' : 'default'
      return
    }
    if (e.button !== 0) return

    if (this.phase === 'berg' && this.prefaceMode) {
      this.setPrefaceMode(false)
      this.onPrefaceDismiss?.()
      return
    }

    const hitIdx = this.pickBlockAtMouse()
    if (this.phase === 'berg') {
      if (hitIdx >= 0) {
        this.setHeroHover(false)
        const entryIdx = this.blocks[hitIdx].entryIndex
        this.enterShattered(entryIdx, hitIdx)
      } else if (wasPressed || this.isPointOnHeroTitle?.(e.clientX, e.clientY)) {
        this.onHeroTitleClick?.()
      }
      return
    }

    if (this.phase === 'reading') {
      // 第三幕防误触：
      // 1) 进入后的保护期内忽略退出（手指抬起/惯性轻点最容易误判）；
      // 2) 触屏上滑动过（isDragging / touch 移动）不当作退出点击 —— 用户是在滑面板或翻页；
      // 3) 面板（z-index 高于 canvas）自己的点击不会走到这里，这里只处理点 canvas 空白区。
      if (this.timer.getElapsed() < this.readingGuardUntil) return
      // 触屏：滑动过（touchMoved）就不当退出点击；只有轻点 canvas 空白区才退出
      if (this.coarsePointer && (this.isDragging || this.touchMoved)) return
      this.exitReading()
      return
    }

    // 态二交互分流：中心碎片打开阅读，邻域碎片重解构，空白处重组回冰山
    if (hitIdx >= 0) {
      if (hitIdx === this.focalBlockIndex) {
        this.enterReading()
      } else if (this.neighborBlockMap.has(hitIdx)) {
        const nextEntry = this.neighborBlockMap.get(hitIdx)!
        this.enterShattered(nextEntry, hitIdx)
      }
    } else {
      this.reassemble()
    }
  }

  private onPointerLeave = () => {
    this.pointerInside = false
    this.isPointerDown = false
    this.isDragging = false
    this.parallaxX.target = 0
    this.parallaxY.target = 0
    this.setHeroPressed(false)
    this.setHeroHover(false)
    this.clearHover()
  }

  private onPointerCancel = () => {
    this.isPointerDown = false
    this.isDragging = false
    this.pointerDownPos.set(0, 0)
    this.onPointerLeave()
  }

  // ── 主渲染循环 ──

  private animate = () => {
    this.animationId = 0
    if (this.renderPaused || this.disposed) return
    this.timer.update()
    const elapsed = this.timer.getElapsed()
    const dt = Math.min(0.1, Math.max(0.001, elapsed - this.lastElapsed))
    this.lastElapsed = elapsed
    const reduced = prefersReducedMotion()

    if (!reduced && !this.softwareRenderer) {
      this.uniforms.uTime.value = elapsed
      this.waterTime += dt * this.tuning.waveSpeed
      this.uniforms.uWaterTime.value = this.waterTime
    }

    // 1) 滚轮下潜与碎裂混合系数弹簧
    let motionActive = false
    if (reduced) {
      if (this.shatterSpring.value !== this.shatterSpring.target) {
        this.shatterSpring.value = this.shatterSpring.target
        this.shatterSpring.velocity = 0
        this.dirty = true
      }
      if (this.offsetX.value !== this.offsetX.target || this.offsetY.value !== this.offsetY.target) {
        this.offsetX.value = this.offsetX.target
        this.offsetY.value = this.offsetY.target
        this.applyCameraViewOffset()
        this.dirty = true
      }
    } else {
      if (!isSpringSettled(this.shatterSpring, 1e-3) || this.shatterSpring.value !== this.shatterSpring.target) {
        stepSpring(this.shatterSpring, MOTION.spring, dt)
        motionActive = true
      }
      if (!isSpringSettled(this.offsetX, 0.05) || !isSpringSettled(this.offsetY, 0.05)) {
        stepSpring(this.offsetX, MOTION.spring, dt)
        stepSpring(this.offsetY, MOTION.spring, dt)
        this.applyCameraViewOffset()
        motionActive = true
      }
    }
    this.uniforms.uShatter.value = this.shatterSpring.value

    if (this.phase === 'berg' && !this.orbitMode) {
      if (reduced) {
        this.scrollSpring.value = this.scrollSpring.target
        this.scrollSpring.velocity = 0
        this.parallaxX.value = 0
        this.parallaxY.value = 0
      } else {
        if (!isSpringSettled(this.scrollSpring, 1e-4) || this.scrollSpring.value !== this.scrollSpring.target) {
          stepSpring(this.scrollSpring, MOTION.springScroll, dt)
          motionActive = true
        }
        if (!isSpringSettled(this.parallaxX, 1e-4) || this.parallaxX.value !== this.parallaxX.target) {
          stepSpring(this.parallaxX, MOTION.spring, dt)
          motionActive = true
        }
        if (!isSpringSettled(this.parallaxY, 1e-3) || this.parallaxY.value !== this.parallaxY.target) {
          stepSpring(this.parallaxY, MOTION.spring, dt)
          motionActive = true
        }
      }
    } else if (this.phase !== 'berg') {
      if (reduced) {
        this.stageCamSpring.value = 1
        this.stageCamSpring.velocity = 0
        this.parallaxX.value = 0
        this.parallaxY.value = 0
      } else {
        if (!isSpringSettled(this.stageCamSpring, 1e-4) || this.stageCamSpring.value !== this.stageCamSpring.target) {
          stepSpring(this.stageCamSpring, SPRING_STAGE_CAM, dt)
          motionActive = true
        }
        if (!isSpringSettled(this.parallaxX, 1e-3) || this.parallaxX.value !== this.parallaxX.target) {
          stepSpring(this.parallaxX, MOTION.springCamera, dt)
          motionActive = true
        }
        if (!isSpringSettled(this.parallaxY, 1e-3) || this.parallaxY.value !== this.parallaxY.target) {
          stepSpring(this.parallaxY, MOTION.springCamera, dt)
          motionActive = true
        }
      }
    }

    // 2) 相机位姿 + 电影机轨道动态 FOV 呼吸与微量横滚倾斜（Micro-Banking）
    const flying = this.flight.isFlying()
    let desiredFov: number = CAMERA.fov
    let desiredBank = 0
    if (this.phase !== 'berg') {
      const u = Math.max(0, Math.min(1, this.stageCamSpring.value))
      const arc = reduced ? 0 : Math.sin(u * Math.PI) * 9
      const breathX = reduced ? 0 : Math.sin(elapsed * 0.34) * 1.35
      const breathY = reduced ? 0 : Math.cos(elapsed * 0.26) * 0.85
      this.camera.position
        .lerpVectors(this.stageCamStartPos, this.stageBaseCamPos, u)
        .addScaledVector(this.stageBaseRight, arc + this.parallaxX.value + breathX)
        .addScaledVector(this.stageBaseUp, this.parallaxY.value + breathY)

      desiredBank = reduced ? 0 : Math.max(-0.024, Math.min(0.024, -this.parallaxX.value * 0.0042)) * this.tuning.bankAmount
      this.currentBankAngle += (desiredBank - this.currentBankAngle) * (1 - Math.exp(-7.5 * dt))
      if (Math.abs(this.currentBankAngle) > 1e-4) {
        this.scratchLook.subVectors(this.lookPoint, this.camera.position).normalize()
        this.scratchAxis.set(0, 1, 0).applyAxisAngle(this.scratchLook, this.currentBankAngle)
        this.camera.up.copy(this.scratchAxis)
      } else {
        this.camera.up.set(0, 1, 0)
      }
      this.camera.lookAt(this.lookPoint)
      desiredFov = 35.5
    } else if (flying) {
      this.camera.up.set(0, 1, 0)
      this.flight.update(dt, reduced)
      this.lookPoint.copy(this.flight.look)
      if (this.prefaceMode) desiredFov = 40.0
      if (!this.flight.isFlying()) {
        this.controls.target.copy(this.lookPoint)
        this.controls.enabled = !this.prefaceMode
        this.controls.enableZoom = this.orbitMode && !this.prefaceMode
        if (this.orbitMode && !this.prefaceMode) this.controls.update()
      }
      motionActive = true
    } else if (this.prefaceMode) {
      this.camera.up.set(0, 1, 0)
      const { pos, look } = this.getPrefacePose()
      this.computeCameraBasis()
      this.camera.position
        .copy(pos)
        .addScaledVector(this.camRight, this.parallaxX.value * 8)
        .addScaledVector(this.camUp, this.parallaxY.value * 0.6)
      this.lookPoint.copy(look)
      this.camera.lookAt(this.lookPoint)
      desiredFov = 40.0
    } else if (!this.orbitMode) {
      const pose = sampleDivePose(this.scrollSpring.value, this.parallaxX.value, this.parallaxY.value)
      this.camera.position.set(pose.cameraX, pose.cameraY, pose.cameraZ)
      this.lookPoint.set(pose.lookX, pose.lookY, pose.lookZ)
      desiredFov = pose.fov + (reduced ? 0 : Math.min(2.6, Math.abs(this.scrollSpring.velocity) * 7.2))
      desiredBank = (reduced
        ? 0
        : Math.max(-0.042, Math.min(0.042, this.scrollSpring.velocity * 0.085 - this.parallaxX.value * 0.35))) * this.tuning.bankAmount
      this.currentBankAngle += (desiredBank - this.currentBankAngle) * (1 - Math.exp(-8.5 * dt))
      if (Math.abs(this.currentBankAngle) > 1e-4) {
        this.scratchLook.subVectors(this.lookPoint, this.camera.position).normalize()
        this.scratchAxis.set(0, 1, 0).applyAxisAngle(this.scratchLook, this.currentBankAngle)
        this.camera.up.copy(this.scratchAxis)
      } else {
        this.camera.up.set(0, 1, 0)
      }
      this.camera.lookAt(this.lookPoint)
      this.controls.target.copy(this.lookPoint)
    } else {
      this.camera.up.set(0, 1, 0)
      if (this.controls.enabled) {
        const moved = this.controls.update()
        const adjusted = this.constrainCamera()
        if (moved || adjusted || this.isPointerDown) motionActive = true
      }
      this.lookPoint.copy(this.controls.target)
    }

    desiredFov = Math.max(18, Math.min(76, desiredFov + this.tuning.fovOffset))
    if (Math.abs(desiredFov - this.currentFov) > 0.015) {
      this.currentFov += (desiredFov - this.currentFov) * (reduced ? 1 : 1 - Math.exp(-9 * dt))
      this.camera.fov = this.currentFov
      this.camera.updateProjectionMatrix()
    }
    this.camera.updateMatrixWorld()

    // 3) 跨海平面大气与光照同步
    this.syncAtmosphere()

    // 3B) 整体形态参数平滑驱动（展宽/拔高/倾角/静谧自转，碎裂态自动归正避免舞台偏移）
    const isBerg = this.phase === 'berg'
    const tgtSX = isBerg ? this.tuning.bergWidthScale : 1
    const tgtSY = isBerg ? this.tuning.bergHeightScale : 1
    const tgtTiltX = isBerg ? THREE.MathUtils.degToRad(this.tuning.bergTiltX) : 0
    const tgtTiltZ = isBerg ? THREE.MathUtils.degToRad(this.tuning.bergTiltZ) : 0
    const kGroup = reduced ? 1 : 1 - Math.exp(-8.5 * dt)
    const dSX = tgtSX - this.blockGroup.scale.x
    const dSY = tgtSY - this.blockGroup.scale.y
    const dRX = tgtTiltX - this.blockGroup.rotation.x
    const dRZ = tgtTiltZ - this.blockGroup.rotation.z
    if (
      Math.abs(dSX) > 4e-4 ||
      Math.abs(dSY) > 4e-4 ||
      Math.abs(dRX) > 4e-4 ||
      Math.abs(dRZ) > 4e-4
    ) {
      this.blockGroup.scale.x += dSX * kGroup
      this.blockGroup.scale.y += dSY * kGroup
      this.blockGroup.scale.z += dSX * kGroup
      this.blockGroup.rotation.x += dRX * kGroup
      this.blockGroup.rotation.z += dRZ * kGroup
      motionActive = true
    } else {
      this.blockGroup.scale.set(tgtSX, tgtSY, tgtSX)
      this.blockGroup.rotation.x = tgtTiltX
      this.blockGroup.rotation.z = tgtTiltZ
    }

    if (isBerg && !reduced && Math.abs(this.tuning.autoDriftSpeed) > 1e-3 && !this.isDragging) {
      this.bergAutoYaw += dt * this.tuning.autoDriftSpeed * 0.28
      this.blockGroup.rotation.y = this.bergAutoYaw
      motionActive = true
    } else if (!isBerg && Math.abs(this.blockGroup.rotation.y) > 1e-4) {
      this.blockGroup.rotation.y += (0 - this.blockGroup.rotation.y) * kGroup
      this.bergAutoYaw = this.blockGroup.rotation.y
      motionActive = true
    }
    this.blockGroup.updateMatrixWorld()

    // 4) 块阵碎裂/悬停/归位物理步进 + 第三幕原位溶变
    if (this.readingSwapState) {
      this.stepReadingSwap(dt)
      motionActive = true
    }
    this.stepBlocks(dt, elapsed, reduced)

    // 5) 块面 hover 更新
    if (
      !this.coarsePointer &&
      this.pointerInside &&
      !this.isDragging &&
      !this.keyboardHoverLock &&
      elapsed >= this.nextHoverPickElapsed
    ) {
      this.nextHoverPickElapsed = elapsed + HOVER_PICK_INTERVAL
      this.updateHover(this.pointerPx.x + this.container.getBoundingClientRect().left, this.pointerPx.y + this.container.getBoundingClientRect().top)
    } else if (this.hoverBlockIndex >= 0) {
      this.onHoverChange?.(this.currentHoverId, this.projectBlockScreen(this.hoverBlockIndex))
    }

    // 5B) 海底单条游鱼彩蛋与 3D 几何气泡
    this.stepGeoBubbles(elapsed, reduced)
    if (this.abyssFishes.length > 0 && this.phase === 'berg') {
      for (let i = 0; i < this.abyssFishes.length; i++) {
        const f = this.abyssFishes[i]
        const ang = elapsed * f.speed + f.ang0
        f.mesh.position.set(
          Math.cos(ang) * f.orbitR,
          f.baseY + (reduced ? 0 : Math.sin(elapsed * f.bobFreq + f.phase) * f.bobAmp),
          Math.sin(ang) * f.orbitR,
        )
        f.mesh.rotation.y = (f.speed >= 0 ? Math.PI * 0.5 : -Math.PI * 0.5) - ang
      }
    }

    // 6) 碎裂舞台投影每个活跃碎片的屏幕坐标，使对应衬线文字紧贴其背后
    if (this.phase !== 'berg') {
      this.emitStageShards()
    }

    const particleMotion = !reduced && !this.softwareRenderer && this.phase === 'berg'
    const activeAnimations = motionActive || this.blocksAnimating || this.phase !== 'berg' || particleMotion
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
      if (!this.readyFired) {
        this.readyFired = true
        this.onReady()
        if (this.openingRevealPending) {
          this.openingRevealPending = false
          if (this.phase === 'berg' && !this.orbitMode && !this.prefaceMode && !prefersReducedMotion()) {
            const heroPose = sampleDivePose(0)
            this.flight.syncFromCurrent(this.camera.position, this.lookPoint)
            this.scratchVec.set(heroPose.cameraX, heroPose.cameraY, heroPose.cameraZ)
            this.scratchLook.set(heroPose.lookX, heroPose.lookY, heroPose.lookZ)
            this.flight.flyTo(this.scratchVec, this.scratchLook, {
              cfg: { stiffness: 29, damping: 11.4, mass: 1 },
            })
            this.dirty = true
          }
        }
      }
    }

    this.scheduleNextFrame()
  }

  private emitStageShards(): void {
    if (!this.onStageShardsChange || !this.container) return
    const rect = this.container.getBoundingClientRect()
    const w = Math.max(1, rect.width)
    const h = Math.max(1, rect.height)
    const out: StageShardProjection[] = []
    const reduced = prefersReducedMotion()
    const elapsed = this.timer.getElapsed()

    const pushShard = (blockIdx: number, isFocal: boolean) => {
      if (blockIdx < 0 || blockIdx >= this.blocks.length) return
      const b = this.blocks[blockIdx]
      const nd = isFocal && this.focalEntryIndex >= 0 ? this.nodes[this.focalEntryIndex] : this.nodes[b.entryIndex]
      if (!nd) return
      if (isFocal) {
        const isSeparatedReading = this.phase === 'reading' && (w <= 760 || this.readingLayout !== 'showcase')
        // 标题锚点与缩放由同一个 SPRING_STAGE 弹簧步进：同幕切换词条保持稳固，幕间及版面切换与主碎片同频滑移
        this.scratchProj.copy(this.titlePos)
        if (!reduced) {
          const floatMix = isSeparatedReading ? 0.3 : 1
          const fScale = this.tuning.floatAmplitude * floatMix
          const fTime = elapsed * this.tuning.floatSpeed
          this.scratchProj.y += Math.sin(fTime * 0.85 + this.stageTitleFloatPhase) * fScale
          this.scratchProj.x += Math.cos(fTime * 0.62 + this.stageTitleFloatPhase) * (fScale * 0.42)
        }
        this.scratchProj.applyMatrix4(this.blockGroup.matrixWorld)
      } else {
        b.mesh.getWorldPosition(this.scratchProj)
      }
      this.scratchProj.project(this.camera)
      if (this.scratchProj.z < -1 || this.scratchProj.z > 1) return
      const isSeparatedReading = this.phase === 'reading' && (w <= 760 || this.readingLayout !== 'showcase')
      const hoverBoost =
        isFocal && !isSeparatedReading ? (b.hoverSpring.value || 0) * (this.phase === 'shattered' ? 0.025 : 0.022) : 0
      out.push({
        id: nd.id,
        x: Math.round(((this.scratchProj.x * 0.5 + 0.5) * w) * 20) / 20,
        y: Math.round(((-this.scratchProj.y * 0.5 + 0.5) * h) * 20) / 20,
        scale: isFocal ? Math.round((this.titleScaleSpring.value + hoverBoost) * 10000) / 10000 : 1,
        isFocal,
        hovered: blockIdx === this.hoverBlockIndex,
      })
    }

    pushShard(this.focalBlockIndex, true)
    for (const nbBlockIdx of this.neighborBlockMap.keys()) {
      pushShard(nbBlockIdx, false)
    }
    this.onStageShardsChange(out)
  }

  private applyCameraViewOffset(): void {
    const rect = this.container.getBoundingClientRect()
    const w = Math.max(1, rect.width)
    const h = Math.max(1, rect.height)
    const ox = this.offsetX.value
    const oy = this.offsetY.value
    if (Math.abs(ox) > 0.1 || Math.abs(oy) > 0.1) {
      this.camera.setViewOffset(w, h, ox, oy, w, h)
    } else {
      this.camera.clearViewOffset()
    }
  }

  private constrainCamera(): boolean {
    let changed = false
    const pos = this.camera.position
    const target = this.controls.target
    const scaleY = Math.max(0.5, this.tuning.bergHeightScale)
    const scaleXZ = Math.max(0.5, this.tuning.bergWidthScale)

    // 允许自由模式平移目标点在合理海域与空域内游走，同时防止迷失到无边界虚空
    const minTargetY = (this.currentShape.floorY - 140) * scaleY
    const maxTargetY = (this.currentShape.peakY + 140) * scaleY
    if (target.y < minTargetY) {
      target.y = minTargetY
      changed = true
    } else if (target.y > maxTargetY) {
      target.y = maxTargetY
      changed = true
    }
    const targetHoriz = Math.hypot(target.x, target.z)
    if (targetHoriz > 420) {
      const k = 420 / targetHoriz
      target.x *= k
      target.z *= k
      changed = true
    }

    // 自由模式放开顶部俯瞰与海底仰视：仅在冰体纵向实体区间内防穿模，峰顶上方与龙骨下方可自由穿行极点
    const minWorldY = (this.currentShape.floorY - 240) * scaleY
    const maxWorldY = (this.currentShape.peakY + 340) * scaleY
    if (pos.y < minWorldY) {
      pos.y = minWorldY
      changed = true
    } else if (pos.y > maxWorldY) {
      pos.y = maxWorldY
      changed = true
    }

    const safeY = pos.y / scaleY
    const topFade = 1 - smoothstep(this.currentShape.peakY - 12, this.currentShape.peakY + 10, safeY)
    const botFade = smoothstep(this.currentShape.floorY - 10, this.currentShape.floorY + 12, safeY)
    const bodyMask = topFade * botFade
    if (bodyMask > 0.002) {
      const minR =
        (bergRadiusAt(safeY, this.currentShape) * scaleXZ + this.currentShape.clearance * 0.65) * bodyMask
      const r = Math.hypot(pos.x, pos.z)
      if (r < minR) {
        if (r < 1e-4) {
          pos.x = minR
        } else {
          const k = minR / r
          pos.x *= k
          pos.z *= k
        }
        changed = true
      }
    }

    const worldDist = pos.length()
    if (worldDist > 1550) {
      pos.multiplyScalar(1550 / worldDist)
      changed = true
    }

    return changed
  }

  private onResize = () => {
    if (this.disposed || !this.renderer) return
    const rect = this.container.getBoundingClientRect()
    const width = Math.max(1, rect.width)
    const height = Math.max(1, rect.height)
    const dpr = this.softwareRenderer
      ? 1
      : Math.min(window.devicePixelRatio || 1, this.coarsePointer ? 1.75 : 2)
    this.renderer.setPixelRatio(dpr)
    this.renderer.setSize(width, height)
    this.post.setSize(width, height)
    if (this.particleUniforms) this.particleUniforms.uPixelRatio.value = dpr
    this.camera.aspect = width / height
    this.camera.updateProjectionMatrix()
    if (this.phase === 'reading') {
      this.applyReadingStageLayout()
      this.blocksAnimating = true
    } else if (this.phase === 'berg' && this.prefaceMode) {
      const { pos, look } = this.getPrefacePose()
      this.flight.flyTo(pos, look, { cfg: MOTION.springCamera })
    }
    this.applyCameraViewOffset()
    this.dirty = true
  }

  private onContextLost = (e: Event) => {
    e.preventDefault()
    this.renderPaused = true
    this.clearScheduledFrame()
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
    this.clearScheduledFrame()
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
    if (this.morphRebuildTimer) {
      window.clearTimeout(this.morphRebuildTimer)
      this.morphRebuildTimer = 0
    }
    this.clearScheduledFrame()
    this.flight?.kill()
    window.removeEventListener('resize', this.onResize)
    this.resizeObserver?.disconnect()
    this.resizeObserver = null
    this.controls?.removeEventListener('change', this.markDirty)
    this.controls?.removeEventListener('start', this.onControlsStart)

    if (this.container) {
      this.container.removeEventListener('pointerdown', this.onPointerDown, { capture: true })
      this.container.removeEventListener('pointermove', this.onPointerMove)
      this.container.removeEventListener('pointerup', this.onPointerUp)
      this.container.removeEventListener('pointerleave', this.onPointerLeave)
      this.container.removeEventListener('pointercancel', this.onPointerCancel)
      this.container.removeEventListener('wheel', this.onWheel)
      this.container.removeEventListener('touchstart', this.onTouchStart)
      this.container.removeEventListener('touchmove', this.onTouchMove)
      this.container.removeEventListener('touchend', this.onTouchEnd)
    }
    if (this.renderer?.domElement) {
      this.renderer.domElement.removeEventListener('webglcontextlost', this.onContextLost)
      this.renderer.domElement.removeEventListener('webglcontextrestored', this.onContextRestored)
      if (this.renderer.domElement.parentElement === this.container) {
        this.container.removeChild(this.renderer.domElement)
      }
    }

    this.geoBubbleGroups.length = 0
    this.geoBubbleUniforms = null
    this.abyssFishes.length = 0
    this.trackedTextures.forEach((t) => t.dispose())
    this.trackedGeos.forEach((g) => g.dispose())
    this.trackedMats.forEach((m) => m.dispose())
    this.envRT?.dispose()
    this.post?.dispose()
    this.renderer?.dispose()
    this.scene?.clear()
    this.controls?.dispose()
  }
}

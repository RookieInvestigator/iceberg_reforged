import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import {
  buildBergAdjacency,
  decodeBergEdges,
  decodeBergNodes,
  type BergGraphPayload,
  type BergNode,
} from './bergGraph'
import { buildBergMesh } from './bergMesh'
import { BERG_SHAPE, bergRadiusAt, tierAtY } from './bergShape'
import {
  createBergUniforms,
  createIceMaterial,
  createSkyMaterial,
  createStarMaterial,
  createThreadMaterial,
  createWaterLineMaterial,
  type BergUniforms,
} from './materials'
import { MAX_POST_PIXEL_RATIO, createPostChain, type PostChain } from './postfx'
import { pickNode } from './picking'
import { CameraFlight } from './cameraFlight'
import { CAMERA, MOTION, POST, STAR, THREAD } from './theme'
import { createSpring, isSpringSettled, stepSpring, type SpringState } from './spring'
import { prefersReducedMotion } from '../motion'
import { reportError } from '../report'

/**
 * ════════════════════════════════════════════════════════════════════════
 *  BergScene —— 3D 冰山（对外 API 清单；界面层只依赖这里列出的东西）
 * ════════════════════════════════════════════════════════════════════════
 *
 * 【概念】一座冰山 + 一片词条星图。冰山是暗玻璃（容器），词条是发光的星（内容）：
 *   - 词条的深度 = 层级；水平位置 = 语义关联（构建期力导向算好，运行时只读）；
 *   - 聚焦一个词条 → 它的关联词条被点亮、丝线连上，其余淡出（邻域高亮）；
 *   - 相机只做一件事：绕冰山看；聚焦时沿最短弧线靠近并让出详情面板。
 *
 * 【构造】new BergScene(options: BergSceneOptions)
 *   container: HTMLElement                 画布容器（引擎自己创建并挂载 canvas）
 *   graph: BergGraphPayload                构建期产出的词条落位（data/berg-graph.json）
 *   colorOf: (id: string) => string        词条分类色（十六进制）
 *   onFocusChange: (id: string | null) => void   聚焦 / 退出聚焦（UI 与 URL 同步）
 *   onHoverChange?: (id: string | null) => void  hover 变化（UI 显示标题）
 *   onViewChange?: (view: BergView) => void      视角读数（约 8Hz，界面做深度标尺）
 *   onReady: () => void                    首帧渲染完成（隐藏 loading）
 *   onError: () => void                    WebGL 不可用 / 上下文丢失 / 渲染异常
 *   onContextRestored?: () => void         WebGL 上下文恢复
 *
 * 【方法】
 *   static supportsWebGL2(): boolean
 *   init(): void
 *   focusById(id: string | null): boolean  聚焦词条（null = 退出聚焦）
 *   setSearchFilter(ids: ReadonlySet<string> | null): void  搜索命中集合（null = 无搜索）
 *   resetView(): void                      回到初始机位
 *   pause(): void / resume(): void         页面隐藏 / keep-alive 失活时停渲染循环
 *   dispose(): void
 *
 * 【只读属性】
 *   focusedId: string | null
 *   nodeCount: number
 *
 * 【界面层需要知道的行为】
 *   - 指针交互由引擎自己处理：拖拽环绕 / 滚轮缩放 / 点击或 hover 聚焦；
 *   - 所有运镜都是弹簧：可打断、可连续衔接，不锁输入；
 *   - prefers-reduced-motion 下环境性持续动效全停、所有补间直落终值，
 *     但所有用户驱动的交互仍会出图；
 *   - 软件渲染（SwiftShader/llvmpipe）自动降档：DPR 锁 1、关闭 Bloom。
 * ════════════════════════════════════════════════════════════════════════
 */

export interface BergView {
  /** 相机高度（世界单位，> 0 在水面之上） */
  cameraY: number
  /** 注视点高度 */
  lookY: number
  /** 相机到注视点的距离 */
  distance: number
  /** 注视点所在层级（0-based） */
  tierIndex: number
}

export interface BergSceneOptions {
  container: HTMLElement
  graph: BergGraphPayload
  /** 词条 id → 分类色（十六进制）；缺省返回白色 */
  colorOf: (id: string) => string
  onFocusChange: (id: string | null) => void
  onHoverChange?: (id: string | null) => void
  onViewChange?: (view: BergView) => void
  onReady: () => void
  onError: () => void
  onContextRestored?: () => void
}

const SOFTWARE_RENDERER_RE = /SwiftShader|llvmpipe|Software|Microsoft Basic Render/i
/** 网格种子：固定值保证每次加载同一座冰山 */
const SEED = 20260801
/**
 * 初始机位（柱坐标）：远到能一眼看完「水上冰峰 + 水下龙骨」全貌
 * （冰体高 360：峰顶 +96 → 海床 −264；视场角 38° 下约需 560 的距离）。
 */
const HOME_RADIUS = 560
const HOME_HEIGHT = 24
const HOME_ANGLE = 0.92
/** 注视点：冰体垂直中点略偏下（主体是水下的六层） */
const HOME_LOOK_Y = -80
/** 开场推近的起点倍率（相对初始机位） */
const ESTABLISH_SCALE = 1.2
/** 空闲多久后开始极慢的环绕漂移（秒） */
const IDLE_ORBIT_DELAY = 10
const IDLE_ORBIT_SPEED = 0.28
/** hover 拾取节流（秒） */
const HOVER_PICK_INTERVAL = 1 / 24
/** 视角读数上报间隔（秒，约 8Hz） */
const VIEW_INTERVAL = 0.12
/** 节点状态变化的错峰延迟范围（秒）：20–40ms */
const STAGGER_MIN = 0.02
const STAGGER_STEP = 0.005
/** 丝线高亮最多多少个节点（shader 里是定长数组） */
const MAX_HIGHLIGHT = 24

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
    return this.currentFocusId
  }

  get nodeCount(): number {
    return this.nodes.length
  }

  private container: HTMLElement
  private colorOf: (id: string) => string
  private onFocusChange: (id: string | null) => void
  private onHoverChange?: (id: string | null) => void
  private onViewChange?: (view: BergView) => void
  private onReady: () => void
  private onError: () => void
  private onContextRestoredCb?: () => void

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
  private animationId = 0
  private renderPaused = false
  private disposed = false
  private dirty = true
  private readyFired = false
  /** 上一帧是否有动画在跑：结束后的下一帧必须再出一帧，保证终值被渲染 */
  private wasAnimating = false

  // 出图快照：相机 / 节点状态相对上次出图时不同即重绘
  private lastCamPos = new THREE.Vector3()
  private lastCamQuat = new THREE.Quaternion()
  private lastCamTarget = new THREE.Vector3()
  private lastCamAspect = 0
  private lastViewOffset = { enabled: false, x: 0, y: 0 }
  private lastNodeVersion = -1
  private nodeVersion = 0

  private nodes: BergNode[] = []
  private indexById = new Map<string, number>()
  private adjacency: Array<Array<{ to: number; w: number }>> = []
  private bergMesh!: THREE.Mesh

  // 节点实例缓冲
  private starState!: Float32Array
  private starStateAttr!: THREE.InstancedBufferAttribute
  private starTargets!: Float32Array
  private starVelocities!: Float32Array
  private starGate!: Float32Array
  private starMesh!: THREE.Mesh
  private nodesActive = false

  // 关联丝线
  private threadMaterial!: THREE.ShaderMaterial
  private threadLines!: THREE.LineSegments
  private focusBlend: SpringState = createSpring(0)
  private highlight = new Float32Array(MAX_HIGHLIGHT).fill(-1)

  private lookPoint = new THREE.Vector3()
  private homePos = new THREE.Vector3()
  private homeLook = new THREE.Vector3()

  private focusIndex = -1
  private currentFocusId: string | null = null
  private hoverIndex = -1
  private currentHoverId: string | null = null
  /** 当前聚焦词条的邻域（自己 + 关联词条） */
  private neighborSet = new Set<number>()
  /** 搜索命中集合（null = 没有搜索） */
  private searchFilter: ReadonlySet<string> | null = null

  private raycaster = new THREE.Raycaster()
  private mouse = new THREE.Vector2()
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
  private viewElapsed = 0

  private springScratch: SpringState = createSpring(0)
  private scratchVec = new THREE.Vector3()
  private scratchColor = new THREE.Color()

  // 资源追踪（dispose 时统一清理）
  private trackedGeos: THREE.BufferGeometry[] = []
  private trackedMats: THREE.Material[] = []

  constructor(options: BergSceneOptions) {
    this.container = options.container
    this.colorOf = options.colorOf
    this.onFocusChange = options.onFocusChange
    this.onHoverChange = options.onHoverChange
    this.onViewChange = options.onViewChange
    this.onReady = options.onReady
    this.onError = options.onError
    this.onContextRestoredCb = options.onContextRestored

    this.nodes = decodeBergNodes(options.graph)
    const edges = decodeBergEdges(options.graph, this.nodes.length)
    this.adjacency = buildBergAdjacency(edges, this.nodes.length)
    this.nodes.forEach((nd, i) => this.indexById.set(nd.id, i))
    this.edges = edges
  }

  private edges: ReturnType<typeof decodeBergEdges>

  private markDirty = () => {
    this.dirty = true
  }

  /** 相机 / 节点相对上次出图是否有变化（用户驱动的任何变化都靠它触发一次渲染） */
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
      this.lastNodeVersion !== this.nodeVersion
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
    this.renderer.toneMappingExposure = POST.exposure
    this.container.appendChild(this.renderer.domElement)
    this.renderer.domElement.addEventListener('webglcontextlost', this.onContextLost)
    this.renderer.domElement.addEventListener('webglcontextrestored', this.onContextRestored)

    this.scene = new THREE.Scene()

    this.camera = new THREE.PerspectiveCamera(CAMERA.fov, width / height, CAMERA.near, CAMERA.far)
    this.homePos.set(Math.cos(HOME_ANGLE) * HOME_RADIUS, HOME_HEIGHT, Math.sin(HOME_ANGLE) * HOME_RADIUS)
    this.homeLook.set(0, HOME_LOOK_Y, 0)
    this.camera.position.copy(this.homePos)

    this.controls = new OrbitControls(this.camera, this.renderer.domElement)
    this.controls.enableDamping = true
    this.controls.dampingFactor = 0.08
    this.controls.maxDistance = CAMERA.maxDistance
    this.controls.minDistance = CAMERA.minDistance
    this.controls.enablePan = false
    // 竖直方向留一点余量：能看到水下的龙骨，但不会钻到冰体正下方
    this.controls.minPolarAngle = 0.32
    this.controls.maxPolarAngle = Math.PI * 0.62
    this.controls.target.copy(this.homeLook)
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
    this.buildStars()
    this.buildThreads()

    this.post = createPostChain({
      renderer: this.renderer,
      scene: this.scene,
      camera: this.camera,
      width,
      height,
      pixelRatio: this.softwareRenderer ? 1 : Math.min(dpr, MAX_POST_PIXEL_RATIO),
      bloom: !this.softwareRenderer,
      bloomStrength: POST.bloomStrength,
      bloomRadius: POST.bloomRadius,
      bloomThreshold: POST.bloomThreshold,
    })
    this.updatePixelMetrics(height)

    // 开场分镜：从更远处缓慢推近，同时角度弹簧带一点视差
    this.lookPoint.copy(this.homeLook)
    this.flight.snapTo(this.homePos, this.homeLook)
    if (!prefersReducedMotion()) {
      this.scratchVec.copy(this.homePos).multiplyScalar(ESTABLISH_SCALE)
      this.scratchVec.y += 22
      this.flight.snapTo(this.scratchVec, this.homeLook)
      this.flight.flyTo(this.homePos, this.homeLook, { cfg: MOTION.springEstablish })
      this.flight.setParallax(-0.08)
      this.controls.enabled = false
    }
    this.container.style.cursor = 'grab'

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
    const geo = new THREE.SphereGeometry(2000, 32, 16)
    const mat = createSkyMaterial(this.uniforms)
    const sky = new THREE.Mesh(geo, mat)
    sky.frustumCulled = false
    sky.renderOrder = -10
    this.trackedGeos.push(geo)
    this.trackedMats.push(mat)
    this.scene.add(sky)
  }

  /**
   * 冰山：一整块连续的不规则多面体（低多边形 + 平面着色 + 特征棱发丝线）。
   * 水下龙骨与水上冰峰共用同一个网格、同一个材质；顶点由 bergMesh 按 bergShape
   * 的解析形体生成，棱线只画在相邻面夹角超过阈值的特征棱上。
   */
  private buildBerg(): void {
    const iceMaterial = createIceMaterial(this.uniforms)
    this.trackedMats.push(iceMaterial)

    const data = buildBergMesh(SEED)
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.Float32BufferAttribute(data.positions, 3))
    geo.setAttribute('aBary', new THREE.Float32BufferAttribute(data.bary, 3))
    geo.setAttribute('aEdge', new THREE.Float32BufferAttribute(data.edges, 3))
    geo.computeBoundingSphere()
    this.trackedGeos.push(geo)

    this.bergMesh = new THREE.Mesh(geo, iceMaterial)
    this.bergMesh.frustumCulled = false
    this.scene.add(this.bergMesh)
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

  /** 词条光点：单个实例化网格（屏幕空间恒定大小，按分类着色） */
  private buildStars(): void {
    const count = this.nodes.length
    const starMaterial = createStarMaterial(this.uniforms)
    this.trackedMats.push(starMaterial)

    const positions = new Float32Array(count * 3)
    const colors = new Float32Array(count * 3)
    const sizes = new Float32Array(count)
    this.starState = new Float32Array(count * 4)
    this.starTargets = new Float32Array(count * 3)
    this.starVelocities = new Float32Array(count * 3)
    this.starGate = new Float32Array(count)

    for (let i = 0; i < count; i++) {
      const nd = this.nodes[i]
      positions[i * 3] = nd.x
      positions[i * 3 + 1] = nd.y
      positions[i * 3 + 2] = nd.z
      sizes[i] = nd.w
      this.scratchColor.set(this.colorOf(nd.id))
      colors[i * 3] = this.scratchColor.r
      colors[i * 3 + 1] = this.scratchColor.g
      colors[i * 3 + 2] = this.scratchColor.b
    }

    const geo = new THREE.InstancedBufferGeometry()
    geo.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3))
    geo.setIndex([0, 1, 2, 0, 2, 3])
    geo.setAttribute('aPos', new THREE.InstancedBufferAttribute(positions, 3))
    geo.setAttribute('aColor', new THREE.InstancedBufferAttribute(colors, 3))
    geo.setAttribute('aSize', new THREE.InstancedBufferAttribute(sizes, 1))
    this.starStateAttr = new THREE.InstancedBufferAttribute(this.starState, 4)
    this.starStateAttr.setUsage(THREE.DynamicDrawUsage)
    geo.setAttribute('aState', this.starStateAttr)
    geo.instanceCount = count
    this.trackedGeos.push(geo)

    this.starMesh = new THREE.Mesh(geo, starMaterial)
    this.starMesh.frustumCulled = false
    this.starMesh.renderOrder = 10
    this.scene.add(this.starMesh)
  }

  /** 关联丝线：全部边一次 draw call；邻域高亮在 GPU 上按序号判定 */
  private buildThreads(): void {
    const edgeCount = this.edges.length
    const positions = new Float32Array(edgeCount * 6)
    const self = new Float32Array(edgeCount * 2)
    const other = new Float32Array(edgeCount * 2)
    const weight = new Float32Array(edgeCount * 2)

    let maxW = 1
    for (let i = 0; i < edgeCount; i++) if (this.edges[i].w > maxW) maxW = this.edges[i].w

    for (let i = 0; i < edgeCount; i++) {
      const e = this.edges[i]
      const a = this.nodes[e.a]
      const b = this.nodes[e.b]
      const o = i * 6
      positions[o] = a.x
      positions[o + 1] = a.y
      positions[o + 2] = a.z
      positions[o + 3] = b.x
      positions[o + 4] = b.y
      positions[o + 5] = b.z
      const w = Math.min(1, e.w / maxW)
      self[i * 2] = e.a
      other[i * 2] = e.b
      weight[i * 2] = w
      self[i * 2 + 1] = e.b
      other[i * 2 + 1] = e.a
      weight[i * 2 + 1] = w
    }

    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3))
    geo.setAttribute('aSelf', new THREE.BufferAttribute(self, 1))
    geo.setAttribute('aOther', new THREE.BufferAttribute(other, 1))
    geo.setAttribute('aWeight', new THREE.BufferAttribute(weight, 1))
    this.trackedGeos.push(geo)

    this.threadMaterial = createThreadMaterial(this.uniforms)
    this.threadMaterial.uniforms.uWebAlpha.value = THREAD.webAlpha
    this.threadMaterial.uniforms.uFocusAlpha.value = THREAD.focusAlpha
    this.threadMaterial.uniforms.uHighlight.value = this.highlight
    this.trackedMats.push(this.threadMaterial)

    this.threadLines = new THREE.LineSegments(geo, this.threadMaterial)
    this.threadLines.frustumCulled = false
    this.threadLines.renderOrder = 8
    this.scene.add(this.threadLines)
  }

  /** 像素度量：光点 / 水面线都按 CSS 像素取尺寸 */
  private updatePixelMetrics(height: number): void {
    const tanHalf = Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2))
    this.uniforms.uPixelScale.value = (2 * tanHalf) / Math.max(1, height)
    this.uniforms.uLinePx.value = Math.max(1, this.renderer.getPixelRatio())
  }

  // ── 节点状态（弹簧 + 错峰） ──

  /** 设置某个节点的 (hover, focus, dim) 目标；delay 为错峰延迟（秒） */
  private setNodeTarget(index: number, hover: number, focus: number, dim: number, delay = 0): void {
    const base = index * 3
    this.starTargets[base] = hover
    this.starTargets[base + 1] = focus
    this.starTargets[base + 2] = dim
    if (delay > 0) this.starGate[index] = this.timer.getElapsed() + delay
    this.nodesActive = true
  }

  private triggerRipple(index: number): void {
    if (prefersReducedMotion()) return
    this.starState[index * 4 + 3] = 0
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
    const state = this.starState
    const targets = this.starTargets
    const velocities = this.starVelocities
    const gate = this.starGate
    const count = this.nodes.length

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
      this.starStateAttr.needsUpdate = true
      this.nodeVersion++
      this.dirty = true
    }
    this.nodesActive = active
  }

  /** 丝线高亮：当前节点 + 它的关联节点（定长数组，GPU 上按序号匹配） */
  private setHighlight(center: number): void {
    let n = 0
    if (center >= 0) {
      this.highlight[n++] = center
      for (const to of this.neighborSet) {
        if (to === center) continue
        if (n >= MAX_HIGHLIGHT) break
        this.highlight[n++] = to
      }
    }
    for (let i = n; i < MAX_HIGHLIGHT; i++) this.highlight[i] = -1
    this.threadMaterial.uniforms.uHighlightCount.value = n
  }

  // ── 拾取与 hover ──

  private updateHover(): void {
    if (!this.container) return
    const rect = this.container.getBoundingClientRect()
    const index = pickNode(this.nodes, this.camera, this.mouse, rect, {
      radiusPx: this.coarsePointer ? STAR.pickRadiusCoarse : STAR.pickRadius,
      occluders: [this.bergMesh],
      raycaster: this.raycaster,
    })

    if (index >= 0) {
      if (this.hoverIndex !== index) {
        this.hoverOff()
        this.hoverIndex = index
        this.currentHoverId = this.nodes[index].id
        this.hoverOn(index)
        this.dirty = true
        this.onHoverChange?.(this.currentHoverId)
      }
      this.container.style.cursor = 'pointer'
    } else {
      if (this.hoverIndex >= 0) {
        this.hoverOff()
        this.dirty = true
        this.onHoverChange?.(null)
      }
      this.container.style.cursor = 'grab'
    }
  }

  /** hover 进入：只点亮 hover 通道；被隔离的节点暂时解除隔离（其余通道不动） */
  private hoverOn(index: number): void {
    const base = index * 3
    this.starTargets[base] = 1
    this.starGate[index] = 0
    if (this.focusIndex !== index) this.starTargets[base + 2] = 0
    this.nodesActive = true
    this.triggerRipple(index)
  }

  /** hover 离开：熄灭 hover，并恢复 focus isolation */
  private hoverOff(): void {
    const index = this.hoverIndex
    if (index >= 0) {
      const base = index * 3
      this.starTargets[base] = 0
      this.starGate[index] = 0
      if (this.focusIndex >= 0 && this.focusIndex !== index) this.starTargets[base + 2] = 1
      this.nodesActive = true
    }
    this.hoverIndex = -1
    this.currentHoverId = null
  }

  // ── 聚焦 / 退出 ──

  private focusNode(index: number): void {
    if (this.hoverIndex >= 0) {
      this.hoverOff()
      this.onHoverChange?.(null)
    }

    const nd = this.nodes[index]
    this.focusIndex = index
    this.currentFocusId = nd.id

    // 邻域高亮：当前词条 + 关联词条点亮，其余淡出（错峰 20–40ms）
    this.neighborSet = new Set<number>([index])
    for (const l of this.adjacency[index]) this.neighborSet.add(l.to)
    this.applyDimTargets()
    this.setHighlight(index)
    this.focusBlend.target = 1

    this.scratchVec.set(nd.x, nd.y, nd.z)
    this.flight.focus(this.scratchVec)
    this.dirty = true
    this.onFocusChange(nd.id)
  }

  private clearFocusState(): void {
    this.focusIndex = -1
    this.currentFocusId = null
    this.neighborSet = new Set<number>()
    this.hoverOff()
    this.applyDimTargets()
    this.setHighlight(-1)
    this.focusBlend.target = 0
  }

  private exitFocus(): void {
    if (this.currentFocusId === null && !this.flight.isFocusMode) return
    this.flight.exit()
    this.clearFocusState()
    this.dirty = true
    this.onFocusChange(null)
  }

  focusById(id: string | null): boolean {
    if (!id) {
      this.exitFocus()
      return true
    }
    if (id === this.currentFocusId) return true
    const index = this.indexById.get(id)
    if (index === undefined) return false
    this.focusNode(index)
    return true
  }

  /**
   * 搜索命中集合：命中的节点点亮、其余压暗（不改变相机，也不改变聚焦）。
   * `null` = 没有搜索（恢复全亮）。与 focus isolation 正交：两者都写 dim 通道，
   * 搜索只影响「没有聚焦」时的 dim 目标。
   */
  setSearchFilter(ids: ReadonlySet<string> | null): void {
    this.searchFilter = ids
    if (this.currentFocusId !== null) return
    this.applyDimTargets()
  }

  /** 按当前状态重写全部节点的 dim 目标（聚焦邻域 / 搜索命中 / 全亮） */
  private applyDimTargets(): void {
    const center = this.focusIndex
    const focused = center >= 0
    for (let i = 0; i < this.nodes.length; i++) {
      let dim = 0
      if (focused) dim = this.neighborSet.has(i) ? 0 : 1
      else if (this.searchFilter) dim = this.searchFilter.has(this.nodes[i].id) ? 0 : 1
      this.setNodeTarget(i, 0, i === center ? 1 : 0, dim, this.staggerDelay(i))
    }
    if (this.hoverIndex >= 0) this.starTargets[this.hoverIndex * 3 + 2] = 0
  }

  /** 回到初始机位（退出聚焦 + 飞回 home） */
  resetView(): void {
    if (this.currentFocusId !== null) {
      this.clearFocusState()
      this.onFocusChange(null)
    }
    this.flight.isFocusMode = false
    this.controls.enabled = false
    this.controls.autoRotate = false
    this.flight.flyTo(this.homePos, this.homeLook)
    this.dirty = true
  }

  // ── 视角读数 ──

  private emitView(): void {
    if (!this.onViewChange || !this.camera) return
    this.onViewChange({
      cameraY: this.camera.position.y,
      lookY: this.lookPoint.y,
      distance: this.camera.position.distanceTo(this.lookPoint),
      tierIndex: tierAtY(this.lookPoint.y),
    })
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
    this.controls.autoRotate = false
    // 不锁输入：飞行途中按下指针就把镜头交还给轨道控制器
    if (this.flight.isFlying()) {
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
      this.lastInteractionElapsed = this.timer.getElapsed()
    }
    if (this.isDragging) {
      if (this.hoverIndex >= 0) {
        this.hoverOff()
        this.onHoverChange?.(null)
        this.dirty = true
      }
      this.container.style.cursor = 'grabbing'
      return
    }
    if (this.coarsePointer) return
    this.updatePointerNdc(e)
    if (this.hasPickPos && Math.abs(e.clientX - this.lastPickX) < 4 && Math.abs(e.clientY - this.lastPickY) < 4) return
    this.lastPickX = e.clientX
    this.lastPickY = e.clientY
    this.hasPickPos = true
    this.nextHoverPickElapsed = this.timer.getElapsed() + HOVER_PICK_INTERVAL
    this.updateHover()
  }

  private onPointerUp = (e: PointerEvent) => {
    if (this.disposed) return
    this.updatePointerNdc(e)
    this.isPointerDown = false
    if (this.isDragging) {
      this.isDragging = false
      this.container.style.cursor = 'grab'
      return
    }
    const rect = this.container.getBoundingClientRect()
    const index = pickNode(this.nodes, this.camera, this.mouse, rect, {
      radiusPx: this.coarsePointer ? STAR.pickRadiusCoarse : STAR.pickRadius,
      occluders: [this.bergMesh],
      raycaster: this.raycaster,
    })
    if (index >= 0) {
      this.focusNode(index)
      return
    }
    if (this.currentFocusId === null) return
    this.exitFocus()
  }

  private onPointerLeave = () => {
    this.pointerInside = false
    this.isPointerDown = false
    this.isDragging = false
    if (this.hoverIndex >= 0) {
      this.hoverOff()
      this.onHoverChange?.(null)
      this.dirty = true
    }
    if (this.container) this.container.style.cursor = 'grab'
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

    // 1) 相机：飞行（establish / lockOn）> 轨道环绕
    const flying = this.flight.isFlying()
    if (flying || this.flight.isComposing()) {
      this.flight.update(dt, reduced)
      if (this.flight.isFlying()) {
        this.lookPoint.copy(this.flight.look)
      } else if (flying) {
        this.handOffCamera()
      }
    } else {
      if (this.controls.enabled) {
        this.controls.update()
        // 不穿模：相机不能钻进冰体
        this.constrainCamera()
      }
      this.lookPoint.copy(this.controls.target)
    }
    this.camera.updateMatrixWorld()

    this.uniforms.uProjInv.value.copy(this.camera.projectionMatrixInverse)
    this.uniforms.uCamWorld.value.copy(this.camera.matrixWorld)

    // 2) hover 拾取（节流到 24Hz）
    if (
      !this.coarsePointer &&
      this.pointerInside &&
      !this.isDragging &&
      elapsed >= this.nextHoverPickElapsed
    ) {
      this.nextHoverPickElapsed = elapsed + HOVER_PICK_INTERVAL
      this.updateHover()
    }

    // 3) 节点弹簧（hover / focus / 隔离 / 扩散环）
    this.updateNodes(dt, elapsed, reduced)

    // 4) 丝线高亮混合（弹簧：聚焦时底网压暗、邻域丝线亮起）
    const blend = this.focusBlend
    if (reduced) {
      if (blend.value !== blend.target || blend.velocity !== 0) {
        blend.value = blend.target
        blend.velocity = 0
        this.threadMaterial.uniforms.uFocusOn.value = blend.value
        this.dirty = true
      }
    } else if (!isSpringSettled(blend) || blend.value !== blend.target) {
      stepSpring(blend, MOTION.spring, dt)
      this.threadMaterial.uniforms.uFocusOn.value = blend.value
      this.dirty = true
    }

    // 5) 环境性持续动效（减弱动效下全停）
    if (!reduced) {
      this.uniforms.uTime.value = elapsed
      if (!this.flight.isFocusMode && !this.flight.isFlying() && !this.isPointerDown) {
        if (!this.controls.autoRotate && elapsed - this.lastInteractionElapsed > IDLE_ORBIT_DELAY) {
          this.controls.autoRotate = true
          this.controls.autoRotateSpeed = IDLE_ORBIT_SPEED
        }
      } else if (this.controls.autoRotate) {
        this.controls.autoRotate = false
      }
      this.dirty = true
    } else if (this.controls.autoRotate) {
      this.controls.autoRotate = false
    }

    // 6) 视角读数（约 8Hz）
    this.viewElapsed += dt
    if (this.viewElapsed >= VIEW_INTERVAL) {
      this.viewElapsed = 0
      this.emitView()
    }

    const activeAnimations =
      this.flight.isFlying() ||
      this.flight.isComposing() ||
      this.nodesActive ||
      !isSpringSettled(this.focusBlend)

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

  /** 镜头飞行结束：把相机交给轨道控制器 */
  private handOffCamera(): void {
    this.controls.target.copy(this.lookPoint)
    this.controls.enabled = true
    this.controls.update()
    this.dirty = true
  }

  /** 轨道环绕时把相机推到冰体之外（径向净空），并保证不会掉到海床之下 */
  private constrainCamera(): void {
    const pos = this.camera.position
    const minR = bergRadiusAt(pos.y) + BERG_SHAPE.clearance * 0.8
    const r = Math.hypot(pos.x, pos.z)
    if (r < minR) {
      const k = r < 1e-4 ? 1 : minR / r
      if (r < 1e-4) pos.x = minR
      else {
        pos.x *= k
        pos.z *= k
      }
      this.camera.lookAt(this.controls.target)
    }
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

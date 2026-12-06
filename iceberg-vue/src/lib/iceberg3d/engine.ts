import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js'
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js'
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js'
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js'
import { fromTo, isTweening, killAllTweens, killTweensOf, to } from './tween'
import type { IcebergData } from '../data'
import { NEW_MARK_WINDOW_DAYS } from '../filterStore'
import { mulberry32, ValueNoise3D, fbm } from './prng'
import { createGemMaterial, createIceMaterial } from './materials'
import { pickInstance, getInstanceWorldPos, type RingData, type PickHit } from './picking'
import { reportError } from '../report'
import { CameraFlight, type FocusState } from './cameraFlight'
import { DiveModeController, type DiveHud } from './diveMode'
import { prefersReducedMotion } from '../motion'

export type { FocusState } from './cameraFlight'
export type { DiveHud } from './diveMode'
export type Iceberg3DMode = 'cruise' | 'dive'

export interface EngineOptions {
  container: HTMLElement
  data: IcebergData
  mode?: Iceberg3DMode
  /** 聚焦状态变化（聚焦 / 退出聚焦），供 UI 与 URL 同步 */
  onFocusChange: (focus: FocusState | null) => void
  /** 深潜巡航 HUD 读数变化 */
  onDiveHud?: (hud: DiveHud) => void
  /** 首帧渲染完成（隐藏 loading） */
  onReady: () => void
  /** WebGL 不可用 / 上下文丢失 */
  onError: () => void
  /** WebGL 上下文恢复 */
  onContextRestored?: () => void
}

/** 冰色色调：分类色去饱和后与冰蓝混合，让宝石融入冰场氛围 */
const ICE_TINT = { r: 0.85, g: 0.9, b: 0.95 }
const SOFTWARE_RENDERER_RE = /SwiftShader|llvmpipe|Software|Microsoft Basic Render/i

/** 聚焦追踪目标：用全局词条实例身份持续更新光环世界位置。 */
interface FocusTarget {
  mesh: THREE.InstancedMesh
  id: number
}

function desaturate(hex: number): number {
  const r = ((hex >> 16) & 0xff) / 255
  const g = ((hex >> 8) & 0xff) / 255
  const b = (hex & 0xff) / 255
  const dr = Math.round((r * 0.2 + ICE_TINT.r * 0.8) * 255)
  const dg = Math.round((g * 0.2 + ICE_TINT.g * 0.8) * 255)
  const db = Math.round((b * 0.2 + ICE_TINT.b * 0.8) * 255)
  return (dr << 16) | (dg << 8) | db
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

function buildProceduralEnvMap(renderer: THREE.WebGLRenderer): THREE.WebGLRenderTarget | null {
  try {
    const pmrem = new THREE.PMREMGenerator(renderer)
    const envScene = new THREE.Scene()
    envScene.background = new THREE.Color(0x04101c)

    const hemi = new THREE.HemisphereLight(0xaad6f5, 0x05111c, 1.4)
    const warm = new THREE.DirectionalLight(0xffb36f, 1.1)
    warm.position.set(10, 14, 8)
    const cool = new THREE.DirectionalLight(0x7db5dc, 1.8)
    cool.position.set(-12, 4, -10)
    envScene.add(hemi, warm, cool)

    const skyGeo = new THREE.SphereGeometry(20, 12, 8)
    const skyMat = new THREE.MeshBasicMaterial({ color: 0x0b2c48, side: THREE.BackSide })
    envScene.add(new THREE.Mesh(skyGeo, skyMat))

    const target = pmrem.fromScene(envScene, 0.04)
    skyGeo.dispose()
    skyMat.dispose()
    envScene.clear()
    pmrem.dispose()
    return target
  } catch {
    return null
  }
}

/**
 * 3D 冰山引擎：单 WebGLRenderer 同时承载「轨道冰山（cruise）」与「深潜巡航（dive）」两种模式。
 */
export class Iceberg3DEngine {
  /** 布局种子：固定值保证每次加载布局一致 */
  private static readonly SEED = 20260801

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

  private renderer!: THREE.WebGLRenderer
  private scene!: THREE.Scene
  private camera!: THREE.PerspectiveCamera
  private controls!: OrbitControls
  private composer!: EffectComposer
  private envRenderTarget: THREE.WebGLRenderTarget | null = null
  private timer = new THREE.Timer()
  private lastElapsed = 0
  private flight!: CameraFlight
  private dive: DiveModeController | null = null
  private animationId = 0
  private renderPaused = false
  private disposed = false
  private dirty = true
  private introTweenActive = false
  /** 上一帧是否有补间在跑：补间结束后的下一帧必须再出一帧，保证终值被渲染 */
  private wasAnimating = false

  // 出图快照：相机 / 聚焦光环与上次出图时不同即重绘。
  // 脏标记按需渲染下，拖拽 / 缩放 / 聚焦补间终值 / resize 都靠它兜底，
  // 不会因为「没有补间动画」而永远不重绘。
  private lastCamPos = new THREE.Vector3()
  private lastCamQuat = new THREE.Quaternion()
  private lastCamTarget = new THREE.Vector3()
  private lastCamAspect = 0
  private lastViewOffset = { enabled: false, x: 0, y: 0 }
  private lastRingVisible = false
  private lastRingPos = new THREE.Vector3()
  private lastRingQuat = new THREE.Quaternion()
  private lastRingScale = 0

  private icebergGroup!: THREE.Group
  private rings: RingData[] = []

  private gemGeos: THREE.BufferGeometry[] = []
  private focusRing!: THREE.Group
  private focusScene!: THREE.Scene
  private iceDust!: THREE.Points
  private focusTargetMesh: FocusTarget | null = null
  private currentFocusInstance: PickHit | null = null
  private currentHoverInstance: PickHit | null = null
  private currentFocusItemId: string | null = null

  private raycaster = new THREE.Raycaster()
  private mouse = new THREE.Vector2()
  private needsPick = false
  private coarsePointer = false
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

  // 聚焦光环的 GSAP 动画目标
  private ringPosObj = { x: 0, y: 0, z: 0 }
  private ringScaleObj = { s: 0 }
  private ringPosAnimating = false
  private scratchColor = new THREE.Color()
  private scratchWorldPos = new THREE.Vector3()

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
  }

  private markDirty = () => {
    this.dirty = true
  }

  /** 相机 / 聚焦光环相对上次出图是否有变化（用户驱动的任何位移都靠它触发一次渲染） */
  private detectVisualChange(): void {
    const view = this.camera.view
    const viewEnabled = !!view && view.enabled
    const offsetX = view && view.enabled ? view.offsetX : 0
    const offsetY = view && view.enabled ? view.offsetY : 0
    if (
      this.lastCamPos.distanceToSquared(this.camera.position) > 1e-12 ||
      1 - Math.abs(this.lastCamQuat.dot(this.camera.quaternion)) > 1e-9 ||
      this.lastCamTarget.distanceToSquared(this.controls.target) > 1e-12 ||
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

  /** 出图后记录当前相机 / 光环状态，作为下一帧的脏判定基线 */
  private snapshotVisualState(): void {
    const view = this.camera.view
    const viewEnabled = !!view && view.enabled
    this.lastCamPos.copy(this.camera.position)
    this.lastCamQuat.copy(this.camera.quaternion)
    this.lastCamTarget.copy(this.controls.target)
    this.lastCamAspect = this.camera.aspect
    this.lastViewOffset.enabled = viewEnabled
    this.lastViewOffset.x = view && view.enabled ? view.offsetX : 0
    this.lastViewOffset.y = view && view.enabled ? view.offsetY : 0
    this.lastRingVisible = this.focusRing.visible
    this.lastRingPos.copy(this.focusRing.position)
    this.lastRingQuat.copy(this.focusRing.quaternion)
    this.lastRingScale = this.focusRing.scale.x
  }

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
      alpha: true,
      powerPreference: 'high-performance',
    })

    const softwareRenderer = isSoftwareWebGLRenderer(this.renderer)
    const dpr = softwareRenderer ? 1 : Math.min(window.devicePixelRatio || 1, this.coarsePointer ? 1.75 : 2)
    this.renderer.setPixelRatio(dpr)
    this.renderer.setSize(width, height)
    this.renderer.setClearColor(0x000000, 0)
    this.renderer.outputColorSpace = THREE.SRGBColorSpace
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping
    this.renderer.toneMappingExposure = 1.0
    this.container.appendChild(this.renderer.domElement)
    this.renderer.domElement.addEventListener('webglcontextlost', this.onContextLost)
    this.renderer.domElement.addEventListener('webglcontextrestored', this.onContextRestored)

    this.scene = new THREE.Scene()
    this.scene.background = null
    this.scene.fog = new THREE.FogExp2(0x04101c, 0.015)

    this.envRenderTarget = buildProceduralEnvMap(this.renderer)
    if (this.envRenderTarget) {
      this.scene.environment = this.envRenderTarget.texture
    }

    this.camera = new THREE.PerspectiveCamera(45, width / height, 0.1, 200)
    this.camera.position.set(12, 7, 18)

    this.controls = new OrbitControls(this.camera, this.renderer.domElement)
    this.controls.enableDamping = true
    this.controls.dampingFactor = 0.08
    this.controls.maxDistance = 80
    this.controls.minDistance = 2
    this.controls.enablePan = true
    this.controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.ROTATE }
    this.controls.addEventListener('change', this.markDirty)

    this.flight = new CameraFlight(this.camera, this.controls, this.container, () => this.measureCoveredHeight())

    // 入场镜头：从更远的深空缓慢推近到主体，增强电影感；reduced-motion 下直接到位
    if (!prefersReducedMotion() && this.mode === 'cruise') {
      const introFrom = new THREE.Vector3(18, 11, 26)
      this.introTweenActive = true
      fromTo(
        this.camera.position,
        { x: introFrom.x, y: introFrom.y, z: introFrom.z },
        {
          x: 12,
          y: 7,
          z: 18,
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

    const renderScene = new RenderPass(this.scene, this.camera)
    const outputPass = new OutputPass()

    this.composer = new EffectComposer(this.renderer)
    this.composer.addPass(renderScene)
    if (!softwareRenderer) {
      const bloomScale = this.coarsePointer ? 0.32 : 0.5
      const bloomPass = new UnrealBloomPass(
        new THREE.Vector2(Math.max(1, Math.floor(width * bloomScale)), Math.max(1, Math.floor(height * bloomScale))),
        0.2,
        0.5,
        0.55,
      )
      this.composer.addPass(bloomPass)
    }
    this.composer.addPass(outputPass)

    this.scene.add(new THREE.AmbientLight(0x0a2a4a, 1.0))
    const mainLight = new THREE.DirectionalLight(0xffb36f, 1.4)
    mainLight.position.set(10, 20, 10)
    this.scene.add(mainLight)
    const rimLight = new THREE.DirectionalLight(0x7db5dc, 3.5)
    rimLight.position.set(-15, 5, -20)
    this.scene.add(rimLight)

    this.buildIceberg()
    this.buildGems()
    this.buildFocusRing()
    this.buildStars()
    this.buildIceDust()

    if (this.mode === 'dive') {
      this.ensureDiveController(width, height)
      this.controls.enabled = false
      this.container.style.cursor = 'crosshair'
    } else {
      this.container.style.cursor = 'grab'
    }

    this.container.addEventListener('pointerdown', this.onPointerDown)
    this.container.addEventListener('pointermove', this.onPointerMove)
    this.container.addEventListener('pointerup', this.onPointerUp)
    this.container.addEventListener('pointerleave', this.onPointerLeave)
    this.container.addEventListener('pointercancel', this.onPointerCancel)
    window.addEventListener('resize', this.onResize)

    requestAnimationFrame(() => this.onReady())
    this.animate()
  }

  private ensureDiveController(width: number, height: number): DiveModeController {
    if (!this.dive) {
      this.dive = new DiveModeController({
        data: this.data,
        reducedMotion: prefersReducedMotion(),
        envMap: this.envRenderTarget?.texture ?? null,
        width: Math.max(1, width),
        height: Math.max(1, height),
        onFocusChange: (diveFocus) => {
          if (!diveFocus) {
            this.currentFocusItemId = null
            this.onFocusChange(null)
            return
          }
          this.currentFocusItemId = diveFocus.item.id
          this.onFocusChange({
            item: diveFocus.item,
            worldPos: this.scratchWorldPos,
            baseScale: 0.08,
            tierColor: diveFocus.tierColor,
          })
        },
        onHud: (hud) => {
          this.onDiveHud?.(hud)
        },
      })
    } else {
      this.dive.resize(Math.max(1, width), Math.max(1, height))
      this.dive.setReducedMotion(prefersReducedMotion())
    }
    return this.dive
  }

  setMode(nextMode: Iceberg3DMode): void {
    if (this.disposed || this.mode === nextMode) return

    const hadFocus = this.currentFocusItemId !== null
    this.flight?.exit()
    this.dive?.clearInput()
    if (this.dive && hadFocus) {
      this.dive.focusById(null)
    }

    this.focusTargetMesh = null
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

    this.mode = nextMode
    this.controls.enabled = nextMode === 'cruise'
    this.controls.autoRotate = false

    const rect = this.container.getBoundingClientRect()
    if (nextMode === 'dive') {
      this.ensureDiveController(rect.width, rect.height)
      this.container.style.cursor = 'crosshair'
    } else {
      this.container.style.cursor = 'grab'
    }
    // 模式切换必须出图（切回轨道模式后不能停在上一帧）
    this.dirty = true

    if (hadFocus) {
      this.onFocusChange(null)
    }
  }

  setDiveInput(patch: Partial<{ thrust: number; yaw: number; vertical: number }>): void {
    if (!this.dive) return
    if (patch.thrust !== undefined) this.dive.input.thrust = patch.thrust
    if (patch.yaw !== undefined) this.dive.input.yaw = patch.yaw
    if (patch.vertical !== undefined) this.dive.input.vertical = patch.vertical
  }

  clearDiveInput(): void {
    this.dive?.clearInput()
  }

  openSonar(): boolean {
    if (this.mode !== 'dive' || !this.dive) return false
    return this.dive.openSonar()
  }

  // ── 场景构建 ──

  /** 低多边形冰山：种子化 fbm 噪声做表面起伏（低频 + 高频两层），上下锥形 taper */
  private sculptIceberg(geometry: THREE.BufferGeometry, noise: ValueNoise3D) {
    const pos = geometry.attributes.position
    const v = new THREE.Vector3()
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i)
      const n = fbm(noise, v.x * 1.1, v.y * 1.3, v.z * 1.1, 3) * 0.22
      v.multiplyScalar(1 + n)

      const heightRatio = Math.abs(v.y) / 2.5
      const taper = Math.max(0, 1.2 - heightRatio * 1.1)
      if (v.y > 0) {
        v.x *= taper * 0.75
        v.z *= taper * 0.75
        v.y *= 1.8
      } else {
        v.x *= taper * 1.15
        v.z *= taper * 1.15
        v.y *= 4.5
      }
      pos.setXYZ(i, v.x, v.y, v.z)
    }
    geometry.computeVertexNormals()
  }

  private buildIceberg() {
    const rng = mulberry32(Iceberg3DEngine.SEED)
    const noise = new ValueNoise3D(Iceberg3DEngine.SEED ^ 0x1ce)
    this.icebergGroup = new THREE.Group()

    const iceMaterial = createIceMaterial()
    this.trackedMats.push(iceMaterial)

    const coreGeo = new THREE.IcosahedronGeometry(2.0, 2)
    this.trackedGeos.push(coreGeo)
    this.sculptIceberg(coreGeo, noise)

    const icePos = coreGeo.attributes.position
    let minY = Infinity, maxY = -Infinity
    for (let i = 0; i < icePos.count; i++) {
      const y = icePos.getY(i)
      if (y < minY) minY = y
      if (y > maxY) maxY = y
    }
    const iceSpan = (maxY - minY) || 1
    const iceColors = new Float32Array(icePos.count * 3)
    const cTop = new THREE.Color(0xbfd9f2)
    const cMid = new THREE.Color(0x0a5a99)
    const cBottom = new THREE.Color(0x020408)
    const tmpColor = new THREE.Color()
    for (let i = 0; i < icePos.count; i++) {
      const t = (icePos.getY(i) - minY) / iceSpan
      if (t < 0.45) tmpColor.copy(cBottom).lerp(cMid, t / 0.45)
      else tmpColor.copy(cMid).lerp(cTop, (t - 0.45) / 0.55)
      iceColors[i * 3] = tmpColor.r
      iceColors[i * 3 + 1] = tmpColor.g
      iceColors[i * 3 + 2] = tmpColor.b
    }
    coreGeo.setAttribute('color', new THREE.BufferAttribute(iceColors, 3))

    const coreMesh = new THREE.Mesh(coreGeo, iceMaterial)
    this.icebergGroup.add(coreMesh)

    for (let i = 0; i < 24; i++) {
      const size = 0.05 + rng() * 0.12
      const chunkGeo = new THREE.OctahedronGeometry(size, 0)
      this.trackedGeos.push(chunkGeo)
      const chunk = new THREE.Mesh(chunkGeo, iceMaterial)
      chunk.scale.set(1 + rng() * 0.5, 2 + rng() * 2.5, 1 + rng() * 0.5)
      const angle = rng() * Math.PI * 2
      const dist = 3.5 + rng() * 4.5
      const height = (rng() - 0.5) * 6.0
      chunk.position.set(Math.cos(angle) * dist, height, Math.sin(angle) * dist)
      chunk.rotation.set(rng() * Math.PI, rng() * Math.PI, rng() * Math.PI)
      chunk.userData = {
        rotSpeedX: (rng() - 0.5) * 0.002,
        rotSpeedY: (rng() - 0.5) * 0.002,
      }
      this.icebergGroup.add(chunk)
    }
    this.scene.add(this.icebergGroup)
  }

  /** 宝石轨道：每层一个 Group 绕 Y 轴旋转；每条词条 = 3 个共享几何 InstancedMesh 之一 + 1 个隐形命中球 */
  private buildGems() {
    const ringsGroup = new THREE.Group()
    ringsGroup.rotation.x = Math.PI * 0.1
    ringsGroup.rotation.z = -Math.PI * 0.05

    this.gemGeos.push(
      new THREE.OctahedronGeometry(1, 0),
      new THREE.DodecahedronGeometry(1, 0),
      new THREE.IcosahedronGeometry(1, 0),
    )
    this.gemGeos.forEach((g) => this.trackedGeos.push(g))

    const categoryColors: Record<string, number> = {}
    const saturatedCategoryColors: Record<string, number> = {}
    if (this.data.categoryColors) {
      for (const [cat, hex] of Object.entries(this.data.categoryColors)) {
        const rawColor = parseInt(hex.replace('#', ''), 16)
        categoryColors[cat] = desaturate(rawColor)
        saturatedCategoryColors[cat] = rawColor
      }
    }

    const tierOrder = this.data.tierOrder || Object.keys(this.data.tiers)

    const hitGeo = new THREE.SphereGeometry(0.5, 8, 8)
    this.trackedGeos.push(hitGeo)
    const hitMat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false })
    this.trackedMats.push(hitMat)

    const gemMat = createGemMaterial()
    this.trackedMats.push(gemMat)

    const defaultColor = new THREE.Color()
    const dummy = new THREE.Object3D()
    const rng = mulberry32(Iceberg3DEngine.SEED ^ 0x9e5)
    const newCutoff = Date.now() / 1000 - NEW_MARK_WINDOW_DAYS * 24 * 60 * 60

    tierOrder.forEach((tierName, ti) => {
      const items = this.data.tiers[tierName] || []
      const count = items.length
      if (count === 0) return

      const radius = 5.0 + ti * 2.8
      const baseScale = ti < 3 ? 0.09 : ti < 5 ? 0.07 : 0.06

      const orbitGroup = new THREE.Group()
      orbitGroup.userData = {
        rotateSpeed: (rng() > 0.5 ? 1 : -1) * (0.0007 + rng() * 0.0007) / (ti + 1),
      }

      const visibleMeshes = this.gemGeos.map((geo) => {
        const mesh = new THREE.InstancedMesh(geo, gemMat, count)
        orbitGroup.add(mesh)
        return mesh
      })
      const hiddenHitMesh = new THREE.InstancedMesh(hitGeo, hitMat, count)
      visibleMeshes.forEach((m) => this.trackedMeshes.push(m))
      this.trackedMeshes.push(hiddenHitMesh)

      const scales: number[] = []
      const colors: number[] = []
      const brightColors: number[] = []
      const newFlags: boolean[] = []
      const visibleItemIds: number[][] = [[], [], []]
      const geoCounts = [0, 0, 0]

      items.forEach((item, i) => {
        const angle = (i / count) * Math.PI * 2 + rng() * 0.15
        const yOffset = (rng() - 0.5) * 2.0
        const x = Math.cos(angle) * (radius + (rng() - 0.5) * 2.0)
        const z = Math.sin(angle) * (radius + (rng() - 0.5) * 2.0)

        const isNew = (item.modifiedAt || 0) >= newCutoff
        const catColor = categoryColors[item.category] || 0xffffff
        const brightColor = saturatedCategoryColors[item.category] || 0xffffff
        newFlags.push(isNew)
        colors.push(isNew ? brightColor : catColor)
        brightColors.push(brightColor)
        scales.push(baseScale)

        dummy.position.set(x, yOffset, z)
        dummy.rotation.set(rng() * Math.PI, rng() * Math.PI, rng() * Math.PI)
        dummy.scale.set(
          baseScale * (0.6 + rng() * 0.9),
          baseScale * (0.3 + rng() * 0.8),
          baseScale * (0.6 + rng() * 0.9),
        )
        dummy.updateMatrix()

        const geoIdx = i % 3
        const localIdx = geoCounts[geoIdx]
        visibleMeshes[geoIdx].setMatrixAt(localIdx, dummy.matrix)
        defaultColor.setHex(isNew ? brightColor : catColor)
        if (isNew) defaultColor.addScalar(1)
        visibleMeshes[geoIdx].setColorAt(localIdx, defaultColor)
        visibleItemIds[geoIdx][localIdx] = i
        geoCounts[geoIdx]++

        dummy.scale.setScalar(1.0)
        dummy.updateMatrix()
        hiddenHitMesh.setMatrixAt(i, dummy.matrix)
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

      orbitGroup.add(hiddenHitMesh)
      hiddenHitMesh.computeBoundingSphere()

      this.rings.push({
        hitMesh: hiddenHitMesh,
        items,
        group: orbitGroup,
        baseScales: scales,
        colors,
        brightColors,
        newFlags,
        visibleMeshes,
        visibleItemIds,
      })
      ringsGroup.add(orbitGroup)
    })
    this.scene.add(ringsGroup)
  }

  private buildFocusRing() {
    const group = new THREE.Group()
    const mat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.95,
      depthTest: false,
    })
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
    this.focusScene = new THREE.Scene()
    this.focusScene.add(this.focusRing)
  }

  private buildStars() {
    const count = this.coarsePointer ? 420 : 700
    const positions = new Float32Array(count * 3)
    const colors = new Float32Array(count * 3)
    const rng = mulberry32(Iceberg3DEngine.SEED ^ 0x5a7)
    const color = new THREE.Color()

    for (let i = 0; i < count; i++) {
      const theta = rng() * Math.PI * 2
      const phi = Math.acos(2 * rng() - 1)
      const r = 70 + rng() * 60
      positions[i * 3] = r * Math.sin(phi) * Math.cos(theta)
      positions[i * 3 + 1] = r * Math.cos(phi)
      positions[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta)

      const warm = rng() < 0.08
      if (warm) color.setHex(0xffb36f)
      else color.setHex(rng() < 0.5 ? 0xbfd9f2 : 0xffffff)
      const brightness = 0.5 + rng() * 0.5
      colors[i * 3] = color.r * brightness
      colors[i * 3 + 1] = color.g * brightness
      colors[i * 3 + 2] = color.b * brightness
    }

    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3))
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3))
    const mat = new THREE.PointsMaterial({
      size: 0.18,
      vertexColors: true,
      transparent: true,
      opacity: 0.85,
      sizeAttenuation: true,
      depthWrite: false,
      fog: false,
    })
    const stars = new THREE.Points(geo, mat)
    stars.frustumCulled = false
    this.trackedGeos.push(geo)
    this.trackedMats.push(mat)
    this.scene.add(stars)
  }

  private buildIceDust() {
    const count = this.coarsePointer ? 180 : 320
    const positions = new Float32Array(count * 3)
    const colors = new Float32Array(count * 3)
    const rng = mulberry32(Iceberg3DEngine.SEED ^ 0x3c1)
    const color = new THREE.Color()

    for (let i = 0; i < count; i++) {
      const theta = rng() * Math.PI * 2
      const phi = Math.acos(2 * rng() - 1)
      const r = 4 + rng() * 14
      positions[i * 3] = r * Math.sin(phi) * Math.cos(theta)
      positions[i * 3 + 1] = r * Math.cos(phi) * 0.7
      positions[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta)

      const warm = rng() < 0.06
      if (warm) color.setHex(0xffb36f)
      else color.setHex(rng() < 0.6 ? 0xbfd9f2 : 0xffffff)
      const brightness = 0.35 + rng() * 0.45
      colors[i * 3] = color.r * brightness
      colors[i * 3 + 1] = color.g * brightness
      colors[i * 3 + 2] = color.b * brightness
    }

    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3))
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3))
    const mat = new THREE.PointsMaterial({
      size: 0.06,
      vertexColors: true,
      transparent: true,
      opacity: 0.55,
      sizeAttenuation: true,
      depthWrite: false,
      fog: false,
    })
    this.iceDust = new THREE.Points(geo, mat)
    this.iceDust.frustumCulled = false
    this.trackedGeos.push(geo)
    this.trackedMats.push(mat)
    this.scene.add(this.iceDust)
  }

  // ── 拾取与高亮 ──

  private updateHover() {
    if (!this.container || this.mode !== 'cruise') return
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
      this.container.style.cursor = this.flight.isFocusMode ? 'pointer' : 'grab'
    }
  }

  private setInstanceHoverColor(hit: PickHit, active: boolean) {
    const isFocused =
      this.currentFocusInstance?.mesh === hit.mesh && this.currentFocusInstance.id === hit.id
    const highlighted = active || isFocused
    const mapData = this.rings.find((ring) => ring.hitMesh === hit.mesh)
    if (!mapData) return
    const geometryIndex = hit.id % 3
    const localIndex = Math.floor(hit.id / 3)
    const mesh = mapData.visibleMeshes[geometryIndex]
    this.scratchColor.setHex(highlighted ? hit.brightColor : hit.color)
    if (highlighted) {
      this.scratchColor.offsetHSL(0, 0.16, 0.05).addScalar(2)
    } else if (mapData.newFlags[hit.id]) {
      this.scratchColor.addScalar(1)
    }
    mesh.setColorAt(localIndex, this.scratchColor)
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
  }

  private unhighlight() {
    if (this.currentHoverInstance) this.setInstanceHoverColor(this.currentHoverInstance, false)
  }

  // ── 聚焦 / 退出 ──

  private focusFromPick(hit: PickHit) {
    const mapData = this.rings.find((r) => r.hitMesh === hit.mesh)!
    if (this.currentHoverInstance) {
      this.unhighlight()
      this.currentHoverInstance = null
    }
    if (this.currentFocusInstance) {
      const previousFocus = this.currentFocusInstance
      this.currentFocusInstance = null
      this.setInstanceHoverColor(previousFocus, false)
    }
    this.currentFocusInstance = hit
    this.setInstanceHoverColor(hit, true)

    mapData.group.updateMatrixWorld(true)
    const worldPos = getInstanceWorldPos(hit.mesh, hit.id, mapData.group)

    this.focusTargetMesh = { mesh: hit.mesh, id: hit.id }
    this.showFocusRing(worldPos, mapData.baseScales[hit.id])

    const focus: FocusState = {
      item: mapData.items[hit.id],
      worldPos,
      baseScale: mapData.baseScales[hit.id],
      tierColor: hit.color || 0xffffff,
    }
    this.currentFocusItemId = focus.item.id
    this.controls.autoRotate = false
    this.flight.focus(focus)
    this.dirty = true
    this.onFocusChange(focus)
  }

  private showFocusRing(worldPos: THREE.Vector3, baseScale: number) {
    const wasVisible = this.focusRing.visible
    const oldPos = this.focusRing.position.clone()
    this.focusRing.userData.baseScale = baseScale
    this.focusRing.visible = true
    this.focusRing.quaternion.copy(this.camera.quaternion)

    const targetScale = baseScale * 4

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
      this.focusRing.position.set(worldPos.x, worldPos.y, worldPos.z)
      this.ringPosAnimating = false
      this.ringScaleObj.s = targetScale
      this.focusRing.scale.setScalar(targetScale)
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

    this.ringScaleObj.s = wasVisible ? this.focusRing.scale.x : 0
    to(this.ringScaleObj, {
      s: targetScale,
      duration: wasVisible ? 0.35 : 0.55,
      ease: wasVisible ? 'power2.out' : 'back.out(1.4)',
      onUpdate: () => {
        this.focusRing.scale.setScalar(this.ringScaleObj.s)
        this.dirty = true
      },
      onComplete: () => {
        this.dirty = true
      },
    })
  }

  private exitFocus() {
    if (!this.flight.isFocusMode) return
    this.flight.exit()
    this.focusTargetMesh = null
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
      this.ringScaleObj.s = this.focusRing.scale.x
      to(this.ringScaleObj, {
        s: 0,
        duration: 0.3,
        ease: 'power2.in',
        onUpdate: () => {
          this.focusRing.scale.setScalar(this.ringScaleObj.s)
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
  }

  focusById(id: string | null): boolean {
    if (this.mode === 'dive') {
      if (!this.dive) return false
      return this.dive.focusById(id)
    }
    if (!id) {
      this.exitFocus()
      return true
    }
    if (id === this.currentFocusItemId) return true
    for (const ring of this.rings) {
      const idx = ring.items.findIndex((item) => item.id === id)
      if (idx >= 0) {
        this.focusFromPick({
          mesh: ring.hitMesh,
          id: idx,
          color: ring.colors[idx],
          brightColor: ring.brightColors[idx],
        })
        return true
      }
    }
    return false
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
      this.dive?.cancelFlight()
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
    if (this.mode === 'dive') {
      if (!this.coarsePointer) {
        this.updatePointerNdc(e)
        this.dive?.setHoverNdc(this.mouse.x, this.mouse.y)
      }
      return
    }
    if (this.isDragging) {
      this.unhighlight()
      this.currentHoverInstance = null
      this.container.style.cursor = this.flight.isFocusMode ? 'pointer' : 'grab'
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
    if (this.mode === 'dive') {
      if (!this.dive?.pickAtNdc(this.mouse.x, this.mouse.y) && this.currentFocusItemId) {
        this.dive?.focusById(null)
      }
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
    } else if (this.flight.isFocusMode && !this.flight.isFlying()) {
      this.exitFocus()
    }
  }

  private onPointerLeave = () => {
    this.pointerInside = false
    this.isPointerDown = false
    this.isDragging = false
    this.needsPick = false
    if (this.mode === 'dive') {
      this.dive?.setHoverNdc(null, null)
      return
    }
    if (this.currentHoverInstance) {
      this.unhighlight()
      this.currentHoverInstance = null
      this.dirty = true
    }
    if (this.container) this.container.style.cursor = this.flight.isFocusMode ? 'pointer' : 'grab'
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

    if (this.mode === 'dive' && this.dive) {
      this.dive.update(dt)
      try {
        this.renderer.render(this.dive.scene, this.dive.camera)
      } catch (error) {
        this.renderPaused = true
        reportError('iceberg3d', error, { phase: 'dive-render-loop' })
        this.onError()
        return
      }
      this.animationId = requestAnimationFrame(this.animate)
      return
    }

    const reduced = prefersReducedMotion()

    if (
      this.needsPick ||
      (!this.coarsePointer && this.pointerInside && !this.isDragging && elapsed >= this.nextHoverPickElapsed)
    ) {
      this.needsPick = false
      this.nextHoverPickElapsed = elapsed + 1 / 20
      this.updateHover()
    }

    if (!this.flight.isFocusMode) {
      if (!this.controls.autoRotate && elapsed - this.lastInteractionElapsed > 6 && !reduced) {
        this.controls.autoRotate = true
        this.controls.autoRotateSpeed = 0.4
      }
    } else if (this.controls.autoRotate) {
      this.controls.autoRotate = false
    }

    if (this.controls.enabled && !this.flight.isFlying()) {
      this.controls.update()
      this.flight.applyFocusRoll()
    }

    if (!reduced) {
      this.icebergGroup.rotation.y = elapsed * 0.002
      this.icebergGroup.position.y = Math.sin(elapsed * 0.3) * 0.1

      for (let i = 1; i < this.icebergGroup.children.length; i++) {
        const chunk = this.icebergGroup.children[i]
        chunk.rotation.x += chunk.userData.rotSpeedX
        chunk.rotation.y += chunk.userData.rotSpeedY
      }

      const ringSpeedFactor = this.flight.isFocusMode ? 0.15 : 1
      for (const ring of this.rings) {
        ring.group.rotation.y += ring.group.userData.rotateSpeed * ringSpeedFactor
      }
      if (this.iceDust) this.iceDust.rotation.y += 0.0003 * ringSpeedFactor
      this.dirty = true
    }

    const target = this.focusTargetMesh
    if (this.focusRing.visible && target) {
      if (!this.ringPosAnimating && !isTweening(this.ringPosObj)) {
        const mapData = this.rings.find((r) => r.hitMesh === target.mesh)
        if (mapData) {
          mapData.group.updateMatrixWorld(true)
          this.focusRing.position.copy(getInstanceWorldPos(target.mesh, target.id, mapData.group, this.scratchWorldPos))
        }
      }
      this.focusRing.quaternion.copy(this.camera.quaternion)
      if (!isTweening(this.ringScaleObj)) {
        this.focusRing.scale.setScalar(((this.focusRing.userData.baseScale as number) || 0.07) * 4)
      }
    }

    const activeTweens =
      this.flight.isFlying() ||
      this.ringPosAnimating ||
      isTweening(this.ringPosObj) ||
      isTweening(this.ringScaleObj) ||
      this.introTweenActive

    // 用户驱动的任何状态变化（拖拽 / 缩放 / 聚焦补间终值 / resize）都兜底成一次重绘
    this.detectVisualChange()

    // 补间刚结束的那一帧也必须出图：终值由补间回调写入，但回调不一定都置 dirty
    const shouldRender = this.dirty || activeTweens || this.wasAnimating
    this.wasAnimating = activeTweens

    if (shouldRender) {
      this.dirty = false
      try {
        this.composer.render()
      } catch (error) {
        this.renderPaused = true
        reportError('iceberg3d', error, { phase: 'render-loop' })
        this.onError()
        return
      }

      if (this.focusRing.visible) {
        this.renderer.autoClear = false
        this.renderer.render(this.focusScene, this.camera)
        this.renderer.autoClear = true
      }

      this.snapshotVisualState()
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
    this.composer.setSize(width, height)
    this.camera.aspect = width / height
    this.camera.updateProjectionMatrix()
    this.flight.restoreFocusComposition()
    this.dive?.resize(width, height)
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
    this.dive?.dispose()
    this.dive = null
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

    this.envRenderTarget?.dispose()
    this.envRenderTarget = null
    this.trackedMeshes.forEach((m) => m.dispose())
    this.trackedGeos.forEach((g) => g.dispose())
    this.trackedMats.forEach((m) => m.dispose())
    this.renderer?.dispose()
    this.composer?.dispose()
    this.scene?.clear()
    this.controls?.dispose()
  }
}

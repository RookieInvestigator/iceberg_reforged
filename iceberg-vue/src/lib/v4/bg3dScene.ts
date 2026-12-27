import * as THREE from 'three'
import { buildBergBlocks } from '../iceberg3d/bergBlocks'
import { BERG_SHAPE, bergRadiusAt, smoothstep } from '../iceberg3d/bergShape'
import {
  createBergUniforms,
  createBlockMaterial,
  createIceMaps,
  createWaterPlaneMaterial,
} from '../iceberg3d/materials'
import { mulberry32 } from '../iceberg3d/prng'
import { CAMERA } from '../iceberg3d/theme'

/**
 * 实验版 3D 背景专用跟手曲线：
 * 整页从山巅下潜至幽渊采用线性 1:1 进度（去除 smoothstep 在首尾段的迟滞感），
 * 全程精准绕行 1 整圈（2π = 360°），滚轮每推动一格冰山都立刻同步旋转与下潜。
 */
function sampleBgDivePose(progress: number, parallaxAzimuth = 0, parallaxY = 0) {
  const p = Math.max(0, Math.min(1, progress))

  // 线性 1:1 绕行 1 整圈（0.88 rad -> 0.88 + 2π），起滚与收尾都同样跟手
  const azimuth = 0.88 + p * Math.PI * 2 + parallaxAzimuth
  const rawY = 92 - p * 432 + parallaxY
  const cameraY = Math.min(BERG_SHAPE.maxY - 6, Math.max(BERG_SHAPE.minY + 18, rawY))

  const lookY = 74 - p * 428
  const lookX = Math.sin(p * Math.PI) * -10
  const lookZ = Math.cos(p * Math.PI) * 6

  // 适度收近机位（430 -> 368），让冰山纵向位移与轮廓旋转在词条墙后清晰可感
  const baseRadius = 432 - Math.sin(p * Math.PI) * 28 - p * 62
  const minSafeRadius = bergRadiusAt(cameraY) + BERG_SHAPE.clearance + 36
  const radius = Math.max(minSafeRadius, baseRadius)
  const fov = 40.5 - p * 3.0

  return {
    cameraX: Math.cos(azimuth) * radius,
    cameraY,
    cameraZ: Math.sin(azimuth) * radius,
    lookX,
    lookY,
    lookZ,
    fov,
  }
}

export interface Bg3DFrameState {
  diveProgress: number
  submerge: number
}

export interface Bg3DController {
  setScrollDepth: (depth: number) => void
  setPointer: (nx: number, ny: number) => void
  setUltra: (ultra: boolean) => void
  setPaused: (paused: boolean) => void
  resize: (width: number, height: number) => void
  dispose: () => void
}

const SEED = 20260801
const SOFTWARE_RENDERER_RE = /SwiftShader|llvmpipe|softpipe|Software|Microsoft Basic Render/i

function detectSoftwareGl(renderer: THREE.WebGLRenderer): boolean {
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

/**
 * 将 440 枚现成 3D 冰山雕塑造块合批为单次 Draw Call 静态几何（保留完整 aRestPos / aRestNorm），
 * 在呈现与 /3d 路由完全一致雕塑细节的同时，避免抢占词条墙滚屏帧率。
 */
function buildMergedBergGeometry(): THREE.BufferGeometry {
  const blocks = buildBergBlocks(SEED, BERG_SHAPE)
  let totalFloats3 = 0
  let totalFloats2 = 0
  for (let i = 0; i < blocks.length; i++) {
    totalFloats3 += blocks[i].positions.length
    totalFloats2 += blocks[i].uvs.length
  }

  const positions = new Float32Array(totalFloats3)
  const normals = new Float32Array(totalFloats3)
  const restPos = new Float32Array(totalFloats3)
  const restNorm = new Float32Array(totalFloats3)
  const uvs = new Float32Array(totalFloats2)

  let off3 = 0
  let off2 = 0
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i]
    const cx = b.centroid[0]
    const cy = b.centroid[1]
    const cz = b.centroid[2]
    const len3 = b.positions.length
    for (let k = 0; k < len3; k += 3) {
      positions[off3 + k] = b.positions[k] + cx
      positions[off3 + k + 1] = b.positions[k + 1] + cy
      positions[off3 + k + 2] = b.positions[k + 2] + cz
    }
    normals.set(b.normals, off3)
    restPos.set(b.restPos, off3)
    restNorm.set(b.restNorm, off3)
    uvs.set(b.uvs, off2)
    off3 += len3
    off2 += b.uvs.length
  }

  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3))
  geo.setAttribute('aRestPos', new THREE.BufferAttribute(restPos, 3))
  geo.setAttribute('aRestNorm', new THREE.BufferAttribute(restNorm, 3))
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2))
  geo.computeBoundingSphere()
  return geo
}

/**
 * 复用 /3d 路由现成引擎素材（bergShape / bergBlocks / materials / diveTimeline / 极地光照与水下几何气泡），
 * 改造为透明底幕、随词条墙滚动自动螺旋下潜的实验版 3D 背景控制器。
 */
export function createBg3DScene(
  container: HTMLElement,
  opts: {
    ultra: boolean
    paused: boolean
    initialDepth?: number
    onFrameState?: (state: Bg3DFrameState) => void
  },
): Bg3DController {
  const width = Math.max(1, container.clientWidth || window.innerWidth)
  const height = Math.max(1, container.clientHeight || window.innerHeight)

  const renderer = new THREE.WebGLRenderer({
    powerPreference: 'high-performance',
    alpha: true,
    antialias: false,
    stencil: false,
    depth: true,
  })
  renderer.setClearColor(0x000000, 0)

  const isSoftwareGl = detectSoftwareGl(renderer)
  let isUltra = opts.ultra
  let isPaused = opts.paused

  const computePixelRatio = () => {
    if (isSoftwareGl || isUltra) return 0.85
    return Math.min(window.devicePixelRatio || 1, 1.25)
  }

  const dpr = computePixelRatio()
  renderer.setPixelRatio(dpr)
  renderer.setSize(width, height)
  renderer.outputColorSpace = THREE.SRGBColorSpace
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.toneMappingExposure = 1.12
  renderer.domElement.style.display = 'block'
  renderer.domElement.style.width = '100%'
  renderer.domElement.style.height = '100%'
  container.appendChild(renderer.domElement)

  const scene = new THREE.Scene()
  const fogSkyColor = new THREE.Color('#8E8696')
  const fogMidWaterColor = new THREE.Color('#134674')
  const fogAbyssColor = new THREE.Color('#030b16')
  const fog = new THREE.FogExp2(fogSkyColor.getHex(), 0.00028)
  scene.fog = fog

  const pose0 = sampleBgDivePose(0)
  const camera = new THREE.PerspectiveCamera(pose0.fov, width / height, CAMERA.near, CAMERA.far)
  camera.position.set(pose0.cameraX, pose0.cameraY, pose0.cameraZ)

  // 光源：水上融汇站点主题炽橙（#ff6a06 / #ff9a3c）破晓日光与极地蓝冷暖撞色，环绕一圈各向皆通透饱满
  const ambientLight = new THREE.AmbientLight(0xa8ccf0, 0.52)
  scene.add(ambientLight)

  const hemiSkyAbove = new THREE.Color('#FF9A3C')
  const hemiSkyWater = new THREE.Color('#78BEEF')
  const hemiLight = new THREE.HemisphereLight(0xff9a3c, 0x266aa2, 1.24)
  scene.add(hemiLight)

  const keyAboveColor = new THREE.Color('#FFC68E')
  const keyWaterColor = new THREE.Color('#EFF7FF')
  const keyLight = new THREE.DirectionalLight('#FFC68E', 3.2)
  keyLight.position.set(220, 250, 185)
  scene.add(keyLight)

  const rimAboveColor = new THREE.Color('#FF6A06')
  const rimWaterColor = new THREE.Color('#B2E1FF')
  const rimLight = new THREE.DirectionalLight('#FF6A06', 1.9)
  rimLight.position.set(-240, 130, -210)
  scene.add(rimLight)

  const backFillLight = new THREE.DirectionalLight('#FFAF6E', 1.12)
  backFillLight.position.set(-165, 110, 220)
  scene.add(backFillLight)

  const underFillLight = new THREE.DirectionalLight(0x3a94d8, 1.54)
  underFillLight.position.set(85, -310, 145)
  scene.add(underFillLight)

  // 共享材质 Uniform（水上暖橙日照轮廓 × 水下通透冰蓝）
  const uniforms = createBergUniforms()
  const frostAboveColor = new THREE.Color('#FFEAD6')
  const frostWaterColor = new THREE.Color('#ECF6FF')
  const rimUniformAbove = new THREE.Color('#FF8C3A')
  const rimUniformWater = new THREE.Color('#BDE4FF')
  const horizonAbove = new THREE.Color('#FF9E52')
  const horizonWater = new THREE.Color('#4A90C8')

  uniforms.uIceFrost.value.copy(frostAboveColor)
  uniforms.uIceBody.value.set('#8BB8DE')
  uniforms.uIceSlate.value.set('#2E5278')
  uniforms.uIceRim.value.copy(rimUniformAbove)
  uniforms.uSkyHorizon.value.copy(horizonAbove)
  uniforms.uWater.value.set('#18558A')
  uniforms.uWaterDeep.value.set('#082340')
  uniforms.uFrostOffset.value = -6
  uniforms.uSubsurface.value = 1.04
  uniforms.uClearcoat.value = 0.72
  uniforms.uCaustics.value = 0.88
  uniforms.uWaterOpacity.value = 0.36
  uniforms.uAbsorb.value = 0.0018
  const iceShallowDeepColor = new THREE.Color('#144E80')
  const iceMidDeepColor = new THREE.Color('#0B3156')
  const iceAbyssDeepColor = new THREE.Color('#030B16')
  uniforms.uIceDeep.value.copy(iceShallowDeepColor)

  const trackedGeos: THREE.BufferGeometry[] = []
  const trackedMats: THREE.Material[] = []
  const trackedTex: THREE.Texture[] = []

  const maps = createIceMaps(1)
  trackedTex.push(maps.roughnessMap, maps.normalMap)

  const bergMat = createBlockMaterial(uniforms, maps, 'normal')
  trackedMats.push(bergMat)
  const bergGeo = buildMergedBergGeometry()
  trackedGeos.push(bergGeo)
  const bergMesh = new THREE.Mesh(bergGeo, bergMat)
  scene.add(bergMesh)

  // 微澜极地海面
  const waterGeo = new THREE.RingGeometry(42, 1200, 64, 1)
  waterGeo.rotateX(-Math.PI / 2)
  const waterMat = createWaterPlaneMaterial(uniforms)
  const waterMesh = new THREE.Mesh(waterGeo, waterMat)
  waterMesh.renderOrder = 4
  trackedGeos.push(waterGeo)
  trackedMats.push(waterMat)
  scene.add(waterMesh)

  // 轻量极地微雪 / 深海悬浮晶点
  const PARTICLE_COUNT = 110
  const pRand = mulberry32(SEED ^ 0x9e3779b9)
  const pPos = new Float32Array(PARTICLE_COUNT * 3)
  const pScales = new Float32Array(PARTICLE_COUNT)
  const pPhases = new Float32Array(PARTICLE_COUNT)
  for (let i = 0; i < PARTICLE_COUNT; i++) {
    const y = -408 + pRand() * 612
    const ang = pRand() * Math.PI * 2
    const baseR = 112 + pRand() * 310
    pPos[i * 3] = Math.cos(ang) * baseR
    pPos[i * 3 + 1] = y
    pPos[i * 3 + 2] = Math.sin(ang) * baseR
    pScales[i] = 1.6 + pRand() * 2.6
    pPhases[i] = pRand() * Math.PI * 2
  }
  const particleGeo = new THREE.BufferGeometry()
  particleGeo.setAttribute('position', new THREE.BufferAttribute(pPos, 3))
  particleGeo.setAttribute('aScale', new THREE.BufferAttribute(pScales, 1))
  particleGeo.setAttribute('aPhase', new THREE.BufferAttribute(pPhases, 1))
  const particlePixelRatio = { value: dpr }
  const particleMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uTime: uniforms.uTime,
      uPixelRatio: particlePixelRatio,
    },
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
        gl_PointSize = clamp(aScale * uPixelRatio * (320.0 / dist), 1.0, 7.0);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      varying float vWorldY;
      varying float vAlpha;
      void main() {
        vec2 c = gl_PointCoord - 0.5;
        float d = length(c);
        if (d > 0.5) discard;
        float soft = smoothstep(0.5, 0.12, d);
        float underwater = smoothstep(10.0, -24.0, vWorldY);
        vec3 skyMote = vec3(1.0, 0.85, 0.74);
        vec3 abyssMote = vec3(0.42, 0.69, 0.96);
        vec3 col = mix(skyMote, abyssMote, underwater);
        float alpha = soft * vAlpha * mix(0.22, 0.32, underwater) * 0.85;
        gl_FragColor = vec4(col, alpha);
      }
    `,
  })
  const points = new THREE.Points(particleGeo, particleMat)
  points.frustumCulled = false
  points.renderOrder = 3
  trackedGeos.push(particleGeo)
  trackedMats.push(particleMat)
  scene.add(points)

  // 水下几何线条气泡（同 /3d 水线以下不同高度上浮并渐隐）
  const BUBBLE_COUNT = 28
  const bRand = mulberry32(SEED ^ 0x4b72e19d)
  const bSpecs: Array<{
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
  }> = []

  const bBaseGeo = new THREE.EdgesGeometry(new THREE.OctahedronGeometry(0.75, 0), 15)
  const bInstGeo = new THREE.InstancedBufferGeometry()
  const bPosAttr = bBaseGeo.getAttribute('position') as THREE.BufferAttribute
  bInstGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(bPosAttr.array), 3))
  bBaseGeo.dispose()
  bInstGeo.instanceCount = BUBBLE_COUNT

  const bOffsets = new Float32Array(BUBBLE_COUNT * 3)
  const bQuats = new Float32Array(BUBBLE_COUNT * 4)
  const bScales = new Float32Array(BUBBLE_COUNT)
  const bColors = new Float32Array(BUBBLE_COUNT * 3)
  const bOpacities = new Float32Array(BUBBLE_COUNT)
  const bPal = [
    new THREE.Color('#F4F8FC'),
    new THREE.Color('#CBE5FC'),
    new THREE.Color('#7AB3E6'),
    new THREE.Color('#FF6A06'),
  ]

  for (let i = 0; i < BUBBLE_COUNT; i++) {
    const t = (i + 0.5) / BUBBLE_COUNT
    const midY = -44 - t * 320 + (bRand() - 0.5) * 18
    const riseSpan = 68 + bRand() * 38
    const startY = Math.max(-390, midY - riseSpan * 0.55)
    const endY = Math.min(-6, startY + riseSpan)
    const hullR = bergRadiusAt(midY, BERG_SHAPE)
    const col = i % 5 === 2 ? bPal[3] : bPal[i % 3]
    bColors[i * 3] = col.r
    bColors[i * 3 + 1] = col.g
    bColors[i * 3 + 2] = col.b
    bQuats[i * 4 + 3] = 1
    bSpecs.push({
      startY,
      endY,
      orbitR: hullR + 24 + bRand() * 72,
      ang0: i * 2.399963 + (bRand() - 0.5) * 0.45,
      orbitSpeed: (bRand() > 0.5 ? 1 : -1) * (0.02 + bRand() * 0.045),
      riseRate: 0.08 + bRand() * 0.065,
      risePhase: bRand(),
      baseScale: 3.2 + bRand() * 4.8,
      rot0: [bRand() * Math.PI * 2, bRand() * Math.PI * 2, bRand() * Math.PI * 2],
      rotSpeed: [(bRand() - 0.5) * 0.5, (bRand() - 0.5) * 0.55, (bRand() - 0.5) * 0.45],
      maxOpacity: i % 5 === 2 ? 0.42 : 0.22 + bRand() * 0.14,
    })
  }

  const bOffAttr = new THREE.InstancedBufferAttribute(bOffsets, 3)
  bOffAttr.setUsage(THREE.DynamicDrawUsage)
  const bQuatAttr = new THREE.InstancedBufferAttribute(bQuats, 4)
  bQuatAttr.setUsage(THREE.DynamicDrawUsage)
  const bScaleAttr = new THREE.InstancedBufferAttribute(bScales, 1)
  bScaleAttr.setUsage(THREE.DynamicDrawUsage)
  const bOpAttr = new THREE.InstancedBufferAttribute(bOpacities, 1)
  bOpAttr.setUsage(THREE.DynamicDrawUsage)

  bInstGeo.setAttribute('aOffset', bOffAttr)
  bInstGeo.setAttribute('aQuat', bQuatAttr)
  bInstGeo.setAttribute('aScale', bScaleAttr)
  bInstGeo.setAttribute('aColor', new THREE.InstancedBufferAttribute(bColors, 3))
  bInstGeo.setAttribute('aOpacity', bOpAttr)

  const bUniforms = {
    uFogColor: { value: fog.color },
    uFogDensity: { value: fog.density },
  }
  const bMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: bUniforms,
    vertexShader: /* glsl */ `
      attribute vec3 aOffset;
      attribute vec4 aQuat;
      attribute float aScale;
      attribute vec3 aColor;
      attribute float aOpacity;
      varying vec3 vColor;
      varying float vAlpha;
      varying float vFogDist;
      varying float vWorldY;
      void main() {
        vAlpha = aOpacity;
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
  const bLines = new THREE.LineSegments(bInstGeo, bMat)
  bLines.frustumCulled = false
  bLines.renderOrder = 3
  trackedGeos.push(bInstGeo)
  trackedMats.push(bMat)
  scene.add(bLines)

  if (!isSoftwareGl) {
    renderer.compile(scene, camera)
  }

  const initD = THREE.MathUtils.clamp(opts.initialDepth ?? 0, 0, 1)
  let targetDepth = initD
  let curDepth = initD
  let targetPtrX = 0
  let targetPtrY = 0
  let curPtrX = 0
  let curPtrY = 0
  let elapsed = 0
  let lastNow = performance.now()
  let lastRender = 0
  let lastScrollAt = 0
  let rafId = 0
  let disposed = false
  let lastNotifiedDepth = -1

  const lookPoint = new THREE.Vector3()
  const keyDirScratch = new THREE.Vector3()
  const bEuler = new THREE.Euler()
  const bQuat = new THREE.Quaternion()

  function stepFrame(dt: number) {
    const smoothDt = Math.min(Math.max(dt, 0.001), 0.12)
    // 高阻尼系数（24）配合快速收敛判定，让滚动与视角切换干脆利落不拖泥带水
    const diff = targetDepth - curDepth
    if (Math.abs(diff) < 0.0003) {
      curDepth = targetDepth
    } else {
      curDepth = THREE.MathUtils.damp(curDepth, targetDepth, 24, smoothDt)
    }
    curPtrX = THREE.MathUtils.damp(curPtrX, targetPtrX, 10, smoothDt)
    curPtrY = THREE.MathUtils.damp(curPtrY, targetPtrY, 10, smoothDt)

    if (!isPaused) {
      elapsed += smoothDt
    }

    uniforms.uTime.value = elapsed
    uniforms.uWaterTime.value = elapsed

    // 极轻缓呼吸感微摆，不再剧烈旋转
    bergMesh.rotation.y = Math.sin(elapsed * 0.06) * 0.05

    const pose = sampleBgDivePose(
      curDepth,
      curPtrX * 0.04 + Math.sin(elapsed * 0.07) * 0.02,
      curPtrY * 8,
    )
    camera.position.set(pose.cameraX, pose.cameraY, pose.cameraZ)
    if (Math.abs(camera.fov - pose.fov) > 0.02) {
      camera.fov = pose.fov
      camera.updateProjectionMatrix()
    }
    lookPoint.set(pose.lookX, pose.lookY, pose.lookZ)
    camera.lookAt(lookPoint)
    camera.updateMatrixWorld()

    const submerge = smoothstep(32, -78, camera.position.y)
    const abyss = smoothstep(0.56, 0.96, curDepth)
    uniforms.uSubmerge.value = submerge

    // 中上层水体保持充沛通透蓝光与冰面反射，水上显出站点主题炽橙受光，仅在深渊段（curDepth > 0.56）稳步暗沉
    ambientLight.intensity = 0.52 - abyss * 0.28
    hemiLight.color.copy(hemiSkyAbove).lerp(hemiSkyWater, submerge)
    hemiLight.intensity = 1.24 - submerge * 0.18 - abyss * 0.36
    keyLight.color.copy(keyAboveColor).lerp(keyWaterColor, submerge)
    keyLight.intensity = 3.2 - submerge * 0.68 - abyss * 1.18
    rimLight.color.copy(rimAboveColor).lerp(rimWaterColor, submerge)
    rimLight.intensity = 1.9 - submerge * 0.28 - abyss * 0.46
    backFillLight.intensity = 1.12 - submerge * 0.36 - abyss * 0.44
    underFillLight.intensity = 1.54 + submerge * 0.36 - abyss * 0.56

    uniforms.uIceFrost.value.copy(frostAboveColor).lerp(frostWaterColor, submerge)
    uniforms.uIceRim.value.copy(rimUniformAbove).lerp(rimUniformWater, submerge)
    uniforms.uSkyHorizon.value.copy(horizonAbove).lerp(horizonWater, submerge)

    uniforms.uAbsorb.value = 0.0018 + abyss * 0.0024
    if (abyss <= 0.001) {
      uniforms.uIceDeep.value.copy(iceShallowDeepColor).lerp(iceMidDeepColor, submerge * 0.55)
    } else {
      uniforms.uIceDeep.value.copy(iceMidDeepColor).lerp(iceAbyssDeepColor, abyss)
    }

    keyDirScratch
      .copy(keyLight.position)
      .normalize()
      .transformDirection(camera.matrixWorldInverse)
    uniforms.uKeyDirView.value.copy(keyDirScratch)

    fog.color.copy(fogSkyColor).lerp(fogMidWaterColor, submerge).lerp(fogAbyssColor, abyss)
    const baseFog = 0.00028 + submerge * 0.00036 + abyss * 0.00078
    fog.density = isSoftwareGl ? 0 : baseFog

    bUniforms.uFogColor.value.copy(fog.color)
    bUniforms.uFogDensity.value = fog.density

    // 更新水下气泡
    const subGate = smoothstep(0.08, 0.42, submerge)
    bLines.visible = subGate > 0.004
    if (bLines.visible) {
      const focusY = camera.position.y * 0.55 + lookPoint.y * 0.45
      for (let i = 0; i < BUBBLE_COUNT; i++) {
        const b = bSpecs[i]
        const cycle = (b.risePhase + elapsed * b.riseRate) % 1
        const pulse = Math.sin(cycle * Math.PI)
        const wy = b.startY + cycle * (b.endY - b.startY)
        const camWin = 1 - smoothstep(55, 220, Math.abs(wy - focusY))
        const op = b.maxOpacity * pulse * camWin * subGate
        bOpacities[i] = op
        if (op < 0.004 || wy >= -2) {
          bScales[i] = 0
          continue
        }
        const ang = b.ang0 + elapsed * b.orbitSpeed
        const r = b.orbitR + Math.sin(elapsed * 0.8 + i) * 3.5
        bOffsets[i * 3] = Math.cos(ang) * r
        bOffsets[i * 3 + 1] = wy
        bOffsets[i * 3 + 2] = Math.sin(ang) * r

        bEuler.set(
          b.rot0[0] + elapsed * b.rotSpeed[0],
          b.rot0[1] + elapsed * b.rotSpeed[1],
          b.rot0[2] + elapsed * b.rotSpeed[2],
        )
        bQuat.setFromEuler(bEuler)
        bQuats[i * 4] = bQuat.x
        bQuats[i * 4 + 1] = bQuat.y
        bQuats[i * 4 + 2] = bQuat.z
        bQuats[i * 4 + 3] = bQuat.w
        bScales[i] = b.baseScale * (0.48 + 0.52 * pulse)
      }
      bOffAttr.needsUpdate = true
      bQuatAttr.needsUpdate = true
      bScaleAttr.needsUpdate = true
      bOpAttr.needsUpdate = true
    }

    if (Math.abs(curDepth - lastNotifiedDepth) > 0.002) {
      lastNotifiedDepth = curDepth
      opts.onFrameState?.({ diveProgress: curDepth, submerge })
    }
  }

  function renderOnce() {
    renderer.render(scene, camera)
  }

  function loop(now: number) {
    rafId = 0
    if (disposed) return

    const dt = (now - lastNow) / 1000
    lastNow = now

    // 滚动中或尚未贴合目标深度时放开至流畅 60fps；静止后回落到低耗 30fps
    const scrollingActive =
      now - lastScrollAt < 220 || Math.abs(targetDepth - curDepth) > 0.0004
    const minInterval = isSoftwareGl
      ? 50
      : isUltra
        ? scrollingActive ? 28 : 50
        : scrollingActive ? 10 : 32
    if (now - lastRender >= minInterval || dt > 0.08) {
      stepFrame(dt)
      renderOnce()
      lastRender = now
    }

    if (!isPaused) {
      rafId = requestAnimationFrame(loop)
    }
  }

  stepFrame(0.016)
  renderOnce()
  opts.onFrameState?.({ diveProgress: curDepth, submerge: uniforms.uSubmerge.value })
  if (!isPaused) {
    lastNow = performance.now()
    lastRender = lastNow
    rafId = requestAnimationFrame(loop)
  }

  function ensureRunning() {
    if (disposed || isPaused || rafId) return
    lastNow = performance.now()
    rafId = requestAnimationFrame(loop)
  }

  return {
    setScrollDepth(depth: number) {
      const clamped = THREE.MathUtils.clamp(depth, 0, 1)
      if (Math.abs(clamped - targetDepth) > 0.00001) {
        targetDepth = clamped
        lastScrollAt = performance.now()
      }
      if (isPaused && !disposed) {
        curDepth = targetDepth
        stepFrame(0.016)
        renderOnce()
      }
    },
    setPointer(nx: number, ny: number) {
      targetPtrX = THREE.MathUtils.clamp(nx, -1, 1)
      targetPtrY = THREE.MathUtils.clamp(ny, -1, 1)
    },
    setUltra(ultra: boolean) {
      if (isUltra === ultra) return
      isUltra = ultra
      const nextDpr = computePixelRatio()
      renderer.setPixelRatio(nextDpr)
      particlePixelRatio.value = nextDpr
      if (isPaused && !disposed) renderOnce()
    },
    setPaused(paused: boolean) {
      isPaused = paused
      if (paused) {
        if (rafId) {
          cancelAnimationFrame(rafId)
          rafId = 0
        }
      } else {
        ensureRunning()
      }
    },
    resize(w: number, h: number) {
      if (disposed || w < 1 || h < 1) return
      camera.aspect = w / h
      camera.updateProjectionMatrix()
      const nextDpr = computePixelRatio()
      renderer.setPixelRatio(nextDpr)
      particlePixelRatio.value = nextDpr
      renderer.setSize(w, h)
      renderOnce()
    },
    dispose() {
      if (disposed) return
      disposed = true
      if (rafId) {
        cancelAnimationFrame(rafId)
        rafId = 0
      }
      for (const g of trackedGeos) g.dispose()
      for (const m of trackedMats) m.dispose()
      for (const t of trackedTex) t.dispose()
      renderer.dispose()
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement)
      }
    },
  }
}

<script setup lang="ts">
import { onActivated, onDeactivated, onMounted, onUnmounted, ref, watch } from 'vue'
import { url } from '../../lib/baseUrl'
import { prefersReducedMotion } from '../../lib/motion'
import { asciiTuning } from '../../lib/v4/asciiTuning'

/**
 * AsciiParticles —— 「SVG → ASCII 字符粒子聚合」：
 * 1. 直接按字符格分辨率采样 SVG（每个 2×4 分区取 alpha 覆盖率），匹配开场页同款
 *    31 个 Efecto 块字符，得到「一格一个字符粒子」的致密粒子聚合（平涂 SVG 内部统一实心块，
 *    边缘按轮廓alpha匹配象限/抖动块，不再靠随机哈希，所以不会花）；
 * 2. 鼠标斥力直接作用于这些字符粒子（弹簧回位），不是操纵窗口网格；
 * 3. 图案运动（冰山浮动 / 圆章旋转 / 鱼群左游循环）作为整体刚体变换统一作用到所有粒子，
 *    所以整幅字符图案是每帧一起移动的，不会逐格乱闪。
 */
interface Props {
  interactive?: boolean
  paused?: boolean
}

const props = withDefaults(defineProps<Props>(), {
  interactive: true,
  paused: false,
})

const emit = defineEmits<{
  change: [index: number, count: number]
}>()

interface ShapeSource {
  img: HTMLImageElement
  offsetY: number
  offsetYPx: number
  tinted?: HTMLCanvasElement
}

interface Particle {
  /** 相对图形中心的局部坐标（弹簧只作用于局部坐标） */
  x: number
  y: number
  tx: number
  ty: number
  alpha: number
  targetAlpha: number
  glyph: number
  r: number
  g: number
  b: number
  needed: boolean
}

const FALLBACK_SOURCES: Array<{ file: string; offsetY?: number; offsetYPx?: number }> = [
  { file: 'iceberg-berg.svg', offsetY: 0 },
  { file: 'rabbit.svg', offsetY: 0 },
  { file: 'iceberg-fish.svg', offsetY: 0 },
]

const SHAPE_GRADIENTS: Array<Array<[number, string]>> = [
  [[0, '#f4fbff'], [0.34, '#8adcff'], [0.68, '#2b8bff'], [1, '#ff9a3c']],
  [[0, '#fff4e4'], [0.34, '#ffb36f'], [0.68, '#8bdcff'], [1, '#2d7bd8']],
  [[0, '#d8f4ff'], [0.4, '#47b8f0'], [0.74, '#1d6ac8'], [1, '#ff7a26']],
]

// ── Efecto 31 块字符（与开场页 asciiEffect.ts 同一套 2×4 分区几何字形） ──
const GLYPH_COUNT = 31
const ATLAS_COLS = 16
const ATLAS_ROWS = 2
const GLYPH_W = 32
const GLYPH_H = 64
const GLYPH_ORDER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5]

function drawBlockGlyph(
  ctx: CanvasRenderingContext2D,
  index: number,
  x: number,
  y: number,
  w: number,
  h: number,
) {
  const fillRect = (fx: number, fy: number, fw: number, fh: number) => {
    const left = Math.round(x + fx * w)
    const top = Math.round(y + fy * h)
    ctx.fillRect(left, top, Math.round(x + (fx + fw) * w) - left, Math.round(y + (fy + fh) * h) - top)
  }
  if (index < 16) {
    for (let bit = 0; bit < 4; bit++) {
      if (index & (1 << bit)) {
        fillRect((bit % 2) / 2, Math.floor(bit / 2) / 2, 0.5, 0.5)
      }
    }
    return
  }
  for (let gy = 0; gy < 8; gy++) {
    for (let gx = 0; gx < 4; gx++) {
      if (GLYPH_ORDER[(gy % 4) * 4 + gx] < index - 15) {
        fillRect(gx / 4, gy / 8, 1 / 4, 1 / 8)
      }
    }
  }
}

interface GlyphAtlas {
  canvas: HTMLCanvasElement
  /** 31 个字符在 2×4 分区内的墨水覆盖率（0..1） */
  ink: Float32Array[]
}

function buildGlyphAtlas(): GlyphAtlas {
  const canvas = document.createElement('canvas')
  canvas.width = ATLAS_COLS * GLYPH_W
  canvas.height = ATLAS_ROWS * GLYPH_H
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  const ink: Float32Array[] = []
  for (let i = 0; i < GLYPH_COUNT; i++) {
    const left = (i % ATLAS_COLS) * GLYPH_W
    const top = Math.floor(i / ATLAS_COLS) * GLYPH_H
    ctx.fillStyle = '#fff'
    drawBlockGlyph(ctx, i, left, top, GLYPH_W, GLYPH_H)
    const img = ctx.getImageData(left, top, GLYPH_W, GLYPH_H).data
    const zones = new Float32Array(8)
    const counts = new Float32Array(8)
    for (let py = 0; py < GLYPH_H; py++) {
      for (let px = 0; px < GLYPH_W; px++) {
        const zi = Math.floor((py * 4) / GLYPH_H) * 2 + Math.floor((px * 2) / GLYPH_W)
        zones[zi] += img[(py * GLYPH_W + px) * 4 + 3] / 255
        counts[zi]++
      }
    }
    for (let z = 0; z < 8; z++) zones[z] = counts[z] > 0 ? zones[z] / counts[z] : 0
    ink.push(zones)
  }
  return { canvas, ink }
}

let glyphAtlas: GlyphAtlas | null = null
function getGlyphAtlas(): GlyphAtlas {
  if (!glyphAtlas) glyphAtlas = buildGlyphAtlas()
  return glyphAtlas
}

const MOBILE_BREAKPOINT = 760

const rootEl = ref<HTMLDivElement | null>(null)
const canvasEl = ref<HTMLCanvasElement | null>(null)
const sources: ShapeSource[] = []
const particles: Particle[] = []
const mouse = { x: -9999, y: -9999, inside: false }

let readyCount = 0
let currentIndex = 0
let mounted = false
let active = true
let docHidden = false
let rotateTimer = 0
let resizeTimer = 0
let raf = 0
let lastTs = 0
let viewW = 0
let viewH = 0
let viewDpr = 1
let cellH = 14
let cellW = 7
let shapeCenterX = 0
let shapeCenterY = 0
let shapeWidth = 0

// 图案整体运动状态
let motionTime = 0
let fishTravel = -1
let curAngle = 0
let curCos = 1
let curSin = 0
let curOffX = 0
let curOffY = 0

// ── WebGL2 ──
interface GlState {
  gl: WebGL2RenderingContext
  prog: WebGLProgram
  vao: WebGLVertexArrayObject
  vbo: WebGLBuffer
  atlasTex: WebGLTexture
  uView: WebGLUniformLocation | null
  uDpr: WebGLUniformLocation | null
  uPointSize: WebGLUniformLocation | null
  uOverscan: WebGLUniformLocation | null
  uAtlas: WebGLUniformLocation | null
  capacity: number
  data: Float32Array
  disposed: boolean
}
let glState: GlState | null = null
let fallbackCtx: CanvasRenderingContext2D | null = null

const PARTICLE_FLOATS = 7 // x, y, glyph, r, g, b, alpha

const VS = `#version 300 es
precision highp float;
layout(location = 0) in vec2 a_pos;
layout(location = 1) in float a_glyph;
layout(location = 2) in vec4 a_color;
uniform vec2 u_view;
uniform float u_dpr;
uniform float u_pointSize;
uniform float u_overscan;
out float v_glyph;
out vec4 v_color;
void main() {
  vec2 clip = a_pos / u_view * 2.0 - 1.0;
  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
  gl_PointSize = u_pointSize * u_dpr * u_overscan;
  v_glyph = a_glyph;
  v_color = a_color;
}`

const FS = `#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D u_atlas;
in float v_glyph;
in vec4 v_color;
out vec4 outColor;
void main() {
  if (gl_PointCoord.x < 0.25 || gl_PointCoord.x > 0.75) discard;
  float idx = floor(v_glyph + 0.5);
  float gx = mod(idx, 16.0);
  float gy = floor(idx / 16.0);
  vec2 pc = vec2((gl_PointCoord.x - 0.25) * 2.0, gl_PointCoord.y);
  vec2 uv = (vec2(gx, gy) + pc) / vec2(16.0, 2.0);
  float cov = texture(u_atlas, uv).a;
  float a = cov * v_color.a;
  if (a < 0.004) discard;
  outColor = vec4(v_color.rgb * a, a);
}`

function compileShader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const sh = gl.createShader(type)
  if (!sh) throw new Error('createShader failed')
  gl.shaderSource(sh, src)
  gl.compileShader(sh)
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh) || 'shader compile error'
    gl.deleteShader(sh)
    throw new Error(log)
  }
  return sh
}

function linkProgram(gl: WebGL2RenderingContext, vsSrc: string, fsSrc: string): WebGLProgram {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc)
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc)
  const prog = gl.createProgram()
  if (!prog) throw new Error('createProgram failed')
  gl.attachShader(prog, vs)
  gl.attachShader(prog, fs)
  gl.linkProgram(prog)
  gl.deleteShader(vs)
  gl.deleteShader(fs)
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(prog) || 'link failed'
    gl.deleteProgram(prog)
    throw new Error(log)
  }
  return prog
}

function initWebGL(canvas: HTMLCanvasElement): GlState {
  const gl = canvas.getContext('webgl2', {
    alpha: true,
    antialias: false,
    depth: false,
    stencil: false,
    premultipliedAlpha: true,
    powerPreference: 'low-power',
  })
  if (!gl) throw new Error('WebGL2 unavailable')
  const prog = linkProgram(gl, VS, FS)
  const vao = gl.createVertexArray()!
  const vbo = gl.createBuffer()!
  const atlasTex = gl.createTexture()!
  gl.bindVertexArray(vao)
  gl.bindBuffer(gl.ARRAY_BUFFER, vbo)
  gl.enableVertexAttribArray(0)
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, PARTICLE_FLOATS * 4, 0)
  gl.enableVertexAttribArray(1)
  gl.vertexAttribPointer(1, 1, gl.FLOAT, false, PARTICLE_FLOATS * 4, 8)
  gl.enableVertexAttribArray(2)
  gl.vertexAttribPointer(2, 4, gl.FLOAT, false, PARTICLE_FLOATS * 4, 12)
  gl.bindVertexArray(null)

  gl.bindTexture(gl.TEXTURE_2D, atlasTex)
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, getGlyphAtlas().canvas)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  gl.enable(gl.BLEND)
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)

  return {
    gl,
    prog,
    vao,
    vbo,
    atlasTex,
    uView: gl.getUniformLocation(prog, 'u_view'),
    uDpr: gl.getUniformLocation(prog, 'u_dpr'),
    uPointSize: gl.getUniformLocation(prog, 'u_pointSize'),
    uOverscan: gl.getUniformLocation(prog, 'u_overscan'),
    uAtlas: gl.getUniformLocation(prog, 'u_atlas'),
    capacity: 0,
    data: new Float32Array(0),
    disposed: false,
  }
}

function disposeWebGL(st: GlState) {
  if (st.disposed) return
  st.disposed = true
  const { gl } = st
  gl.deleteBuffer(st.vbo)
  gl.deleteVertexArray(st.vao)
  gl.deleteTexture(st.atlasTex)
  gl.deleteProgram(st.prog)
}

function buildTintedShape(img: HTMLImageElement, index: number): HTMLCanvasElement | null {
  const iw = img.naturalWidth
  const ih = img.naturalHeight
  if (!iw || !ih) return null
  const maxDim = 900
  const aspect = iw / ih
  const w = aspect >= 1 ? maxDim : Math.max(1, Math.round(maxDim * aspect))
  const h = aspect >= 1 ? Math.max(1, Math.round(maxDim / aspect)) : maxDim
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  ctx.clearRect(0, 0, w, h)
  ctx.drawImage(img, 0, 0, w, h)
  ctx.globalCompositeOperation = 'source-in'
  const grad = ctx.createLinearGradient(0, 0, w, h)
  const stops = SHAPE_GRADIENTS[index % SHAPE_GRADIENTS.length]
  for (const [offset, color] of stops) grad.addColorStop(offset, color)
  ctx.fillStyle = grad
  ctx.fillRect(0, 0, w, h)
  ctx.globalCompositeOperation = 'source-over'
  return canvas
}

function preferredCellHeight(): number {
  return viewW > 0 && viewW < MOBILE_BREAKPOINT
    ? asciiTuning.mobileCellHeight
    : asciiTuning.cellHeight
}

function hash01(x: number, y: number, seed: number): number {
  let h = Math.imul((x + 1) * 374761393 + (y + 1) * 668265263 + (seed + 1) * 1274126177, 1274126177)
  h ^= h >>> 15
  h = Math.imul(h, 2246822519)
  h ^= h >>> 13
  return (h >>> 0) / 4294967296
}

function pickGlyph(coverage: Float32Array): number {
  const atlas = getGlyphAtlas()
  let best = 0
  let bestScore = Infinity
  for (let g = 0; g < GLYPH_COUNT; g++) {
    const ink = atlas.ink[g]
    let score = 0
    for (let z = 0; z < 8; z++) {
      const d = ink[z] - coverage[z]
      score += d * d
    }
    if (score < bestScore) {
      bestScore = score
      best = g
    }
  }
  return best
}

function localToScreen(lx: number, ly: number): [number, number] {
  if (curAngle !== 0) {
    return [
      shapeCenterX + lx * curCos - ly * curSin + curOffX,
      shapeCenterY + lx * curSin + ly * curCos + curOffY,
    ]
  }
  return [shapeCenterX + lx + curOffX, shapeCenterY + ly + curOffY]
}

function measureCanvas(): boolean {
  const canvas = canvasEl.value
  const el = rootEl.value
  if (!canvas || !el) return false
  const rect = el.getBoundingClientRect()
  viewW = Math.max(1, Math.round(rect.width || window.innerWidth))
  viewH = Math.max(1, Math.round(rect.height || window.innerHeight))
  viewDpr = Math.min(window.devicePixelRatio || 1, 2)
  const bw = Math.max(1, Math.floor(viewW * viewDpr))
  const bh = Math.max(1, Math.floor(viewH * viewDpr))
  if (canvas.width !== bw || canvas.height !== bh) {
    canvas.width = bw
    canvas.height = bh
  }
  cellH = Math.max(6, preferredCellHeight())
  cellW = cellH * 0.5
  if (glState && !glState.disposed) {
    glState.gl.viewport(0, 0, bw, bh)
  } else if (fallbackCtx) {
    fallbackCtx.setTransform(viewDpr, 0, 0, viewDpr, 0, 0)
  }
  return true
}

function seedScatter(p: Particle) {
  const ang = Math.random() * Math.PI * 2
  const dist = 0.4 + Math.random() * 0.8
  p.x = Math.cos(ang) * dist * viewW
  p.y = Math.sin(ang) * dist * viewH
  p.alpha = 0
}

function uploadScene(morph: boolean) {
  if (!measureCanvas()) return
  const src = sources[currentIndex]
  if (!src?.tinted) return
  const reduced = prefersReducedMotion()
  const mobile = viewW < MOBILE_BREAKPOINT
  const fit = mobile ? asciiTuning.mobileFit : asciiTuning.fit
  const centerX = mobile ? asciiTuning.mobileCenterX : asciiTuning.centerX
  const centerY = mobile ? asciiTuning.mobileCenterY : asciiTuning.centerY
  const aspect = src.tinted.width / Math.max(1, src.tinted.height)
  const bw = Math.max(viewW, viewH) * fit
  const bh = bw / aspect
  const cols = Math.max(8, Math.round(bw / cellW))
  const rows = Math.max(6, Math.round(bh / cellH))
  const width = cols * cellW
  const height = rows * cellH
  const cx = viewW * centerX
  const cy = viewH * centerY + src.offsetY * viewH + src.offsetYPx
  shapeCenterX = cx
  shapeCenterY = cy
  shapeWidth = width

  // 每个字符格对应 2×4 子分区，直接按字符分辨率采样 SVG（不会产生随机噪声字形）
  const zW = cols * 2
  const zH = rows * 4
  const oc = document.createElement('canvas')
  oc.width = zW
  oc.height = zH
  const octx = oc.getContext('2d', { willReadFrequently: true })
  if (!octx) return
  octx.imageSmoothingEnabled = true
  octx.imageSmoothingQuality = 'high'
  octx.clearRect(0, 0, zW, zH)
  octx.drawImage(src.tinted, 0, 0, zW, zH)
  const data = octx.getImageData(0, 0, zW, zH).data

  const left = cx - width * 0.5
  const top = cy - height * 0.5
  const coverage = new Float32Array(8)
  const zoneA = new Float32Array(8)
  const targets: Array<{
    lx: number
    ly: number
    glyph: number
    r: number
    g: number
    b: number
    alpha: number
  }> = []
  const density = Math.max(0.2, asciiTuning.densityFactor)
  const threshold = Math.max(0.01, asciiTuning.alphaThreshold)
  const variety = Math.max(0, asciiTuning.glyphVariety)
  const edgeDither = Math.max(0, asciiTuning.edgeDither)

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      let meanA = 0
      let rSum = 0
      let gSum = 0
      let bSum = 0
      let aSum = 0
      for (let z = 0; z < 8; z++) {
        const px = c * 2 + (z % 2)
        const py = r * 4 + Math.floor(z / 2)
        const i = (py * zW + px) * 4
        const a = data[i + 3] / 255
        zoneA[z] = a
        meanA += a
        rSum += (data[i] / 255) * a
        gSum += (data[i + 1] / 255) * a
        bSum += (data[i + 2] / 255) * a
        aSum += a
      }
      meanA /= 8
      if (meanA < threshold || aSum <= 0.001) continue
      const vary = variety > 0 ? 1 - Math.min(0.9, variety * 0.45 * hash01(c, r, 3)) : 1
      const noise = edgeDither > 0 ? (hash01(c + 7, r + 13, 5) - 0.5) * edgeDither : 0
      for (let z = 8 - 1; z >= 0; z--) {
        coverage[z] = Math.max(0, Math.min(1, zoneA[z] * density * vary + noise))
      }
      const glyph = pickGlyph(coverage)
      const inv = 1 / aSum
      let rr = Math.max(0, Math.min(1, rSum * inv))
      let gg = Math.max(0, Math.min(1, gSum * inv))
      let bb = Math.max(0, Math.min(1, bSum * inv))
      const brightest = Math.max(rr, gg, bb)
      if (brightest > 0.002) {
        const vivid = 1 / brightest
        const level = brightest * 0.4 + Math.sqrt(brightest) * 0.6
        rr = Math.max(0, Math.min(1, rr * vivid * level))
        gg = Math.max(0, Math.min(1, gg * vivid * level))
        bb = Math.max(0, Math.min(1, bb * vivid * level))
      }
      targets.push({
        lx: left + (c + 0.5) * cellW - cx,
        ly: top + (r + 0.5) * cellH - cy,
        glyph,
        r: rr,
        g: gg,
        b: bb,
        alpha: Math.max(0.05, Math.min(1, asciiTuning.alphaBase + asciiTuning.alphaRange * meanA)),
      })
    }
  }
  if (!targets.length) return

  while (particles.length < targets.length) {
    const p: Particle = {
      x: 0, y: 0, tx: 0, ty: 0,
      alpha: 0, targetAlpha: 1,
      glyph: 0, r: 1, g: 1, b: 1, needed: false,
    }
    seedScatter(p)
    particles.push(p)
  }

  for (let i = 0; i < particles.length; i++) {
    const p = particles[i]
    if (i < targets.length) {
      const t = targets[i]
      p.tx = t.lx
      p.ty = t.ly
      p.glyph = t.glyph
      p.r = t.r
      p.g = t.g
      p.b = t.b
      p.targetAlpha = t.alpha
      p.needed = true
      if (reduced) {
        p.x = t.lx
        p.y = t.ly
        p.alpha = t.alpha
      } else if (!morph) {
        seedScatter(p)
      }
    } else {
      p.needed = false
    }
  }

  if (reduced) drawFrame(0)
}

function patternMotionActive(): boolean {
  if (prefersReducedMotion()) return false
  if (currentIndex % 3 === 0) return asciiTuning.bergFloatAmp > 0.01 && asciiTuning.bergFloatSpeed > 0.001
  if (currentIndex % 3 === 1) return asciiTuning.sealSpinSpeed > 0.001
  return asciiTuning.fishSwimSpeed > 0.01
}

/** 计算当前帧的图案整体刚体变换（冰山浮动 / 圆章旋转 / 鱼群持续向左循环） */
function updatePatternTransform(time: number, dtSeconds: number) {
  curAngle = 0
  curCos = 1
  curSin = 0
  curOffX = 0
  curOffY = 0
  if (prefersReducedMotion()) return
  const kind = currentIndex % 3
  if (kind === 0) {
    curOffY = Math.sin(time * asciiTuning.bergFloatSpeed) * asciiTuning.bergFloatAmp
    return
  }
  if (kind === 1) {
    curAngle = time * asciiTuning.sealSpinSpeed
    curCos = Math.cos(curAngle)
    curSin = Math.sin(curAngle)
    return
  }
  // 鱼群持续向左：完全离开左缘后从右侧离屏位置重新入场
  const edgeA = Math.max(shapeCenterX, viewW - shapeCenterX) + shapeWidth * 0.5 + 48
  const cycle = Math.max(240, edgeA * 2 * Math.max(0.4, asciiTuning.fishSwimAmp))
  if (fishTravel < 0 || fishTravel > cycle) fishTravel = cycle * 0.5
  fishTravel += Math.max(0, asciiTuning.fishSwimSpeed) * dtSeconds
  if (fishTravel >= cycle) fishTravel -= cycle
  curOffX = cycle * 0.5 - fishTravel
}

function stepParticles(dtFrames: number): boolean {
  const springDiv = Math.max(1, asciiTuning.springDiv)
  const forceRatio = asciiTuning.mouseForce
  const maxSpeed = Math.max(0.1, asciiTuning.maxSpeed)
  const cutoff = Math.max(10, asciiTuning.mouseCutoff)
  const cutoffSq = cutoff * cutoff
  let moving = false
  for (let i = 0; i < particles.length; i++) {
    const p = particles[i]
    if (!p.needed) {
      if (p.alpha > 0) {
        p.alpha -= 0.024 * dtFrames
        if (p.alpha < 0) p.alpha = 0
        moving = true
      }
      continue
    }
    if (p.alpha < p.targetAlpha) {
      p.alpha = Math.min(p.targetAlpha, p.alpha + 0.012 * dtFrames)
      moving = true
    }
    let vx = (p.tx - p.x) / springDiv
    let vy = (p.ty - p.y) / springDiv
    let pushed = false
    if (props.interactive && mouse.inside) {
      const [sx, sy] = localToScreen(p.x, p.y)
      const dx = sx - mouse.x
      const dy = sy - mouse.y
      const d2 = dx * dx + dy * dy
      if (d2 > 0.0001 && d2 < cutoffSq) {
        const dist = Math.sqrt(d2)
        const falloff = 1 - Math.max(0, Math.min(1, (dist - cutoff * 0.58) / (cutoff * 0.42)))
        if (falloff > 0.001) pushed = true
        const f = (forceRatio / dist) * falloff
        vx += (dx / dist) * f
        vy += (dy / dist) * f
        vx = Math.max(-maxSpeed, Math.min(maxSpeed, vx))
        vy = Math.max(-maxSpeed, Math.min(maxSpeed, vy))
      }
    }
    const nearTarget = Math.abs(p.tx - p.x) < 0.1 && Math.abs(p.ty - p.y) < 0.1
    if (nearTarget && !pushed) {
      if (p.x !== p.tx || p.y !== p.ty) {
        p.x = p.tx
        p.y = p.ty
        moving = true
      }
      continue
    }
    p.x += vx * dtFrames
    p.y += vy * dtFrames
    moving = true
  }
  return moving
}

function drawFrame(dtFrames: number): boolean {
  if (dtFrames > 0) {
    motionTime += dtFrames / 60
    updatePatternTransform(motionTime, dtFrames / 60)
  }
  const moving = dtFrames > 0 ? stepParticles(dtFrames) : false
  const sat = asciiTuning.colorSaturation
  const brightness = asciiTuning.colorBrightness

  const beginVerts = () => {
    if (!glState || glState.disposed) return null
    const st = glState
    const need = Math.max(64, particles.length)
    if (st.capacity < need) {
      st.capacity = Math.max(need, Math.ceil(need * 1.25))
      st.data = new Float32Array(st.capacity * PARTICLE_FLOATS)
      st.gl.bindBuffer(st.gl.ARRAY_BUFFER, st.vbo)
      st.gl.bufferData(st.gl.ARRAY_BUFFER, st.data.byteLength, st.gl.DYNAMIC_DRAW)
    }
    return st
  }

  const st = beginVerts()
  if (st) {
    const data = st.data
    let w = 0
    let count = 0
    for (let i = 0; i < particles.length; i++) {
      const p = particles[i]
      if (p.alpha <= 0.004) continue
      const [sx, sy] = localToScreen(p.x, p.y)
      let cr = p.r
      let cg = p.g
      let cb = p.b
      if (Math.abs(sat - 1) > 0.001) {
        const lum = 0.299 * cr + 0.587 * cg + 0.114 * cb
        cr = Math.max(0, Math.min(1, lum + (cr - lum) * sat))
        cg = Math.max(0, Math.min(1, lum + (cg - lum) * sat))
        cb = Math.max(0, Math.min(1, lum + (cb - lum) * sat))
      }
      if (Math.abs(brightness - 1) > 0.001) {
        cr = Math.max(0, Math.min(1, cr * brightness))
        cg = Math.max(0, Math.min(1, cg * brightness))
        cb = Math.max(0, Math.min(1, cb * brightness))
      }
      data[w] = sx
      data[w + 1] = sy
      data[w + 2] = p.glyph
      data[w + 3] = cr
      data[w + 4] = cg
      data[w + 5] = cb
      data[w + 6] = p.alpha
      w += PARTICLE_FLOATS
      count++
    }
    const { gl } = st
    gl.clearColor(0, 0, 0, 0)
    gl.clear(gl.COLOR_BUFFER_BIT)
    if (count > 0) {
      gl.bindBuffer(gl.ARRAY_BUFFER, st.vbo)
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, data.subarray(0, count * PARTICLE_FLOATS))
      gl.useProgram(st.prog)
      gl.uniform2f(st.uView, viewW, viewH)
      gl.uniform1f(st.uDpr, viewDpr)
      gl.uniform1f(st.uPointSize, cellH)
      gl.uniform1f(st.uOverscan, Math.max(1, asciiTuning.glyphOverscan))
      gl.activeTexture(gl.TEXTURE0)
      gl.bindTexture(gl.TEXTURE_2D, st.atlasTex)
      gl.uniform1i(st.uAtlas, 0)
      gl.bindVertexArray(st.vao)
      gl.drawArrays(gl.POINTS, 0, count)
      gl.bindVertexArray(null)
    }
    return moving
  }

  if (!fallbackCtx) return moving
  const ctx = fallbackCtx
  ctx.clearRect(0, 0, viewW, viewH)
  for (let i = 0; i < particles.length; i++) {
    const p = particles[i]
    if (p.alpha <= 0.02) continue
    const [sx, sy] = localToScreen(p.x, p.y)
    ctx.globalAlpha = p.alpha
    ctx.fillStyle = `rgb(${Math.round(p.r * 255)}, ${Math.round(p.g * 255)}, ${Math.round(p.b * 255)})`
    ctx.fillRect(sx - cellW * 0.5, sy - cellH * 0.5, cellW, cellH)
  }
  ctx.globalAlpha = 1
  return moving
}

function tick(ts: number) {
  raf = 0
  if (!mounted || !active || props.paused || docHidden || prefersReducedMotion()) return
  const dtMs = lastTs ? Math.min(50, Math.max(4, ts - lastTs)) : 16.67
  lastTs = ts
  const moving = drawFrame(dtMs / 16.6667)
  if (moving || patternMotionActive()) raf = requestAnimationFrame(tick)
  else lastTs = 0
}

function startLoop() {
  if (raf || !mounted || !active || props.paused || docHidden || prefersReducedMotion()) return
  lastTs = 0
  raf = requestAnimationFrame(tick)
}

function stopLoop() {
  if (raf) cancelAnimationFrame(raf)
  raf = 0
}

function nextGraphic() {
  if (!sources.length) return
  for (let step = 1; step <= sources.length; step++) {
    const next = (currentIndex + step) % sources.length
    if (sources[next]?.tinted) {
      currentIndex = next
      if (currentIndex % 3 === 2) fishTravel = -1
      uploadScene(true)
      startLoop()
      emit('change', currentIndex, sources.length)
      return
    }
  }
}

function goToGraphic(index: number) {
  if (index < 0 || index >= sources.length || index === currentIndex) return
  if (!sources[index]?.tinted) return
  currentIndex = index
  if (currentIndex % 3 === 2) fishTravel = -1
  uploadScene(true)
  startLoop()
  emit('change', currentIndex, sources.length)
}

function startRotate() {
  if (rotateTimer || prefersReducedMotion() || asciiTuning.rotateMs <= 0) return
  rotateTimer = window.setInterval(() => {
    if (!sources.length || docHidden || !active || props.paused) return
    nextGraphic()
  }, Math.max(1000, asciiTuning.rotateMs))
}

function stopRotate() {
  if (rotateTimer) window.clearInterval(rotateTimer)
  rotateTimer = 0
}

function loadSources() {
  fetch(url('/assets/particles/manifest.json'))
    .then((r) => (r.ok ? r.json() : Promise.reject()))
    .then((j) => {
      if (!Array.isArray(j) || !j.length) throw new Error('empty manifest')
      return j as Array<{ file: string; offsetY?: number; offsetYPx?: number }>
    })
    .catch(() => FALLBACK_SOURCES)
    .then((list) => {
      if (!mounted) return
      emit('change', 0, list.length)
      list.forEach((entry, i) => {
        const img = new Image()
        const path = entry.file.startsWith('/') ? entry.file : '/assets/particles/' + entry.file
        const src: ShapeSource = { img, offsetY: entry.offsetY ?? 0, offsetYPx: entry.offsetYPx ?? 0 }
        sources[i] = src
        img.onload = () => {
          readyCount++
          src.tinted = buildTintedShape(img, i) ?? undefined
          if (mounted && readyCount === 1 && src.tinted) {
            currentIndex = i
            measureCanvas()
            uploadScene(false)
            startLoop()
            startRotate()
            emit('change', currentIndex, sources.length)
          }
        }
        img.decoding = 'async'
        img.src = url(path)
      })
    })
}

function onPointerMove(e: PointerEvent) {
  if (!props.interactive) return
  const el = rootEl.value
  if (!el) return
  const r = el.getBoundingClientRect()
  mouse.x = e.clientX - r.left
  mouse.y = e.clientY - r.top
  mouse.inside = mouse.x >= 0 && mouse.y >= 0 && mouse.x <= r.width && mouse.y <= r.height
  if (mouse.inside && !raf) startLoop()
}

function onPointerLeave() {
  mouse.inside = false
}

function onResize() {
  window.clearTimeout(resizeTimer)
  resizeTimer = window.setTimeout(() => {
    if (!mounted || !active) return
    uploadScene(true)
    startLoop()
  }, 140)
}

function onVisibilityChange() {
  docHidden = document.hidden
  if (docHidden) {
    stopLoop()
    stopRotate()
  } else if (mounted && active && !props.paused) {
    startRotate()
    startLoop()
  }
}

function onContextLost(e: Event) {
  e.preventDefault()
  if (glState) {
    glState.disposed = true
    glState = null
  }
  stopLoop()
}

watch(
  () => [
    asciiTuning.cellHeight, asciiTuning.mobileCellHeight,
    asciiTuning.centerX, asciiTuning.centerY, asciiTuning.fit,
    asciiTuning.mobileCenterX, asciiTuning.mobileCenterY, asciiTuning.mobileFit,
    asciiTuning.alphaThreshold, asciiTuning.densityFactor,
    asciiTuning.glyphVariety, asciiTuning.edgeDither,
  ],
  () => {
    if (mounted) {
      uploadScene(true)
      startLoop()
    }
  },
)
watch(
  () => asciiTuning.rotateMs,
  () => {
    stopRotate()
    if (mounted && active && !docHidden && !props.paused) startRotate()
  },
)
watch(
  () => [
    asciiTuning.bergFloatAmp, asciiTuning.bergFloatSpeed,
    asciiTuning.sealSpinSpeed, asciiTuning.fishSwimAmp, asciiTuning.fishSwimSpeed,
  ],
  () => {
    if (mounted && active && !docHidden && !props.paused && patternMotionActive()) startLoop()
  },
)
watch(
  () => props.paused,
  (paused) => {
    if (paused) {
      stopLoop()
      stopRotate()
    } else if (mounted && active && !docHidden) {
      startRotate()
      startLoop()
    }
  },
)

onMounted(() => {
  mounted = true
  active = true
  docHidden = document.hidden
  const canvas = canvasEl.value
  if (!canvas) return
  measureCanvas()
  try {
    glState = initWebGL(canvas)
  } catch {
    glState = null
    fallbackCtx = canvas.getContext('2d')
    measureCanvas()
  }
  canvas.addEventListener('webglcontextlost', onContextLost)
  window.addEventListener('resize', onResize)
  if (props.interactive) {
    window.addEventListener('pointermove', onPointerMove, { passive: true })
    window.addEventListener('pointerleave', onPointerLeave)
  }
  document.addEventListener('visibilitychange', onVisibilityChange)
  loadSources()
})

onDeactivated(() => {
  active = false
  stopLoop()
  stopRotate()
})

onActivated(() => {
  active = true
  if (!mounted || docHidden || props.paused) return
  uploadScene(true)
  startLoop()
  startRotate()
})

onUnmounted(() => {
  mounted = false
  stopLoop()
  stopRotate()
  window.clearTimeout(resizeTimer)
  const canvas = canvasEl.value
  if (canvas) canvas.removeEventListener('webglcontextlost', onContextLost)
  window.removeEventListener('resize', onResize)
  window.removeEventListener('pointermove', onPointerMove)
  window.removeEventListener('pointerleave', onPointerLeave)
  document.removeEventListener('visibilitychange', onVisibilityChange)
  if (glState) {
    disposeWebGL(glState)
    glState = null
  }
  particles.length = 0
})

defineExpose({ nextGraphic, goToGraphic })
</script>

<template>
  <div ref="rootEl" class="ap" aria-hidden="true">
    <canvas ref="canvasEl" />
  </div>
</template>

<style scoped>
.ap {
  position: absolute;
  inset: 0;
  overflow: hidden;
  pointer-events: none;
  user-select: none;
  display: block;
}
.ap canvas {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  display: block;
}
</style>

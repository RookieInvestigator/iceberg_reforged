<script setup lang="ts">
import { onActivated, onDeactivated, onMounted, onUnmounted, ref } from 'vue'
import { url } from '../../lib/baseUrl'
import { prefersReducedMotion } from '../../lib/motion'

const props = defineProps<{ label: string }>()
const emit = defineEmits<{ activate: [] }>()

const canvasEl = ref<HTMLCanvasElement | null>(null)

// ── 物理与构图参数 ──
const SPRING_DIV = 22         // 60fps 基准：速度 = -位移 / 22
const FORCE_RATIO = 350       // 鼠标斥力强度
const D_SPEED_MAX = 4         // 单帧最大位移（60fps 基准）
const MOUSE_CUTOFF = 260      // 斥力作用半径（平滑衰减，避免全屏 sqrt）
const PARTICLE_SIZE = 3.4     // 粒子边长（CSS px）
const FIT = 1.06              // 冰山放大倍数（出屏）
const CENTER_X = 0.70
const CENTER_Y = 0.68
const ROTATE_MS = 30_000

interface ParticleSource {
  img: HTMLImageElement
  offsetY: number
  offsetYPx: number
}
interface NormalizedSample {
  /** 归一化坐标 [0, 1]，扁平 Float32Array [x0, y0, x1, y1, ...] */
  coords: Float32Array
  /** 内容随机亮度上限 [0.75, 1.0] */
  alphas: Float32Array
  count: number
  aspect: number
}

interface ManifestEntry {
  file: string
  offsetY?: number
  offsetYPx?: number
}

const FALLBACK_SOURCES: ManifestEntry[] = [
  { file: '/assets/particles/iceberg-berg.svg', offsetY: 0 },
  { file: '/assets/particles/rabbit.svg', offsetY: 0 },
  { file: '/assets/particles/iceberg-fish.svg', offsetY: 0 },
]

const sources: ParticleSource[] = []
const sampleCache = new Map<number, NormalizedSample>()
let readyCount = 0
let imgIndex = 0
let mounted = false
let paused = false
let docHidden = false
let raf = 0
let rotateTimer = 0
let resizeTimer = 0
let lastTs = 0

let viewW = 0
let viewH = 0
let viewDpr = 1
let cachedRect: DOMRect | null = null
const mouse = { x: -9999, y: -9999, inside: false }

// 复用单一离屏 canvas，避免反复创建 DOM 节点
let offscreenCanvas: HTMLCanvasElement | null = null
let offscreenCtx: CanvasRenderingContext2D | null = null

// ── WebGL2 Transform Feedback 状态 ──
interface GlState {
  gl: WebGL2RenderingContext
  updateProg: WebGLProgram
  renderProg: WebGLProgram
  stateA: WebGLBuffer
  stateB: WebGLBuffer
  targetBuf: WebGLBuffer
  tfA: WebGLTransformFeedback
  tfB: WebGLTransformFeedback
  updateVaoA: WebGLVertexArrayObject
  updateVaoB: WebGLVertexArrayObject
  renderVaoA: WebGLVertexArrayObject
  renderVaoB: WebGLVertexArrayObject
  uMouse: WebGLUniformLocation | null
  uMouseActive: WebGLUniformLocation | null
  uDtFrames: WebGLUniformLocation | null
  uResolution: WebGLUniformLocation | null
  uDpr: WebGLUniformLocation | null
  readFromA: boolean
  capacity: number
  activeCount: number
  disposed: boolean
}

// ── Canvas 2D 回退状态（仅 WebGL2 不可用时启用） ──
interface FallbackParticle {
  x: number; y: number; tx: number; ty: number
  a: number; alphaNow: number; needed: boolean
}
let glState: GlState | null = null
let useFallback = false
let fbCtx: CanvasRenderingContext2D | null = null
let fbParticles: FallbackParticle[] = []

const UPDATE_VS = /* glsl */ `#version 300 es
precision highp float;
layout(location = 0) in vec4 a_state;   // xy: pos, z: alphaNow, w: size
layout(location = 1) in vec4 a_target;  // xy: target, z: targetAlpha, w: needed

uniform vec2 u_mouse;
uniform float u_mouseActive;
uniform float u_dtFrames;

out vec4 v_state;

void main() {
  vec2 pos = a_state.xy;
  float alpha = a_state.z;
  float size = a_state.w;

  vec2 target = a_target.xy;
  float targetAlpha = a_target.z;
  float needed = a_target.w;

  if (needed < 0.5) {
    alpha = max(0.0, alpha - 0.024 * u_dtFrames);
    v_state = vec4(pos, alpha, size);
    return;
  }

  alpha = min(targetAlpha, alpha + 0.012 * u_dtFrames);
  vec2 v = -(pos - target) / ${SPRING_DIV.toFixed(1)};

  if (u_mouseActive > 0.5) {
    vec2 dm = pos - u_mouse;
    float d2 = dot(dm, dm);
    float cutoff = ${MOUSE_CUTOFF.toFixed(1)};
    if (d2 > 0.0001 && d2 < cutoff * cutoff) {
      float invD = inversesqrt(d2);
      float dist = d2 * invD;
      float falloff = 1.0 - smoothstep(cutoff * 0.58, cutoff, dist);
      float f = (${FORCE_RATIO.toFixed(1)} * invD) * falloff;
      v += (dm * invD) * f;
      v = clamp(v, vec2(-${D_SPEED_MAX.toFixed(1)}), vec2(${D_SPEED_MAX.toFixed(1)}));
    }
  }

  pos += v * u_dtFrames;
  v_state = vec4(pos, alpha, size);
}`

const UPDATE_FS = /* glsl */ `#version 300 es
precision mediump float;
void main() {}`

const RENDER_VS = /* glsl */ `#version 300 es
precision highp float;
layout(location = 0) in vec4 a_state;   // xy: pos, z: alphaNow, w: size

uniform vec2 u_resolution;
uniform float u_dpr;

out float v_alpha;

void main() {
  float alpha = a_state.z;
  if (alpha <= 0.002) {
    gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
    gl_PointSize = 0.0;
    v_alpha = 0.0;
    return;
  }
  vec2 clip = (a_state.xy / u_resolution) * 2.0 - 1.0;
  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
  gl_PointSize = a_state.w * u_dpr;
  v_alpha = alpha;
}`

const RENDER_FS = /* glsl */ `#version 300 es
precision mediump float;
in float v_alpha;
out vec4 fragColor;

void main() {
  // 轻柔方点抗锯齿，保持原版冰蓝方粒质感
  vec2 edge = abs(gl_PointCoord - 0.5) * 2.0;
  float m = max(edge.x, edge.y);
  float cov = 1.0 - smoothstep(0.76, 1.0, m);
  float a = v_alpha * cov;
  // premultiplied alpha：避免暗色光晕
  fragColor = vec4(vec3(0.8941, 0.9412, 1.0) * a, a);
}`

function compileShader(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const sh = gl.createShader(type)
  if (!sh) throw new Error('createShader failed')
  gl.shaderSource(sh, source)
  gl.compileShader(sh)
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh) || 'shader compile error'
    gl.deleteShader(sh)
    throw new Error(log)
  }
  return sh
}

function linkProgram(
  gl: WebGL2RenderingContext,
  vsSrc: string,
  fsSrc: string,
  tfVaryings?: string[],
): WebGLProgram {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc)
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc)
  const prog = gl.createProgram()
  if (!prog) {
    gl.deleteShader(vs)
    gl.deleteShader(fs)
    throw new Error('createProgram failed')
  }
  gl.attachShader(prog, vs)
  gl.attachShader(prog, fs)
  if (tfVaryings) {
    gl.transformFeedbackVaryings(prog, tfVaryings, gl.INTERLEAVED_ATTRIBS)
  }
  gl.linkProgram(prog)
  gl.deleteShader(vs)
  gl.deleteShader(fs)
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(prog) || 'program link error'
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

  const updateProg = linkProgram(gl, UPDATE_VS, UPDATE_FS, ['v_state'])
  const renderProg = linkProgram(gl, RENDER_VS, RENDER_FS)

  const stateA = gl.createBuffer()
  const stateB = gl.createBuffer()
  const targetBuf = gl.createBuffer()
  const tfA = gl.createTransformFeedback()
  const tfB = gl.createTransformFeedback()
  const updateVaoA = gl.createVertexArray()
  const updateVaoB = gl.createVertexArray()
  const renderVaoA = gl.createVertexArray()
  const renderVaoB = gl.createVertexArray()

  if (!stateA || !stateB || !targetBuf || !tfA || !tfB || !updateVaoA || !updateVaoB || !renderVaoA || !renderVaoB) {
    throw new Error('WebGL2 resource allocation failed')
  }

  const bindUpdateVao = (vao: WebGLVertexArrayObject, stateBuf: WebGLBuffer) => {
    gl.bindVertexArray(vao)
    gl.bindBuffer(gl.ARRAY_BUFFER, stateBuf)
    gl.enableVertexAttribArray(0)
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 0, 0)
    gl.bindBuffer(gl.ARRAY_BUFFER, targetBuf)
    gl.enableVertexAttribArray(1)
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 0, 0)
  }
  const bindRenderVao = (vao: WebGLVertexArrayObject, stateBuf: WebGLBuffer) => {
    gl.bindVertexArray(vao)
    gl.bindBuffer(gl.ARRAY_BUFFER, stateBuf)
    gl.enableVertexAttribArray(0)
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 0, 0)
  }

  bindUpdateVao(updateVaoA, stateA)
  bindUpdateVao(updateVaoB, stateB)
  bindRenderVao(renderVaoA, stateA)
  bindRenderVao(renderVaoB, stateB)
  gl.bindVertexArray(null)
  gl.bindBuffer(gl.ARRAY_BUFFER, null)

  gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, tfA)
  gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, stateA)
  gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, tfB)
  gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, stateB)
  gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, null)
  gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, null)

  gl.enable(gl.BLEND)
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)

  return {
    gl,
    updateProg,
    renderProg,
    stateA,
    stateB,
    targetBuf,
    tfA,
    tfB,
    updateVaoA,
    updateVaoB,
    renderVaoA,
    renderVaoB,
    uMouse: gl.getUniformLocation(updateProg, 'u_mouse'),
    uMouseActive: gl.getUniformLocation(updateProg, 'u_mouseActive'),
    uDtFrames: gl.getUniformLocation(updateProg, 'u_dtFrames'),
    uResolution: gl.getUniformLocation(renderProg, 'u_resolution'),
    uDpr: gl.getUniformLocation(renderProg, 'u_dpr'),
    readFromA: true,
    capacity: 0,
    activeCount: 0,
    disposed: false,
  }
}

function disposeWebGL(st: GlState) {
  if (st.disposed) return
  st.disposed = true
  const { gl } = st
  gl.deleteBuffer(st.stateA)
  gl.deleteBuffer(st.stateB)
  gl.deleteBuffer(st.targetBuf)
  gl.deleteTransformFeedback(st.tfA)
  gl.deleteTransformFeedback(st.tfB)
  gl.deleteVertexArray(st.updateVaoA)
  gl.deleteVertexArray(st.updateVaoB)
  gl.deleteVertexArray(st.renderVaoA)
  gl.deleteVertexArray(st.renderVaoB)
  gl.deleteProgram(st.updateProg)
  gl.deleteProgram(st.renderProg)
}

function sampleSource(index: number): NormalizedSample | null {
  const cached = sampleCache.get(index)
  if (cached) return cached
  const src = sources[index]
  if (!src || !src.img.naturalWidth) return null

  const img = src.img
  const iw = img.naturalWidth
  const ih = img.naturalHeight
  const S = 384
  const ow = S
  const oh = Math.max(1, Math.round((S * ih) / iw))

  if (!offscreenCanvas) {
    offscreenCanvas = document.createElement('canvas')
    offscreenCtx = offscreenCanvas.getContext('2d', { willReadFrequently: true })
  }
  if (!offscreenCtx) return null
  offscreenCanvas.width = ow
  offscreenCanvas.height = oh
  offscreenCtx.clearRect(0, 0, ow, oh)
  offscreenCtx.drawImage(img, 0, 0, ow, oh)
  const data = offscreenCtx.getImageData(0, 0, ow, oh).data

  const block = 2
  const jitter = 0.3 * block
  const xs: number[] = []
  const ys: number[] = []
  let xmin = Infinity
  let xmax = -Infinity
  let ymin = Infinity
  let ymax = -Infinity

  for (let by = 0; by < oh; by += block) {
    for (let bx = 0; bx < ow; bx += block) {
      if (data[(by * ow + bx) * 4 + 3] < 40) continue
      if (Math.random() < 0.24) continue
      const x = bx + block * 0.5 + (Math.random() - 0.5) * jitter
      const y = by + block * 0.5 + (Math.random() - 0.5) * jitter
      xs.push(x)
      ys.push(y)
      if (x < xmin) xmin = x
      if (x > xmax) xmax = x
      if (y < ymin) ymin = y
      if (y > ymax) ymax = y
    }
  }

  const count = xs.length
  if (!count) return null
  const spanX = xmax - xmin || 1
  const spanY = ymax - ymin || 1

  // Fisher-Yates 洗牌：切换图形时粒子自然散开重组
  const order = new Int32Array(count)
  for (let i = 0; i < count; i++) order[i] = i
  for (let i = count - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    const tmp = order[i]
    order[i] = order[j]
    order[j] = tmp
  }

  const coords = new Float32Array(count * 2)
  const alphas = new Float32Array(count)
  for (let i = 0; i < count; i++) {
    const k = order[i]
    coords[i * 2] = (xs[k] - xmin) / spanX
    coords[i * 2 + 1] = (ys[k] - ymin) / spanY
    alphas[i] = 0.75 + Math.random() * 0.25
  }

  const sample: NormalizedSample = { coords, alphas, count, aspect: iw / ih }
  sampleCache.set(index, sample)
  return sample
}

function measureCanvas() {
  const canvas = canvasEl.value
  const parent = canvas?.parentElement
  if (!canvas || !parent) return false
  const rect = parent.getBoundingClientRect()
  viewW = Math.max(1, rect.width)
  viewH = Math.max(1, rect.height)
  viewDpr = Math.min(window.devicePixelRatio || 1, 2)
  cachedRect = rect
  const bw = Math.max(1, Math.floor(viewW * viewDpr))
  const bh = Math.max(1, Math.floor(viewH * viewDpr))
  if (canvas.width !== bw || canvas.height !== bh) {
    canvas.width = bw
    canvas.height = bh
  }
  if (glState && !glState.disposed) {
    glState.gl.viewport(0, 0, bw, bh)
  } else if (fbCtx) {
    fbCtx.setTransform(viewDpr, 0, 0, viewDpr, 0, 0)
  }
  return true
}

function uploadScene(morph: boolean) {
  if (!measureCanvas()) return
  const src = sources[imgIndex]
  if (!src) return
  const sample = sampleSource(imgIndex)
  if (!sample) return

  const bw = Math.max(viewW, viewH) * FIT
  const bh = bw / sample.aspect
  const cx = viewW * CENTER_X
  const cy = viewH * CENTER_Y + src.offsetY * viewH + src.offsetYPx
  const reduced = prefersReducedMotion()

  if (glState && !glState.disposed) {
    const st = glState
    const { gl } = st
    const needCap = Math.max(st.capacity, sample.count)
    const growing = needCap > st.capacity
    const targetData = new Float32Array(needCap * 4)

    for (let i = 0; i < sample.count; i++) {
      const tx = cx + (sample.coords[i * 2] - 0.5) * bw
      const ty = cy + (sample.coords[i * 2 + 1] - 0.5) * bh
      targetData[i * 4] = tx
      targetData[i * 4 + 1] = ty
      targetData[i * 4 + 2] = sample.alphas[i]
      targetData[i * 4 + 3] = 1.0
    }
    // 超过新图粒子数的旧槽位标记为淡出 (needed = 0.0)
    // Float32Array 默认填 0，故只需更新前 sample.count 项

    gl.bindBuffer(gl.ARRAY_BUFFER, st.targetBuf)
    if (growing) {
      gl.bufferData(gl.ARRAY_BUFFER, targetData, gl.DYNAMIC_DRAW)
    } else {
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, targetData)
    }

    if (growing || !morph || reduced) {
      const initState = new Float32Array(needCap * 4)
      for (let i = 0; i < needCap; i++) {
        if (reduced && i < sample.count) {
          initState[i * 4] = targetData[i * 4]
          initState[i * 4 + 1] = targetData[i * 4 + 1]
          initState[i * 4 + 2] = targetData[i * 4 + 2]
          initState[i * 4 + 3] = PARTICLE_SIZE
        } else if (i < sample.count) {
          const ang = Math.random() * Math.PI * 2
          const dist = 0.4 + Math.random() * 0.9
          initState[i * 4] = (0.5 + Math.cos(ang) * dist) * viewW
          initState[i * 4 + 1] = (0.5 + Math.sin(ang) * dist) * viewH
          initState[i * 4 + 2] = 0
          initState[i * 4 + 3] = PARTICLE_SIZE
        }
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, st.stateA)
      gl.bufferData(gl.ARRAY_BUFFER, initState, gl.DYNAMIC_COPY)
      gl.bindBuffer(gl.ARRAY_BUFFER, st.stateB)
      gl.bufferData(gl.ARRAY_BUFFER, initState, gl.DYNAMIC_COPY)
      st.capacity = needCap
      st.readFromA = true
    }

    gl.bindBuffer(gl.ARRAY_BUFFER, null)
    st.activeCount = st.capacity

    if (reduced) {
      drawGlRenderOnly(st)
    }
    return
  }

  // Canvas 2D 回退分支
  if (useFallback) {
    for (const p of fbParticles) p.needed = false
    for (let i = 0; i < sample.count; i++) {
      const tx = cx + (sample.coords[i * 2] - 0.5) * bw
      const ty = cy + (sample.coords[i * 2 + 1] - 0.5) * bh
      if (i < fbParticles.length) {
        const p = fbParticles[i]
        p.tx = tx; p.ty = ty; p.a = sample.alphas[i]; p.needed = true
        if (reduced) { p.x = tx; p.y = ty; p.alphaNow = p.a }
      } else {
        const ang = Math.random() * Math.PI * 2
        const dist = 0.4 + Math.random() * 0.9
        fbParticles.push({
          x: reduced ? tx : (0.5 + Math.cos(ang) * dist) * viewW,
          y: reduced ? ty : (0.5 + Math.sin(ang) * dist) * viewH,
          tx, ty,
          a: sample.alphas[i],
          alphaNow: reduced ? sample.alphas[i] : 0,
          needed: true,
        })
      }
    }
    if (reduced) drawFallbackFrame(1)
  }
}

function drawGlRenderOnly(st: GlState) {
  const { gl } = st
  if (st.disposed || st.activeCount <= 0) return
  gl.clearColor(0, 0, 0, 0)
  gl.clear(gl.COLOR_BUFFER_BIT)
  gl.useProgram(st.renderProg)
  gl.uniform2f(st.uResolution, viewW, viewH)
  gl.uniform1f(st.uDpr, viewDpr)
  gl.bindVertexArray(st.readFromA ? st.renderVaoA : st.renderVaoB)
  gl.drawArrays(gl.POINTS, 0, st.activeCount)
  gl.bindVertexArray(null)
}

function drawGlStep(st: GlState, dtFrames: number) {
  const { gl } = st
  if (st.disposed || st.activeCount <= 0) return

  // Pass 1: GPU Transform Feedback 物理更新（完全无 CPU 循环）
  gl.useProgram(st.updateProg)
  gl.uniform2f(st.uMouse, mouse.x, mouse.y)
  gl.uniform1f(st.uMouseActive, mouse.inside ? 1.0 : 0.0)
  gl.uniform1f(st.uDtFrames, dtFrames)

  gl.bindVertexArray(st.readFromA ? st.updateVaoA : st.updateVaoB)
  gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, st.readFromA ? st.tfB : st.tfA)
  gl.enable(gl.RASTERIZER_DISCARD)
  gl.beginTransformFeedback(gl.POINTS)
  gl.drawArrays(gl.POINTS, 0, st.activeCount)
  gl.endTransformFeedback()
  gl.disable(gl.RASTERIZER_DISCARD)
  gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, null)
  gl.bindVertexArray(null)

  st.readFromA = !st.readFromA

  // Pass 2: 单次 Draw Call 渲染全部粒子
  drawGlRenderOnly(st)
}

function drawFallbackFrame(dtFrames: number) {
  if (!fbCtx) return
  fbCtx.clearRect(0, 0, viewW, viewH)
  fbCtx.fillStyle = '#e4f0ff'
  const cutoffSq = MOUSE_CUTOFF * MOUSE_CUTOFF
  let i = fbParticles.length
  while (i--) {
    const p = fbParticles[i]
    if (!p.needed) {
      p.alphaNow -= 0.024 * dtFrames
      if (p.alphaNow <= 0) {
        // O(1) swap-remove 替代 splice
        fbParticles[i] = fbParticles[fbParticles.length - 1]
        fbParticles.pop()
        continue
      }
      fbCtx.globalAlpha = p.alphaNow
      fbCtx.fillRect(p.x - PARTICLE_SIZE * 0.5, p.y - PARTICLE_SIZE * 0.5, PARTICLE_SIZE, PARTICLE_SIZE)
      continue
    }
    if (p.alphaNow < p.a) p.alphaNow = Math.min(p.a, p.alphaNow + 0.012 * dtFrames)
    let vx = -(p.x - p.tx) / SPRING_DIV
    let vy = -(p.y - p.ty) / SPRING_DIV
    if (mouse.inside) {
      const dx = p.x - mouse.x
      const dy = p.y - mouse.y
      const d2 = dx * dx + dy * dy
      if (d2 > 0.0001 && d2 < cutoffSq) {
        const dist = Math.sqrt(d2)
        const falloff = 1 - Math.max(0, Math.min(1, (dist - MOUSE_CUTOFF * 0.58) / (MOUSE_CUTOFF * 0.42)))
        const f = (FORCE_RATIO / dist) * falloff
        vx += (dx / dist) * f
        vy += (dy / dist) * f
        vx = Math.max(-D_SPEED_MAX, Math.min(D_SPEED_MAX, vx))
        vy = Math.max(-D_SPEED_MAX, Math.min(D_SPEED_MAX, vy))
      }
    }
    p.x += vx * dtFrames
    p.y += vy * dtFrames
    fbCtx.globalAlpha = p.alphaNow
    fbCtx.fillRect(p.x - PARTICLE_SIZE * 0.5, p.y - PARTICLE_SIZE * 0.5, PARTICLE_SIZE, PARTICLE_SIZE)
  }
  fbCtx.globalAlpha = 1
}

function tick(ts: number) {
  raf = 0
  if (!mounted || paused || docHidden || prefersReducedMotion()) return
  const dtMs = lastTs ? Math.min(50, Math.max(4, ts - lastTs)) : 16.67
  lastTs = ts
  const dtFrames = dtMs / 16.6667

  if (glState && !glState.disposed) {
    drawGlStep(glState, dtFrames)
  } else if (useFallback) {
    drawFallbackFrame(dtFrames)
  }
  raf = requestAnimationFrame(tick)
}

function startLoop() {
  if (raf || paused || docHidden || prefersReducedMotion()) return
  lastTs = 0
  raf = requestAnimationFrame(tick)
}

function stopLoop() {
  if (raf) cancelAnimationFrame(raf)
  raf = 0
}

function startRotate() {
  if (rotateTimer || prefersReducedMotion()) return
  rotateTimer = window.setInterval(() => {
    if (!sources.length || docHidden || paused) return
    // 跳过尚未加载完成的槽位，防止 imgIndex % 0 → NaN
    for (let step = 1; step <= sources.length; step++) {
      const next = (imgIndex + step) % sources.length
      if (sources[next]?.img.naturalWidth) {
        imgIndex = next
        uploadScene(true)
        break
      }
    }
  }, ROTATE_MS)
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
      return j as { file: string; offsetY?: number; offsetYPx?: number }[]
    })
    .catch(() => FALLBACK_SOURCES)
    .then((list) => {
      if (!mounted) return
      list.forEach((entry, i) => {
        const img = new Image()
        const src = entry.file.startsWith('/') ? entry.file : '/assets/particles/' + entry.file
        img.src = url(src)
        img.onload = () => {
          readyCount++
          if (mounted && readyCount === 1) {
            imgIndex = i
            uploadScene(false)
            startLoop()
          }
        }
        sources[i] = { img, offsetY: entry.offsetY ?? 0, offsetYPx: entry.offsetYPx ?? 0 }
      })
    })
}

function onPointerMove(e: PointerEvent) {
  if (!cachedRect) {
    const parent = canvasEl.value?.parentElement
    if (!parent) return
    cachedRect = parent.getBoundingClientRect()
  }
  mouse.x = e.clientX - cachedRect.left
  mouse.y = e.clientY - cachedRect.top
  mouse.inside = true
}

function onPointerLeave() {
  mouse.inside = false
}

function onResize() {
  window.clearTimeout(resizeTimer)
  resizeTimer = window.setTimeout(() => {
    uploadScene(true)
  }, 120)
}

function onVisibilityChange() {
  docHidden = document.hidden
  if (docHidden) {
    stopLoop()
    stopRotate()
  } else if (!paused) {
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

onMounted(() => {
  mounted = true
  docHidden = document.hidden
  const canvas = canvasEl.value
  if (!canvas) return

  try {
    glState = initWebGL(canvas)
  } catch {
    useFallback = true
    fbCtx = canvas.getContext('2d')
  }

  measureCanvas()
  canvas.addEventListener('webglcontextlost', onContextLost)
  window.addEventListener('resize', onResize)
  window.addEventListener('pointermove', onPointerMove, { passive: true })
  window.addEventListener('pointerleave', onPointerLeave)
  document.addEventListener('visibilitychange', onVisibilityChange)

  loadSources()
  startRotate()
})

onDeactivated(() => {
  if (paused) return
  paused = true
  stopLoop()
  stopRotate()
})

onActivated(() => {
  if (!paused) return
  paused = false
  if (!docHidden) {
    cachedRect = null
    measureCanvas()
    startRotate()
    startLoop()
  }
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
})
</script>

<template>
  <button class="ip" type="button" :aria-label="props.label" @click="emit('activate')">
    <canvas ref="canvasEl"></canvas>
  </button>
</template>

<style scoped>
.ip {
  position: relative; width: 100%; height: 100%;
  border: none; background: none; padding: 0;
  display: block; cursor: pointer;
}
.ip:focus-visible { outline: 2px solid var(--color-accent); outline-offset: 4px; }
.ip canvas { position: absolute; inset: 0; width: 100%; height: 100%; }
</style>

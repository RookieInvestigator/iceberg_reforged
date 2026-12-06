import { mulberry32 } from '../iceberg3d/prng'
import { prefersReducedMotion } from '../motion'
import {
  type ConstellationsLayoutResult,
  type GraphNode,
  type WordGraph,
  wrapDelta,
} from './wordGraph'

export interface FocusEdgeVisual {
  neighborIdx: number
  weight: number
  explicit: boolean
  reasonText: string
}

export interface RenderFocusState {
  matched: ReadonlySet<number>
  activeCategory: string | null
  focusIndex: number | null
  focusNeighbors: ReadonlySet<number>
  selectedIndex: number | null
  focusEdges: ReadonlyArray<FocusEdgeVisual>
  /** 浮动详情面板列表悬停同步点亮的邻接节点索引 */
  syncedHoverIndex: number | null
}

export interface FocusStarOptions {
  offsetRatioX?: number
  offsetRatioY?: number
  targetScale?: number
  animate?: boolean
}

export interface WordGraphCanvasCallbacks {
  onHoverChange?: (node: GraphNode | null, screenX: number, screenY: number) => void
  onSelect?: (node: GraphNode) => void
  onBackgroundClick?: () => void
}

export interface WordGraphCanvasController {
  setGraph: (graph: WordGraph, rankedIndices: number[], sky: ConstellationsLayoutResult) => void
  setFocusState: (next: RenderFocusState) => void
  focusStar: (idx: number | null, options?: FocusStarOptions) => void
  resize: (refitIfUnmoved?: boolean) => void
  requestDraw: () => void
  fitToView: (animate?: boolean, indices?: Iterable<number>) => void
  zoomBy: (factor: number, cx?: number, cy?: number) => void
  pause: () => void
  resume: () => void
  destroy: () => void
}

interface AmbientStar {
  tx: number
  ty: number
  r: number
  alpha: number
  tint: 0 | 1 | 2
  flare: boolean
  layer: 0 | 1 | 2
}

interface AmbientLink {
  a: number
  b: number
  layer: 1 | 2
  bend: number
}

const MIN_SCALE = 0.22
const MAX_SCALE = 5.5
const PARALLAX_TILE_W = 1600
const PARALLAX_TILE_H = 1000
const PARALLAX_LAYERS = [
  { panFactor: 0.018, zoomFactor: 0.032 }, // 远景深空尘埃（极缓慢）
  { panFactor: 0.048, zoomFactor: 0.08 },  // 中景星野（温和深空视差）
  { panFactor: 0.095, zoomFactor: 0.145 }, // 近景星芒（层次感）
] as const

const starColorCache = new Map<string, string>()

/** 将分类色柔化为天文星图光谱色（低饱和冷银 / 淡蓝 / 暖象牙） */
function celestialTint(hex: string, blend = 0.66): string {
  const key = `${hex}:${blend}`
  const hit = starColorCache.get(key)
  if (hit) return hit
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim())
  if (!m) return '#e6f0ff'
  const num = parseInt(m[1]!, 16)
  const r = (num >> 16) & 255
  const g = (num >> 8) & 255
  const b = num & 255
  const mr = Math.round(r * (1 - blend) + 232 * blend)
  const mg = Math.round(g * (1 - blend) + 241 * blend)
  const mb = Math.round(b * (1 - blend) + 255 * blend)
  const out = `rgb(${mr},${mg},${mb})`
  starColorCache.set(key, out)
  return out
}

function createAmbientStars(count = 240): AmbientStar[] {
  const rand = mulberry32(20261129)
  const stars: AmbientStar[] = []
  for (let i = 0; i < count; i++) {
    const roll = rand()
    const layer: 0 | 1 | 2 = roll < 0.58 ? 0 : roll < 0.91 ? 1 : 2
    const brightRoll = rand()
    const r =
      layer === 0
        ? 0.28 + rand() * 0.3
        : layer === 1
          ? 0.42 + rand() * 0.38
          : brightRoll > 0.82
            ? 0.82 + rand() * 0.35
            : 0.58 + rand() * 0.28
    const alpha =
      layer === 0
        ? 0.04 + rand() * 0.06
        : layer === 1
          ? 0.07 + rand() * 0.09
          : 0.12 + rand() * 0.12
    stars.push({
      tx: rand() * PARALLAX_TILE_W,
      ty: rand() * PARALLAX_TILE_H,
      r,
      alpha,
      tint: brightRoll > 0.92 ? 2 : brightRoll > 0.55 ? 1 : 0,
      flare: layer === 2 && brightRoll > 0.94,
      layer,
    })
  }
  return stars
}

/** 为远景/中景背景星点挑选极少数近邻星对，绘制极淡的弧形深空背景丝线 */
function createAmbientLinks(stars: AmbientStar[]): AmbientLink[] {
  const links: AmbientLink[] = []
  const used = new Set<number>()
  const maxLinks = 9
  for (let i = 0; i < stars.length && links.length < maxLinks; i++) {
    const sa = stars[i]!
    if (sa.layer === 0 || used.has(i)) continue
    if (sa.tx < 90 || sa.tx > PARALLAX_TILE_W - 90 || sa.ty < 90 || sa.ty > PARALLAX_TILE_H - 90) continue
    let bestJ = -1
    let bestDist = Infinity
    for (let j = i + 1; j < stars.length; j++) {
      if (used.has(j)) continue
      const sb = stars[j]!
      if (sb.layer !== sa.layer) continue
      const d = Math.hypot(sb.tx - sa.tx, sb.ty - sa.ty)
      if (d >= 64 && d <= 175 && d < bestDist) {
        bestDist = d
        bestJ = j
      }
    }
    if (bestJ >= 0) {
      used.add(i)
      used.add(bestJ)
      links.push({
        a: i,
        b: bestJ,
        layer: sa.layer,
        bend: (links.length % 2 === 0 ? 1 : -1) * (0.11 + (links.length % 3) * 0.025),
      })
    }
  }
  return links
}

function arcBendOf(a: number, b: number, primary: boolean): number {
  const sign = ((a * 7 + b * 13) & 1) === 0 ? 1 : -1
  if (primary) {
    return sign * (0.095 + ((a + b) % 4) * 0.016)
  }
  return sign * (0.12 + ((a * 3 + b) % 4) * 0.018)
}

function drawDiamond(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number) {
  ctx.beginPath()
  ctx.moveTo(cx, cy - r)
  ctx.lineTo(cx + r, cy)
  ctx.lineTo(cx, cy + r)
  ctx.lineTo(cx - r, cy)
  ctx.closePath()
}

function drawStarFlare(ctx: CanvasRenderingContext2D, cx: number, cy: number, arm: number, diag = false) {
  ctx.beginPath()
  ctx.moveTo(cx - arm, cy)
  ctx.lineTo(cx + arm, cy)
  ctx.moveTo(cx, cy - arm)
  ctx.lineTo(cx, cy + arm)
  if (diag) {
    const d = arm * 0.44
    ctx.moveTo(cx - d, cy - d)
    ctx.lineTo(cx + d, cy + d)
    ctx.moveTo(cx - d, cy + d)
    ctx.lineTo(cx + d, cy - d)
  }
  ctx.stroke()
}

/** 在星体周围画极细的星盘刻度环（用于居中聚焦主星） */
function drawAstrolabeRing(ctx: CanvasRenderingContext2D, cx: number, cy: number, radius: number) {
  ctx.beginPath()
  ctx.arc(cx, cy, radius, 0, Math.PI * 2)
  ctx.stroke()
  const tickIn = radius + 1.5
  const tickOut = radius + 4.5
  ctx.beginPath()
  ctx.moveTo(cx - tickOut, cy)
  ctx.lineTo(cx - tickIn, cy)
  ctx.moveTo(cx + tickIn, cy)
  ctx.lineTo(cx + tickOut, cy)
  ctx.moveTo(cx, cy - tickOut)
  ctx.lineTo(cx, cy - tickIn)
  ctx.moveTo(cx, cy + tickIn)
  ctx.lineTo(cx, cy + tickOut)
  ctx.stroke()
}

function traceTrimmedArcFast(
  ctx: CanvasRenderingContext2D,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  bend: number,
  trimA = 0,
  trimB = 0,
): void {
  const dx = x2 - x1
  const dy = y2 - y1
  const dist = Math.hypot(dx, dy)
  if (dist <= trimA + trimB + 2) return
  const ux = dx / dist
  const uy = dy / dist
  const sx1 = x1 + ux * trimA
  const sy1 = y1 + uy * trimA
  const sx2 = x2 - ux * trimB
  const sy2 = y2 - uy * trimB
  if (Math.abs(bend) < 0.001) {
    ctx.moveTo(sx1, sy1)
    ctx.lineTo(sx2, sy2)
    return
  }
  const sdx = sx2 - sx1
  const sdy = sy2 - sy1
  const cx = (sx1 + sx2) / 2 - sdy * bend
  const cy = (sy1 + sy2) / 2 + sdx * bend
  ctx.moveTo(sx1, sy1)
  ctx.quadraticCurveTo(cx, cy, sx2, sy2)
}

/** 沿端点内缩（避免线条刺穿星核），绘制极细星座直线或柔和弧线 */
function traceTrimmedArc(
  ctx: CanvasRenderingContext2D,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  bend: number,
  trimA = 0,
  trimB = 0,
): { mx: number; my: number } | null {
  const dx = x2 - x1
  const dy = y2 - y1
  const dist = Math.hypot(dx, dy)
  if (dist <= trimA + trimB + 2) return null
  const ux = dx / dist
  const uy = dy / dist
  const sx1 = x1 + ux * trimA
  const sy1 = y1 + uy * trimA
  const sx2 = x2 - ux * trimB
  const sy2 = y2 - uy * trimB
  if (Math.abs(bend) < 0.001) {
    ctx.moveTo(sx1, sy1)
    ctx.lineTo(sx2, sy2)
    return { mx: (sx1 + sx2) * 0.5, my: (sy1 + sy2) * 0.5 }
  }
  const sdx = sx2 - sx1
  const sdy = sy2 - sy1
  const cx = (sx1 + sx2) / 2 - sdy * bend
  const cy = (sy1 + sy2) / 2 + sdx * bend
  ctx.moveTo(sx1, sy1)
  ctx.quadraticCurveTo(cx, cy, sx2, sy2)
  return {
    mx: 0.25 * sx1 + 0.5 * cx + 0.25 * sx2,
    my: 0.25 * sy1 + 0.5 * cy + 0.25 * sy2,
  }
}

/** 优雅弯曲星座弧线，返回二次贝塞尔中点坐标 */
function traceCurvedArc(
  ctx: CanvasRenderingContext2D,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  bend: number,
): { mx: number; my: number } {
  const dx = x2 - x1
  const dy = y2 - y1
  const cx = (x1 + x2) / 2 - dy * bend
  const cy = (fyOrZero(y1) + fyOrZero(y2)) / 2 + dx * bend
  ctx.moveTo(x1, y1)
  ctx.quadraticCurveTo(cx, cy, x2, y2)
  // B(0.5) = 0.25*P0 + 0.5*C + 0.25*P1
  return {
    mx: 0.25 * x1 + 0.5 * cx + 0.25 * x2,
    my: 0.25 * y1 + 0.5 * cy + 0.25 * y2,
  }
}
function fyOrZero(v: number) { return v }

function quadPoint(
  x1: number,
  y1: number,
  cx: number,
  cy: number,
  x2: number,
  y2: number,
  t: number,
): { x: number; y: number } {
  const mt = 1 - t
  return {
    x: mt * mt * x1 + 2 * mt * t * cx + t * t * x2,
    y: mt * mt * y1 + 2 * mt * t * cy + t * t * y2,
  }
}


export function createWordGraphCanvas(
  canvas: HTMLCanvasElement,
  wrap: HTMLElement,
  callbacks: WordGraphCanvasCallbacks = {},
): WordGraphCanvasController {
  let graph: WordGraph | null = null
  let rankedIndices: number[] = []
  let skyScene: ConstellationsLayoutResult | null = null
  let userAdjustedCamera = false
  let paused = false
  let destroyed = false

  let selectedAnchorWorld: { idx: number; x: number; y: number } | null = null

  // ── 空间哈希网格 + 预分配坐标 TypedArray + 字宽缓存 ──
  const SPATIAL_CELL = 72
  let spatialCols = 1
  let spatialRows = 1
  let spatialMinX = 0
  let spatialMinY = 0
  let spatialPw = 400
  let spatialPh = 300
  let spatialBuckets: number[][] = []
  let nodeWrappedX = new Float32Array(0)
  let nodeWrappedY = new Float32Array(0)
  let nodeScreenX = new Float32Array(0)
  let nodeScreenY = new Float32Array(0)
  let arcAx = new Float32Array(0)
  let arcAy = new Float32Array(0)
  let arcBx = new Float32Array(0)
  let arcBy = new Float32Array(0)
  let arcVis = new Uint8Array(0)
  const titleWidthCache = new Map<string, number>()

  if (typeof document !== 'undefined' && 'fonts' in document && document.fonts?.ready) {
    void document.fonts.ready.then(() => {
      titleWidthCache.clear()
      if (!destroyed && !paused) requestDraw()
    })
  }

  const ambientStars = createAmbientStars(240)
  const ambientLinks = createAmbientLinks(ambientStars)

  let focus: RenderFocusState = {
    matched: new Set(),
    activeCategory: null,
    focusIndex: null,
    focusNeighbors: new Set(),
    selectedIndex: null,
    focusEdges: [],
    syncedHoverIndex: null,
  }

  const view = { scale: 1, ox: 0, oy: 0 }
  let dpr = 1
  let raf = 0
  let animRaf = 0
  let focusPulseRaf = 0

  // ── 聚焦收拢与亮度交叉淡入淡出过渡状态 ──
  let focusPullProgress = 0
  let focusFadeProgress = 0
  let pullTargetIdx: number | null = null
  let pullTargetAnchor: { x: number; y: number } | null = null
  let pullTargets = new Map<number, { ambientX: number; ambientY: number; pulledX: number; pulledY: number }>()
  let lastViewportSize = { w: 0, h: 0 }
  let activeFocusOptions: FocusStarOptions = {}
  let pendingFocusScale: number | null = null
  let lastActiveFocusEdges: FocusEdgeVisual[] = []
  let centerShiftFrom: { dx: number; dy: number } | null = null

  // ── 悬停与筛选柔和过渡状态（避免单帧硬切） ──
  let hoverBlend = 0
  let targetHoverBlend = 0
  let lastHoveredIdx: number | null = null
  let filterBlend = 0
  let targetFilterBlend = 0
  let cachedFilterMatched: ReadonlySet<number> = new Set()
  let cachedFilterCategory: string | null = null
  let microRaf = 0
  let lastMicroTime = 0

  function easeOutQuart(t: number): number {
    return 1 - Math.pow(1 - t, 4)
  }

  function easeOutCubic(t: number): number {
    return 1 - Math.pow(1 - t, 3)
  }

  function easeInOutQuart(t: number): number {
    return t < 0.5 ? 8 * t * t * t * t : 1 - Math.pow(-2 * t + 2, 4) / 2
  }

  function stopAnim() {
    if (animRaf) {
      cancelAnimationFrame(animRaf)
      animRaf = 0
    }
  }

  function stopMicroAnim() {
    if (microRaf) {
      cancelAnimationFrame(microRaf)
      microRaf = 0
    }
  }

  function ensureMicroAnim() {
    if (destroyed || paused) return
    if (prefersReducedMotion()) {
      hoverBlend = targetHoverBlend
      filterBlend = targetFilterBlend
      if (hoverBlend <= 0.001) lastHoveredIdx = null
      if (filterBlend <= 0.001) {
        cachedFilterMatched = new Set()
        cachedFilterCategory = null
      }
      stopMicroAnim()
      requestDraw()
      return
    }
    const needsHover = Math.abs(hoverBlend - targetHoverBlend) > 0.004
    const needsFilter = Math.abs(filterBlend - targetFilterBlend) > 0.004
    if (!needsHover && !needsFilter) {
      hoverBlend = targetHoverBlend
      filterBlend = targetFilterBlend
      if (hoverBlend <= 0.001) lastHoveredIdx = null
      if (filterBlend <= 0.001) {
        cachedFilterMatched = new Set()
        cachedFilterCategory = null
      }
      stopMicroAnim()
      return
    }
    if (microRaf) return
    lastMicroTime = performance.now()
    const step = (now: number) => {
      if (destroyed || paused) {
        microRaf = 0
        return
      }
      const dt = Math.min(48, Math.max(4, now - lastMicroTime))
      lastMicroTime = now
      let keepGoing = false

      if (Math.abs(hoverBlend - targetHoverBlend) > 0.004) {
        const rate = dt / (targetHoverBlend > hoverBlend ? 175 : 155)
        hoverBlend =
          targetHoverBlend > hoverBlend
            ? Math.min(targetHoverBlend, hoverBlend + rate)
            : Math.max(targetHoverBlend, hoverBlend - rate)
        if (Math.abs(hoverBlend - targetHoverBlend) > 0.004) keepGoing = true
        else {
          hoverBlend = targetHoverBlend
          if (hoverBlend <= 0.001) lastHoveredIdx = null
        }
      }

      if (Math.abs(filterBlend - targetFilterBlend) > 0.004) {
        const rate = dt / 250
        filterBlend =
          targetFilterBlend > filterBlend
            ? Math.min(targetFilterBlend, filterBlend + rate)
            : Math.max(targetFilterBlend, filterBlend - rate)
        if (Math.abs(filterBlend - targetFilterBlend) > 0.004) keepGoing = true
        else {
          filterBlend = targetFilterBlend
          if (filterBlend <= 0.001) {
            cachedFilterMatched = new Set()
            cachedFilterCategory = null
          }
        }
      }

      if (!animRaf) draw()
      if (keepGoing) {
        microRaf = requestAnimationFrame(step)
      } else {
        microRaf = 0
      }
    }
    microRaf = requestAnimationFrame(step)
  }

  function stopFocusPulse() {
    if (focusPulseRaf) {
      cancelAnimationFrame(focusPulseRaf)
      focusPulseRaf = 0
    }
  }

  function ensureFocusPulse() {
    if (destroyed || paused) return
    if (focus.selectedIndex !== null && !prefersReducedMotion()) {
      if (!focusPulseRaf) {
        let lastPulseAt = 0
        const loop = (now: number) => {
          if (destroyed || paused || focus.selectedIndex === null || prefersReducedMotion()) {
            focusPulseRaf = 0
            return
          }
          if (!animRaf && !microRaf && now - lastPulseAt >= 33) {
            lastPulseAt = now
            draw()
          }
          focusPulseRaf = requestAnimationFrame(loop)
        }
        focusPulseRaf = requestAnimationFrame(loop)
      }
    } else {
      stopFocusPulse()
    }
  }

  function requestDraw() {
    if (raf || destroyed || paused) return
    raf = requestAnimationFrame(draw)
  }

  /**
   * 相机钳制 —— 无限卷轴模式下**不限制平移范围**（往哪个方向拖都有内容）。
   *
   * 唯一还需要管的是缩放下限：视口变大或周期变小时，原来的缩放会露出空带，
   * 这里把它拉回「一屏一个周期」的下限，并以视口中心为锚保持视野不跳。
   */
  function clampCamera() {
    if (!skyScene) return
    const minS = minScaleAllowed()
    if (view.scale >= minS) return
    const w = Math.max(2, canvas.width / dpr)
    const h = Math.max(2, canvas.height / dpr)
    const k = minS / view.scale
    view.ox = w * 0.5 - (w * 0.5 - view.ox) * k
    view.oy = h * 0.5 - (h * 0.5 - view.oy) * k
    view.scale = minS
  }

  function computeFitCamera(indices?: Iterable<number>): { scale: number; ox: number; oy: number } | null {
    if (!graph || !skyScene) return null
    const w = canvas.width / dpr
    const h = canvas.height / dpr
    if (w < 2 || h < 2) return null

    if (indices) {
      let minX = Infinity
      let minY = Infinity
      let maxX = -Infinity
      let maxY = -Infinity
      let found = false
      for (const idx of indices) {
        const slot = skyScene.positions[idx]
        if (!slot) continue
        found = true
        if (slot.x < minX) minX = slot.x
        if (slot.x > maxX) maxX = slot.x
        if (slot.y < minY) minY = slot.y
        if (slot.y > maxY) maxY = slot.y
      }
      if (found) {
        const bw = Math.max(220, maxX - minX + 180)
        const bh = Math.max(160, maxY - minY + 180)
        const scale = Math.max(minScaleAllowed(), Math.min(1.85, Math.min(w / bw, h / bh) * 0.88))
        return {
          scale,
          ox: w / 2 - ((minX + maxX) / 2) * scale,
          oy: h / 2 - ((minY + maxY) / 2) * scale,
        }
      }
    }

    const { minX, maxX, minY, maxY } = skyScene.bounds
    const bw = Math.max(480, maxX - minX + 360)
    const bh = Math.max(320, maxY - minY + 280)
    const scale = Math.max(minScaleAllowed(), Math.min(1.45, Math.min(w / bw, h / bh) * 0.92))
    return {
      scale,
      ox: w / 2 - ((minX + maxX) / 2) * scale,
      oy: h / 2 - ((minY + maxY) / 2) * scale,
    }
  }

  function computeOverviewCamera(): { scale: number; ox: number; oy: number } | null {
    const fitCam = computeFitCamera()
    if (!fitCam || !skyScene) return fitCam
    if (skyScene.constellations.length <= 12) return fitCam
    const w = Math.max(320, canvas.width / dpr)
    const h = Math.max(320, canvas.height / dpr)
    const scale = Math.max(fitCam.scale, Math.max(0.46, Math.min(0.68, w / 2350)))
    return {
      scale,
      ox: w * 0.5,
      oy: h * 0.5,
    }
  }

  function animateTransition(
    targetCam: { scale: number; ox: number; oy: number } | null,
    targetPull: number,
    targetFade: number,
    animate: boolean,
    duration = 560,
    anchorWorld?: { x: number; y: number },
  ) {
    stopAnim()
    if (!animate || paused || prefersReducedMotion()) {
      if (targetCam) {
        view.scale = targetCam.scale
        view.ox = targetCam.ox
        view.oy = targetCam.oy
      }
      focusPullProgress = targetPull
      focusFadeProgress = targetFade
      centerShiftFrom = null
      if (targetPull === 0 && targetFade === 0 && focus.selectedIndex === null) {
        pullTargets.clear()
        pullTargetIdx = null
        pullTargetAnchor = null
        lastActiveFocusEdges = []
      }
      requestDraw()
      return
    }

    const w = Math.max(2, canvas.width / dpr)
    const h = Math.max(2, canvas.height / dpr)
    const from = {
      scale: view.scale,
      ox: view.ox,
      oy: view.oy,
      pull: focusPullProgress,
      fade: focusFadeProgress,
      cx: (w * 0.5 - view.ox) / view.scale,
      cy: (h * 0.5 - view.oy) / view.scale,
    }
    const targetCenter = targetCam
      ? {
          cx: (w * 0.5 - targetCam.ox) / targetCam.scale,
          cy: (h * 0.5 - targetCam.oy) / targetCam.scale,
        }
      : null
    const anchorScreen =
      targetCam && anchorWorld
        ? {
            sx0: anchorWorld.x * from.scale + from.ox,
            sy0: anchorWorld.y * from.scale + from.oy,
            sx1: anchorWorld.x * targetCam.scale + targetCam.ox,
            sy1: anchorWorld.y * targetCam.scale + targetCam.oy,
          }
        : null

    const t0 = performance.now()
    const tick = () => {
      if (destroyed || paused) {
        animRaf = 0
        return
      }
      const k = Math.min(1, (performance.now() - t0) / duration)
      const camEase = anchorScreen ? easeOutQuart(k) : easeInOutQuart(k)
      const pullEase = easeOutQuart(k)
      if (targetCam) {
        const nextScale = from.scale * Math.pow(targetCam.scale / from.scale, camEase)
        view.scale = nextScale
        if (anchorScreen && anchorWorld) {
          const sx = anchorScreen.sx0 + (anchorScreen.sx1 - anchorScreen.sx0) * camEase
          const sy = anchorScreen.sy0 + (anchorScreen.sy1 - anchorScreen.sy0) * camEase
          view.ox = sx - anchorWorld.x * nextScale
          view.oy = sy - anchorWorld.y * nextScale
        } else if (targetCenter) {
          const cx = from.cx + (targetCenter.cx - from.cx) * camEase
          const cy = from.cy + (targetCenter.cy - from.cy) * camEase
          view.ox = w * 0.5 - cx * nextScale
          view.oy = h * 0.5 - cy * nextScale
        }
      }
      focusPullProgress = from.pull + (targetPull - from.pull) * pullEase
      focusFadeProgress = from.fade + (targetFade - from.fade) * pullEase
      draw()
      if (k < 1) {
        animRaf = requestAnimationFrame(tick)
      } else {
        animRaf = 0
        if (targetCam) {
          view.scale = targetCam.scale
          view.ox = targetCam.ox
          view.oy = targetCam.oy
        }
        focusPullProgress = targetPull
        focusFadeProgress = targetFade
        centerShiftFrom = null
        if (targetPull === 0 && targetFade === 0 && focus.selectedIndex === null) {
          pullTargets.clear()
          pullTargetIdx = null
          pullTargetAnchor = null
          lastActiveFocusEdges = []
        }
        draw()
      }
    }
    animRaf = requestAnimationFrame(tick)
  }

  /**
   * 为聚焦的中心词条及其关联词条计算收拢到屏幕可见区域的舒适坐标，
   * 保持原本相对方向，兼顾无碰撞排布并避让桌面右侧透视卡 / 移动底部浮层。
   */
  function rebuildPullTargets(
    centerIdx: number,
    anchor: { x: number; y: number },
    targetScale: number,
    ratioX: number,
    ratioY: number,
  ) {
    pullTargets.clear()
    pullTargetIdx = centerIdx
    pullTargetAnchor = { x: anchor.x, y: anchor.y }
    if (!graph || !skyScene) return
    const fSlot = skyScene.positions[centerIdx]
    if (!fSlot) return

    const w = Math.max(320, canvas.width / dpr)
    const h = Math.max(320, canvas.height / dpr)
    const cxScreen = w * ratioX
    const cyScreen = h * ratioY
    const isDesktop = w >= 1024
    const panelW = isDesktop ? Math.min(392, w * 0.34) + 36 : 24
    const bottomH = isDesktop ? 44 : h * 0.49 + 24

    const availLeft = Math.max(96, cxScreen - (isDesktop ? 132 : 84))
    const availRight = Math.max(96, w - panelW - cxScreen - (isDesktop ? 124 : 84))
    const availTop = Math.max(84, cyScreen - 78)
    const availBottom = Math.max(84, h - bottomH - cyScreen - 54)

    const rxMax = Math.max(86, Math.min(availLeft, availRight) * 0.92) / targetScale
    const ryMax = Math.max(82, Math.min(availTop, availBottom) * 0.92) / targetScale

    const edgeItems =
      focus.focusEdges.length > 0
        ? focus.focusEdges
        : [...focus.focusNeighbors].map((nbIdx) => ({
            neighborIdx: nbIdx,
            weight: 2,
            explicit: false,
            reasonText: '',
          }))

    const entries: Array<{
      idx: number
      ambientX: number
      ambientY: number
      angle: number
      weight: number
      explicit: boolean
      px: number
      py: number
    }> = []

    const { pw, ph } = scrollPeriod()
    for (let ni = 0; ni < edgeItems.length; ni++) {
      const edge = edgeItems[ni]!
      const nbSlot = skyScene.positions[edge.neighborIdx]
      if (!nbSlot) continue
      const dx = wrapDelta(nbSlot.x - fSlot.x, pw)
      const dy = wrapDelta(nbSlot.y - fSlot.y, ph)
      const angle = Math.hypot(dx, dy) > 1 ? Math.atan2(dy, dx) : (ni / Math.max(1, edgeItems.length)) * Math.PI * 2
      entries.push({
        idx: edge.neighborIdx,
        ambientX: anchor.x + dx,
        ambientY: anchor.y + dy,
        angle,
        weight: edge.weight,
        explicit: edge.explicit,
        px: 0,
        py: 0,
      })
    }

    if (entries.length === 0) return

    // 按原始方位角排序并做温和的角度松弛，防止最多 12 颗邻接星堆叠在同一射线上
    const byAngle = entries.map((e, i) => ({ e, i })).sort((a, b) => a.e.angle - b.e.angle)
    const count = byAngle.length
    const minAngleGap = Math.min(0.68, (Math.PI * 2 * 0.88) / Math.max(count, 2))
    for (let iter = 0; iter < 10; iter++) {
      for (let k = 0; k < count; k++) {
        const cur = byAngle[k]!.e
        const next = byAngle[(k + 1) % count]!.e
        let diff = next.angle - cur.angle
        if (k === count - 1) diff += Math.PI * 2
        if (diff < minAngleGap) {
          const push = (minAngleGap - diff) * 0.42
          cur.angle -= push
          next.angle += push
        }
      }
    }

    const maxW = Math.max(...entries.map((e) => e.weight), 1)
    const minW = Math.min(...entries.map((e) => e.weight), 0)
    const spanW = Math.max(0.25, maxW - minW)

    for (let k = 0; k < count; k++) {
      const item = byAngle[k]!.e
      const norm = item.explicit ? 0.94 : (item.weight - minW) / spanW
      const ringBias = count > 8 ? (k % 2 === 0 ? 0.09 : -0.09) : k % 2 === 0 ? 0.06 : -0.05
      const radialFactor = 0.88 - norm * 0.34 + ringBias
      const rScale = Math.max(0.46, Math.min(0.95, radialFactor))
      item.px = anchor.x + Math.cos(item.angle) * rxMax * rScale
      item.py = anchor.y + Math.sin(item.angle) * ryMax * rScale
    }

    // 在世界坐标内做轻量排斥，确保任意两颗关联星与中心星都保持呼吸感
    const minPairDist = Math.max(46 / targetScale, Math.min(rxMax, ryMax) * (count > 8 ? 0.24 : 0.31))
    const minCenterDist = Math.max(62 / targetScale, Math.min(rxMax, ryMax) * 0.38)
    for (let iter = 0; iter < 24; iter++) {
      for (let a = 0; a < entries.length; a++) {
        const ea = entries[a]!
        for (let b = a + 1; b < entries.length; b++) {
          const eb = entries[b]!
          const dx = eb.px - ea.px
          const dy = eb.py - ea.py
          const d = Math.hypot(dx, dy) || 0.001
          if (d < minPairDist) {
            const push = ((minPairDist - d) / d) * 0.45
            ea.px -= dx * push
            ea.py -= dy * push
            eb.px += dx * push
            eb.py += dy * push
          }
        }
        const cdx = ea.px - anchor.x
        const cdy = ea.py - anchor.y
        const cd = Math.hypot(cdx, cdy) || 0.001
        if (cd < minCenterDist) {
          const push = (minCenterDist - cd) / cd
          ea.px += cdx * push
          ea.py += cdy * push
        }
        const ex = (ea.px - anchor.x) / rxMax
        const ey = (ea.py - anchor.y) / ryMax
        const ell = Math.hypot(ex, ey)
        if (ell > 1) {
          ea.px = anchor.x + (ea.px - anchor.x) / ell
          ea.py = anchor.y + (ea.py - anchor.y) / ell
        }
      }
    }

    for (const e of entries) {
      pullTargets.set(e.idx, {
        ambientX: e.ambientX,
        ambientY: e.ambientY,
        pulledX: e.px,
        pulledY: e.py,
      })
    }
  }

  function resize(refitIfUnmoved = false) {
    const rect = wrap.getBoundingClientRect()
    dpr = Math.min(2, window.devicePixelRatio || 1)
    canvas.width = Math.max(1, Math.round(rect.width * dpr))
    canvas.height = Math.max(1, Math.round(rect.height * dpr))
    canvas.style.width = `${rect.width}px`
    canvas.style.height = `${rect.height}px`
    lastViewportSize = { w: rect.width, h: rect.height }
    if (refitIfUnmoved && !userAdjustedCamera && skyScene && selectedAnchorWorld === null) {
      const cam = computeOverviewCamera()
      if (cam) {
        view.scale = cam.scale
        view.ox = cam.ox
        view.oy = cam.oy
      }
    }
    if (focus.selectedIndex !== null && selectedAnchorWorld) {
      const ratioX = activeFocusOptions.offsetRatioX ?? (rect.width < 1024 ? 0.5 : 0.39)
      const ratioY = activeFocusOptions.offsetRatioY ?? (rect.width < 1024 ? 0.28 : 0.5)
      rebuildPullTargets(focus.selectedIndex, selectedAnchorWorld, view.scale, ratioX, ratioY)
    }
    // 视口尺寸变了，缩放下限跟着变（否则会露出空带）
    clampCamera()
    requestDraw()
  }

  function screenToWorld(sx: number, sy: number) {
    return { x: (sx - view.ox) / view.scale, y: (sy - view.oy) / view.scale }
  }

  function focusStar(idx: number | null, options: FocusStarOptions = {}) {
    if (!graph || !skyScene) return
    activeFocusOptions = options
    if (idx === null) {
      selectedAnchorWorld = null
      centerShiftFrom = null
      ensureFocusPulse()
      if (pullTargets.size > 0 || focusPullProgress > 0.01 || focusFadeProgress > 0.01) {
        animateTransition(null, 0, 0, options.animate ?? true, 480)
      } else {
        focusPullProgress = 0
        focusFadeProgress = 0
        pullTargets.clear()
        pullTargetIdx = null
        pullTargetAnchor = null
        lastActiveFocusEdges = []
        requestDraw()
      }
      return
    }

    const slot = skyScene.positions[idx]
    if (!slot) return
    const w = Math.max(320, canvas.width / dpr)
    const h = Math.max(320, canvas.height / dpr)
    const { pw, ph } = scrollPeriod()
    const camX = (w * 0.5 - view.ox) / view.scale
    const camY = (h * 0.5 - view.oy) / view.scale
    const nearestX = camX + wrapDelta(slot.x - camX, pw)
    const nearestY = camY + wrapDelta(slot.y - camY, ph)

    // 若从已聚焦星体直接跳转至其当前屏幕上的邻接星，保留该星视觉起飞起点以消除瞬移
    const prevPulled = pullTargetIdx !== null && pullTargets.has(idx) ? getPulledNeighborWorldPos(idx) : null
    if (prevPulled) {
      const visX = nearestX + wrapDelta(prevPulled.x - nearestX, pw)
      const visY = nearestY + wrapDelta(prevPulled.y - nearestY, ph)
      centerShiftFrom = { dx: visX - nearestX, dy: visY - nearestY }
    } else {
      centerShiftFrom = null
    }

    const copy = { x: nearestX, y: nearestY }
    selectedAnchorWorld = { idx, x: copy.x, y: copy.y }
    userAdjustedCamera = true

    const ratioX = options.offsetRatioX ?? (w < 1024 ? 0.5 : 0.39)
    const ratioY = options.offsetRatioY ?? (w < 1024 ? 0.28 : 0.5)
    const nextScale = options.targetScale ?? Math.max(1.18, Math.min(1.55, view.scale < 1.1 ? 1.24 : view.scale))
    pendingFocusScale = nextScale

    rebuildPullTargets(idx, copy, nextScale, ratioX, ratioY)
    focusPullProgress = 0

    animateTransition(
      {
        scale: nextScale,
        ox: w * ratioX - copy.x * nextScale,
        oy: h * ratioY - copy.y * nextScale,
      },
      1,
      1,
      options.animate ?? true,
      580,
      copy,
    )
    ensureFocusPulse()
  }

  function fitToView(animate = true, indices?: Iterable<number>) {
    userAdjustedCamera = false
    selectedAnchorWorld = null
    centerShiftFrom = null
    const cam = computeFitCamera(indices)
    if (!cam) return
    const w = Math.max(2, canvas.width / dpr)
    const h = Math.max(2, canvas.height / dpr)
    const { pw, ph } = scrollPeriod()
    const targetCx = (w * 0.5 - cam.ox) / cam.scale
    const targetCy = (h * 0.5 - cam.oy) / cam.scale
    const curCx = (w * 0.5 - view.ox) / view.scale
    const curCy = (h * 0.5 - view.oy) / view.scale
    const wrappedCurCx = targetCx + wrapDelta(curCx - targetCx, pw)
    const wrappedCurCy = targetCy + wrapDelta(curCy - targetCy, ph)
    view.ox = w * 0.5 - wrappedCurCx * view.scale
    view.oy = h * 0.5 - wrappedCurCy * view.scale
    animateTransition(cam, 0, 0, animate, 540)
  }

  function zoomBy(factor: number, cx?: number, cy?: number) {
    const w = canvas.width / dpr
    const h = canvas.height / dpr
    const px = cx ?? w / 2
    const py = cy ?? h / 2
    const next = Math.max(minScaleAllowed(), Math.min(MAX_SCALE, view.scale * factor))

    if (cx === undefined && cy === undefined && focus.selectedIndex === null && !prefersReducedMotion()) {
      userAdjustedCamera = true
      const k = next / view.scale
      const targetCam = {
        scale: next,
        ox: px - (px - view.ox) * k,
        oy: py - (py - view.oy) * k,
      }
      clampCamera()
      animateTransition(targetCam, focusPullProgress, focusFadeProgress, true, 240)
      return
    }

    stopAnim()
    userAdjustedCamera = true
    const k = next / view.scale
    view.ox = px - (px - view.ox) * k
    view.oy = py - (py - view.oy) * k
    view.scale = next
    if (focus.selectedIndex !== null && selectedAnchorWorld) {
      const ratioX = activeFocusOptions.offsetRatioX ?? (w < 1024 ? 0.5 : 0.39)
      const ratioY = activeFocusOptions.offsetRatioY ?? (w < 1024 ? 0.28 : 0.5)
      rebuildPullTargets(focus.selectedIndex, selectedAnchorWorld, view.scale, ratioX, ratioY)
    } else {
      clampCamera()
    }
    requestDraw()
  }

  function getPulledNeighborWorldPos(idx: number): { x: number; y: number } | null {
    const pt = pullTargets.get(idx)
    if (!pt || focusPullProgress <= 0.001) return null
    return {
      x: pt.ambientX + (pt.pulledX - pt.ambientX) * focusPullProgress,
      y: pt.ambientY + (pt.pulledY - pt.ambientY) * focusPullProgress,
    }
  }

  function rebuildSpatialBuffers() {
    boundsCache = null
    scrollCache = null
    titleWidthCache.clear()
    if (!graph || !skyScene) {
      spatialBuckets = []
      nodeWrappedX = new Float32Array(0)
      nodeWrappedY = new Float32Array(0)
      nodeScreenX = new Float32Array(0)
      nodeScreenY = new Float32Array(0)
      arcAx = new Float32Array(0)
      arcAy = new Float32Array(0)
      arcBx = new Float32Array(0)
      arcBy = new Float32Array(0)
      arcVis = new Uint8Array(0)
      return
    }
    const n = graph.nodes.length
    nodeWrappedX = new Float32Array(n)
    nodeWrappedY = new Float32Array(n)
    nodeScreenX = new Float32Array(n)
    nodeScreenY = new Float32Array(n)

    const m = skyScene.arcs.length
    arcAx = new Float32Array(m)
    arcAy = new Float32Array(m)
    arcBx = new Float32Array(m)
    arcBy = new Float32Array(m)
    arcVis = new Uint8Array(m)

    const box = contentBounds()
    const { pw, ph } = scrollPeriod()
    spatialMinX = box.minX
    spatialMinY = box.minY
    spatialPw = pw
    spatialPh = ph
    spatialCols = Math.max(1, Math.ceil(pw / SPATIAL_CELL))
    spatialRows = Math.max(1, Math.ceil(ph / SPATIAL_CELL))
    const total = spatialCols * spatialRows
    spatialBuckets = Array.from({ length: total }, () => [])
    const ps = skyScene.positions
    for (let i = 0; i < ps.length; i++) {
      const slot = ps[i]!
      const ux = ((((slot.x - spatialMinX) % pw) + pw) % pw)
      const uy = ((((slot.y - spatialMinY) % ph) + ph) % ph)
      const cx = Math.min(spatialCols - 1, Math.floor((ux / pw) * spatialCols))
      const cy = Math.min(spatialRows - 1, Math.floor((uy / ph) * spatialRows))
      spatialBuckets[cy * spatialCols + cx]!.push(i)
    }
  }

  function hitTest(
    sx: number,
    sy: number,
    pointerType = 'mouse',
  ): { kind: 'node'; idx: number; copyX: number; copyY: number } | null {
    if (!graph || !skyScene) return null
    const world = screenToWorld(sx, sy)
    const padPx = pointerType === 'touch' ? 16 : 9
    const pad = padPx / view.scale
    const { pw, ph } = scrollPeriod()
    const nearX = (x: number) => wrapDelta(x - world.x, pw)
    const nearY = (y: number) => wrapDelta(y - world.y, ph)

    if (pullTargetIdx !== null && pullTargetAnchor && focus.selectedIndex === pullTargetIdx) {
      const cdx = nearX(pullTargetAnchor.x)
      const cdy = nearY(pullTargetAnchor.y)
      const cHitR = 14 / view.scale + pad
      if (Math.hypot(cdx, cdy) <= cHitR) {
        return {
          kind: 'node',
          idx: pullTargetIdx,
          copyX: pullTargetAnchor.x,
          copyY: pullTargetAnchor.y,
        }
      }

      let bestNb: { idx: number; dist: number; slotX: number; slotY: number } | null = null
      for (const [nbIdx] of pullTargets) {
        const pos = getPulledNeighborWorldPos(nbIdx)
        if (!pos) continue
        const ndx = nearX(pos.x)
        const ndy = nearY(pos.y)
        const nHitR = 11 / view.scale + pad
        const d = Math.hypot(ndx, ndy)
        if (d <= nHitR && (!bestNb || d < bestNb.dist)) {
          const slot = skyScene.positions[nbIdx]!
          bestNb = {
            idx: nbIdx,
            dist: d,
            slotX: slot.x,
            slotY: slot.y,
          }
        }
      }
      if (bestNb) {
        return {
          kind: 'node',
          idx: bestNb.idx,
          copyX: bestNb.slotX,
          copyY: bestNb.slotY,
        }
      }
    }

    let bestIdx: number | null = null
    let bestScore = Infinity

    const checkCandidate = (i: number) => {
      const slot = skyScene!.positions[i]!
      const dx = nearX(slot.x)
      const dy = nearY(slot.y)
      const hitR =
        (slot.starClass === 'primary' ? 11 : slot.starClass === 'sub' ? 8.2 : 6.2) / view.scale + pad
      if (Math.abs(dx) <= hitR && Math.abs(dy) <= hitR) {
        const tierBias = slot.starClass === 'primary' ? 0.68 : slot.starClass === 'sub' ? 0.85 : 1
        const d = Math.hypot(dx, dy) * tierBias
        if (d < bestScore) {
          bestScore = d
          bestIdx = i
        }
      }
    }

    const maxHitR = 11 / view.scale + pad
    const cellW = spatialPw / spatialCols
    const cellH = spatialPh / spatialRows
    const spanX = Math.ceil(maxHitR / Math.max(1, cellW))
    const spanY = Math.ceil(maxHitR / Math.max(1, cellH))

    if (
      spatialBuckets.length > 0 &&
      (2 * spanX + 1) < spatialCols &&
      (2 * spanY + 1) < spatialRows
    ) {
      const ux = ((((world.x - spatialMinX) % spatialPw) + spatialPw) % spatialPw)
      const uy = ((((world.y - spatialMinY) % spatialPh) + spatialPh) % spatialPh)
      const cx0 = Math.min(spatialCols - 1, Math.floor((ux / spatialPw) * spatialCols))
      const cy0 = Math.min(spatialRows - 1, Math.floor((uy / spatialPh) * spatialRows))
      for (let dy = -spanY; dy <= spanY; dy++) {
        const cy = (cy0 + dy + spatialRows) % spatialRows
        const rowBase = cy * spatialCols
        for (let dx = -spanX; dx <= spanX; dx++) {
          const cx = (cx0 + dx + spatialCols) % spatialCols
          const bucket = spatialBuckets[rowBase + cx]!
          for (let bi = 0; bi < bucket.length; bi++) {
            checkCandidate(bucket[bi]!)
          }
        }
      }
    } else {
      for (let i = 0; i < skyScene.positions.length; i++) {
        checkCandidate(i)
      }
    }

    if (bestIdx === null) return null
    const slot = skyScene.positions[bestIdx]!
    return {
      kind: 'node',
      idx: bestIdx,
      copyX: slot.x,
      copyY: slot.y,
    }
  }

  /** 深空背景星芒（多层微视差随拖拽/缩放缓慢推移，营造深空纵深） */
  function drawCosmicBackdrop(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    dim: boolean,
    dimFactor: number,
    isFocus: boolean,
  ) {
    ctx.save()

    const nebShiftX = Math.sin(view.ox * 0.00045) * 38
    const nebShiftY = Math.sin(view.oy * 0.00045) * 26
    const nebGrad = ctx.createRadialGradient(
      w * 0.44 + nebShiftX,
      h * 0.46 + nebShiftY,
      0,
      w * 0.5 + nebShiftX * 0.5,
      h * 0.5 + nebShiftY * 0.5,
      Math.max(w, h) * 0.72,
    )
    nebGrad.addColorStop(
      0,
      !dim ? 'rgba(26, 56, 108, 0.085)' : isFocus ? 'rgba(24, 48, 92, 0.06)' : 'rgba(20, 42, 80, 0.04)',
    )
    nebGrad.addColorStop(0.55, isFocus ? 'rgba(11, 22, 48, 0.035)' : 'rgba(10, 18, 42, 0.028)')
    nebGrad.addColorStop(1, 'rgba(2, 4, 10, 0)')
    ctx.fillStyle = nebGrad
    ctx.fillRect(0, 0, w, h)

    const logScale = Math.log2(Math.max(0.28, view.scale))
    const halfW = w * 0.5
    const halfH = h * 0.5

    for (const s of ambientStars) {
      const cfg = PARALLAX_LAYERS[s.layer]
      const zoomSpread = 1 + logScale * cfg.zoomFactor
      const scaledTW = PARALLAX_TILE_W * zoomSpread
      const scaledTH = PARALLAX_TILE_H * zoomSpread
      // 相对视口中心的平铺坐标随 view.ox / view.oy 缓慢平移并无缝周期回绕
      let ux = (s.tx + view.ox * cfg.panFactor) % PARALLAX_TILE_W
      let uy = (s.ty + view.oy * cfg.panFactor) % PARALLAX_TILE_H
      if (ux < 0) ux += PARALLAX_TILE_W
      if (uy < 0) uy += PARALLAX_TILE_H

      const baseX = halfW + (ux - PARALLAX_TILE_W * 0.5) * zoomSpread
      const baseY = halfH + (uy - PARALLAX_TILE_H * 0.5) * zoomSpread
      const startX = ((((baseX + 16) % scaledTW) + scaledTW) % scaledTW) - 16
      const startY = ((((baseY + 16) % scaledTH) + scaledTH) % scaledTH) - 16

      for (let sy = startY; sy <= h + 16; sy += scaledTH) {
        for (let sx = startX; sx <= w + 16; sx += scaledTW) {
          ctx.globalAlpha = s.alpha * dimFactor
          ctx.fillStyle = s.tint === 2 ? '#ffe5c4' : s.tint === 1 ? '#c8e4ff' : '#f2f7ff'
          if (s.flare) {
            drawDiamond(ctx, sx, sy, s.r * 1.15)
            ctx.fill()
            ctx.globalAlpha = s.alpha * 0.55 * dimFactor
            ctx.strokeStyle = ctx.fillStyle
            ctx.lineWidth = 0.65
            drawStarFlare(ctx, sx, sy, s.r * 3.8, false)
          } else {
            ctx.beginPath()
            ctx.arc(sx, sy, s.r, 0, Math.PI * 2)
            ctx.fill()
          }
        }
      }
    }

    // 极少量深空远景弧形微丝，衬托星野纵深
    for (const ln of ambientLinks) {
      const sa = ambientStars[ln.a]!
      const sb = ambientStars[ln.b]!
      const cfg = PARALLAX_LAYERS[ln.layer]
      const zoomSpread = 1 + logScale * cfg.zoomFactor
      const scaledTW = PARALLAX_TILE_W * zoomSpread
      const scaledTH = PARALLAX_TILE_H * zoomSpread
      let ux = (sa.tx + view.ox * cfg.panFactor) % PARALLAX_TILE_W
      let uy = (sa.ty + view.oy * cfg.panFactor) % PARALLAX_TILE_H
      if (ux < 0) ux += PARALLAX_TILE_W
      if (uy < 0) uy += PARALLAX_TILE_H
      const dx = (sb.tx - sa.tx) * zoomSpread
      const dy = (sb.ty - sa.ty) * zoomSpread

      const baseX = halfW + (ux - PARALLAX_TILE_W * 0.5) * zoomSpread
      const baseY = halfH + (uy - PARALLAX_TILE_H * 0.5) * zoomSpread
      const startX = ((((baseX + 200) % scaledTW) + scaledTW) % scaledTW) - 200
      const startY = ((((baseY + 200) % scaledTH) + scaledTH) % scaledTH) - 200

      ctx.strokeStyle = ln.layer === 2 ? 'rgba(176, 212, 250, 0.085)' : 'rgba(154, 194, 240, 0.055)'
      ctx.lineWidth = 0.55
      ctx.globalAlpha = dimFactor
      ctx.beginPath()
      for (let sy = startY; sy <= h + 200; sy += scaledTH) {
        for (let sx = startX; sx <= w + 200; sx += scaledTW) {
          traceTrimmedArc(ctx, sx, sy, sx + dx, sy + dy, ln.bend, 4, 4)
        }
      }
      ctx.stroke()
    }
    ctx.restore()
  }

  /**
   * 无限卷轴：以「星群真实包围盒 + 一圈薄留白」为周期做**环形回绕**。
   *
   * 这里刻意**不平铺多份副本**，两种做法都踩过：
   *  1. 副本 → 同一条词条在别的片里也亮、也带标注，读起来是重影，命中测试
   *     还会因为「只有 0 号片的世界坐标对得上」而变成「只有中间那片能点」；
   *  2. 镜像副本 → 星图是位置语义（挨得近 = 关系近），镜像之后左右邻居全是假的。
   * 改成「每个元素只画离视口中心最近的那个副本」（见 drawScene 的 toSx/toSy）：
   * 屏幕上任何时刻只有一份，但往哪个方向拖都永远有内容 —— 视觉上就是无限卷轴，
   * 命中测试也天然对得上，不再需要「哪一片是正片」这个概念。
   */
  let scrollCache: { key: ConstellationsLayoutResult; pw: number; ph: number } | null = null
  /**
   * 卷轴周期：留白取 1.5%。
   * 留白不是「片间距」，只是把最右与最左的星分开一点 —— 完全等于内容尺寸时，
   * 右缘那颗星会和左缘那颗星重叠成同一个点（周期相等 = 同一个位置）。
   */
  function scrollPeriod(): { pw: number; ph: number } {
    if (scrollCache && scrollCache.key === skyScene) return scrollCache
    const { minX, minY, maxX, maxY } = contentBounds()
    const entry = {
      key: skyScene!,
      pw: Math.max(400, (maxX - minX) * 1.015),
      ph: Math.max(300, (maxY - minY) * 1.015),
    }
    scrollCache = entry
    return entry
  }

  /**
   * 最小缩放：视野宽度不得超过一个周期。
   *
   * 世界只画「离视口中心最近的一个副本」，一旦视野比周期还大，
   * 屏幕边上就会出现一条没有任何星的空带（另一侧的内容已经回绕到中间去了）。
   * 直接把下限抬到「刚好一屏一个周期」即可。
   */
  function minScaleAllowed(): number {
    if (!skyScene) return MIN_SCALE
    const w = Math.max(2, canvas.width / dpr)
    const h = Math.max(2, canvas.height / dpr)
    const { pw, ph } = scrollPeriod()
    // ×1.03：让视野**略小于**一个周期，回绕点落在屏幕外，
    // 边缘的星是「划出去再从另一侧划进来」，不会在屏幕边上跳一下
    return Math.max(MIN_SCALE, Math.max(w / pw, h / ph) * 1.03)
  }

  /** 星群真实包围盒（缓存一次，布局不变就一直用） */
  let boundsCache: { key: ConstellationsLayoutResult; box: { minX: number; minY: number; maxX: number; maxY: number } } | null = null
  function contentBounds(): { minX: number; minY: number; maxX: number; maxY: number } {
    if (boundsCache && boundsCache.key === skyScene) return boundsCache.box
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    const ps = skyScene!.positions
    for (let i = 0; i < ps.length; i++) {
      const p = ps[i]!
      if (p.x < minX) minX = p.x
      if (p.x > maxX) maxX = p.x
      if (p.y < minY) minY = p.y
      if (p.y > maxY) maxY = p.y
    }
    // 兜底：空图时用场景 bounds
    if (!Number.isFinite(minX)) {
      const b = skyScene!.bounds
      minX = b.minX; minY = b.minY; maxX = b.maxX; maxY = b.maxY
    }
    const box = { minX, minY, maxX, maxY }
    boundsCache = { key: skyScene!, box }
    return box
  }

  function draw() {
    raf = 0
    if (!graph || !skyScene) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const w = canvas.width / dpr
    const h = canvas.height / dpr
    if (w !== lastViewportSize.w || h !== lastViewportSize.h) {
      lastViewportSize = { w, h }
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, w, h)

    // 背景（深空星芒视差）只画一次：它跟着相机走，不参与世界的环形回绕
    drawComicBackdropOnce(ctx, w, h)

    const { scale, ox, oy } = view
    // 单遍绘制：世界坐标在 toSx/toSy 里做环形回绕，屏幕上永远只有一份内容
    drawScene(ctx, w, h, scale, ox, oy)
  }

  /** 背景（与相机无关的部分）抽出来，避免与星图层混在一起 */
  function drawComicBackdropOnce(ctx: CanvasRenderingContext2D, w: number, h: number) {
    const isSelectedFocus = focus.selectedIndex !== null
    const filterMix = easeOutCubic(filterBlend)
    const dimBlend = focusFadeProgress
    const hasFilter = isSelectedFocus || filterMix > 0.01
    const dimBgFactor = (1 - (1 - 0.48) * filterMix) * (1 - (1 - 0.72) * dimBlend)
    drawCosmicBackdrop(ctx, w, h, hasFilter || dimBlend > 0.01, dimBgFactor, isSelectedFocus || dimBlend > 0.01)
  }

  /**
   * 绘制整张星图（单遍）。
   *
   * 世界坐标 → 屏幕坐标一律走 toSx/toSy：先取「离视口中心最近的周期副本」再投影。
   * 于是每条词条/每条连线在屏幕上只可能出现一次，标注、悬停高亮、命中测试
   * 三者天然一致 —— 不存在「别的片里的同名点也跟着亮」。
   */
  function drawScene(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    scale: number,
    ox: number,
    oy: number,
  ) {
    const scene = skyScene!
    const g = graph!
    const { pw, ph } = scrollPeriod()
    const camX = (w * 0.5 - ox) / scale
    const camY = (h * 0.5 - oy) / scale
    const toSx = (x: number) => (camX + wrapDelta(x - camX, pw)) * scale + ox
    const toSy = (y: number) => (camY + wrapDelta(y - camY, ph)) * scale + oy

    // 预分配 TypedArray 批量填充节点环形回绕坐标与屏幕坐标，消除每帧对象分配
    const nodeCount = g.nodes.length
    for (let i = 0; i < nodeCount; i++) {
      const slot = scene.positions[i]!
      const wx = camX + wrapDelta(slot.x - camX, pw)
      const wy = camY + wrapDelta(slot.y - camY, ph)
      nodeWrappedX[i] = wx
      nodeWrappedY[i] = wy
      nodeScreenX[i] = wx * scale + ox
      nodeScreenY[i] = wy * scale + oy
    }

    const isSelectedFocus = focus.selectedIndex !== null
    const hoverMix = !isSelectedFocus ? easeOutCubic(hoverBlend) : 0
    const activeHoverIdx = !isSelectedFocus ? (focus.focusIndex ?? (hoverMix > 0.01 ? lastHoveredIdx : null)) : null
    const hasHoverFocus = !isSelectedFocus && activeHoverIdx !== null && hoverMix > 0.01

    const fadeMix = focusFadeProgress
    const dimBlend = fadeMix
    const filterMix = easeOutCubic(filterBlend)
    const effectiveMatched = focus.matched.size > 0 ? focus.matched : filterMix > 0.01 ? cachedFilterMatched : focus.matched
    const effectiveCategory = focus.activeCategory ?? (filterMix > 0.01 ? cachedFilterCategory : null)
    const isFilterMode = filterMix > 0.01 && (effectiveMatched.size > 0 || Boolean(effectiveCategory))

    const worldMargin = Math.max(180, 220 / scale)
    const visHalfW = w * 0.5 / scale + worldMargin
    const visHalfH = h * 0.5 / scale + worldMargin
    const inView = (x: number, y: number) =>
      Math.abs(wrapDelta(x - camX, pw)) <= visHalfW && Math.abs(wrapDelta(y - camY, ph)) <= visHalfH

    const activeFocusIdx = isSelectedFocus ? focus.selectedIndex : activeHoverIdx
    let activeAnchorPos: { x: number; y: number } | null = null
    if (activeFocusIdx !== null && scene.positions[activeFocusIdx]) {
      const slot = scene.positions[activeFocusIdx]!
      activeAnchorPos = { x: slot.x, y: slot.y }
    }

    const isCategoryHit = (idx: number) => {
      if (!effectiveCategory) return false
      const node = g.nodes[idx]!
      return node.category === effectiveCategory || node.categories.includes(effectiveCategory)
    }

    const isHighlighted = (idx: number): boolean => {
      if (isSelectedFocus) {
        return idx === activeFocusIdx || focus.focusNeighbors.has(idx)
      }
      if (effectiveMatched.size > 0) return effectiveMatched.has(idx)
      if (effectiveCategory) return isCategoryHit(idx)
      return true
    }

    const zoomReveal = Math.max(0, Math.min(1, (scale - 0.85) / 0.75))
    const arcStrokeW = Math.max(0.75, Math.min(1.24, 0.96 * Math.sqrt(scale)))

    const trimOf = (idx: number) => {
      const sc = scene.positions[idx]?.starClass
      return sc === 'primary' ? 7.2 : sc === 'sub' ? 4.6 : 3.0
    }

    // 单遍连线投影与视口裁剪，结果写入预分配 TypedArray，避免每帧对象字面量分配
    const arcCount = scene.arcs.length
    for (let i = 0; i < arcCount; i++) {
      const arc = scene.arcs[i]!
      const pa = scene.positions[arc.a]!
      const pb = scene.positions[arc.b]!
      const wxa = nodeWrappedX[arc.a]!
      const wya = nodeWrappedY[arc.a]!
      const ax = nodeScreenX[arc.a]!
      const ay = nodeScreenY[arc.a]!
      const bx = (wxa + wrapDelta(pb.x - pa.x, pw)) * scale + ox
      const by = (wya + wrapDelta(pb.y - pa.y, ph)) * scale + oy
      if (
        Math.max(ax, bx) < -72 ||
        Math.min(ax, bx) > w + 72 ||
        Math.max(ay, by) < -72 ||
        Math.min(ay, by) > h + 72
      ) {
        arcVis[i] = 0
        continue
      }
      arcVis[i] = 1
      arcAx[i] = ax
      arcAy[i] = ay
      arcBx[i] = bx
      arcBy[i] = by
    }

    // 1. 星官弧形骨架线（亮银蓝柔光）与少量背景游离弧线
    ctx.save()
    if (!isFilterMode) {
      const bgLineAlpha = (0.105 + zoomReveal * 0.045) * (1 - dimBlend * 0.74)
      if (bgLineAlpha > 0.015) {
        ctx.lineWidth = 0.58
        ctx.strokeStyle = `rgba(156, 198, 245, ${bgLineAlpha.toFixed(3)})`
        ctx.beginPath()
        for (let i = 0; i < arcCount; i++) {
          if (!arcVis[i]) continue
          const arc = scene.arcs[i]!
          if (arc.primary) continue
          traceTrimmedArcFast(
            ctx,
            arcAx[i]!,
            arcAy[i]!,
            arcBx[i]!,
            arcBy[i]!,
            arcBendOf(arc.a, arc.b, false),
            trimOf(arc.a),
            trimOf(arc.b),
          )
        }
        ctx.stroke()
      }

      if (dimBlend < 0.85) {
        ctx.lineWidth = arcStrokeW * 2.5
        ctx.strokeStyle = `rgba(168, 214, 255, ${(0.1 * (1 - dimBlend * 0.82)).toFixed(3)})`
        ctx.beginPath()
        for (let i = 0; i < arcCount; i++) {
          if (!arcVis[i]) continue
          const arc = scene.arcs[i]!
          if (!arc.primary) continue
          traceTrimmedArcFast(
            ctx,
            arcAx[i]!,
            arcAy[i]!,
            arcBx[i]!,
            arcBy[i]!,
            arcBendOf(arc.a, arc.b, true),
            trimOf(arc.a),
            trimOf(arc.b),
          )
        }
        ctx.stroke()
      }

      const baseArcAlpha = 0.44 + (0.12 - 0.44) * dimBlend
      ctx.lineWidth = arcStrokeW - (arcStrokeW - 0.65) * dimBlend
      ctx.strokeStyle = `rgba(212, 234, 255, ${baseArcAlpha.toFixed(3)})`
      ctx.beginPath()
      for (let i = 0; i < arcCount; i++) {
        if (!arcVis[i]) continue
        const arc = scene.arcs[i]!
        if (!arc.primary) continue
        traceTrimmedArcFast(
          ctx,
          arcAx[i]!,
          arcAy[i]!,
          arcBx[i]!,
          arcBy[i]!,
          arcBendOf(arc.a, arc.b, true),
          trimOf(arc.a),
          trimOf(arc.b),
        )
      }
      ctx.stroke()
    } else {
      const unhitAlpha = 0.44 + (0.045 - 0.44) * filterMix
      ctx.lineWidth = arcStrokeW + (0.6 - arcStrokeW) * filterMix
      ctx.strokeStyle = `rgba(186, 218, 252, ${unhitAlpha.toFixed(3)})`
      ctx.beginPath()
      for (let i = 0; i < arcCount; i++) {
        if (!arcVis[i]) continue
        const arc = scene.arcs[i]!
        if (!arc.primary) continue
        if (isHighlighted(arc.a) && isHighlighted(arc.b)) continue
        traceTrimmedArcFast(
          ctx,
          arcAx[i]!,
          arcAy[i]!,
          arcBx[i]!,
          arcBy[i]!,
          arcBendOf(arc.a, arc.b, true),
          trimOf(arc.a),
          trimOf(arc.b),
        )
      }
      ctx.stroke()

      const glowAlpha = 0.1 + 0.04 * filterMix
      ctx.lineWidth = 2.4
      ctx.strokeStyle = effectiveCategory ? `rgba(243, 210, 162, ${glowAlpha.toFixed(3)})` : `rgba(186, 224, 255, ${glowAlpha.toFixed(3)})`
      ctx.beginPath()
      for (let i = 0; i < arcCount; i++) {
        if (!arcVis[i]) continue
        const arc = scene.arcs[i]!
        if (!isHighlighted(arc.a) || !isHighlighted(arc.b)) continue
        traceTrimmedArcFast(
          ctx,
          arcAx[i]!,
          arcAy[i]!,
          arcBx[i]!,
          arcBy[i]!,
          arcBendOf(arc.a, arc.b, arc.primary),
          trimOf(arc.a),
          trimOf(arc.b),
        )
      }
      ctx.stroke()

      const hitArcAlpha = 0.44 + ((effectiveCategory ? 0.54 : 0.5) - 0.44) * filterMix
      ctx.lineWidth = arcStrokeW + (1.08 - arcStrokeW) * filterMix
      ctx.strokeStyle = effectiveCategory ? `rgba(243, 210, 162, ${hitArcAlpha.toFixed(3)})` : `rgba(206, 232, 255, ${hitArcAlpha.toFixed(3)})`
      ctx.beginPath()
      for (let i = 0; i < arcCount; i++) {
        if (!arcVis[i]) continue
        const arc = scene.arcs[i]!
        if (!isHighlighted(arc.a) || !isHighlighted(arc.b)) continue
        traceTrimmedArcFast(
          ctx,
          arcAx[i]!,
          arcAy[i]!,
          arcBx[i]!,
          arcBy[i]!,
          arcBendOf(arc.a, arc.b, arc.primary),
          trimOf(arc.a),
          trimOf(arc.b),
        )
      }
      ctx.stroke()
    }

    // 2. 聚焦选中词条时的极简弯曲关联细丝（含退场过渡柔和渐隐）
    const neighborAnchoredPos = new Map<number, { x: number; y: number }>()
    const activeEdgeCallouts: Array<{ mx: number; my: number; label: string }> = []
    const isDeactivatingPull = !isSelectedFocus && (focusPullProgress > 0.01 || focusFadeProgress > 0.01) && pullTargetAnchor !== null

    const beamFocusIdx = isSelectedFocus ? focus.selectedIndex : isDeactivatingPull ? pullTargetIdx : null
    let beamAnchorPos = isSelectedFocus
      ? (selectedAnchorWorld && selectedAnchorWorld.idx === focus.selectedIndex
          ? { x: selectedAnchorWorld.x, y: selectedAnchorWorld.y }
          : activeAnchorPos)
      : isDeactivatingPull
        ? pullTargetAnchor
        : null
    if (beamAnchorPos && isSelectedFocus && centerShiftFrom && focusPullProgress < 0.999) {
      const shiftK = 1 - focusPullProgress
      beamAnchorPos = {
        x: beamAnchorPos.x + centerShiftFrom.dx * shiftK,
        y: beamAnchorPos.y + centerShiftFrom.dy * shiftK,
      }
    }

    if (beamFocusIdx !== null && beamAnchorPos) {
      const fx = toSx(beamAnchorPos.x)
      const fy = toSy(beamAnchorPos.y)
      const edgeItems =
        focus.focusEdges.length > 0
          ? focus.focusEdges
          : isSelectedFocus
            ? [...focus.focusNeighbors].map((nbIdx) => ({
                neighborIdx: nbIdx,
                weight: 2,
                explicit: false,
                reasonText: '',
              }))
            : lastActiveFocusEdges.length > 0
              ? lastActiveFocusEdges
              : [...pullTargets.keys()].map((nbIdx) => ({
                  neighborIdx: nbIdx,
                  weight: 2,
                  explicit: false,
                  reasonText: '',
                }))

      const now = performance.now()
      const motionOk = !prefersReducedMotion()
      const fadeK = Math.max(0, Math.min(1, fadeMix))

      for (let ni = 0; ni < edgeItems.length; ni++) {
        const item = edgeItems[ni]!
        const nbSlot = scene.positions[item.neighborIdx]
        if (!nbSlot) continue

        const pulledPos =
          pullTargetIdx === beamFocusIdx && focusPullProgress > 0.001
            ? getPulledNeighborWorldPos(item.neighborIdx)
            : null
        const nwx = pulledPos ? pulledPos.x : nbSlot.x
        const nwy = pulledPos ? pulledPos.y : nbSlot.y
        neighborAnchoredPos.set(item.neighborIdx, { x: nwx, y: nwy })

        const nx = toSx(nwx)
        const ny = toSy(nwy)
        const bend = (ni % 2 === 0 ? 1 : -1) * (0.1 + (ni % 3) * 0.025)
        const isSynced = focus.syncedHoverIndex === item.neighborIdx || (isSelectedFocus && focus.focusIndex === item.neighborIdx)

        ctx.globalAlpha = fadeK
        if (isSynced || item.explicit) {
          ctx.lineWidth = isSynced ? 3.2 : 1.8
          ctx.strokeStyle = isSynced ? 'rgba(243, 210, 162, 0.24)' : 'rgba(243, 210, 162, 0.1)'
          ctx.beginPath()
          traceTrimmedArc(ctx, fx, fy, nx, ny, bend, 9, 6)
          ctx.stroke()
        }

        ctx.lineWidth = isSynced ? 1.25 : item.explicit ? 0.9 : 0.68
        ctx.strokeStyle = isSynced
          ? 'rgba(255, 232, 198, 0.94)'
          : item.explicit
            ? 'rgba(243, 210, 162, 0.62)'
            : 'rgba(196, 224, 255, 0.38)'
        ctx.beginPath()
        const mid = traceTrimmedArc(ctx, fx, fy, nx, ny, bend, 9, 6) ?? traceCurvedArc(ctx, fx, fy, nx, ny, bend)
        ctx.stroke()

        if (isSelectedFocus && motionOk) {
          const dx = nx - fx
          const dy = ny - fy
          const cpx = (fx + nx) / 2 - dy * bend
          const cpy = (fy + ny) / 2 + dx * bend
          const phase = (now * 0.00024 + ni * 0.21) % 1
          const pt = quadPoint(fx, fy, cpx, cpy, nx, ny, phase)
          const pulseAlpha = Math.sin(phase * Math.PI)
          ctx.fillStyle = isSynced || item.explicit ? '#f7ddb4' : '#d6e9ff'
          ctx.globalAlpha = pulseAlpha * (isSynced ? 0.85 : 0.42) * fadeK
          ctx.beginPath()
          ctx.arc(pt.x, pt.y, isSynced ? 1.5 : 1.0, 0, Math.PI * 2)
          ctx.fill()
        }
        ctx.globalAlpha = 1

        if (isSelectedFocus && item.reasonText && isSynced) {
          activeEdgeCallouts.push({
            mx: mid.mx,
            my: mid.my,
            label: item.reasonText,
          })
        }
      }
    }
    ctx.restore()

    // 3. 单一天幕星点渲染（聚焦/退场过程中被拉近的邻接星于专属图层渲染）
    const labelCandidates = new Map<number, { x: number; y: number }>()
    const pulledActiveSet = pullTargetIdx === beamFocusIdx && (focusPullProgress > 0.005 || isSelectedFocus) ? pullTargets : null

    for (let i = 0; i < g.nodes.length; i++) {
      if (pulledActiveSet && pulledActiveSet.has(i)) continue

      const slot = scene.positions[i]!
      const isAnchoredCenter =
        (activeFocusIdx === i && (isSelectedFocus || hasHoverFocus)) ||
        (beamFocusIdx === i && dimBlend > 0.01)
      const wx = isAnchoredCenter && beamFocusIdx === i && beamAnchorPos ? beamAnchorPos.x : slot.x
      const wy = isAnchoredCenter && beamFocusIdx === i && beamAnchorPos ? beamAnchorPos.y : slot.y
      if (!inView(wx, wy)) continue

      const sx = toSx(wx)
      const sy = toSy(wy)
      if (sx < -36 || sx > w + 36 || sy < -36 || sy > h + 36) continue

      const node = g.nodes[i]!
      const isAnchoredNeighbor = neighborAnchoredPos.has(i)
      const isMatch = effectiveMatched.size > 0 && effectiveMatched.has(i)
      const isSynced = focus.syncedHoverIndex === i && (isAnchoredNeighbor || !activeAnchorPos)
      const highlighted = isSelectedFocus ? isAnchoredCenter : isHighlighted(i) || isAnchoredCenter

      labelCandidates.set(i, { x: wx, y: wy })

      // 筛选态下未命中项按 filterMix 柔和退隐；聚焦态按 dimBlend 平滑过渡明暗
      if (isFilterMode && !highlighted) {
        const baseNormA = slot.starClass === 'primary' ? 0.94 : slot.starClass === 'sub' ? 0.8 : 0.36 + zoomReveal * 0.4
        const dimA = slot.starClass === 'primary' ? 0.14 : 0.055
        const baseNormR =
          slot.starClass === 'wanderer'
            ? (0.95 + zoomReveal * 0.65) * Math.min(1.22, Math.max(0.75, scale))
            : (slot.starClass === 'primary' ? 3.1 : 1.8) * Math.min(1.35, Math.max(0.84, Math.sqrt(scale)))
        const dimR = slot.starClass === 'primary' ? 1.35 : 0.85
        ctx.globalAlpha = baseNormA + (dimA - baseNormA) * filterMix
        ctx.fillStyle = '#92b6dc'
        ctx.beginPath()
        ctx.arc(sx, sy, baseNormR + (dimR - baseNormR) * filterMix, 0, Math.PI * 2)
        ctx.fill()
        continue
      }

      if (dimBlend > 0.01 && !isAnchoredCenter) {
        const targetBgAlpha = slot.starClass === 'primary' ? 0.28 : slot.starClass === 'sub' ? 0.18 : 0.11
        const normalAlpha =
          slot.starClass === 'primary'
            ? 0.96
            : slot.starClass === 'sub'
              ? 0.84
              : 0.28 + zoomReveal * 0.42
        const bgAlpha = normalAlpha + (targetBgAlpha - normalAlpha) * dimBlend
        const targetBgR = slot.starClass === 'primary' ? 1.8 : slot.starClass === 'sub' ? 1.28 : 0.92
        const baseNormR =
          slot.starClass === 'wanderer'
            ? (0.95 + zoomReveal * 0.7) * Math.min(1.28, Math.max(0.75, scale))
            : (slot.starClass === 'primary' ? 3.85 : 2.1) * Math.min(1.4, Math.max(0.84, Math.sqrt(scale)))
        const bgRadius = baseNormR + (targetBgR - baseNormR) * dimBlend

        ctx.globalAlpha = bgAlpha
        ctx.fillStyle = celestialTint(node.color, slot.starClass === 'primary' ? 0.45 : 0.7)
        ctx.beginPath()
        ctx.arc(sx, sy, bgRadius, 0, Math.PI * 2)
        ctx.fill()
        continue
      }

      // 三等游离星：轻盈微光尘点，不喧宾夺主
      if (slot.starClass === 'wanderer' && !isFilterMode && !isAnchoredCenter) {
        const wandR = (0.95 + zoomReveal * 0.65) * Math.min(1.22, Math.max(0.75, scale))
        ctx.globalAlpha = 0.065 + zoomReveal * 0.08
        ctx.fillStyle = celestialTint(node.color, 0.66)
        ctx.beginPath()
        ctx.arc(sx, sy, wandR * 2.4, 0, Math.PI * 2)
        ctx.fill()
        ctx.globalAlpha = 0.36 + zoomReveal * 0.4
        ctx.fillStyle = celestialTint(node.color, 0.78)
        ctx.beginPath()
        ctx.arc(sx, sy, wandR, 0, Math.PI * 2)
        ctx.fill()
        continue
      }

      const isPrimaryStar = slot.starClass === 'primary'
      const focusHighlightMix = isAnchoredCenter
        ? isSelectedFocus
          ? 1
          : isDeactivatingPull
            ? fadeMix
            : hasHoverFocus
              ? hoverMix
              : 0
        : 0
      const baseR = isPrimaryStar ? 3.1 : 1.8
      const scaledR = baseR * Math.min(1.35, Math.max(0.84, Math.sqrt(scale)))
      const r =
        isAnchoredCenter
          ? scaledR * (1 + 0.44 * focusHighlightMix)
          : isSynced || isMatch
            ? scaledR * (1 + 0.32 * (isMatch ? filterMix : 1))
            : isAnchoredNeighbor
              ? scaledR * 1.15
              : scaledR

      const starTone =
        isAnchoredCenter && focusHighlightMix > 0.45
          ? '#f8e2c4'
          : isSynced || isMatch
            ? '#f8e2c4'
            : celestialTint(node.color, isPrimaryStar ? 0.38 : 0.56)

      if (isPrimaryStar || isAnchoredCenter || isAnchoredNeighbor || isMatch || isSynced || isFilterMode) {
        ctx.globalAlpha =
          isAnchoredCenter
            ? 0.095 + (0.22 - 0.095) * focusHighlightMix
            : isSynced
              ? 0.22
              : isMatch
                ? 0.095 + 0.085 * filterMix
                : isAnchoredNeighbor
                  ? 0.11
                  : isPrimaryStar
                    ? 0.095
                    : 0.065
        ctx.fillStyle = (isAnchoredCenter && focusHighlightMix > 0.15) || isSynced || isMatch ? '#f3d2a2' : starTone
        ctx.beginPath()
        ctx.arc(sx, sy, r * 2.7, 0, Math.PI * 2)
        ctx.fill()
      }

      ctx.globalAlpha =
        isAnchoredCenter || isAnchoredNeighbor || isSynced || isMatch || isFilterMode
          ? 1
          : isPrimaryStar
            ? 0.94
            : 0.8
      ctx.fillStyle = starTone
      ctx.beginPath()
      ctx.arc(sx, sy, r, 0, Math.PI * 2)
      ctx.fill()

      // 内芯微亮星点
      if (isPrimaryStar || isAnchoredCenter || isSynced || isMatch) {
        ctx.globalAlpha = isAnchoredCenter || isSynced ? 0.95 : 0.75
        ctx.fillStyle = '#ffffff'
        ctx.beginPath()
        ctx.arc(sx, sy, r * 0.42, 0, Math.PI * 2)
        ctx.fill()
      }

      if (isPrimaryStar || isAnchoredCenter || isSynced || isMatch) {
        const flareStrength = isAnchoredCenter ? focusHighlightMix : isSynced ? 1 : isMatch ? filterMix : 0
        const arm = r * (2.35 + 0.75 * flareStrength)
        ctx.globalAlpha = 0.3 + 0.42 * flareStrength
        ctx.lineWidth = 0.52 + 0.23 * flareStrength
        ctx.strokeStyle = flareStrength > 0.3 ? '#fae8ce' : '#dcecff'
        drawStarFlare(ctx, sx, sy, arm, (isAnchoredCenter && focusHighlightMix > 0.35) || isSynced)
      }

      if (isAnchoredCenter || isSynced || isMatch) {
        ctx.globalAlpha = isAnchoredCenter
          ? 0.58 * Math.max(hasHoverFocus ? hoverMix : 0, fadeMix)
          : isMatch
            ? 0.68 * filterMix
            : 0.68
        if (ctx.globalAlpha > 0.02) {
          ctx.lineWidth = isAnchoredCenter ? 0.78 : 0.72
          ctx.strokeStyle = isAnchoredCenter || isSynced ? '#f3d2a2' : '#e8be84'
          if (isAnchoredCenter && (isSelectedFocus || isDeactivatingPull)) {
            drawAstrolabeRing(ctx, sx, sy, r + 6.5)
          } else {
            ctx.beginPath()
            ctx.arc(sx, sy, r + 4.8, 0, Math.PI * 2)
            ctx.stroke()
          }
        }
      }
    }

    // 3b. 绘制已被拉近屏幕的关联星体（含退出聚焦平滑归位动画）
    if (pulledActiveSet && beamAnchorPos) {
      for (const [nbIdx] of pulledActiveSet) {
        const nbPos = neighborAnchoredPos.get(nbIdx) ?? getPulledNeighborWorldPos(nbIdx)
        if (!nbPos) continue
        const node = g.nodes[nbIdx]!
        const slot = scene.positions[nbIdx]!
        const sx = toSx(nbPos.x)
        const sy = toSy(nbPos.y)
        const isSynced = focus.syncedHoverIndex === nbIdx || (isSelectedFocus && focus.focusIndex === nbIdx)
        const isMatch = focus.matched.size > 0 && focus.matched.has(nbIdx)

        const baseR = slot.magnitude === 1 ? 2.85 : slot.magnitude === 2 ? 2.25 : 1.75
        const scaledR = baseR * Math.min(1.25, Math.max(0.9, Math.sqrt(scale)))
        const r = isSynced || isMatch ? scaledR * 1.35 : scaledR
        const starTone = isSynced || isMatch ? '#f8e2c4' : celestialTint(node.color, 0.42)
        const ringFade = isSelectedFocus ? Math.max(0.25, fadeMix) : fadeMix

        ctx.globalAlpha = (isSynced ? 0.24 : 0.085) * ringFade
        ctx.fillStyle = isSynced || isMatch ? '#f3d2a2' : starTone
        ctx.beginPath()
        ctx.arc(sx, sy, r * 2.5, 0, Math.PI * 2)
        ctx.fill()

        ctx.globalAlpha = Math.max(0.35, ringFade)
        ctx.fillStyle = starTone
        ctx.beginPath()
        ctx.arc(sx, sy, r, 0, Math.PI * 2)
        ctx.fill()

        const arm = r * (isSynced ? 2.9 : 1.95)
        ctx.globalAlpha = (isSynced ? 0.78 : 0.28) * ringFade
        ctx.lineWidth = isSynced ? 0.75 : 0.52
        ctx.strokeStyle = isSynced ? '#fae8ce' : '#dceeff'
        drawStarFlare(ctx, sx, sy, arm, isSynced)

        if (isSynced || isMatch) {
          ctx.globalAlpha = 0.68 * ringFade
          ctx.lineWidth = 0.78
          ctx.strokeStyle = '#f3d2a2'
          ctx.beginPath()
          ctx.arc(sx, sy, r + 4.5, 0, Math.PI * 2)
          ctx.stroke()
        }
      }
    }
    ctx.globalAlpha = 1

    // 4. 星名注记：疏朗留白与细腻字重，聚焦态极简仅显当前点与关联点
    ctx.font = '400 11.5px "Noto Sans SC", system-ui, -apple-system, sans-serif'
    ctx.textBaseline = 'middle'
    ctx.lineJoin = 'round'
    ctx.lineWidth = 2.6
    ctx.strokeStyle = 'rgba(4, 7, 15, 0.88)'

    const boxes: Array<[number, number, number, number]> = []

    const drawSmartLabel = (
      idx: number,
      wx: number,
      wy: number,
      color: string,
      opts: { force?: boolean; anchorSx?: number; isCenter?: boolean; bold?: boolean; alpha?: number } = {},
    ) => {
      const node = g.nodes[idx]!
      const sxStar = toSx(wx)
      const syStar = toSy(wy)
      if (sxStar < 8 || sxStar > w - 8 || syStar < 12 || syStar > h - 12) return

      ctx.save()
      if (opts.alpha !== undefined) ctx.globalAlpha = opts.alpha
      if (opts.bold) {
        ctx.font = '500 13px "Noto Sans SC", system-ui, -apple-system, sans-serif'
      }
      const cacheKey = `${opts.bold ? '1' : '0'}:${node.title}`
      let tw = titleWidthCache.get(cacheKey)
      if (tw === undefined) {
        tw = ctx.measureText(node.title).width
        titleWidthCache.set(cacheKey, tw)
      }
      const rightLimit = isSelectedFocus && w >= 1024 ? w - Math.min(396, w * 0.34) - 28 : w - 14

      let placeLeft =
        !opts.isCenter &&
        opts.anchorSx !== undefined &&
        (sxStar < opts.anchorSx - 18 || sxStar + tw + 24 > rightLimit)
      if (placeLeft && sxStar - 11 - tw < 12 && sxStar + 11 + tw <= rightLimit) {
        placeLeft = false
      } else if (!placeLeft && !opts.isCenter && sxStar + 11 + tw > rightLimit && sxStar - 11 - tw >= 12) {
        placeLeft = true
      }

      const baseSy = opts.isCenter ? syStar - 18 : syStar
      let sxText = opts.isCenter ? sxStar : placeLeft ? sxStar - 11 : sxStar + 11
      if (!opts.isCenter) {
        if (placeLeft) sxText = Math.max(tw + 14, sxText)
        else sxText = Math.min(rightLimit - tw, sxText)
      }
      ctx.textAlign = opts.isCenter ? 'center' : placeLeft ? 'right' : 'left'

      const boxX = opts.isCenter ? sxText - tw / 2 - 8 : placeLeft ? sxText - tw - 8 : sxText - 8
      const boxIntersects = (b0: [number, number, number, number]) =>
        boxes.some((b) => b0[0] < b[0] + b[2] && b0[0] + b0[2] > b[0] && b0[1] < b[1] + b[3] && b0[1] + b0[3] > b[1])

      let sy = baseSy
      let box: [number, number, number, number] = [boxX - 2, sy - 14, tw + 20, 28]
      if (opts.force && !opts.isCenter) {
        for (const dyOff of [0, -14, 14, -28, 28, -42, 42]) {
          const candSy = Math.max(18, Math.min(h - 18, baseSy + dyOff))
          const candBox: [number, number, number, number] = [boxX - 2, candSy - 14, tw + 20, 28]
          if (!boxIntersects(candBox)) {
            sy = candSy
            box = candBox
            break
          }
        }
      } else if (!opts.force && boxIntersects(box)) {
        ctx.restore()
        return
      }
      boxes.push(box)
      ctx.strokeText(node.title, sxText, sy)
      ctx.fillStyle = color
      ctx.fillText(node.title, sxText, sy)
      ctx.restore()
    }

    const drawOverviewLabels = (alphaScale = 1) => {
      if (alphaScale <= 0.02) return
      const LABEL_MAX =
        effectiveMatched.size > 0
          ? 24
          : effectiveCategory
            ? 24
            : scale >= 1.32
              ? 60
              : scale >= 0.96
                ? 38
                : 22

      const drawNonFocusLabel = (
        idx: number,
        wx: number,
        wy: number,
        color: string,
        force = false,
        bold = false,
        alpha = 1,
      ) => {
        if (!force && boxes.length >= LABEL_MAX) return
        drawSmartLabel(idx, wx, wy, color, { force, bold, alpha: alpha * alphaScale })
      }

      if (hasHoverFocus && activeFocusIdx !== null && activeAnchorPos) {
        drawNonFocusLabel(activeFocusIdx, activeAnchorPos.x, activeAnchorPos.y, 'rgba(255, 242, 224, 0.98)', true, true, Math.max(0.25, hoverMix))
      }

      for (const idx of effectiveMatched) {
        if (boxes.length >= LABEL_MAX) break
        const c = labelCandidates.get(idx)
        if (c) drawNonFocusLabel(idx, c.x, c.y, 'rgba(255, 255, 255, 0.94)')
      }

      if (effectiveCategory) {
        for (const idx of rankedIndices) {
          if (boxes.length >= LABEL_MAX) break
          if (!isCategoryHit(idx)) continue
          const c = labelCandidates.get(idx)
          if (c) drawNonFocusLabel(idx, c.x, c.y, 'rgba(236, 244, 255, 0.86)')
        }
      } else {
        // 初始仅一等主星显示名称
        for (const idx of rankedIndices) {
          if (boxes.length >= LABEL_MAX) break
          const slot = scene.positions[idx]
          if (!slot || slot.starClass !== 'primary') continue
          const pos = labelCandidates.get(idx)
          if (pos) drawNonFocusLabel(idx, pos.x, pos.y, 'rgba(220, 234, 252, 0.74)')
        }
        // 中等放大渐显二等副星名称
        if (scale > 0.96) {
          const subFade = Math.min(1, 0.28 + ((scale - 0.96) / 0.36) * 0.72)
          for (const idx of rankedIndices) {
            if (boxes.length >= LABEL_MAX) break
            const slot = scene.positions[idx]
            if (!slot || slot.starClass !== 'sub') continue
            const pos = labelCandidates.get(idx)
            if (pos) drawNonFocusLabel(idx, pos.x, pos.y, 'rgba(198, 218, 244, 0.68)', false, false, subFade)
          }
        }
        // 放大时适当展示三等游离星标题
        if (scale > 1.32) {
          const wanderFade = Math.min(0.82, 0.24 + ((scale - 1.32) / 0.42) * 0.58)
          for (const idx of rankedIndices) {
            if (boxes.length >= LABEL_MAX) break
            const slot = scene.positions[idx]
            if (!slot || slot.starClass !== 'wanderer') continue
            const pos = labelCandidates.get(idx)
            if (pos) drawNonFocusLabel(idx, pos.x, pos.y, 'rgba(176, 202, 234, 0.62)', false, false, wanderFade)
          }
        }
      }
    }

    if (beamFocusIdx !== null && beamAnchorPos && (isSelectedFocus || dimBlend > 0.04)) {
      const lblAlpha = Math.max(0.04, Math.min(1, fadeMix))
      const anchorSx = toSx(beamAnchorPos.x)
      drawSmartLabel(beamFocusIdx, beamAnchorPos.x, beamAnchorPos.y, 'rgba(255, 245, 232, 0.98)', {
        force: true,
        isCenter: true,
        bold: true,
        alpha: lblAlpha,
      })

      for (const [nbIdx, nbPos] of neighborAnchoredPos) {
        const isSynced = focus.syncedHoverIndex === nbIdx || focus.focusIndex === nbIdx
        drawSmartLabel(
          nbIdx,
          nbPos.x,
          nbPos.y,
          isSynced ? 'rgba(248, 224, 188, 0.98)' : 'rgba(226, 238, 255, 0.84)',
          { force: true, anchorSx, bold: isSynced, alpha: lblAlpha },
        )
      }

      if (dimBlend < 0.72) {
        drawOverviewLabels(1 - dimBlend / 0.72)
      }
    } else {
      drawOverviewLabels(1)
    }

    // 5. 关联丝线语义注记徽章
    if (activeEdgeCallouts.length) {
      ctx.save()
      ctx.font = '400 10.5px "Noto Sans SC", system-ui, sans-serif'
      ctx.textBaseline = 'middle'
      ctx.textAlign = 'center'
      ctx.lineJoin = 'round'
      ctx.lineWidth = 3
      ctx.strokeStyle = 'rgba(4, 7, 15, 0.92)'
      for (const callout of activeEdgeCallouts) {
        ctx.strokeText(callout.label, callout.mx, callout.my - 11)
        ctx.fillStyle = 'rgba(248, 224, 188, 0.92)'
        ctx.fillText(callout.label, callout.mx, callout.my - 11)
      }
      ctx.restore()
    }
  }

  // ── 指针与深空星图拖拽 / 缩放 / 点空白退出聚焦交互 ──
  const activePointers = new Map<number, { x: number; y: number }>()
  let dragMoved = false
  let lastSingle = { x: 0, y: 0 }
  let lastPinchDist = 0

  function onPointerDown(e: PointerEvent) {
    if (e.pointerType === 'mouse' && e.button !== 0) return
    stopAnim()
    activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
    canvas.setPointerCapture(e.pointerId)

    if (activePointers.size === 1) {
      dragMoved = false
      lastSingle = { x: e.clientX, y: e.clientY }
    } else if (activePointers.size === 2) {
      dragMoved = true
      const pts = [...activePointers.values()]
      lastPinchDist = Math.hypot(pts[1]!.x - pts[0]!.x, pts[1]!.y - pts[0]!.y)
    }
  }

  function onPointerMove(e: PointerEvent) {
    const rect = canvas.getBoundingClientRect()
    const sx = e.clientX - rect.left
    const sy = e.clientY - rect.top

    if (activePointers.has(e.pointerId)) {
      activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY })

      if (activePointers.size === 2) {
        const pts = [...activePointers.values()]
        const dist = Math.hypot(pts[1]!.x - pts[0]!.x, pts[1]!.y - pts[0]!.y)
        const midX = (pts[0]!.x + pts[1]!.x) / 2 - rect.left
        const midY = (pts[0]!.y + pts[1]!.y) / 2 - rect.top
        if (lastPinchDist > 1 && dist > 1) zoomBy(dist / lastPinchDist, midX, midY)
        lastPinchDist = dist
        return
      }

      if (activePointers.size === 1) {
        const dx = e.clientX - lastSingle.x
        const dy = e.clientY - lastSingle.y
        if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
          dragMoved = true
          userAdjustedCamera = true
        }
        view.ox += dx
        view.oy += dy
        clampCamera()
        lastSingle = { x: e.clientX, y: e.clientY }
        requestDraw()
        return
      }
    }

    if (e.pointerType === 'mouse') {
      const hit = hitTest(sx, sy, 'mouse')
      const node = hit && graph ? graph.nodes[hit.idx]! : null
      canvas.style.cursor = hit ? 'pointer' : 'grab'
      callbacks.onHoverChange?.(node, sx, sy)
    }
  }

  function onPointerUp(e: PointerEvent) {
    const wasSingleTap =
      activePointers.size === 1 && !dragMoved && (e.pointerType !== 'mouse' || e.button === 0)
    activePointers.delete(e.pointerId)
    if (activePointers.size === 1) {
      const rem = [...activePointers.values()][0]!
      lastSingle = { x: rem.x, y: rem.y }
    } else if (activePointers.size < 2) {
      lastPinchDist = 0
    }

    if (!wasSingleTap) return
    const rect = canvas.getBoundingClientRect()
    const hit = hitTest(e.clientX - rect.left, e.clientY - rect.top, e.pointerType)
    if (hit && graph) {
      callbacks.onSelect?.(graph.nodes[hit.idx]!)
    } else if (focus.selectedIndex !== null) {
      callbacks.onBackgroundClick?.()
    }
  }

  function onPointerCancel(e: PointerEvent) {
    activePointers.delete(e.pointerId)
    lastPinchDist = 0
  }

  function onPointerLeave() {
    if (activePointers.size === 0) {
      canvas.style.cursor = 'grab'
      callbacks.onHoverChange?.(null, 0, 0)
    }
  }

  function onWheel(e: WheelEvent) {
    e.preventDefault()
    const rect = canvas.getBoundingClientRect()
    const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15
    zoomBy(factor, e.clientX - rect.left, e.clientY - rect.top)
  }

  function onDblClick(e: MouseEvent) {
    const rect = canvas.getBoundingClientRect()
    const hit = hitTest(e.clientX - rect.left, e.clientY - rect.top, 'mouse')
    if (!hit && focus.selectedIndex === null) fitToView(true)
  }

  canvas.addEventListener('pointerdown', onPointerDown)
  canvas.addEventListener('pointermove', onPointerMove)
  canvas.addEventListener('pointerup', onPointerUp)
  canvas.addEventListener('pointercancel', onPointerCancel)
  canvas.addEventListener('pointerleave', onPointerLeave)
  canvas.addEventListener('wheel', onWheel, { passive: false })
  canvas.addEventListener('dblclick', onDblClick)

  return {
    setGraph(nextGraph: WordGraph, ranked: number[], sky: ConstellationsLayoutResult) {
      graph = nextGraph
      rankedIndices = ranked
      skyScene = sky
      rebuildSpatialBuffers()
      userAdjustedCamera = false
      selectedAnchorWorld = null
      centerShiftFrom = null
      focusPullProgress = 0
      focusFadeProgress = 0
      hoverBlend = 0
      targetHoverBlend = 0
      lastHoveredIdx = null
      filterBlend = 0
      targetFilterBlend = 0
      cachedFilterMatched = new Set()
      cachedFilterCategory = null
      lastActiveFocusEdges = []
      pullTargets.clear()
      pullTargetIdx = null
      pullTargetAnchor = null
      const cam = computeOverviewCamera()
      if (cam) animateTransition(cam, 0, 0, false)
    },
    setFocusState(next: RenderFocusState) {
      const prevSelected = focus.selectedIndex
      const prevEdges = focus.focusEdges
      focus = next
      if (next.selectedIndex === null) {
        pendingFocusScale = null
      } else {
        if (next.focusEdges.length > 0) {
          lastActiveFocusEdges = next.focusEdges.slice()
        }
        if (
          selectedAnchorWorld &&
          selectedAnchorWorld.idx === next.selectedIndex &&
          (next.selectedIndex !== prevSelected || next.focusEdges !== prevEdges)
        ) {
          const w = Math.max(320, canvas.width / dpr)
          const ratioX = activeFocusOptions.offsetRatioX ?? (w < 1024 ? 0.5 : 0.39)
          const ratioY = activeFocusOptions.offsetRatioY ?? (w < 1024 ? 0.28 : 0.5)
          rebuildPullTargets(next.selectedIndex, selectedAnchorWorld, pendingFocusScale ?? view.scale, ratioX, ratioY)
        }
      }

      if (next.selectedIndex === null && next.focusIndex !== null) {
        lastHoveredIdx = next.focusIndex
        targetHoverBlend = 1
      } else {
        targetHoverBlend = 0
      }

      if (next.matched.size > 0 || Boolean(next.activeCategory)) {
        cachedFilterMatched = next.matched
        cachedFilterCategory = next.activeCategory
        targetFilterBlend = 1
      } else {
        targetFilterBlend = 0
      }

      ensureMicroAnim()
      if (next.selectedIndex !== prevSelected) ensureFocusPulse()
      requestDraw()
    },
    focusStar,
    resize,
    requestDraw,
    fitToView,
    zoomBy,
    pause() {
      if (paused || destroyed) return
      paused = true
      if (raf) {
        cancelAnimationFrame(raf)
        raf = 0
      }
      stopAnim()
      stopMicroAnim()
      stopFocusPulse()
      activePointers.clear()
      lastPinchDist = 0
      hoverBlend = targetHoverBlend
      filterBlend = targetFilterBlend
      if (hoverBlend <= 0.001) lastHoveredIdx = null
      if (filterBlend <= 0.001) {
        cachedFilterMatched = new Set()
        cachedFilterCategory = null
      }
      if (focus.selectedIndex !== null) {
        focusPullProgress = 1
        focusFadeProgress = 1
        centerShiftFrom = null
      }
    },
    resume() {
      if (!paused || destroyed) return
      paused = false
      resize(false)
      ensureMicroAnim()
      ensureFocusPulse()
      requestDraw()
    },
    destroy() {
      destroyed = true
      paused = true
      if (raf) cancelAnimationFrame(raf)
      stopAnim()
      stopMicroAnim()
      stopFocusPulse()
      canvas.removeEventListener('pointerdown', onPointerDown)
      canvas.removeEventListener('pointermove', onPointerMove)
      canvas.removeEventListener('pointerup', onPointerUp)
      canvas.removeEventListener('pointercancel', onPointerCancel)
      canvas.removeEventListener('pointerleave', onPointerLeave)
      canvas.removeEventListener('wheel', onWheel)
      canvas.removeEventListener('dblclick', onDblClick)
    },
  }
}

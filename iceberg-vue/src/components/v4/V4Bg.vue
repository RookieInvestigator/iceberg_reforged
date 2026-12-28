<script setup lang="ts">
/**
 * V4Bg —— 隔离于 V3 的独立背景层控制器：
 * - 'black'：纯黑极简零开销；
 * - 'static'（冰山）：高度严格跟随整页文档长度展开的多边形低面 SVG 冰山，
 *   具备显眼的双层水平面波浪与海平面上下起伏呼吸、冰山浮力上下浮动、
 *   极地多边形云朵浮现飘移，以及水下气泡上浮并在水面下不同高度渐隐消散；
 * - 'liquid'（液态）：纯净 WebGL 液态流体渐变 + IGN 抗色带，无多余装饰元素；
 * - '3d'（3D 冰山）：复用站内 /3d 现成 3D 冰山引擎，随词条墙滚动螺旋潜入深渊。
 */
import { computed, defineAsyncComponent, nextTick, onActivated, onDeactivated, onMounted, onUnmounted, ref, watch } from 'vue'
import { useEventListener } from '@vueuse/core'
import { overlayActive } from '../../lib/overlayLock'
import { reducedMotion as osReducedMotion } from '../../lib/motion'
import { reducedMotion as userReducedMotion, v4BgMode, v4RenderPreset } from '../../lib/v4/store'
import LiquidGradient from '../layout/LiquidGradient.vue'

const V4Bg3D = defineAsyncComponent(() => import('./V4Bg3D.vue'))
const AsciiParticles = import.meta.env.DEV ? defineAsyncComponent(() => import('../home/AsciiParticles.vue')) : null

const mode = v4BgMode
const preset = v4RenderPreset
const isOverlay = overlayActive
const userReduced = userReducedMotion
const isHidden = ref(typeof document !== 'undefined' ? document.hidden : false)
const isFrozen = computed(() => osReducedMotion.value || userReduced.value || isHidden.value)
const staticAnimated = computed(() => mode.value === 'static' && !isFrozen.value && preset.value !== 'ultra')

const scrollDepth = ref(0)
const stableDocHeight = ref(0)
let stableScrollMax = 0
const bgRootRef = ref<HTMLElement | null>(null)
const liquidFps = ref(30)
const bubbleCanvasRef = ref<HTMLCanvasElement | null>(null)
let scrolling = false
let wallHover = false
let wallEl: HTMLElement | null = null
let scrollTick = 0
let scrollStopTimer = 0
let hoverStopTimer = 0
let layoutRo: ResizeObserver | null = null

function measureStableMetrics() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return
  const captureEl = document.getElementById('v4-capture')
  const gateEl = document.getElementById('v4-footer-gate')
  if (captureEl && gateEl) {
    const captureRect = captureEl.getBoundingClientRect()
    const gateRect = gateEl.getBoundingClientRect()
    const docOffset = captureRect.top + window.scrollY
    const nextH = Math.max(window.innerHeight, Math.round(gateRect.bottom - captureRect.top + 48))
    if (stableDocHeight.value !== nextH) stableDocHeight.value = nextH
    stableScrollMax = Math.max(0, docOffset + nextH - window.innerHeight)
    return
  }
  const fallbackH = Math.max(window.innerHeight, document.documentElement.scrollHeight)
  if (stableDocHeight.value !== fallbackH) stableDocHeight.value = fallbackH
  stableScrollMax = Math.max(0, fallbackH - window.innerHeight)
}

function fpsOverride(key: string, fallback: number): number {
  try {
    const v = Number(new URLSearchParams(window.location.search).get(key))
    return Number.isFinite(v) && v > 0 ? Math.min(v, 120) : fallback
  } catch {
    return fallback
  }
}

function refreshFps() {
  const ultra = preset.value === 'ultra'
  if (isOverlay.value || isHidden.value) {
    liquidFps.value = ultra ? 6 : 10
    return
  }
  const scrollFps = ultra ? 10 : fpsOverride('scrollFps', 24)
  const hoverFps = ultra ? 8 : fpsOverride('hoverFps', 20)
  const idleFps = ultra ? 14 : fpsOverride('idleFps', 30)
  liquidFps.value = scrolling ? scrollFps : wallHover ? hoverFps : idleFps
}

watch([isOverlay, preset, isHidden], refreshFps)

function onVisibility() {
  isHidden.value = document.hidden
  syncBubbleLoop()
}

function updateScrollDepth() {
  if (!stableScrollMax) measureStableMetrics()
  const max = stableScrollMax
  const raw = max > 0 ? Math.max(0, Math.min(window.scrollY / max, 1)) : 0
  const quantized = Math.round(raw * 500) / 500
  if (scrollDepth.value !== quantized) scrollDepth.value = quantized
}

function onScroll() {
  if (scrollTick || mode.value === 'black') return
  scrollTick = requestAnimationFrame(() => {
    scrollTick = 0
    updateScrollDepth()
    if (mode.value === 'liquid') {
      if (!scrolling) {
        scrolling = true
        refreshFps()
      }
      if (scrollStopTimer) window.clearTimeout(scrollStopTimer)
      scrollStopTimer = window.setTimeout(() => {
        scrolling = false
        refreshFps()
      }, 200)
    }
  })
}

function onWallPointer(e: Event) {
  if (mode.value !== 'liquid') return
  if (!wallEl || !wallEl.isConnected) {
    wallEl = document.getElementById('v4-strata')
  }
  const target = e.target as Node | null
  const inWall = !!(wallEl && target && wallEl.contains(target))
  if (inWall !== wallHover) {
    wallHover = inWall
    if (hoverStopTimer) window.clearTimeout(hoverStopTimer)
    if (!inWall) hoverStopTimer = window.setTimeout(() => refreshFps(), 150)
    else refreshFps()
  }
}

const liquidShift = computed(() => Math.min(0.8, Math.pow(scrollDepth.value, 0.86) * 0.8))
const liquidScale = computed(() => (preset.value === 'ultra' ? 0.35 : 0.65))
const liquidSeed = ref(Math.floor(Math.random() * 1001))

// ── ASCII 粒子图形背景（3 张 SVG 图形切换 + 鼠标斥力 + 滚动/指针视差） ──
const asciiCanvasRef = ref<HTMLElement | null>(null)
let asciiFine = false
let asciiRaf = 0
let asciiTx = 0
let asciiTy = 0
let asciiX = 0
let asciiY = 0
let asciiVx = 0
let asciiVy = 0
let asciiLastNow = 0

function applyAsciiTransform() {
  const canvas = asciiCanvasRef.value
  if (!canvas) return
  const depth = scrollDepth.value
  canvas.style.transform = `perspective(1400px) translate3d(${(asciiX * 6).toFixed(2)}px, ${(asciiY * 4 - depth * 60).toFixed(2)}px, 0) rotateX(${(asciiY * 0.25).toFixed(3)}deg) rotateY(${(-asciiX * 0.3).toFixed(3)}deg) scale(1.05)`
}

function stepAsciiParallax(now: number) {
  asciiRaf = 0
  if (mode.value !== 'ascii' || isFrozen.value || !pageActive) return
  const dt = asciiLastNow > 0 ? Math.min(0.032, Math.max(0.001, (now - asciiLastNow) * 0.001)) : 0.016
  asciiLastNow = now
  // 弹簧力学：指针移动后背景有轻微惯性/回弹，与首页入口磁吸保持同一物理语言
  const stiffness = 130
  const damping = 18
  asciiVx += (-stiffness * (asciiX - asciiTx) - damping * asciiVx) * dt
  asciiVy += (-stiffness * (asciiY - asciiTy) - damping * asciiVy) * dt
  asciiX += asciiVx * dt
  asciiY += asciiVy * dt
  applyAsciiTransform()
  if (
    Math.abs(asciiTx - asciiX) > 0.002
    || Math.abs(asciiTy - asciiY) > 0.002
    || Math.abs(asciiVx) > 0.01
    || Math.abs(asciiVy) > 0.01
  ) {
    asciiRaf = requestAnimationFrame(stepAsciiParallax)
  } else {
    asciiX = asciiTx
    asciiY = asciiTy
    asciiVx = 0
    asciiVy = 0
    asciiLastNow = 0
  }
}

function onAsciiPointerMove(e: PointerEvent) {
  if (mode.value !== 'ascii' || isFrozen.value || !pageActive || !asciiFine) return
  asciiTx = (e.clientX / window.innerWidth - 0.5) * 2
  asciiTy = (e.clientY / window.innerHeight - 0.5) * 2
  if (!asciiRaf) {
    asciiLastNow = performance.now()
    asciiRaf = requestAnimationFrame(stepAsciiParallax)
  }
}

function bindAsciiParallax() {
  if (typeof window === 'undefined') return
  asciiFine = window.matchMedia('(pointer: fine)').matches
  window.addEventListener('pointermove', onAsciiPointerMove, { passive: true })
  applyAsciiTransform()
}

function unbindAsciiParallax() {
  if (typeof window === 'undefined') return
  window.removeEventListener('pointermove', onAsciiPointerMove)
  if (asciiRaf) {
    cancelAnimationFrame(asciiRaf)
    asciiRaf = 0
  }
  asciiVx = 0
  asciiVy = 0
  asciiLastNow = 0
}

watch(mode, (m) => {
  if (typeof window === 'undefined') return
  if (m === 'ascii') bindAsciiParallax()
  else unbindAsciiParallax()
}, { immediate: true })

watch(scrollDepth, () => {
  if (mode.value === 'ascii') applyAsciiTransform()
})

watch(isFrozen, (frozen) => {
  if (frozen && asciiRaf) {
    cancelAnimationFrame(asciiRaf)
    asciiRaf = 0
  }
})

// ── 水下气泡系统（严格在 28% 动态水面以下，上浮并在不同高度自然渐隐消失） ──
const BUBBLE_COUNT = 84
const bX = new Float32Array(BUBBLE_COUNT)
const bStartD = new Float32Array(BUBBLE_COUNT)
const bEndD = new Float32Array(BUBBLE_COUNT)
const bPhase = new Float32Array(BUBBLE_COUNT)
const bSpeedPx = new Float32Array(BUBBLE_COUNT)
const bRadius = new Float32Array(BUBBLE_COUNT)
const bSwayAmp = new Float32Array(BUBBLE_COUNT)
const bSwayFreq = new Float32Array(BUBBLE_COUNT)
const bAlpha = new Float32Array(BUBBLE_COUNT)
let bubblesInited = false
let bubbleCtx: CanvasRenderingContext2D | null = null
let bw = 0
let bh = 0
let bScale = 0.75
let bubbleRaf = 0
let bubbleLastTick = 0
let pageActive = true

function spawnBubble(i: number, randomPhase: boolean) {
  bX[i] = 0.04 + Math.random() * 0.92
  // 气泡终结高度：均匀分布在 29.2%（刚贴近水线下方）到 89%（深渊）之间，各在不同水深消散
  const tierRoll = Math.random()
  let endD: number
  if (tierRoll < 0.35) endD = 0.292 + Math.random() * 0.14
  else if (tierRoll < 0.72) endD = 0.43 + Math.random() * 0.24
  else endD = 0.67 + Math.random() * 0.22

  const riseSpan = 0.055 + Math.random() * 0.18
  bEndD[i] = endD
  bStartD[i] = Math.min(0.985, endD + riseSpan)
  bPhase[i] = randomPhase ? Math.random() : 0
  bSpeedPx[i] = 34 + Math.random() * 48
  bRadius[i] = 2.6 + Math.random() * 4.4
  bSwayAmp[i] = 5 + Math.random() * 14
  bSwayFreq[i] = 1.0 + Math.random() * 1.6
  bAlpha[i] = 0.38 + Math.random() * 0.46
}

function initBubbles() {
  if (bubblesInited) return
  bubblesInited = true
  for (let i = 0; i < BUBBLE_COUNT; i++) {
    spawnBubble(i, true)
  }
}

function resizeBubbleCanvas() {
  const c = bubbleCanvasRef.value
  if (!c) return
  bScale = 0.75
  const nw = Math.max(200, Math.round(window.innerWidth * bScale))
  const nh = Math.max(200, Math.round(window.innerHeight * bScale))
  if (c.width !== nw || c.height !== nh) {
    c.width = nw
    c.height = nh
  }
  bw = nw
  bh = nh
  bubbleCtx = c.getContext('2d')
}

function drawBubbleFrame(now: number, advance: boolean) {
  const ctx = bubbleCtx
  if (!ctx || bw <= 0 || bh <= 0) return
  const dt = bubbleLastTick > 0 ? Math.min(0.1, (now - bubbleLastTick) / 1000) : 0.033
  bubbleLastTick = now

  ctx.clearRect(0, 0, bw, bh)

  const docH = Math.max(window.innerHeight, bgRootRef.value?.clientHeight || stableDocHeight.value || document.documentElement.scrollHeight)
  const scrollY = window.scrollY
  const viewW = window.innerWidth
  const viewH = window.innerHeight
  const tSec = now * 0.001
  // 与前景海浪上下起伏（5.4s 周期，±24px 振幅）实时同步水面高度
  const waterlineDocY = docH * 0.28 + Math.sin((tSec / 5.4) * Math.PI * 2) * 24

  for (let i = 0; i < BUBBLE_COUNT; i++) {
    if (advance) {
      const spanPx = Math.max(200, (bStartD[i] - bEndD[i]) * docH)
      bPhase[i] += (bSpeedPx[i] * dt) / spanPx
      if (bPhase[i] >= 1) {
        spawnBubble(i, false)
      }
    }

    const p = bPhase[i]
    const docY = (bStartD[i] + (bEndD[i] - bStartD[i]) * p) * docH
    if (docY <= waterlineDocY + 8) continue

    const screenY = docY - scrollY
    if (screenY < -24 || screenY > viewH + 24) continue

    const fadeIn = Math.min(1, p / 0.14)
    const fadeOut = p > 0.72 ? Math.max(0, 1 - (p - 0.72) / 0.28) : 1
    const surfaceFade = Math.min(1, Math.max(0, (docY - (waterlineDocY + 8)) / 42))
    const alpha = bAlpha[i] * fadeIn * fadeOut * surfaceFade
    if (alpha <= 0.01) continue

    const depthRatio = Math.min(1, Math.max(0, (docY / docH - 0.28) / 0.7))
    const swayX = Math.sin(tSec * bSwayFreq[i] + i * 1.37) * bSwayAmp[i]
    const cx = (bX[i] * viewW + swayX) * bScale
    const cy = screenY * bScale
    const shrink = p > 0.76 ? 1 - ((p - 0.76) / 0.24) * 0.48 : 1
    const r = Math.max(1.2, bRadius[i] * shrink * (1 - depthRatio * 0.16) * bScale)

    const cr = Math.round(176 - depthRatio * 68)
    const cg = Math.round(234 - depthRatio * 42)
    const cb = 255

    ctx.strokeStyle = `rgba(${cr}, ${cg}, ${cb}, ${(alpha * 0.95).toFixed(3)})`
    ctx.fillStyle = `rgba(${cr}, ${cg}, ${cb}, ${(alpha * 0.26).toFixed(3)})`
    ctx.lineWidth = 1.15
    ctx.beginPath()
    ctx.arc(cx, cy, r, 0, Math.PI * 2)
    ctx.fill()
    ctx.stroke()

    if (r >= 2.1) {
      ctx.fillStyle = `rgba(245, 252, 255, ${(alpha * 0.88).toFixed(3)})`
      ctx.beginPath()
      ctx.arc(cx - r * 0.34, cy - r * 0.34, Math.max(0.65, r * 0.26), 0, Math.PI * 2)
      ctx.fill()
    }
  }
}

function bubbleLoop(now: number) {
  bubbleRaf = 0
  if (!staticAnimated.value || !pageActive || isHidden.value || isOverlay.value) return
  if (now - bubbleLastTick >= 30) {
    drawBubbleFrame(now, true)
  }
  bubbleRaf = requestAnimationFrame(bubbleLoop)
}

function syncBubbleLoop() {
  if (bubbleRaf) {
    cancelAnimationFrame(bubbleRaf)
    bubbleRaf = 0
  }
  if (!staticAnimated.value || !pageActive || isHidden.value || isOverlay.value) return
  initBubbles()
  resizeBubbleCanvas()
  bubbleLastTick = performance.now()
  drawBubbleFrame(bubbleLastTick, false)
  bubbleRaf = requestAnimationFrame(bubbleLoop)
}

watch([staticAnimated, isOverlay], () => {
  requestAnimationFrame(syncBubbleLoop)
})
watch(mode, () => {
  void nextTick(() => {
    measureStableMetrics()
    bindStableObserver()
    updateScrollDepth()
  })
  onScroll()
  refreshFps()
  requestAnimationFrame(syncBubbleLoop)
})

useEventListener(window, 'scroll', onScroll, { passive: true })
useEventListener(window, 'resize', () => {
  measureStableMetrics()
  updateScrollDepth()
  resizeBubbleCanvas()
}, { passive: true })
useEventListener(document, 'pointerover', onWallPointer, { passive: true })
useEventListener(document, 'visibilitychange', onVisibility)

function bindStableObserver() {
  layoutRo?.disconnect()
  if (typeof ResizeObserver === 'undefined') return
  layoutRo = new ResizeObserver(() => {
    measureStableMetrics()
    updateScrollDepth()
  })
  const strataWrap = document.getElementById('v4-strata-wrap')
  const mast = document.querySelector('#v4-capture .v4-mast')
  if (strataWrap) layoutRo.observe(strataWrap)
  if (mast) layoutRo.observe(mast)
}

onMounted(() => {
  pageActive = true
  measureStableMetrics()
  updateScrollDepth()
  bindStableObserver()
  refreshFps()
  syncBubbleLoop()
  if (mode.value === 'ascii') applyAsciiTransform()
})
onActivated(() => {
  pageActive = true
  wallEl = null
  measureStableMetrics()
  updateScrollDepth()
  bindStableObserver()
  liquidSeed.value = Math.floor(Math.random() * 1001)
  refreshFps()
  syncBubbleLoop()
})
onDeactivated(() => {
  pageActive = false
  layoutRo?.disconnect()
  if (bubbleRaf) {
    cancelAnimationFrame(bubbleRaf)
    bubbleRaf = 0
  }
  if (scrollStopTimer) window.clearTimeout(scrollStopTimer)
  if (hoverStopTimer) window.clearTimeout(hoverStopTimer)
  if (mode.value === 'ascii') unbindAsciiParallax()
})
onUnmounted(() => {
  pageActive = false
  layoutRo?.disconnect()
  layoutRo = null
  if (scrollTick) cancelAnimationFrame(scrollTick)
  if (bubbleRaf) cancelAnimationFrame(bubbleRaf)
  if (scrollStopTimer) window.clearTimeout(scrollStopTimer)
  if (hoverStopTimer) window.clearTimeout(hoverStopTimer)
  unbindAsciiParallax()
  wallEl = null
})
</script>

<template>
  <div
    v-if="mode !== 'black'"
    id="v4-bg"
    ref="bgRootRef"
    class="v4-bg-root"
    :class="[
      mode === 'static' ? 'is-fullpage' : 'is-viewport',
      { 'is-paused': !staticAnimated },
    ]"
    :style="[
      { '--v4-bg-depth': scrollDepth },
      mode === 'static' && stableDocHeight > 0
        ? { height: `${stableDocHeight}px` }
        : undefined,
    ]"
    aria-hidden="true"
  >
    <!-- 1. 高度跟随页面总高度的主题色无描边低面 SVG 冰山 + 云朵浮现 + 海面双层波浪呼吸 + 水下气泡上浮消散 -->
    <div v-if="mode === 'static'" class="v4-bg-wrap">
      <div class="v4-poly-sky" />
      <div class="v4-poly-glow" />

      <!-- 极地天穹低面体积云（纯填充零描边，暖橙底缘受光 × 冰蓝上背阴影） -->
      <div class="v4-clouds-layer">
        <svg class="v4-cloud v4-cloud-1" viewBox="0 0 320 88" preserveAspectRatio="xMidYMid meet">
          <polygon points="10,66 56,34 98,46 72,68" fill="#ffe4cc" fill-opacity="0.72" />
          <polygon points="56,34 118,12 158,36 98,46" fill="#fff6ee" fill-opacity="0.92" />
          <polygon points="118,12 184,22 214,42 158,36" fill="#d9ecfa" fill-opacity="0.82" />
          <polygon points="158,36 214,42 264,34 306,64 226,64" fill="#c3e1f6" fill-opacity="0.76" />
          <polygon points="98,46 158,36 226,64 134,70 72,68" fill="#81aed6" fill-opacity="0.68" />
          <polygon points="10,66 72,68 134,70 226,64 306,64 244,76 48,76" fill="#ff9a3c" fill-opacity="0.52" />
        </svg>

        <svg class="v4-cloud v4-cloud-2" viewBox="0 0 260 76" preserveAspectRatio="xMidYMid meet">
          <polygon points="12,56 54,28 96,40 68,60" fill="#ffe9d6" fill-opacity="0.68" />
          <polygon points="54,28 118,10 158,30 96,40" fill="#f7fbff" fill-opacity="0.88" />
          <polygon points="158,30 212,24 246,54 198,52" fill="#badbf4" fill-opacity="0.72" />
          <polygon points="96,40 158,30 198,52 128,60 68,60" fill="#77a7d2" fill-opacity="0.68" />
          <polygon points="12,56 68,60 128,60 246,54 188,66 42,66" fill="#ffb36f" fill-opacity="0.34" />
        </svg>

        <svg class="v4-cloud v4-cloud-3" viewBox="0 0 300 84" preserveAspectRatio="xMidYMid meet">
          <polygon points="16,62 66,30 116,44 84,66" fill="#ffdfc2" fill-opacity="0.70" />
          <polygon points="66,30 138,12 184,34 116,44" fill="#fff5eb" fill-opacity="0.88" />
          <polygon points="184,34 248,26 286,58 232,54" fill="#cbe3f5" fill-opacity="0.70" />
          <polygon points="116,44 184,34 232,54 156,66 84,66" fill="#7da9d2" fill-opacity="0.66" />
          <polygon points="16,62 84,66 156,66 286,58 222,72 48,72" fill="#ff9a3c" fill-opacity="0.40" />
        </svg>

        <svg class="v4-cloud v4-cloud-4" viewBox="0 0 220 64" preserveAspectRatio="xMidYMid meet">
          <polygon points="10,46 56,18 98,32 72,50" fill="#dceefa" fill-opacity="0.68" />
          <polygon points="56,18 126,10 164,30 98,32" fill="#f1f8fe" fill-opacity="0.82" />
          <polygon points="98,32 164,30 208,48 134,54 72,50" fill="#6997c0" fill-opacity="0.66" />
        </svg>

        <svg class="v4-cloud v4-cloud-5" viewBox="0 0 260 74" preserveAspectRatio="xMidYMid meet">
          <polygon points="14,52 62,22 110,38 78,56" fill="#cbe5f7" fill-opacity="0.66" />
          <polygon points="62,22 134,12 178,32 110,38" fill="#eef7fd" fill-opacity="0.82" />
          <polygon points="110,38 178,32 238,52 152,62 78,56" fill="#6290b9" fill-opacity="0.68" />
        </svg>

        <svg class="v4-cloud v4-cloud-6" viewBox="0 0 240 68" preserveAspectRatio="xMidYMid meet">
          <polygon points="12,50 58,24 102,36 74,54" fill="#d8ecfa" fill-opacity="0.64" />
          <polygon points="58,24 126,10 164,32 102,36" fill="#f1f8fe" fill-opacity="0.80" />
          <polygon points="102,36 164,32 218,48 140,56 74,54" fill="#5b86af" fill-opacity="0.66" />
        </svg>
      </div>

      <!-- 远景海面层（非对称宽缓暮色涌浪，2880px 严格首尾闭合无缝滑动，彻底零描边） -->
      <div class="v4-water-bg">
        <div class="v4-water-wave v4-water-wave-back">
          <svg viewBox="0 0 2880 180" preserveAspectRatio="none">
            <defs>
              <linearGradient id="v4-wave-back-fill" x1="0" y1="54" x2="0" y2="180" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stop-color="#226aa4" />
                <stop offset="35%" stop-color="#135286" />
                <stop offset="100%" stop-color="#0b345c" />
              </linearGradient>
            </defs>
            <path
              d="M0,88 C120,88 180,68 300,68 C420,68 510,100 660,100 C810,100 900,62 1040,62 C1180,62 1280,88 1440,88 C1560,88 1620,68 1740,68 C1860,68 1950,100 2100,100 C2250,100 2340,62 2480,62 C2620,62 2720,88 2880,88 L2880,180 L0,180 Z"
              fill="url(#v4-wave-back-fill)"
            />
          </svg>
        </div>
        <div class="v4-water-body-bg" />
      </div>

      <!-- 主题橙 × 冰川蓝全场景重绘零描边低面 SVG 冰山（含纤细光束、双层远山、精雕双峰、倒置晶面龙骨与水线倒影） -->
      <div class="v4-iceberg-stage">
        <svg viewBox="0 0 1000 1000" preserveAspectRatio="none" aria-hidden="true" focusable="false">
          <defs>
            <linearGradient id="v4-poly-master-hull" x1="440" y1="12" x2="510" y2="968" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stop-color="#ffdec2" stop-opacity="0.96" />
              <stop offset="28%" stop-color="#5da6d4" stop-opacity="0.94" />
              <stop offset="62%" stop-color="#155380" stop-opacity="0.90" />
              <stop offset="100%" stop-color="#05172b" stop-opacity="0.58" />
            </linearGradient>
            <linearGradient id="v4-poly-sun-beam" x1="80" y1="0" x2="620" y2="275" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stop-color="#ff741a" stop-opacity="0.28" />
              <stop offset="46%" stop-color="#ffad62" stop-opacity="0.11" />
              <stop offset="100%" stop-color="#ffc996" stop-opacity="0" />
            </linearGradient>
            <linearGradient id="v4-poly-crest" x1="392" y1="12" x2="468" y2="148" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stop-color="#ffd0a8" />
              <stop offset="45%" stop-color="#fff4ea" />
              <stop offset="100%" stop-color="#b4def6" />
            </linearGradient>
            <linearGradient id="v4-poly-sun-rim" x1="88" y1="78" x2="452" y2="280" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stop-color="#ff6a06" stop-opacity="0.52" />
              <stop offset="44%" stop-color="#ff9a3c" stop-opacity="0.20" />
              <stop offset="100%" stop-color="#ffb36f" stop-opacity="0" />
            </linearGradient>
            <linearGradient id="v4-poly-keel-glow" x1="450" y1="280" x2="508" y2="968" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stop-color="#8ef0ff" stop-opacity="0.34" />
              <stop offset="40%" stop-color="#2ea2d6" stop-opacity="0.20" />
              <stop offset="100%" stop-color="#082a4a" stop-opacity="0.04" />
            </linearGradient>
            <linearGradient id="v4-poly-under-rays" x1="460" y1="280" x2="460" y2="730" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stop-color="#90ebff" stop-opacity="0.22" />
              <stop offset="58%" stop-color="#35a6db" stop-opacity="0.08" />
              <stop offset="100%" stop-color="#0b365a" stop-opacity="0" />
            </linearGradient>
            <linearGradient id="v4-poly-mirror-warm" x1="250" y1="280" x2="340" y2="395" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stop-color="#ffae6c" stop-opacity="0.24" />
              <stop offset="100%" stop-color="#3cb8df" stop-opacity="0" />
            </linearGradient>
            <linearGradient id="v4-poly-mirror-cool" x1="560" y1="280" x2="560" y2="390" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stop-color="#a8e2ff" stop-opacity="0.22" />
              <stop offset="100%" stop-color="#175c8c" stop-opacity="0" />
            </linearGradient>
          </defs>

          <!-- 纤细斜射主题橙晨光扇面 -->
          <g class="v4-poly-sunbeams">
            <polygon points="0,0 130,0 495,274 250,274" fill="url(#v4-poly-sun-beam)" />
            <polygon points="90,0 240,0 715,276 475,276" fill="url(#v4-poly-sun-beam)" opacity="0.58" />
            <polygon points="210,0 320,0 845,278 680,278" fill="url(#v4-poly-sun-beam)" opacity="0.34" />
          </g>

          <!-- 远层雾化冰川地平线山脊 -->
          <g class="v4-poly-distant-far" opacity="0.46">
            <polygon points="0,280 42,246 92,258 134,232 192,280" fill="#6f9ac2" />
            <polygon points="134,232 178,254 226,280 192,280" fill="#3a6b96" />
            <polygon points="756,280 818,248 866,258 914,228 968,254 1000,280" fill="#467aa6" />
            <polygon points="914,228 958,280 866,258" fill="#295780" />
          </g>

          <!-- 中层带暖橙受光边角的冰川侧翼 -->
          <g class="v4-poly-distant" opacity="0.78">
            <polygon points="6,280 54,222 98,246 72,280" fill="#6b9cc6" />
            <polygon points="54,222 108,200 136,246 98,246" fill="#ffbe85" fill-opacity="0.78" />
            <polygon points="108,200 162,248 186,280 136,246" fill="#2c5c86" />
            <polygon points="72,280 98,246 136,246 186,280" fill="#356894" />

            <polygon points="818,280 872,238 910,254 892,280" fill="#356894" />
            <polygon points="872,238 930,210 962,250 910,254" fill="#649ac4" />
            <polygon points="872,238 930,210 908,236" fill="#ffc491" fill-opacity="0.45" />
            <polygon points="930,210 986,254 998,280 962,250" fill="#1e466b" />
            <polygon points="892,280 910,254 962,250 998,280" fill="#28557d" />
          </g>

          <!-- 水下柔和透射阳光束扇面 -->
          <g class="v4-poly-caustic-rays">
            <polygon points="150,280 315,280 405,690 210,660" fill="url(#v4-poly-under-rays)" />
            <polygon points="385,280 575,280 675,745 430,715" fill="url(#v4-poly-under-rays)" />
            <polygon points="620,280 765,280 808,645 648,665" fill="url(#v4-poly-under-rays)" />
          </g>

          <!-- 密闭主轮廓底形（消除一切相邻三角微缝，无需描边） -->
          <path
            d="M84 280 L146 226 L216 184 L278 122 L334 92 L392 42 L456 10 L512 60 L574 30 L640 100 L706 124 L774 184 L842 230 L908 280 L934 360 L832 534 L710 704 L620 852 L508 968 L352 866 L260 732 L138 552 L66 376 Z"
            fill="url(#v4-poly-master-hull)"
          />

          <!-- 水下雕塑级晶体龙骨切面 -->
          <g class="v4-poly-facets v4-poly-under">
            <polygon points="84,280 176,280 66,376" fill="#7ce8fa" />
            <polygon points="176,280 192,414 66,376" fill="#5bd1ef" />
            <polygon points="176,280 264,280 192,414" fill="#4cc2e4" />
            <polygon points="264,280 348,280 322,382" fill="#40b5da" />
            <polygon points="264,280 322,382 192,414" fill="#32a4cd" />
            <polygon points="348,280 426,280 322,382" fill="#3badd5" />
            <polygon points="426,280 462,428 322,382" fill="#2c96c2" />
            <polygon points="426,280 508,280 462,428" fill="#288db9" />
            <polygon points="508,280 594,280 604,386" fill="#217ba6" />
            <polygon points="508,280 604,386 462,428" fill="#2584b0" />
            <polygon points="594,280 680,280 604,386" fill="#1d6f9a" />
            <polygon points="680,280 740,418 604,386" fill="#19648e" />
            <polygon points="680,280 770,280 740,418" fill="#1a6994" />
            <polygon points="770,280 842,280 860,388" fill="#14567e" />
            <polygon points="770,280 860,388 740,418" fill="#165d87" />
            <polygon points="842,280 908,280 934,360" fill="#104970" />
            <polygon points="842,280 934,360 860,388" fill="#125077" />

            <!-- 水线倒影切面（让冰山与海面真实交融） -->
            <polygon points="176,280 348,280 288,392 212,356" fill="url(#v4-poly-mirror-warm)" />
            <polygon points="426,280 680,280 598,386 472,374" fill="url(#v4-poly-mirror-cool)" />

            <polygon points="66,376 192,414 138,552" fill="#3295c0" />
            <polygon points="192,414 286,598 138,552" fill="#267fad" />
            <polygon points="192,414 322,382 286,598" fill="#2e8cb9" />
            <polygon points="322,382 428,554 286,598" fill="#2275a1" />
            <polygon points="322,382 462,428 428,554" fill="#277fac" />
            <polygon points="462,428 572,618 428,554" fill="#1c6793" />
            <polygon points="462,428 604,386 572,618" fill="#185e88" />
            <polygon points="604,386 740,418 572,618" fill="#14537b" />
            <polygon points="740,418 716,570 572,618" fill="#11486e" />
            <polygon points="740,418 860,388 716,570" fill="#0e4064" />
            <polygon points="860,388 934,360 832,534" fill="#0c3658" />
            <polygon points="860,388 832,534 716,570" fill="#0d3b5e" />

            <polygon points="138,552 286,598 260,732" fill="#1d638f" />
            <polygon points="286,598 428,554 406,782" fill="#185781" />
            <polygon points="286,598 406,782 260,732" fill="#144d74" />
            <polygon points="428,554 572,618 406,782" fill="#13496f" />
            <polygon points="572,618 604,748 406,782" fill="#0f3f63" />
            <polygon points="572,618 716,570 604,748" fill="#0c3758" />
            <polygon points="716,570 832,534 710,704" fill="#0a2f4d" />
            <polygon points="716,570 710,704 604,748" fill="#0b3251" />

            <polygon points="260,732 406,782 352,866" fill="#13456b" />
            <polygon points="352,866 406,782 508,968" fill="#0e3658" />
            <polygon points="406,782 604,748 508,968" fill="#0a2d4b" />
            <polygon points="604,748 710,704 620,852" fill="#092641" />
            <polygon points="604,748 620,852 508,968" fill="#071f37" />

            <polygon points="264,280 426,280 322,382 428,554 406,782 508,968 462,428" fill="url(#v4-poly-keel-glow)" />
          </g>

          <!-- 水上精雕双峰（主题橙晨光受光面 × 天空反光转折面 × 冰川蓝背阴面，彻底零描边） -->
          <g class="v4-poly-facets v4-poly-above">
            <polygon points="84,280 146,226 196,242" fill="#ffb16a" />
            <polygon points="84,280 196,242 176,280" fill="#c4e6f8" />
            <polygon points="146,226 216,184 196,242" fill="#ffd0a6" />
            <polygon points="216,184 294,206 196,242" fill="#e2f2fc" />
            <polygon points="196,242 294,206 264,280 176,280" fill="#89bfe3" />

            <polygon points="216,184 278,122 294,206" fill="#ffe6cf" />
            <polygon points="278,122 334,92 294,206" fill="#ffcf9e" />
            <polygon points="294,206 376,162 348,280 264,280" fill="#76b0d7" />

            <polygon points="334,92 392,42 376,162" fill="#ffb87b" />
            <polygon points="334,92 376,162 294,206" fill="#acd8f0" />
            <polygon points="376,162 460,138 426,280 348,280" fill="#609fc9" />

            <polygon points="392,42 456,10 460,138" fill="url(#v4-poly-crest)" />
            <polygon points="392,42 460,138 376,162" fill="#d8effb" />
            <polygon points="456,10 512,60 460,138" fill="#8fc4e6" />

            <polygon points="512,60 574,30 544,122" fill="#d2ebfa" />
            <polygon points="512,60 544,122 460,138" fill="#6ba6cf" />
            <polygon points="574,30 640,100 544,122" fill="#649dc7" />

            <polygon points="460,138 544,122 508,280" fill="#4f8cbc" />
            <polygon points="460,138 508,280 426,280" fill="#5d99c6" />
            <polygon points="544,122 612,190 508,280" fill="#417bab" />

            <polygon points="640,100 706,124 612,190" fill="#4a84b3" />
            <polygon points="640,100 612,190 544,122" fill="#538dbd" />
            <polygon points="612,190 594,280 508,280" fill="#39719f" />

            <polygon points="706,124 774,184 720,222" fill="#437ba9" />
            <polygon points="706,124 720,222 612,190" fill="#366b9a" />
            <polygon points="612,190 720,222 680,280 594,280" fill="#2d608c" />

            <polygon points="774,184 842,230 720,222" fill="#2f628f" />
            <polygon points="720,222 842,230 770,280 680,280" fill="#245480" />
            <polygon points="842,230 842,280 770,280" fill="#1b476f" />
            <polygon points="842,230 908,280 842,280" fill="#163b60" />

            <!-- 雕塑级凸脊高光与侧逆橙金切面 -->
            <polygon points="392,42 354,108 318,176 376,162 422,104" fill="#fff7f0" fill-opacity="0.72" />
            <polygon points="392,42 456,10 418,56 378,92" fill="#ff9a3c" fill-opacity="0.56" />
            <polygon points="278,122 334,92 308,134 264,154" fill="#ff6a06" fill-opacity="0.46" />
            <polygon points="574,30 548,70 590,94 612,72" fill="#eaf6ff" fill-opacity="0.32" />
            <polygon points="84,280 146,226 216,184 278,122 334,92 392,42 456,10 460,138 426,280" fill="url(#v4-poly-sun-rim)" />

          </g>
        </svg>
      </div>

      <!-- 中层低面折射浪带（带主题橙晨光反光切面，错相独立滑动，零描边） -->
      <div class="v4-water-mid">
        <div class="v4-water-wave v4-water-wave-mid">
          <svg viewBox="0 0 2880 180" preserveAspectRatio="none">
            <defs>
              <linearGradient id="v4-wave-mid-fill" x1="0" y1="50" x2="0" y2="180" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stop-color="#359fd6" />
                <stop offset="30%" stop-color="#1470b0" />
                <stop offset="100%" stop-color="#0b467a" />
              </linearGradient>
            </defs>
            <path
              d="M0,86 C110,86 170,58 290,58 C410,58 490,96 620,96 C750,96 820,66 950,66 C1080,66 1150,98 1270,98 C1350,98 1390,86 1440,86 C1550,86 1610,58 1730,58 C1850,58 1930,96 2060,96 C2190,96 2260,66 2390,66 C2520,66 2590,98 2710,98 C2790,98 2830,86 2880,86 L2880,180 L0,180 Z"
              fill="url(#v4-wave-mid-fill)"
            />
            <path
              d="M0,86 C110,86 170,58 290,58 C410,58 490,96 620,96 C750,96 820,66 950,66 C1080,66 1150,98 1270,98 C1350,98 1390,86 1440,86 C1550,86 1610,58 1730,58 C1850,58 1930,96 2060,96 C2190,96 2260,66 2390,66 C2520,66 2590,98 2710,98 C2790,98 2830,86 2880,86 L2880,93 C2830,93 2790,104 2710,104 C2590,104 2520,73 2390,73 C2260,73 2190,102 2060,102 C1930,102 1850,66 1730,66 C1610,66 1550,93 1440,93 C1390,93 1350,104 1270,104 C1150,104 1080,73 950,73 C820,73 750,102 620,102 C490,102 410,66 290,66 C170,66 110,93 0,93 Z"
              fill="#a8e2ff"
              fill-opacity="0.22"
            />
          </svg>
        </div>
      </div>

      <!-- 前景清透柔顺曲线海面层（零描边、无锯齿、首尾 C1 连续闭合） -->
      <div class="v4-water-front">
        <div class="v4-water-wave v4-water-wave-front">
          <svg viewBox="0 0 2880 180" preserveAspectRatio="none">
            <defs>
              <linearGradient id="v4-wave-crest-fill" x1="0" y1="44" x2="0" y2="180" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stop-color="#58c2ef" />
                <stop offset="26%" stop-color="#1982c8" />
                <stop offset="100%" stop-color="#0b5c9e" />
              </linearGradient>
              <linearGradient id="v4-wave-crest-sheen" x1="0" y1="54" x2="1440" y2="54" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stop-color="#e4f6ff" stop-opacity="0.34" />
                <stop offset="32%" stop-color="#fff0e3" stop-opacity="0.46" />
                <stop offset="68%" stop-color="#c9eeff" stop-opacity="0.38" />
                <stop offset="100%" stop-color="#e4f6ff" stop-opacity="0.34" />
              </linearGradient>
            </defs>
            <path
              d="M0,88 C95,88 155,60 275,60 C395,60 475,98 605,98 C735,98 815,54 945,54 C1075,54 1165,94 1295,94 C1365,94 1405,88 1440,88 C1535,88 1595,60 1715,60 C1835,60 1915,98 2045,98 C2175,98 2255,54 2385,54 C2515,54 2605,94 2735,94 C2805,94 2845,88 2880,88 L2880,180 L0,180 Z"
              fill="url(#v4-wave-crest-fill)"
            />
            <path
              d="M0,88 C95,88 155,60 275,60 C395,60 475,98 605,98 C735,98 815,54 945,54 C1075,54 1165,94 1295,94 C1365,94 1405,88 1440,88 C1535,88 1595,60 1715,60 C1835,60 1915,98 2045,98 C2175,98 2255,54 2385,54 C2515,54 2605,94 2735,94 C2805,94 2845,88 2880,88 L2880,94 C2845,94 2805,100 2735,100 C2605,100 2515,62 2385,62 C2255,62 2175,104 2045,104 C1915,104 1835,68 1715,68 C1595,68 1535,94 1440,94 C1405,94 1365,100 1295,100 C1165,100 1075,62 945,62 C815,62 735,104 605,104 C475,104 395,68 275,68 C155,68 95,94 0,94 Z"
              fill="url(#v4-wave-crest-sheen)"
            />
          </svg>
        </div>
        <div class="v4-water-body-front" />
      </div>

      <!-- 水下不同深度上浮与消散气泡层 -->
      <canvas v-if="staticAnimated" ref="bubbleCanvasRef" class="v4-bubbles-canvas" />

      <div class="v4-bottom-mask" />
      <div class="v4-top-glow" />
    </div>

    <!-- 2. 纯净液态流体背景（保持纯粹，无多余花哨装饰） -->
    <div v-if="mode === 'liquid'" class="v4-liquid-layer">
      <LiquidGradient
        :darkShift="liquidShift"
        colorA="#01040b"
        colorB="#032645"
        colorC="#08679e"
        colorD="#20a4d8"
        colorE="#ff8438"
        :seed="liquidSeed"
        :speed="0.16"
        :exposure="1.05"
        :contrast="1.06"
        :saturation="0.94"
        :dither-mode="1"
        :dither="0.042"
        :resolution-scale="liquidScale"
        :turb-iter="preset === 'ultra' ? 4 : 7"
        :fps="liquidFps"
        :frozen="isFrozen"
      />
    </div>

    <!-- 3. ASCII 粒子图形背景（DEV 专属：3 张 SVG 图形切换 + 鼠标斥力 + 视差） -->
    <div v-if="AsciiParticles && mode === 'ascii'" class="v4-ascii-layer" aria-hidden="true">
      <div ref="asciiCanvasRef" class="v4-ascii-canvas-wrap">
        <component :is="AsciiParticles" :interactive="true" :paused="isOverlay" />
      </div>
      <div class="v4-ascii-scrim" />
    </div>

    <!-- 4. 3D 冰山背景（直接复用站内 /3d 冰山引擎） -->
    <V4Bg3D
      v-if="mode === '3d'"
      :scrollDepth="scrollDepth"
      :preset="preset"
      :frozen="isFrozen"
      :isOverlay="isOverlay"
    />
  </div>
</template>

<style scoped>
.v4-bg-root {
  pointer-events: none;
  overflow: hidden;
  background: #000;
}

.v4-bg-root.is-viewport {
  position: fixed;
  inset: 0;
  height: 100lvh;
  z-index: 0;
  contain: strict;
}

/* 对标正式版：高度跟随页脚门槛之上的词条墙展开，不再随页脚抽屉收放发生突变 */
.v4-bg-root.is-fullpage {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  min-height: 100lvh;
  z-index: 0;
  contain: layout style paint;
}

.v4-liquid-layer {
  position: fixed;
  inset: 0;
  height: 100lvh;
  z-index: 0;
  pointer-events: none;
}

.v4-bg-wrap {
  position: absolute;
  inset: 0;
  z-index: 0;
  pointer-events: none;
}

/* 严格复用站点主题色谱：主题橙 (#ff6a06 / #ff9a3c) 破晓明亮入场 → 冰川蔚蓝 (#7aaddd / #4076b6) → 清透深海 */
.v4-poly-sky {
  position: absolute;
  inset: 0;
  background: linear-gradient(
    to bottom,
    #ff5900 0%,
    #ff6a06 1.2%,
    #ff9a3c 2.8%,
    #b6add0 4.8%,
    #7aaddd 6.8%,
    #629fd6 13.5%,
    #4076b6 21.5%,
    #245a90 27.6%,
    #165588 33.5%,
    #0e4170 54%,
    #072748 76%,
    #021022 91%,
    #000 100%
  );
}

/* 对角线明亮撞色：左上主题炽橙辉光 × 右上极地冰川晴空，打破首屏纯橙单调 */
.v4-poly-glow {
  position: absolute;
  inset: 0;
  opacity: 0.78;
  background:
    radial-gradient(ellipse 56% 18% at 12% 2.0%, rgba(255, 106, 6, 0.56) 0%, rgba(255, 154, 60, 0.24) 45%, transparent 74%),
    radial-gradient(ellipse 62% 18% at 86% 1.8%, rgba(122, 173, 221, 0.54) 0%, rgba(64, 118, 182, 0.22) 48%, transparent 76%),
    radial-gradient(ellipse 80% 42% at 50% 42%, rgba(42, 158, 224, 0.16) 0%, transparent 70%);
}

/* ── 云朵浮现与极地飘浮层（0..27% 天空域） ── */
.v4-clouds-layer {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: 27%;
  z-index: 1;
  overflow: hidden;
  pointer-events: none;
  transform: translate3d(0, calc(var(--v4-bg-depth, 0) * -120px), 0);
  will-change: transform;
}

.v4-cloud {
  position: absolute;
  height: auto;
  will-change: transform, opacity;
  animation-timing-function: ease-in-out;
  animation-iteration-count: infinite;
}

.v4-cloud-1 {
  top: 1.6%;
  left: 6%;
  width: clamp(190px, 24vw, 370px);
  animation: v4-cloud-drift-a 22s infinite;
}
.v4-cloud-2 {
  top: 3.6%;
  left: 66%;
  width: clamp(160px, 20vw, 310px);
  animation: v4-cloud-drift-b 26s -6s infinite;
}
.v4-cloud-3 {
  top: 14%;
  left: 16%;
  width: clamp(210px, 26vw, 410px);
  animation: v4-cloud-drift-a 30s -12s infinite;
}
.v4-cloud-4 {
  top: 33%;
  left: 68%;
  width: clamp(150px, 18vw, 280px);
  animation: v4-cloud-drift-b 24s -4s infinite;
}
.v4-cloud-5 {
  top: 56%;
  left: 22%;
  width: clamp(180px, 22vw, 340px);
  animation: v4-cloud-drift-a 28s -15s infinite;
}
.v4-cloud-6 {
  top: 76%;
  left: 56%;
  width: clamp(170px, 21vw, 320px);
  animation: v4-cloud-drift-b 25s -9s infinite;
}

@keyframes v4-cloud-drift-a {
  0%, 100% {
    opacity: 0.16;
    transform: translate3d(-44px, 0, 0);
  }
  50% {
    opacity: 0.86;
    transform: translate3d(52px, -8px, 0);
  }
}

@keyframes v4-cloud-drift-b {
  0%, 100% {
    opacity: 0.18;
    transform: translate3d(48px, 4px, 0);
  }
  50% {
    opacity: 0.82;
    transform: translate3d(-48px, -6px, 0);
  }
}

/* ── 远景水层 ── */
.v4-water-bg {
  position: absolute;
  left: 0;
  right: 0;
  top: 27.6%;
  bottom: 0;
  z-index: 2;
  opacity: 0.28;
  pointer-events: none;
  will-change: transform;
  animation: v4-water-breath-back 7.2s ease-in-out -2.2s infinite;
}

.v4-water-wave {
  position: absolute;
  left: 0;
  right: 0;
  top: -90px;
  height: 180px;
  overflow: hidden;
}

.v4-water-wave svg {
  position: absolute;
  inset: 0;
  width: 200%;
  height: 100%;
  will-change: transform;
}

.v4-water-wave-back svg {
  animation: v4-wave-slide-left 15.5s linear infinite;
}

.v4-water-mid {
  position: absolute;
  left: 0;
  right: 0;
  top: 27.85%;
  bottom: 0;
  z-index: 4;
  opacity: 0.34;
  pointer-events: none;
  will-change: transform;
  animation: v4-water-breath-mid 6.2s ease-in-out -1.1s infinite;
}

.v4-water-wave-mid svg {
  animation: v4-wave-slide-right 11.2s linear infinite;
}

.v4-water-wave-front svg {
  animation: v4-wave-slide-right 8.4s linear infinite;
}

.v4-water-body-bg {
  position: absolute;
  left: 0;
  right: 0;
  top: 89px;
  bottom: -60px;
  background: linear-gradient(to bottom, #11558c 0%, #0b3c6b 45%, #051e39 82%, #010914 100%);
}

/* ── 全页多边形冰山主体 + 浮力上下浮动（彻底零描边） ── */
.v4-iceberg-stage {
  position: absolute;
  inset: 0;
  z-index: 3;
  opacity: 0.96;
  transform-origin: 50% 28%;
  will-change: transform;
  animation: v4-berg-float 6.6s ease-in-out infinite;
}

.v4-iceberg-stage svg {
  display: block;
  width: 100%;
  height: 100%;
}

/* 随滚动深度呈现远山缓沉、晨光斜曳的立体景深视差 */
.v4-poly-distant-far {
  transform: translate3d(0, calc(var(--v4-bg-depth, 0) * 16px), 0);
  will-change: transform;
}
.v4-poly-distant {
  transform: translate3d(0, calc(var(--v4-bg-depth, 0) * 9px), 0);
  will-change: transform;
}
.v4-poly-sunbeams {
  transform: translate3d(calc(var(--v4-bg-depth, 0) * -6px), calc(var(--v4-bg-depth, 0) * 12px), 0);
  will-change: transform;
}

/* ── 前景水层 ── */
.v4-water-front {
  position: absolute;
  left: 0;
  right: 0;
  top: 28.05%;
  bottom: 0;
  z-index: 5;
  opacity: 0.38;
  pointer-events: none;
  will-change: transform, opacity;
  animation: v4-water-breath-front 5.4s ease-in-out infinite;
}

.v4-water-body-front {
  position: absolute;
  left: 0;
  right: 0;
  top: 89px;
  bottom: -60px;
  background: linear-gradient(to bottom, #0b5c9e 0%, #094980 36%, #052c52 72%, #021226 92%, #00040a 100%);
}

@keyframes v4-water-breath-mid {
  0%, 100% {
    transform: translate3d(0, 14px, 0);
  }
  50% {
    transform: translate3d(0, -14px, 0);
  }
}

@keyframes v4-berg-float {
  0%, 100% {
    transform: translate3d(0, -26px, 0) rotate(-0.14deg);
  }
  50% {
    transform: translate3d(0, 26px, 0) rotate(0.14deg);
  }
}

@keyframes v4-water-breath-front {
  0%, 100% {
    opacity: 0.32;
    transform: translate3d(0, 24px, 0);
  }
  50% {
    opacity: 0.44;
    transform: translate3d(0, -24px, 0);
  }
}

@keyframes v4-water-breath-back {
  0%, 100% {
    transform: translate3d(0, -18px, 0);
  }
  50% {
    transform: translate3d(0, 18px, 0);
  }
}

@keyframes v4-wave-slide-left {
  0% {
    transform: translate3d(0, 0, 0);
  }
  100% {
    transform: translate3d(-50%, 0, 0);
  }
}

@keyframes v4-wave-slide-right {
  0% {
    transform: translate3d(-50%, 0, 0);
  }
  100% {
    transform: translate3d(0, 0, 0);
  }
}

/* ── 水下气泡画布 ── */
.v4-bubbles-canvas {
  position: fixed;
  inset: 0;
  width: 100%;
  height: 100lvh;
  z-index: 6;
  pointer-events: none;
  opacity: 0.94;
}

/* 仅在最底部 78%~99% 平滑沉入深渊纯黑 */
.v4-bottom-mask {
  position: absolute;
  inset: 0;
  z-index: 8;
  pointer-events: none;
  background: linear-gradient(to bottom, transparent 78%, rgba(0, 4, 10, 0.54) 90%, #000 99%);
}

/* 左上角站点主题橙高光辉映 */
.v4-top-glow {
  position: absolute;
  top: 0;
  left: 0;
  width: 100%;
  height: 58vh;
  z-index: 9;
  pointer-events: none;
  background: radial-gradient(
    ellipse 64% 72% at 15% 4%,
    rgba(255, 106, 6, 0.42) 0%,
    rgba(255, 154, 60, 0.18) 38%,
    transparent 74%
  );
  transform: translate3d(0, calc(var(--v4-bg-depth, 0) * -76px), 0);
  will-change: transform;
}

.v4-bg-root.is-paused .v4-cloud,
.v4-bg-root.is-paused .v4-water-bg,
.v4-bg-root.is-paused .v4-water-mid,
.v4-bg-root.is-paused .v4-water-front,
.v4-bg-root.is-paused .v4-water-wave svg,
.v4-bg-root.is-paused .v4-iceberg-stage {
  animation-play-state: paused !important;
}
.v4-bg-root.is-paused .v4-clouds-layer,
.v4-bg-root.is-paused .v4-poly-distant-far,
.v4-bg-root.is-paused .v4-poly-distant,
.v4-bg-root.is-paused .v4-poly-sunbeams,
.v4-bg-root.is-paused .v4-top-glow {
  transform: none;
}

@media (prefers-reduced-motion: reduce) {
  .v4-clouds-layer,
  .v4-poly-distant-far,
  .v4-poly-distant,
  .v4-poly-sunbeams,
  .v4-top-glow {
    transform: none;
  }
}

/* ── ASCII 视差背景 ── */
.v4-ascii-layer {
  position: absolute;
  inset: 0;
  overflow: hidden;
  background: #03050a;
}
.v4-ascii-canvas-wrap {
  position: absolute;
  inset: 0;
  will-change: transform;
}
.v4-ascii-scrim {
  position: absolute;
  inset: 0;
  pointer-events: none;
  background:
    radial-gradient(ellipse 82% 62% at 50% 32%, rgba(3, 5, 10, 0) 0%, rgba(3, 5, 10, 0.28) 62%, rgba(2, 4, 9, 0.78) 100%),
    linear-gradient(180deg, rgba(3, 5, 10, 0.56) 0%, rgba(3, 5, 10, 0.22) 30%, rgba(3, 5, 10, 0.62) 72%, rgba(3, 5, 10, 0.92) 100%);
}
</style>

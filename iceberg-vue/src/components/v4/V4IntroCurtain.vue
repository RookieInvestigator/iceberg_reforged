<script setup lang="ts">
import {
  computed, onBeforeUnmount, onMounted, ref, watch,
} from 'vue'
import { url } from '../../lib/baseUrl'
import { prefersReducedMotion } from '../../lib/motion'
import { useI18n } from '../../lib/useI18n'
import V4AsciiBackdrop from './V4AsciiBackdrop.vue'
import V4TitleMark from './V4TitleMark.vue'

const props = defineProps<{
  phase: 'idle' | 'flying'
}>()

const emit = defineEmits<{
  (e: 'enter'): void
  (e: 'landed'): void
}>()

const { t } = useI18n()

const posterUrl = url('/assets/v4-intro-poster.webp')
const skyMaskUrl = url('/assets/v4-intro-sky-mask.png')
const sealUrl = url('/assets/particles/rabbit.svg')
const reforgedUrl = url('/assets/v4-intro-reforged.svg')

const rootRef = ref<HTMLDivElement | null>(null)
const posterLayerRef = ref<HTMLDivElement | null>(null)
const posterImgRef = ref<HTMLImageElement | null>(null)
const asciiRef = ref<InstanceType<typeof V4AsciiBackdrop> | null>(null)
const logoWrapRef = ref<HTMLDivElement | null>(null)
const tmarkWrapRef = ref<HTMLDivElement | null>(null)
const reforgedRef = ref<HTMLImageElement | null>(null)

const reduced = ref(false)
const finePointer = ref(false)
const posterFailed = ref(false)
const reforgedFailed = ref(false)
const posterReady = ref(false)
const asciiCellSize = ref(19)
let mobileMq: MediaQueryList | null = null
const syncAsciiCellSize = () => {
  asciiCellSize.value = mobileMq?.matches ? 14 : 19
}

const pointerX = ref(0)
const pointerY = ref(0)
const reducedFading = ref(false)
const grainDataUrl = ref('')

let triggered = false
let landedTimer = 0
let arrivalRaf = 0
let arrivalDelayTimer = 0
let shieldWaitTimer = 0
let shieldObserver: MutationObserver | null = null
let arrivalStarted = false
let parallaxRaf = 0
let sealSpinRaf = 0
let sealSpinTimer = 0
let lastSealSpinNow = 0
let sealAngle = 0
let flyRaf = 0
let smoothPx = 0
let smoothPy = 0
let lastParallaxNow = 0
let prevDocOverflow = ''
let prevBodyOverflow = ''
let prevDocGutter = ''
let touchStartY = 0
let touchTracking = false
let unmounted = false
let arrivalDone = false

// 缓慢天体旋转角速度（约 150 秒一整圈），克制而有史诗感
const SEAL_ROT_SPEED = 0.042

// 实时画面状态快照：保证用户在入场动效任意时刻点击/滚轮都能 0 跳变无缝衔接退场
let curPosterScale = 1.16
let curPosterY = -24
let curPosterOp = 0
let curLogoTy = 28
let curLogoSc = 1.0
let curLogoOp = 0
let curRefX = -32
let curRefY = 18
let curRefSc = 1.08
let curRefOp = 0
let curReveal = 0

// 紧凑连贯三幕式接力入场 + 有张力又自然的三层视差退场
const ARRIVAL_MS = 1850
const FLY_MS = 1050

// 主标题小区域随机 ASCII 微抖动（克制但清晰可见、停留更从容）
const glitchSliceA = ref<HTMLElement | null>(null)
const glitchSliceB = ref<HTMLElement | null>(null)
let glitchTimer = 0
let glitchStepTimer = 0
let glitchResetTimer = 0

const grainBgStyle = computed(() => {
  if (!grainDataUrl.value) return undefined
  return { backgroundImage: `url(${grainDataUrl.value})` }
})

/** 精确三次贝塞尔求解器（牛顿迭代 + 二分兜底），确保极端快慢曲线也绝对单调丝滑 */
function makeCubicBezier(x1: number, y1: number, x2: number, y2: number): (t: number) => number {
  const cx = 3 * x1
  const bx = 3 * (x2 - x1) - cx
  const ax = 1 - cx - bx
  const cy = 3 * y1
  const by = 3 * (y2 - y1) - cy
  const ay = 1 - cy - by

  const sampleX = (u: number) => ((ax * u + bx) * u + cx) * u
  const sampleY = (u: number) => ((ay * u + by) * u + cy) * u
  const sampleDX = (u: number) => (3 * ax * u + 2 * bx) * u + cx

  return (t: number) => {
    if (t <= 0) return 0
    if (t >= 1) return 1
    let lo = 0
    let hi = 1
    let u = t
    for (let i = 0; i < 8; i++) {
      const err = sampleX(u) - t
      if (Math.abs(err) < 1e-5) break
      if (err < 0) lo = u
      else hi = u
      const d = sampleDX(u)
      if (Math.abs(d) > 1e-6) {
        const next = u - err / d
        u = next > lo && next < hi ? next : 0.5 * (lo + hi)
      } else {
        u = 0.5 * (lo + hi)
      }
    }
    return sampleY(Math.max(0, Math.min(1, u)))
  }
}

// 有张力又自然的退场速度曲线（全程单向推进，既利落起势又保留柔和自然的收尾，不拖泥带水）：
const easeFly = makeCubicBezier(0.22, 0.88, 0.24, 1.0)
const easeCamera = makeCubicBezier(0.32, 0.0, 0.18, 1.0)
const easeLayerFade = makeCubicBezier(0.38, 0.0, 0.22, 1.0)
const easeReforgedOut = makeCubicBezier(0.18, 0.72, 0.24, 1.0)
// 入场协同接力曲线（同源动势、零停顿冷场）：
const easeBgOpen = makeCubicBezier(0.12, 0.92, 0.14, 1.0)
const easeBgMove = makeCubicBezier(0.10, 0.90, 0.14, 1.0)
const easeAsciiWipe = makeCubicBezier(0.22, 0.90, 0.12, 1.0)
const easeTitleIn = makeCubicBezier(0.10, 0.96, 0.10, 1.0)
const easeBlade = makeCubicBezier(0.08, 0.98, 0.12, 1.0)

function buildDitherGrainDataUrl(): string {
  try {
    const size = 128
    const canvas = document.createElement('canvas')
    canvas.width = size
    canvas.height = size
    const ctx = canvas.getContext('2d')
    if (!ctx) return ''
    const img = ctx.createImageData(size, size)
    const data = img.data
    let seed = 0x51a7c3d9
    for (let i = 0; i < size * size; i++) {
      seed = (Math.imul(seed ^ (seed >>> 15), 0x85ebca6b) + 0xc2b2ae35) | 0
      const v = (seed >>> 24) & 0xff
      const o = i * 4
      data[o] = v
      data[o + 1] = v
      data[o + 2] = v
      data[o + 3] = 7
    }
    ctx.putImageData(img, 0, 0)
    return canvas.toDataURL('image/png')
  } catch {
    return ''
  }
}

function getPosterDpr(): number {
  return asciiRef.value?.getPixelRatio() ?? (typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 1)
}

function applyIdleParallaxDom(x: number, y: number) {
  // 克制的博物馆级微视差（幅值缩小 60%），静止阶段保持精确 scale(1) 并对齐物理像素，彻底无抖动
  const dpr = getPosterDpr()
  const pX = Math.round(-x * 4 * dpr) / dpr
  const pY = Math.round((-y * 3 + curPosterY) * dpr) / dpr
  const scalePart = Math.abs(curPosterScale - 1) > 0.0005 ? ` scale(${curPosterScale.toFixed(4)})` : ''
  const posterTf = `translate3d(${pX}px, ${pY}px, 0)${scalePart}`
  const logoTf = `perspective(1200px) translate3d(${(x * 5.5).toFixed(2)}px, ${(y * 3.5 + curLogoTy).toFixed(2)}px, 0) rotateX(${(-y * 0.35).toFixed(3)}deg) rotateY(${(x * 0.35).toFixed(3)}deg) scale(${curLogoSc.toFixed(4)})`
  const reforgedTf = `translate3d(${(x * 3.5 + curRefX).toFixed(2)}px, ${(y * 2.2 + curRefY).toFixed(2)}px, 0) scale(${curRefSc.toFixed(4)})`

  if (posterLayerRef.value) {
    posterLayerRef.value.style.transform = posterTf
    posterLayerRef.value.style.opacity = curPosterOp.toFixed(4)
  }
  if (logoWrapRef.value) {
    logoWrapRef.value.style.transform = logoTf
    logoWrapRef.value.style.opacity = curLogoOp.toFixed(4)
  }
  if (reforgedRef.value) {
    reforgedRef.value.style.transform = reforgedTf
    reforgedRef.value.style.opacity = curRefOp.toFixed(4)
  }
}

function stopSealSpin() {
  if (sealSpinRaf) {
    cancelAnimationFrame(sealSpinRaf)
    sealSpinRaf = 0
  }
  window.clearTimeout(sealSpinTimer)
  sealSpinTimer = 0
  lastSealSpinNow = 0
}

function startSealSpin() {
  stopSealSpin()
  if (unmounted || reduced.value || props.phase !== 'idle') return
  const isSoft = asciiRef.value?.isSoftwareGl() ?? false
  const intervalMs = isSoft ? 160 : 42 // GPU ~24fps 电影感慢转，软件渲染降频保流畅
  lastSealSpinNow = performance.now()

  const tick = () => {
    sealSpinRaf = 0
    sealSpinTimer = 0
    if (unmounted || props.phase !== 'idle' || !arrivalDone) return
    const now = performance.now()
    const dt = Math.min(0.2, Math.max(0.001, (now - lastSealSpinNow) * 0.001))
    lastSealSpinNow = now
    sealAngle = (sealAngle + SEAL_ROT_SPEED * dt) % (Math.PI * 2)
    asciiRef.value?.setProgress(1, 0, sealAngle)
    sealSpinTimer = window.setTimeout(() => {
      if (!unmounted && props.phase === 'idle' && arrivalDone) {
        sealSpinRaf = requestAnimationFrame(tick)
      }
    }, intervalMs)
  }

  sealSpinTimer = window.setTimeout(() => {
    if (!unmounted && props.phase === 'idle' && arrivalDone) {
      sealSpinRaf = requestAnimationFrame(tick)
    }
  }, intervalMs)
}

function clearShieldWait() {
  window.clearTimeout(arrivalDelayTimer)
  window.clearTimeout(shieldWaitTimer)
  shieldObserver?.disconnect()
  shieldObserver = null
}

function applyPreArrivalFrame() {
  curPosterScale = 1.15
  curPosterY = -22
  curPosterOp = 0
  curLogoTy = 24
  curLogoSc = 1.0
  curLogoOp = 0
  curRefX = -28
  curRefY = 16
  curRefSc = 1.07
  curRefOp = 0
  curReveal = 0
  asciiRef.value?.setProgress(0, 0, sealAngle)
  if (posterLayerRef.value) {
    posterLayerRef.value.style.clipPath = 'inset(44% 0% 44% 0%)'
  }
  if (logoWrapRef.value) {
    logoWrapRef.value.style.clipPath = 'inset(0% 0% 100% 0%)'
  }
  if (reforgedRef.value) {
    reforgedRef.value.style.clipPath = 'polygon(-30% 0%, -4% 0%, -34% 100%, -60% 100%)'
    reforgedRef.value.style.filter = 'none'
  }
  applyIdleParallaxDom(0, 0)
}

function clearGlitchSlices() {
  if (glitchSliceA.value) glitchSliceA.value.style.opacity = '0'
  if (glitchSliceB.value) glitchSliceB.value.style.opacity = '0'
}

function stopTitleGlitch() {
  window.clearTimeout(glitchTimer)
  window.clearTimeout(glitchStepTimer)
  window.clearTimeout(glitchResetTimer)
  glitchTimer = 0
  glitchStepTimer = 0
  glitchResetTimer = 0
  clearGlitchSlices()
}

function applyMicroGlitchSlice(el: HTMLElement | null) {
  if (!el) return
  const left = 4 + Math.random() * 80 // 小窗口水平随机位置 (%)
  const width = 4.5 + Math.random() * 6.5 // 4.5%~11% 宽度，更容易落在笔画上
  const top = 6 + Math.random() * 48
  const height = 22 + Math.random() * 20
  const right = Math.max(0, 100 - left - width)
  const bottom = Math.max(0, 100 - top - height)
  const shiftX = (Math.random() < 0.5 ? -1 : 1) * (3.5 + Math.random() * 4.0)
  const shiftY = (Math.random() - 0.5) * 2.0
  el.style.clipPath = `inset(${top.toFixed(1)}% ${right.toFixed(1)}% ${bottom.toFixed(1)}% ${left.toFixed(1)}%)`
  el.style.transform = `translate3d(${shiftX.toFixed(2)}px, ${shiftY.toFixed(2)}px, 0)`
  el.style.opacity = (0.88 + Math.random() * 0.12).toFixed(2)
}

function scheduleTitleGlitch() {
  stopTitleGlitch()
  if (unmounted || reduced.value || props.phase !== 'idle') return

  const fire = () => {
    glitchTimer = 0
    if (unmounted || reduced.value || props.phase !== 'idle') return
    const showB = Math.random() < 0.65
    applyMicroGlitchSlice(glitchSliceA.value)
    if (showB) {
      applyMicroGlitchSlice(glitchSliceB.value)
    } else if (glitchSliceB.value) {
      glitchSliceB.value.style.opacity = '0'
    }
    const holdMs = 260 + Math.random() * 200
    // 停留中段做一次轻微跳格，保留 ASCII 扫描线抖动质感
    glitchStepTimer = window.setTimeout(() => {
      glitchStepTimer = 0
      if (unmounted || reduced.value || props.phase !== 'idle') return
      applyMicroGlitchSlice(glitchSliceA.value)
      if (showB) applyMicroGlitchSlice(glitchSliceB.value)
    }, Math.round(holdMs * 0.48))
    glitchResetTimer = window.setTimeout(() => {
      glitchResetTimer = 0
      clearGlitchSlices()
      if (!unmounted && !reduced.value && props.phase === 'idle') {
        glitchTimer = window.setTimeout(fire, 900 + Math.random() * 1100)
      }
    }, holdMs)
  }

  glitchTimer = window.setTimeout(fire, 450 + Math.random() * 350)
}

function applySettledVisuals() {
  arrivalDone = true
  curPosterScale = 1
  curPosterY = 0
  curPosterOp = 1
  curLogoTy = 0
  curLogoSc = 1
  curLogoOp = 1
  curRefX = 0
  curRefY = 0
  curRefSc = 1
  curRefOp = 1
  curReveal = 1
  if (posterLayerRef.value) {
    posterLayerRef.value.style.clipPath = 'none'
  }
  if (logoWrapRef.value) {
    logoWrapRef.value.style.clipPath = 'none'
  }
  if (reforgedRef.value) {
    reforgedRef.value.style.clipPath = 'none'
    reforgedRef.value.style.filter = 'none'
  }
  asciiRef.value?.setProgress(1, 0, sealAngle)
  applyIdleParallaxDom(smoothPx, smoothPy)
  if (Math.abs(pointerX.value - smoothPx) > 0.002 || Math.abs(pointerY.value - smoothPy) > 0.002) {
    kickParallax()
  }
  startSealSpin()
  scheduleTitleGlitch()
}

function beginArrivalWhenShieldClears() {
  if (unmounted || triggered || props.phase !== 'idle') return
  if (reduced.value) {
    applySettledVisuals()
    return
  }

  applyPreArrivalFrame()

  const shield = document.getElementById('app-shield')
  const scheduleStart = (delayMs: number) => {
    clearShieldWait()
    arrivalDelayTimer = window.setTimeout(() => {
      if (!unmounted && !triggered && props.phase === 'idle') {
        startArrivalAnimation()
      }
    }, delayMs)
  }

  if (!shield || shield.classList.contains('hidden')) {
    // 遮罩已让位（如站内快速切入）：留 1 帧渲染黑底后立刻拉开序幕
    scheduleStart(40)
    return
  }

  // 等待加载页 #app-shield 真正开始淡出（class 添加 hidden）后再起播，确保用户完整看到每一帧入场
  shieldObserver = new MutationObserver(() => {
    if (shield.classList.contains('hidden')) {
      scheduleStart(180)
    }
  })
  shieldObserver.observe(shield, { attributes: true, attributeFilter: ['class'] })

  // 安全兜底：即便外部遮罩未按预期移除，绝不卡死在黑幕
  shieldWaitTimer = window.setTimeout(() => {
    if (!arrivalStarted) scheduleStart(0)
  }, 1800)
}

function startArrivalAnimation() {
  if (arrivalStarted || unmounted || triggered || props.phase !== 'idle') return
  arrivalStarted = true
  clearShieldWait()

  if (arrivalRaf) {
    cancelAnimationFrame(arrivalRaf)
    arrivalRaf = 0
  }
  if (reduced.value) {
    applySettledVisuals()
    return
  }

  applyPreArrivalFrame()
  const startTime = performance.now()

  const stepArrival = (now: number) => {
    arrivalRaf = 0
    if (unmounted || props.phase !== 'idle') return

    const elapsed = Math.max(0, now - startTime)
    const p = Math.min(1, elapsed / ARRIVAL_MS)

    // 第一幕（0 -> 1080ms）：
    // 背景快门自地平线流畅撑开 + 远景收束（1.15 -> 1.0），ASCII 与天空圆章紧随快门斜向扫过，零空窗等待
    const eOpen = easeBgOpen(Math.min(1, elapsed / 760))
    const eMove = easeBgMove(Math.min(1, elapsed / 1080))
    curPosterOp = Math.min(1, easeBgOpen(Math.min(1, elapsed / 280)))
    curPosterScale = 1.15 * (1 - eMove) + 1 * eMove
    curPosterY = -22 * (1 - eMove)
    if (posterLayerRef.value) {
      const insetV = (1 - eOpen) * 44
      posterLayerRef.value.style.clipPath = eOpen >= 0.996
        ? 'none'
        : `inset(${insetV.toFixed(2)}% 0% ${insetV.toFixed(2)}% 0%)`
    }

    sealAngle = (elapsed * 0.001) * SEAL_ROT_SPEED
    const pAscii = Math.max(0, Math.min(1, (elapsed - 60) / 900))
    curReveal = easeAsciiWipe(pAscii)
    asciiRef.value?.setProgress(curReveal, 0, sealAngle)

    // 第二幕（520 -> 1320ms）：在 ASCII 掠过冰山主峰的瞬间接力承势，白色主字标自基线利落擦除上浮
    const pLogo = Math.max(0, Math.min(1, (elapsed - 520) / 800))
    const eLogo = easeTitleIn(pLogo)
    curLogoOp = pLogo > 0 ? Math.min(1, pLogo / 0.2) : 0
    curLogoTy = 24 * (1 - eLogo)
    curLogoSc = 1.0
    if (logoWrapRef.value) {
      const logoCut = (1 - eLogo) * 100
      logoWrapRef.value.style.clipPath = eLogo >= 0.996
        ? 'none'
        : `inset(0% 0% ${logoCut.toFixed(2)}% 0%)`
    }

    // 第三幕（960 -> 1780ms）：趁主字标落位尾势未散，橙色 REFORGED 沿斜向刀口闪电劈出自然收官
    const pRef = Math.max(0, Math.min(1, (elapsed - 960) / 820))
    const eRef = easeBlade(pRef)
    curRefOp = pRef > 0 ? Math.min(1, eRef * 1.35) : 0
    curRefX = -28 * (1 - eRef)
    curRefY = 16 * (1 - eRef)
    curRefSc = 1.07 - 0.07 * eRef
    if (reforgedRef.value) {
      const cut = eRef * 145
      reforgedRef.value.style.clipPath = eRef >= 0.996
        ? 'none'
        : `polygon(-30% 0%, ${cut.toFixed(1)}% 0%, ${(cut - 26).toFixed(1)}% 100%, -56% 100%)`
      const flash = pRef > 0 && pRef < 0.62 ? (1 - pRef / 0.62) * 0.34 : 0
      reforgedRef.value.style.filter = flash > 0.01 ? `brightness(${(1 + flash).toFixed(3)})` : 'none'
    }

    applyIdleParallaxDom(smoothPx, smoothPy)

    if (p < 1) {
      arrivalRaf = requestAnimationFrame(stepArrival)
      return
    }
    applySettledVisuals()
  }

  arrivalRaf = requestAnimationFrame(stepArrival)
}

function handleAsciiReady() {
  if (unmounted) return
  if (props.phase === 'idle') {
    asciiRef.value?.setProgress(curReveal, 0, sealAngle)
  }
}

function stepParallax(now: number) {
  parallaxRaf = 0
  if (unmounted || reduced.value || props.phase !== 'idle') return
  const dt = lastParallaxNow > 0 ? Math.min(0.08, Math.max(0.001, (now - lastParallaxNow) * 0.001)) : 0.016
  lastParallaxNow = now
  const k = 1 - Math.exp(-5.4 * dt)
  smoothPx += (pointerX.value - smoothPx) * k
  smoothPy += (pointerY.value - smoothPy) * k
  applyIdleParallaxDom(smoothPx, smoothPy)

  if (Math.abs(pointerX.value - smoothPx) > 0.002 || Math.abs(pointerY.value - smoothPy) > 0.002) {
    parallaxRaf = requestAnimationFrame(stepParallax)
  } else {
    smoothPx = pointerX.value
    smoothPy = pointerY.value
    applyIdleParallaxDom(smoothPx, smoothPy)
    lastParallaxNow = 0
  }
}

function kickParallax() {
  if (unmounted || reduced.value || !finePointer.value || props.phase !== 'idle') return
  if (!parallaxRaf && arrivalDone) {
    lastParallaxNow = performance.now()
    parallaxRaf = requestAnimationFrame(stepParallax)
  }
}

function triggerEnter() {
  if (triggered || props.phase !== 'idle' || unmounted) return
  triggered = true
  emit('enter')
}

function onClick() {
  triggerEnter()
}

function onWheel(e: WheelEvent) {
  if (props.phase === 'idle') {
    if (Math.abs(e.deltaY) > 6 || Math.abs(e.deltaX) > 6) {
      e.preventDefault()
      triggerEnter()
    }
    return
  }
  e.preventDefault()
}

function onTouchStart(e: TouchEvent) {
  if (e.touches.length !== 1) return
  touchTracking = true
  touchStartY = e.touches[0].clientY
}

function onTouchMove(e: TouchEvent) {
  if (props.phase === 'flying') {
    e.preventDefault()
    return
  }
  if (!touchTracking || e.touches.length !== 1) return
  const deltaY = Math.abs(touchStartY - e.touches[0].clientY)
  if (deltaY > 16) {
    e.preventDefault()
    touchTracking = false
    triggerEnter()
  }
}

function onTouchEnd() {
  touchTracking = false
}

function onKeyDown(e: KeyboardEvent) {
  if (props.phase !== 'idle') return
  if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown') {
    e.preventDefault()
    triggerEnter()
  }
}

function onPointerMove(e: PointerEvent) {
  if (!finePointer.value || reduced.value || props.phase !== 'idle') return
  const nx = (e.clientX / Math.max(1, window.innerWidth)) * 2 - 1
  const ny = (e.clientY / Math.max(1, window.innerHeight)) * 2 - 1
  pointerX.value = Math.max(-1, Math.min(1, nx))
  pointerY.value = Math.max(-1, Math.min(1, ny))
  kickParallax()
}

function onPointerLeave() {
  pointerX.value = 0
  pointerY.value = 0
  kickParallax()
}

interface FlightTargets {
  dx: number
  dy: number
  scale: number
  targetOpacity: number
}

function measureFlightTargets(): FlightTargets {
  const logoEl = logoWrapRef.value
  const targetEl = document.querySelector('.v4-mast-title') as HTMLElement | null
  if (!logoEl || !targetEl) {
    return { dx: 0, dy: -window.innerHeight * 0.28, scale: 0.56, targetOpacity: 1 }
  }

  // 同一同步帧内暂清 transform 读取真实无变形几何矩形，再立刻还原，零闪烁
  const prevTf = logoEl.style.transform
  logoEl.style.transform = 'none'
  const startRect = logoEl.getBoundingClientRect()
  logoEl.style.transform = prevTf

  const targetRect = targetEl.getBoundingClientRect()
  if (
    targetRect.width < 12
    || targetRect.height < 8
    || startRect.width < 12
    || startRect.height < 8
  ) {
    return { dx: 0, dy: -window.innerHeight * 0.28, scale: 0.56, targetOpacity: 1 }
  }

  const startCx = startRect.left + startRect.width / 2
  const startCy = startRect.top + startRect.height / 2
  const targetCx = targetRect.left + targetRect.width / 2
  const targetCy = targetRect.top + targetRect.height / 2

  const mastEl = targetEl.closest('.v4-mast') as HTMLElement | null
  const mastOpacity = mastEl ? parseFloat(window.getComputedStyle(mastEl).opacity) : 1
  const titleOpacity = parseFloat(window.getComputedStyle(targetEl).opacity)
  const targetOpacity = (Number.isFinite(mastOpacity) ? mastOpacity : 1) * (Number.isFinite(titleOpacity) ? titleOpacity : 1)

  return {
    dx: targetCx - startCx,
    dy: targetCy - startCy,
    scale: targetRect.width / startRect.width,
    targetOpacity: Math.max(0, Math.min(1, targetOpacity)),
  }
}

function startFlyTransition() {
  clearShieldWait()
  stopSealSpin()
  stopTitleGlitch()
  if (arrivalRaf) {
    cancelAnimationFrame(arrivalRaf)
    arrivalRaf = 0
  }
  if (parallaxRaf) {
    cancelAnimationFrame(parallaxRaf)
    parallaxRaf = 0
  }
  if (flyRaf) {
    cancelAnimationFrame(flyRaf)
    flyRaf = 0
  }

  if (reduced.value) {
    reducedFading.value = true
    landedTimer = window.setTimeout(() => {
      if (!unmounted) emit('landed')
    }, 180)
    return
  }

  // 严格从当前任意瞬间状态（含入场途中/微小视差/圆章转角）出发，0 跳变无缝衔接
  const dpr = getPosterDpr()
  const startPosterX = Math.round(-smoothPx * 4 * dpr) / dpr
  const startPosterY = Math.round((-smoothPy * 3 + curPosterY) * dpr) / dpr
  const startPosterScale = curPosterScale
  const startPosterOp = curPosterOp
  const startTx = smoothPx * 5.5
  const startTy = smoothPy * 3.5 + curLogoTy
  const startRx = -smoothPy * 0.35
  const startRy = smoothPx * 0.35
  const startLogoSc = curLogoSc
  const startLogoOp = curLogoOp
  const startRefX = smoothPx * 3.5 + curRefX
  const startRefY = smoothPy * 2.2 + curRefY
  const startRefSc = curRefSc
  const startRefOp = curRefOp
  const startReveal = curReveal
  const startSealAngle = sealAngle

  pointerX.value = 0
  pointerY.value = 0
  smoothPx = 0
  smoothPy = 0

  if (posterLayerRef.value) {
    posterLayerRef.value.style.clipPath = 'none'
  }
  if (logoWrapRef.value) {
    logoWrapRef.value.style.clipPath = 'none'
  }
  if (reforgedRef.value) {
    reforgedRef.value.style.clipPath = 'none'
    reforgedRef.value.style.filter = 'none'
  }

  const targets = measureFlightTargets()
  const startTime = performance.now()

  // 有张力又自然的三层视差退场（全程单向推进、错峰分层）：
  // - 前景橙色 REFORGED：最快向前下方掠出并斜向切出（强前景速度）
  // - 中景纯白主字标：微微错拍后逆势上提，干脆自然落位页首（与下沉背景形成清晰对冲视差）
  // - 远景冰山 + 圆章：全程沉稳加速下潜推进（y +115px / scale +0.26）与 ASCII 向上剥离，末段丝滑溶解
  const stepFly = (now: number) => {
    flyRaf = 0
    if (unmounted) return

    const p = Math.min(1, Math.max(0, (now - startTime) / FLY_MS))
    const pFly = Math.max(0, Math.min(1, (p - 0.04) / 0.96))
    const eFly = easeFly(pFly)
    const eCam = easeCamera(p)
    const eShadow = easeLayerFade(Math.min(1, p / 0.62))
    const eRefOut = easeReforgedOut(Math.min(1, p / 0.42))
    const bgFadeRaw = Math.max(0, Math.min(1, (p - 0.30) / 0.66))
    const bgOpacity = startPosterOp * (1 - easeLayerFade(bgFadeRaw))
    const asciiExit = easeCamera(Math.max(0, Math.min(1, (p - 0.08) / 0.80)))

    // ASCII 随镜头下潜自下而上顺势剥离，圆章同步加速轻旋
    sealAngle = startSealAngle + eCam * 0.28
    asciiRef.value?.setProgress(startReveal, asciiExit, sealAngle)

    // 1. 中景白色主字标（向上归位，与背景形成鲜明视差对冲）
    const tx = startTx + (targets.dx - startTx) * eFly
    const ty = startTy + (targets.dy - startTy) * eFly
    const rx = startRx * (1 - eFly)
    const ry = startRy * (1 - eFly)
    const sc = startLogoSc + (targets.scale - startLogoSc) * eFly
    const op = startLogoOp + (targets.targetOpacity - startLogoOp) * eFly

    if (logoWrapRef.value) {
      logoWrapRef.value.style.transform = `perspective(1200px) translate3d(${tx.toFixed(2)}px, ${ty.toFixed(2)}px, 0) rotateX(${rx.toFixed(3)}deg) rotateY(${ry.toFixed(3)}deg) scale(${sc.toFixed(5)})`
      logoWrapRef.value.style.opacity = op.toFixed(4)
    }

    if (tmarkWrapRef.value) {
      const shA = 0.28 * (1 - eShadow)
      tmarkWrapRef.value.style.filter = shA > 0.005
        ? `drop-shadow(0 ${(6 * (1 - eShadow)).toFixed(1)}px ${(24 * (1 - eShadow)).toFixed(1)}px rgba(10, 14, 24, ${shA.toFixed(3)}))`
        : 'none'
    }

    // 2. 前景橙色 REFORGED（最快速度前冲下掠 + 斜向刀口切出）
    if (reforgedRef.value) {
      const rX = startRefX * (1 - eRefOut) + eRefOut * 36
      const rY = startRefY * (1 - eRefOut) + eRefOut * 72
      const rSc = startRefSc + eRefOut * 0.32
      const leftCut = eRefOut * 145
      reforgedRef.value.style.transform = `translate3d(${rX.toFixed(2)}px, ${rY.toFixed(2)}px, 0) scale(${rSc.toFixed(4)})`
      reforgedRef.value.style.clipPath = `polygon(${leftCut.toFixed(1)}% 0%, 135% 0%, 115% 100%, ${(leftCut - 26).toFixed(1)}% 100%)`
      reforgedRef.value.style.opacity = (startRefOp * (1 - eRefOut * 0.9)).toFixed(4)
    }

    // 3. 远景背景冰山（清晰可见的下沉视差滚动 y +115px + 纵深推进 1.0 -> 1.26 + 丝滑溶解）
    if (posterLayerRef.value) {
      const pX = startPosterX * (1 - eCam)
      const pY = startPosterY * (1 - eCam) + eCam * 115
      const pSc = startPosterScale + eCam * 0.26
      posterLayerRef.value.style.transform = `translate3d(${pX.toFixed(2)}px, ${pY.toFixed(2)}px, 0) scale(${pSc.toFixed(4)})`
      posterLayerRef.value.style.opacity = bgOpacity.toFixed(4)
    }

    if (p < 1) {
      flyRaf = requestAnimationFrame(stepFly)
      return
    }

    flyRaf = requestAnimationFrame(() => {
      flyRaf = 0
      if (!unmounted) emit('landed')
    })
  }

  flyRaf = requestAnimationFrame(stepFly)
}

function handlePosterLoad() {
  posterReady.value = true
}

watch(
  () => props.phase,
  (next) => {
    if (next === 'flying') {
      triggered = true
      startFlyTransition()
    }
  },
)

onMounted(() => {
  reduced.value = prefersReducedMotion()
  finePointer.value = typeof window !== 'undefined' && window.matchMedia('(pointer: fine)').matches
  if (typeof window !== 'undefined') {
    mobileMq = window.matchMedia('(max-width: 760px), (max-aspect-ratio: 92/100)')
    syncAsciiCellSize()
    mobileMq.addEventListener?.('change', syncAsciiCellSize)
  }
  grainDataUrl.value = buildDitherGrainDataUrl()

  prevDocOverflow = document.documentElement.style.overflow
  prevBodyOverflow = document.body.style.overflow
  prevDocGutter = document.documentElement.style.scrollbarGutter
  document.documentElement.style.scrollbarGutter = 'stable'
  document.documentElement.style.overflow = 'hidden'
  document.body.style.overflow = 'hidden'
  window.scrollTo(0, 0)

  if (posterImgRef.value?.complete && posterImgRef.value.naturalWidth > 0) {
    posterReady.value = true
  }

  window.addEventListener('keydown', onKeyDown)
  window.addEventListener('wheel', onWheel, { passive: false })
  window.addEventListener('touchmove', onTouchMove, { passive: false })

  rootRef.value?.focus({ preventScroll: true })
  beginArrivalWhenShieldClears()
})

onBeforeUnmount(() => {
  unmounted = true
  clearShieldWait()
  stopSealSpin()
  stopTitleGlitch()
  window.clearTimeout(landedTimer)
  if (arrivalRaf) {
    cancelAnimationFrame(arrivalRaf)
    arrivalRaf = 0
  }
  if (parallaxRaf) {
    cancelAnimationFrame(parallaxRaf)
    parallaxRaf = 0
  }
  if (flyRaf) {
    cancelAnimationFrame(flyRaf)
    flyRaf = 0
  }
  window.removeEventListener('keydown', onKeyDown)
  window.removeEventListener('wheel', onWheel)
  window.removeEventListener('touchmove', onTouchMove)
  mobileMq?.removeEventListener?.('change', syncAsciiCellSize)
  mobileMq = null
  document.documentElement.style.overflow = prevDocOverflow
  document.body.style.overflow = prevBodyOverflow
  document.documentElement.style.scrollbarGutter = prevDocGutter
})
</script>

<template>
  <div
    ref="rootRef"
    class="v4-intro"
    :class="{
      'is-flying': phase === 'flying',
      'is-reduced': reduced,
      'is-reduced-fading': reducedFading,
    }"
    role="button"
    tabindex="0"
    :aria-label="t('siteTitle')"
    @click="onClick"
    @touchstart.passive="onTouchStart"
    @touchend.passive="onTouchEnd"
    @pointermove="onPointerMove"
    @pointerleave="onPointerLeave"
  >
    <!-- 完整调色冰山海报背景（零多余信息，一镜到底纵深推进溶解） -->
    <div ref="posterLayerRef" class="v4-intro-poster" :class="{ 'is-ready': posterReady }" aria-hidden="true">
      <img
        v-if="!posterFailed"
        ref="posterImgRef"
        :src="posterUrl"
        alt=""
        class="v4-intro-poster-img"
        loading="eager"
        decoding="sync"
        draggable="false"
        @load="handlePosterLoad"
        @error="posterFailed = true"
      >
      <V4AsciiBackdrop
        v-if="!posterFailed"
        ref="asciiRef"
        :src="posterUrl"
        :sky-mask-src="skyMaskUrl"
        :seal-src="sealUrl"
        :cell-size="asciiCellSize"
        :fill="0"
        :invert="false"
        :color="true"
        :dark-areas="true"
        :dark-threshold="0.46"
        :dark-softness="0.14"
        :reveal-progress="0"
        :exit-progress="0"
        @ready="handleAsciiReady"
      />
      <div class="v4-intro-grain" :style="grainBgStyle" />
    </div>

    <!-- 中央字标锁版：纯白主字标 + 原稿精确对位的橙色 REFORGED 刀锋矢量 -->
    <div class="v4-intro-wordmark-slot">
      <div ref="logoWrapRef" class="v4-intro-wordmark">
        <div ref="tmarkWrapRef" class="v4-intro-tmark-wrap">
          <V4TitleMark alt="" class="v4-intro-tmark" />
          <div ref="glitchSliceA" class="v4-intro-tmark-glitch" aria-hidden="true">
            <V4TitleMark alt="" class="v4-intro-tmark" />
          </div>
          <div ref="glitchSliceB" class="v4-intro-tmark-glitch" aria-hidden="true">
            <V4TitleMark alt="" class="v4-intro-tmark" />
          </div>
        </div>
        <img
          v-if="!reforgedFailed"
          ref="reforgedRef"
          :src="reforgedUrl"
          alt=""
          class="v4-intro-reforged"
          decoding="sync"
          draggable="false"
          @error="reforgedFailed = true"
        >
      </div>
    </div>
  </div>
</template>

<style scoped>
.v4-intro {
  position: fixed;
  inset: 0;
  z-index: 9999;
  overflow: hidden;
  cursor: pointer;
  outline: none;
  user-select: none;
  -webkit-user-select: none;
  touch-action: none;
  background: #03050a;
  transition: opacity 180ms cubic-bezier(0.22, 1, 0.36, 1);
}
.v4-intro:focus-visible {
  box-shadow: inset 0 0 0 2px rgba(255, 90, 11, 0.72);
}
.v4-intro.is-flying {
  pointer-events: none;
  background: transparent;
}
.v4-intro.is-reduced-fading {
  opacity: 0;
}

.v4-intro-poster {
  position: absolute;
  /* -18px 出血边距保证静止/视差阶段保持精确 scale(1)，ASCII 字符边缘 1:1 对齐物理像素无抖动 */
  inset: -18px;
  overflow: hidden;
  background: linear-gradient(180deg, #b8b0b8 0%, #8c8f99 48%, #101b2c 100%);
  transform-origin: center center;
  will-change: transform, opacity;
  opacity: 0;
}

.v4-intro-poster-img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
  object-position: center center;
  pointer-events: none;
  user-select: none;
  -webkit-user-select: none;
}

.v4-intro-grain {
  position: absolute;
  inset: 0;
  background-repeat: repeat;
  background-size: 128px 128px;
  opacity: 0.22;
  pointer-events: none;
}

/* 中央字标锁版：精确还原原稿 1920x1080 比例（字标宽 61.77%，居中正对冰山） */
.v4-intro-wordmark-slot {
  position: absolute;
  inset: 0;
  z-index: 2;
  display: grid;
  place-items: center;
  pointer-events: none;
}

.v4-intro-wordmark {
  position: relative;
  width: clamp(300px, 60vw, 1080px);
  max-width: 90vw;
  transform-origin: center center;
  pointer-events: none;
  opacity: 0;
  line-height: 0;
  will-change: transform, opacity;
}

.v4-intro-tmark-wrap {
  position: relative;
  width: 100%;
  line-height: 0;
  filter: drop-shadow(0 6px 24px rgba(10, 14, 24, 0.28));
  will-change: filter;
}

/* 小区域 ASCII 横线微抖动切片：清晰扫描线错位 + 暮光冷暖微色边 */
.v4-intro-tmark-glitch {
  position: absolute;
  inset: 0;
  opacity: 0;
  pointer-events: none;
  mix-blend-mode: normal;
  filter: drop-shadow(-1.5px 0 0 rgba(168, 206, 255, 0.58)) drop-shadow(1.5px 0 0 rgba(255, 90, 11, 0.48));
  -webkit-mask-image: repeating-linear-gradient(
    to bottom,
    #000 0px,
    #000 2px,
    transparent 2px,
    transparent 4px
  );
  mask-image: repeating-linear-gradient(
    to bottom,
    #000 0px,
    #000 2px,
    transparent 2px,
    transparent 4px
  );
  will-change: transform, opacity, clip-path;
}

/* REFORGED 橙色刀锋矢量：按原 PDF 精确测量相对字标矩形定位 */
.v4-intro-reforged {
  position: absolute;
  left: 33.94%;
  top: 53.04%;
  width: 32.1%;
  height: auto;
  aspect-ratio: 380.75 / 221.18;
  opacity: 0;
  pointer-events: none;
  user-select: none;
  -webkit-user-select: none;
  transform-origin: center center;
  will-change: transform, opacity, clip-path, filter;
}

@media (max-width: 760px), (max-aspect-ratio: 92/100) {
  .v4-intro-poster {
    background: linear-gradient(180deg, #8e8597 0%, #a59ba5 36%, #162235 66%, #0a1220 100%);
  }
  .v4-intro-poster-img {
    object-fit: contain;
    object-position: center 56%;
  }
  .v4-intro-wordmark {
    width: clamp(230px, 68vw, 340px);
    max-width: 84vw;
  }
  /* 移动端主字标切换为双行堆叠，REFORGED 矢量自动居中压于下半字标斜缘 */
  .v4-intro-reforged {
    left: 27%;
    top: 74%;
    width: 46%;
  }
}

@media (prefers-reduced-motion: reduce) {
  .v4-intro {
    transition: opacity 180ms ease-out;
  }
  .v4-intro-poster {
    transition: none;
  }
  .v4-intro-poster,
  .v4-intro-wordmark,
  .v4-intro-reforged {
    transform: none !important;
  }
}
</style>

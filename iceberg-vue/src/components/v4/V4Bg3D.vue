<script setup lang="ts">
import { computed, onActivated, onDeactivated, onMounted, onUnmounted, ref, watch } from 'vue'
import { useEventListener } from '@vueuse/core'
import { createBg3DScene, type Bg3DController } from '../../lib/v4/bg3dScene'
import type { V4RenderPreset } from '../../lib/v4/store'

const props = defineProps<{
  scrollDepth: number
  preset: V4RenderPreset
  frozen: boolean
  isOverlay: boolean
}>()

const containerRef = ref<HTMLElement | null>(null)
const diveProgress = ref(0)
const submerge = ref(0)

let ctrl: Bg3DController | null = null
let ro: ResizeObserver | null = null
let layoutRo: ResizeObserver | null = null
let deactivated = false
let stableScrollMax = 0

function measureStableScrollMax() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return
  const captureEl = document.getElementById('v4-capture')
  const gateEl = document.getElementById('v4-footer-gate')
  if (captureEl && gateEl) {
    const captureRect = captureEl.getBoundingClientRect()
    const gateRect = gateEl.getBoundingClientRect()
    const docOffset = captureRect.top + window.scrollY
    const stableH = Math.max(window.innerHeight, Math.round(gateRect.bottom - captureRect.top + 48))
    stableScrollMax = Math.max(0, docOffset + stableH - window.innerHeight)
    return
  }
  stableScrollMax = Math.max(0, document.documentElement.scrollHeight - window.innerHeight)
}

function readLiveDepth(): number {
  if (stableScrollMax <= 0) measureStableScrollMax()
  if (stableScrollMax <= 0) return props.scrollDepth
  return Math.max(0, Math.min(1, window.scrollY / stableScrollMax))
}

function pushLiveDepth() {
  if (!ctrl || deactivated) return
  ctrl.setScrollDepth(readLiveDepth())
}

function bindLayoutObserver() {
  layoutRo?.disconnect()
  if (typeof ResizeObserver === 'undefined') return
  layoutRo = new ResizeObserver(() => {
    measureStableScrollMax()
    pushLiveDepth()
  })
  const strataWrap = document.getElementById('v4-strata-wrap')
  const mast = document.querySelector('#v4-capture .v4-mast')
  if (strataWrap) layoutRo.observe(strataWrap)
  if (mast) layoutRo.observe(mast)
}

function isEffectivePaused(): boolean {
  return props.frozen || props.isOverlay || deactivated
}

function mixRgb(a: [number, number, number], b: [number, number, number], t: number): string {
  const k = Math.max(0, Math.min(1, t))
  const r = Math.round(a[0] + (b[0] - a[0]) * k)
  const g = Math.round(a[1] + (b[1] - a[1]) * k)
  const bl = Math.round(a[2] + (b[2] - a[2]) * k)
  return `rgb(${r}, ${g}, ${bl})`
}

function sampleStops(stops: Array<[number, [number, number, number]]>, d: number): string {
  if (d <= stops[0][0]) return mixRgb(stops[0][1], stops[0][1], 0)
  for (let i = 1; i < stops.length; i++) {
    const [t1, c1] = stops[i]
    if (d <= t1) {
      const [t0, c0] = stops[i - 1]
      return mixRgb(c0, c1, (d - t0) / Math.max(0.0001, t1 - t0))
    }
  }
  const last = stops[stops.length - 1][1]
  return mixRgb(last, last, 0)
}

const TOP_STOPS: Array<[number, [number, number, number]]> = [
  [0.0, [255, 106, 6]],
  [0.1, [255, 154, 60]],
  [0.2, [122, 173, 221]],
  [0.34, [52, 112, 174]],
  [0.64, [15, 58, 104]],
  [0.88, [4, 16, 32]],
  [1.0, [1, 5, 12]],
]

const BOT_STOPS: Array<[number, [number, number, number]]> = [
  [0.0, [92, 148, 204]],
  [0.14, [64, 118, 182]],
  [0.32, [28, 86, 140]],
  [0.66, [9, 36, 68]],
  [0.9, [2, 10, 22]],
  [1.0, [0, 2, 6]],
]

const backdropStyle = computed(() => {
  const d = Math.max(0, Math.min(1, diveProgress.value * 0.9 + submerge.value * 0.1))
  const orangeGlow = Math.max(0, (1 - d * 2.2) * 0.62).toFixed(3)
  const skyGlow = Math.max(0, (1 - d * 2.0) * 0.48).toFixed(3)
  const topCol = sampleStops(TOP_STOPS, d)
  const botCol = sampleStops(BOT_STOPS, d)
  return {
    background: [
      `radial-gradient(ellipse 68% 42% at 14% 6%, rgba(255, 106, 6, ${orangeGlow}), rgba(255, 154, 60, ${(Number(orangeGlow) * 0.42).toFixed(3)}) 45%, transparent 74%)`,
      `radial-gradient(ellipse 68% 40% at 86% 6%, rgba(122, 173, 221, ${skyGlow}), transparent 74%)`,
      `linear-gradient(to bottom, ${topCol} 0%, ${botCol} 100%)`,
    ].join(', '),
  }
})

function syncPauseState() {
  ctrl?.setPaused(isEffectivePaused())
}

onMounted(() => {
  const el = containerRef.value
  if (!el) return
  measureStableScrollMax()
  ctrl = createBg3DScene(el, {
    ultra: props.preset === 'ultra',
    paused: isEffectivePaused(),
    initialDepth: readLiveDepth(),
    onFrameState: (s) => {
      diveProgress.value = s.diveProgress
      submerge.value = s.submerge
    },
  })
  pushLiveDepth()
  bindLayoutObserver()

  if (typeof ResizeObserver !== 'undefined') {
    ro = new ResizeObserver((entries) => {
      const box = entries[0]?.contentRect
      if (box && box.width > 0 && box.height > 0) {
        measureStableScrollMax()
        ctrl?.resize(box.width, box.height)
        pushLiveDepth()
      }
    })
    ro.observe(el)
  }
})

watch(() => props.preset, (p) => {
  ctrl?.setUltra(p === 'ultra')
})
watch([() => props.frozen, () => props.isOverlay], () => {
  syncPauseState()
})

useEventListener(window, 'scroll', pushLiveDepth, { passive: true })
useEventListener(window, 'resize', () => {
  measureStableScrollMax()
  pushLiveDepth()
}, { passive: true })

useEventListener(window, 'pointermove', (e: PointerEvent) => {
  if (isEffectivePaused() || props.preset === 'ultra') return
  const nx = (e.clientX / Math.max(1, window.innerWidth)) * 2 - 1
  const ny = -((e.clientY / Math.max(1, window.innerHeight)) * 2 - 1)
  ctrl?.setPointer(nx, ny)
}, { passive: true })

onActivated(() => {
  deactivated = false
  measureStableScrollMax()
  bindLayoutObserver()
  pushLiveDepth()
  syncPauseState()
  const el = containerRef.value
  if (el) ctrl?.resize(el.clientWidth, el.clientHeight)
})

onDeactivated(() => {
  deactivated = true
  layoutRo?.disconnect()
  syncPauseState()
})

onUnmounted(() => {
  ro?.disconnect()
  ro = null
  layoutRo?.disconnect()
  layoutRo = null
  ctrl?.dispose()
  ctrl = null
})
</script>

<template>
  <div class="v4-bg3d-wrap" aria-hidden="true">
    <div class="v4-bg3d-sky" :style="backdropStyle" />
    <div ref="containerRef" class="v4-bg3d-stage" />
    <div class="v4-bg3d-scrim" />
  </div>
</template>

<style scoped>
.v4-bg3d-wrap {
  position: fixed;
  inset: 0;
  width: 100%;
  height: 100lvh;
  z-index: 0;
  pointer-events: none;
  background: #000;
}

.v4-bg3d-sky {
  position: absolute;
  inset: 0;
  z-index: 1;
  pointer-events: none;
}

.v4-bg3d-stage {
  position: absolute;
  inset: 0;
  z-index: 2;
  opacity: 0.86;
  pointer-events: none;
}

.v4-bg3d-scrim {
  position: absolute;
  inset: 0;
  z-index: 3;
  pointer-events: none;
  background: radial-gradient(
    ellipse 84% 78% at 50% 48%,
    rgba(2, 10, 22, 0.04) 0%,
    rgba(2, 8, 18, 0.12) 66%,
    rgba(0, 4, 10, 0.26) 100%
  );
}
</style>

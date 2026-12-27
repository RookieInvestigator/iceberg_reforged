<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { AsciiBackdropRenderer } from './asciiEffect'

const props = withDefaults(
  defineProps<{
    src: string
    skyMaskSrc?: string
    sealSrc?: string
    cellSize?: number
    fill?: number
    invert?: boolean
    color?: boolean
    darkAreas?: boolean
    darkThreshold?: number
    darkSoftness?: number
    revealProgress?: number
    exitProgress?: number
  }>(),
  {
    skyMaskSrc: '',
    sealSrc: '',
    cellSize: 19,
    fill: 0,
    invert: false,
    color: true,
    darkAreas: true,
    darkThreshold: 0.46,
    darkSoftness: 0.14,
    revealProgress: 1,
    exitProgress: 0,
  },
)

const emit = defineEmits<{
  (e: 'ready'): void
}>()

const mountRef = ref<HTMLDivElement | null>(null)
const rendered = ref(false)

let effect: AsciiBackdropRenderer | null = null
let observer: ResizeObserver | null = null
let rafId = 0
let unmounted = false
let loadedImage: HTMLImageElement | null = null
let loadedSkyMask: HTMLImageElement | null = null
let loadedSeal: HTMLImageElement | null = null
let lastW = 0
let lastH = 0
let liveReveal = props.revealProgress
let liveExit = props.exitProgress

function scheduleRender() {
  if (unmounted || rafId || !effect) return
  rafId = requestAnimationFrame(() => {
    rafId = 0
    if (unmounted || !effect || !mountRef.value) return
    const rect = mountRef.value.getBoundingClientRect()
    const w = Math.round(rect.width)
    const h = Math.round(rect.height)
    if (w < 2 || h < 2) return
    if (w !== lastW || h !== lastH) {
      lastW = w
      lastH = h
      effect.setSize(w, h)
    }
    effect.updateOptions({
      revealProgress: liveReveal,
      exitProgress: liveExit,
    })
    const ok = effect.render()
    if (ok && !rendered.value) {
      rendered.value = true
      emit('ready')
    }
  })
}

/** Frame-locked imperative progress update driven directly by V4IntroCurtain's single rAF clock. */
function setProgress(reveal: number, exit = 0, sealAngle?: number) {
  liveReveal = reveal
  liveExit = exit
  if (unmounted || !effect || !loadedImage) return
  effect.setProgress(reveal, exit, sealAngle)
}

function getPixelRatio(): number {
  return effect?.getPixelRatio() ?? 1
}

function isSoftwareGl(): boolean {
  return effect?.isSoftwareGl ?? false
}

defineExpose({
  setProgress,
  getPixelRatio,
  isSoftwareGl,
})

function loadImageAsset(src: string, onLoad: (img: HTMLImageElement) => void) {
  if (!src || unmounted) return
  const img = new Image()
  img.crossOrigin = 'anonymous'
  img.decoding = 'async'
  img.onload = () => {
    if (unmounted || img.naturalWidth <= 0) return
    onLoad(img)
  }
  img.src = src
}

function loadSource(src: string) {
  loadImageAsset(src, (img) => {
    loadedImage = img
    effect?.setImage(img)
    scheduleRender()
  })
}

function loadSkyMask(src: string) {
  loadImageAsset(src, (img) => {
    loadedSkyMask = img
    effect?.setSkyMaskImage(img)
    scheduleRender()
  })
}

function loadSeal(src: string) {
  loadImageAsset(src, (img) => {
    loadedSeal = img
    effect?.setSealImage(img)
    scheduleRender()
  })
}

watch(
  () => props.src,
  (next) => {
    if (next) loadSource(next)
  },
)

watch(
  () => props.skyMaskSrc,
  (next) => {
    if (next) loadSkyMask(next)
  },
)

watch(
  () => props.sealSrc,
  (next) => {
    if (next) loadSeal(next)
  },
)

watch(
  () => [
    props.cellSize,
    props.fill,
    props.invert,
    props.color,
    props.darkAreas,
    props.darkThreshold,
    props.darkSoftness,
  ],
  () => {
    effect?.updateOptions({
      cellSize: props.cellSize,
      fill: props.fill,
      invert: props.invert,
      color: props.color,
      darkAreas: props.darkAreas,
      darkThreshold: props.darkThreshold,
      darkSoftness: props.darkSoftness,
    })
    scheduleRender()
  },
)

onMounted(() => {
  const el = mountRef.value
  if (!el) return

  try {
    effect = new AsciiBackdropRenderer(el, {
      cellSize: props.cellSize,
      fill: props.fill,
      invert: props.invert,
      color: props.color,
      darkAreas: props.darkAreas,
      darkThreshold: props.darkThreshold,
      darkSoftness: props.darkSoftness,
      revealProgress: liveReveal,
      exitProgress: liveExit,
    })
  } catch {
    effect = null
    return
  }

  observer = new ResizeObserver((entries) => {
    const entry = entries[0]
    if (!entry) return
    const w = Math.round(entry.contentRect.width)
    const h = Math.round(entry.contentRect.height)
    if (Math.abs(w - lastW) >= 1 || Math.abs(h - lastH) >= 1) {
      scheduleRender()
    }
  })
  observer.observe(el)

  if (loadedSkyMask) {
    effect.setSkyMaskImage(loadedSkyMask)
  } else if (props.skyMaskSrc) {
    loadSkyMask(props.skyMaskSrc)
  }

  if (loadedSeal) {
    effect.setSealImage(loadedSeal)
  } else if (props.sealSrc) {
    loadSeal(props.sealSrc)
  }

  if (loadedImage) {
    effect.setImage(loadedImage)
    scheduleRender()
  } else {
    loadSource(props.src)
  }
})

onBeforeUnmount(() => {
  unmounted = true
  if (rafId) {
    cancelAnimationFrame(rafId)
    rafId = 0
  }
  observer?.disconnect()
  observer = null
  effect?.dispose()
  effect = null
  loadedImage = null
  loadedSkyMask = null
  loadedSeal = null
})
</script>

<template>
  <div
    ref="mountRef"
    class="v4-ascii-backdrop"
    :class="{ 'is-rendered': rendered }"
    aria-hidden="true"
  />
</template>

<style scoped>
.v4-ascii-backdrop {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
  opacity: 0;
  transition: opacity 220ms ease-out;
}
.v4-ascii-backdrop.is-rendered {
  opacity: 1;
}
</style>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from '../../lib/useI18n'
import { tierDisplayName } from '../../lib/iceberg/tierDisplay'
import type { V4SoaLayout } from '../../lib/v4/soaLayout'

const { t } = useI18n()

const props = defineProps<{
  layout: V4SoaLayout | null
  matchedMask: Uint32Array | null
  filterMode: string
  stageTopDoc: number
}>()

const railRef = ref<HTMLElement | null>(null)
const canvasRef = ref<HTMLCanvasElement | null>(null)

const railW = 36
const railH = ref(240)
const viewTopPx = ref(0)
const viewHeightPx = ref(24)

const hovering = ref(false)
const dragging = ref(false)
const probeY = ref(0)
const probePct = ref(0)
const probeTier = ref('')
const probeCount = ref(0)

let scrollRaf = 0
let disposed = false

function isBitOn(mask: Uint32Array | null, idx: number): boolean {
  if (!mask) return true
  return ((mask[idx >>> 5] >>> (idx & 31)) & 1) === 1
}

function measureRailHeight() {
  const el = railRef.value
  if (el && el.clientHeight > 40) {
    railH.value = el.clientHeight
  } else if (typeof window !== 'undefined') {
    railH.value = Math.max(160, Math.min(264, Math.round(window.innerHeight * 0.44)))
  }
}

function drawMinimap() {
  const canvas = canvasRef.value
  const layout = props.layout
  if (!canvas || !layout || layout.worldH <= 0 || layout.worldW <= 0) return

  measureRailHeight()
  const w = railW
  const h = railH.value
  const dpr = Math.min(window.devicePixelRatio || 1, 2)
  const pw = Math.round(w * dpr)
  const ph = Math.round(h * dpr)
  if (canvas.width !== pw || canvas.height !== ph) {
    canvas.width = pw
    canvas.height = ph
  }
  const ctx = canvas.getContext('2d')
  if (!ctx) return

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, w, h)

  const worldH = Math.max(1, layout.worldH)
  const worldW = Math.max(1, layout.worldW)
  const scaleY = h / worldH
  const padX = 4
  const innerW = Math.max(8, w - padX * 2)

  // 层级分隔刻度线（无层级散落模式不绘制顶部分隔线）
  ctx.fillStyle = 'rgba(255, 255, 255, 0.14)'
  for (let i = 0; i < layout.tierBands.length; i++) {
    const band = layout.tierBands[i]
    if (band.name === '__scatter__') continue
    const ly = Math.round(band.top * scaleY)
    ctx.fillRect(2, ly, w - 4, 1)
  }

  // 所有词条缩略微点
  const mask = props.matchedMask
  const hasFilter = mask !== null
  const boxes = layout.boxes
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i]
    const matched = !hasFilter || isBitOn(mask, b.itemIdx)
    const tx = padX + (b.x / worldW) * innerW
    const tw = Math.max(2, (b.w / worldW) * innerW)
    const ty = Math.min(h - 1.5, Math.max(0, b.y * scaleY))

    if (hasFilter) {
      if (matched) {
        ctx.globalAlpha = 0.96
        ctx.fillStyle = '#ff6a06'
        ctx.fillRect(tx, ty, Math.max(3, tw), 1.7)
      } else {
        ctx.globalAlpha = 0.12
        ctx.fillStyle = b.item.categoryColor || '#cbd5e1'
        ctx.fillRect(tx, ty, tw, 1.1)
      }
    } else {
      ctx.globalAlpha = 0.44
      ctx.fillStyle = b.item.categoryColor || '#cbd5e1'
      ctx.fillRect(tx, ty, tw, 1.3)
    }
  }
  ctx.globalAlpha = 1
}

function updateViewportIndicator() {
  const layout = props.layout
  if (!layout || layout.worldH <= 0) return
  const h = railH.value
  const worldH = layout.worldH
  const vh = window.innerHeight || 720
  const scrollInStage = window.scrollY - props.stageTopDoc
  const topFrac = Math.max(0, Math.min(1, scrollInStage / worldH))
  const spanFrac = Math.max(0.04, Math.min(1, vh / worldH))

  const nextH = Math.max(14, Math.min(h, spanFrac * h))
  const nextTop = Math.max(0, Math.min(h - nextH, topFrac * h))
  if (Math.abs(nextTop - viewTopPx.value) > 0.25) viewTopPx.value = nextTop
  if (Math.abs(nextH - viewHeightPx.value) > 0.25) viewHeightPx.value = nextH
}

function onScrollOrResize() {
  if (scrollRaf) return
  scrollRaf = requestAnimationFrame(() => {
    scrollRaf = 0
    if (disposed) return
    measureRailHeight()
    updateViewportIndicator()
  })
}

function onWindowResize() {
  if (scrollRaf) cancelAnimationFrame(scrollRaf)
  scrollRaf = requestAnimationFrame(() => {
    scrollRaf = 0
    if (disposed) return
    drawMinimap()
    updateViewportIndicator()
  })
}

function updateProbeFromClientY(clientY: number) {
  const el = railRef.value
  const layout = props.layout
  if (!el || !layout || layout.worldH <= 0) return
  const r = el.getBoundingClientRect()
  const y = Math.max(0, Math.min(r.height, clientY - r.top))
  const frac = y / Math.max(1, r.height)
  probeY.value = y
  probePct.value = Math.round(frac * 100)

  const worldY = frac * layout.worldH
  const bands = layout.tierBands
  let found = bands[0]
  for (let i = 0; i < bands.length; i++) {
    if (worldY >= bands[i].top) found = bands[i]
  }
  if (found) {
    probeTier.value = found.name === '__scatter__'
      ? t('scatterMode').split(/[（(]/)[0].trim()
      : tierDisplayName(found.name)
    probeCount.value = found.count
  }
}

function scrollToClientY(clientY: number) {
  const el = railRef.value
  const layout = props.layout
  if (!el || !layout || layout.worldH <= 0) return
  const r = el.getBoundingClientRect()
  const frac = Math.max(0, Math.min(1, (clientY - r.top) / Math.max(1, r.height)))
  const targetStageY = frac * layout.worldH
  const targetScroll = Math.max(0, props.stageTopDoc + targetStageY - window.innerHeight * 0.35)
  window.scrollTo({ top: targetScroll, behavior: 'auto' })
}

function onPointerDown(e: PointerEvent) {
  const el = railRef.value
  if (!el) return
  dragging.value = true
  el.setPointerCapture(e.pointerId)
  updateProbeFromClientY(e.clientY)
  scrollToClientY(e.clientY)
}

function onPointerMove(e: PointerEvent) {
  updateProbeFromClientY(e.clientY)
  if (dragging.value) {
    scrollToClientY(e.clientY)
  }
}

function onPointerUp(e: PointerEvent) {
  if (!dragging.value) return
  dragging.value = false
  railRef.value?.releasePointerCapture(e.pointerId)
}

const viewportStyle = computed(() => ({
  transform: `translate3d(0, ${viewTopPx.value.toFixed(1)}px, 0)`,
  height: `${viewHeightPx.value.toFixed(1)}px`,
}))

const readoutStyle = computed(() => ({
  transform: `translate3d(0, ${Math.max(14, Math.min(railH.value - 14, probeY.value)).toFixed(1)}px, 0)`,
}))

watch(
  [() => props.layout, () => props.matchedMask, () => props.filterMode],
  () => {
    requestAnimationFrame(() => {
      if (disposed) return
      drawMinimap()
      updateViewportIndicator()
    })
  },
  { immediate: true },
)

onMounted(() => {
  window.addEventListener('scroll', onScrollOrResize, { passive: true })
  window.addEventListener('resize', onWindowResize, { passive: true })
  drawMinimap()
  updateViewportIndicator()
})

onBeforeUnmount(() => {
  disposed = true
  if (scrollRaf) cancelAnimationFrame(scrollRaf)
  window.removeEventListener('scroll', onScrollOrResize)
  window.removeEventListener('resize', onWindowResize)
})
</script>

<template>
  <aside
    v-if="layout && layout.boxes.length > 0"
    ref="railRef"
    class="v4-minimap"
    :class="{ 'is-dragging': dragging }"
    :aria-label="t('v4MinimapAria')"
    :title="t('v4MinimapTitle')"
    @pointerenter="hovering = true"
    @pointerleave="hovering = false"
    @pointerdown="onPointerDown"
    @pointermove="onPointerMove"
    @pointerup="onPointerUp"
    @pointercancel="onPointerUp"
  >
    <canvas ref="canvasRef" class="v4-minimap-canvas" />
    <div class="v4-minimap-view" :style="viewportStyle" />

    <div
      v-if="(hovering || dragging) && probeTier"
      class="v4-minimap-probe"
      :style="readoutStyle"
    >
      <span class="v4-minimap-tier">{{ probeTier }}</span>
      <span class="v4-minimap-meta">{{ t('v4MinimapCount').replace('{pct}', String(probePct)).replace('{count}', String(probeCount)) }}</span>
    </div>
  </aside>
</template>

<style scoped>
.v4-minimap {
  position: fixed;
  /* 与右下 44px 悬浮按钮轨（right: 20px）同轴居中对齐，并动态预留顶部胶囊坞与底部按钮安全距离 */
  right: 24px;
  top: calc(72px + max(0px, (100vh - 72px - 252px) * 0.45));
  transform: translateY(-50%);
  z-index: var(--v4-z-nav, 40);
  width: 36px;
  height: clamp(120px, calc(100vh - 350px), 248px);
  border-radius: 8px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  background: rgba(10, 12, 16, 0.88);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45);
  cursor: crosshair;
  user-select: none;
  touch-action: none;
  opacity: 0.8;
  transition: opacity 0.16s ease, border-color 0.16s ease;
}

.v4-minimap:hover,
.v4-minimap.is-dragging {
  opacity: 1;
  border-color: rgba(255, 132, 48, 0.5);
}

.v4-minimap-canvas {
  display: block;
  width: 100%;
  height: 100%;
  border-radius: 7px;
  pointer-events: none;
}

.v4-minimap-view {
  position: absolute;
  left: 1px;
  right: 1px;
  top: 0;
  border-radius: 4px;
  border: 1px solid rgba(255, 106, 6, 0.85);
  background: rgba(255, 106, 6, 0.14);
  pointer-events: none;
  will-change: transform;
}

.v4-minimap-probe {
  position: absolute;
  right: calc(100% + 10px);
  top: -16px;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 2px;
  padding: 6px 9px;
  border-radius: 8px;
  border: 1px solid rgba(255, 132, 48, 0.36);
  background: rgba(10, 12, 16, 0.95);
  box-shadow: 0 8px 20px rgba(0, 0, 0, 0.52);
  white-space: nowrap;
  pointer-events: none;
  will-change: transform;
}

.v4-minimap-tier {
  font-size: 11px;
  font-weight: 600;
  color: rgba(248, 244, 240, 0.95);
  letter-spacing: 0.03em;
}

.v4-minimap-meta {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 10px;
  font-variant-numeric: tabular-nums;
  color: rgba(255, 179, 111, 0.92);
}

@media (max-width: 1023px) {
  .v4-minimap {
    display: none;
  }
}
</style>

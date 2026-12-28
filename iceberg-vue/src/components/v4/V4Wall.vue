<script setup lang="ts">
import { computed, inject, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { useI18n } from '../../lib/useI18n'
import { tierDisplayName } from '../../lib/iceberg/tierDisplay'
import { splitGraphemes } from '../../lib/v4/sdfCore'
import {
  buildGradientLut,
  buildIconAtlas,
  createProgressiveSdfAtlas,
  type GradientLut,
  type IconAtlas,
  type ProgressiveAtlasHandle,
} from '../../lib/v4/atlas'
import { computeV4Layout, hitTestV4, type V4ItemBox, type V4SoaLayout } from '../../lib/v4/soaLayout'
import type { V3Sort } from '../../lib/v3/entryView'
import { V4WebGLWallEngine } from '../../lib/v4/webglEngine'
import { V4Canvas2DFallback } from '../../lib/v4/canvas2dFallback'
import {
  colorblindMode,
  favSet,
  filterMode,
  floatMode,
  FONT_SCALE_PX,
  fontSize,
  NEW_MARK_WINDOW_DAYS,
  readSet,
  reducedMotion,
  scatterMode,
  showEntryTags,
  showFavMark,
  showMinimap,
  showNewMark,
  showReadMark,
  sortMode,
  v4Align,
  v4Density,
  v4RenderPreset,
} from '../../lib/v4/store'
import { V4_GRAD_KEYS, V4_LAYOUT_KEYS, v4Tuning, type V4Tuning } from '../../lib/v4/tuning'
import { V4_CTX_KEY, type V4AnchorTarget, type V4TierBand } from '../../lib/v4/keys'
import V4Minimap from './V4Minimap.vue'

const emit = defineEmits<{
  hover: [id: string, box: V4ItemBox]
  hoverLeave: []
  open: [id: string]
  locateClear: []
}>()

const _ctx = inject(V4_CTX_KEY)
if (!_ctx) throw new Error('[V4Wall] 缺少 V4_CTX_KEY')
const ctx = _ctx
const { t } = useI18n()

const stageRef = ref<HTMLElement | null>(null)
const canvasRef = ref<HTMLCanvasElement | null>(null)
const proxyBtnRef = ref<HTMLButtonElement | null>(null)

const worldH = ref(400)
const layoutRef = shallowRef<V4SoaLayout | null>(null)
const headersRef = shallowRef<V4SoaLayout['headers']>([])
const hoverBoxIdx = ref(-1)
const focusBoxIdx = ref(-1)
const backendMode = ref<'webgl2' | 'canvas2d'>('webgl2')

const scatterSalt = ref(Math.floor(Math.random() * 0xffffffff))
watch(scatterMode, (on) => {
  if (on) scatterSalt.value = Math.floor(Math.random() * 0xffffffff)
})

let glEngine: V4WebGLWallEngine | null = null
let c2dEngine: V4Canvas2DFallback | null = null
let atlasHandle: ProgressiveAtlasHandle | null = null
let iconAtlas: IconAtlas | null = null
let gradLut: GradientLut | null = null
let cachedGradStops: string[] = []
let lastTuningSnapshot: V4Tuning | null = null
let layoutTuningRaf = 0
let measureCtx: CanvasRenderingContext2D | null = null
let resizeObs: ResizeObserver | null = null
let mastResizeObs: ResizeObserver | null = null
let lastStageW = 0
const stageTopDocRef = ref(0)
let scrollTopCache = 0
let stageTopDoc = 0
let stageLeftDoc = 0
let tooltipActiveId: string | null = null
let lastPointerTouch = false
let disposed = false

const DEFAULT_FONT_FAMILY = '"Noto Sans SC", system-ui, -apple-system, sans-serif'

// 调试：?glFont=fallback|missing|<本机字体名> 覆盖 V4 字形图集的字体栈，
// ?glFontWeight=300|400|500... 覆盖字重（默认 700），用于模拟回退到细字体的设备
function resolveFontConfig(): { fontFamily: string; fontWeight: number } {
  const fallback = { fontFamily: DEFAULT_FONT_FAMILY, fontWeight: 700 }
  if (typeof window === 'undefined') return fallback
  const sp = new URLSearchParams(window.location.search)
  const raw = sp.get('glFont')
  let fontFamily = fallback.fontFamily
  let fontWeight = fallback.fontWeight
  const presets: Record<string, { family: string; weight: number }> = {
    fallback: { family: 'system-ui, -apple-system, sans-serif', weight: 700 },
    missing: { family: '"__NoSuchFont__", system-ui, -apple-system, sans-serif', weight: 700 },
    'yahei-light': { family: '"Microsoft YaHei Light", "Microsoft YaHei UI Light", "Microsoft YaHei", sans-serif', weight: 300 },
    'pingfang-light': { family: '"PingFang SC", -apple-system, sans-serif', weight: 300 },
    'misans-light': { family: '"MiSans Light", "MiSans", sans-serif', weight: 300 },
    'harmony-light': { family: '"HarmonyOS Sans SC Light", "HarmonyOS Sans SC", sans-serif', weight: 300 },
    'sourcehan-light': { family: '"Source Han Sans SC Light", "Source Han Sans SC", sans-serif', weight: 300 },
    'noto-light': { family: '"Noto Sans SC Light", "Noto Sans SC", sans-serif', weight: 300 },
  }
  if (raw && presets[raw]) {
    fontFamily = presets[raw].family
    fontWeight = presets[raw].weight
  } else if (raw && /^[\w一-龥 .-]+$/.test(raw)) {
    fontFamily = `"${raw}", system-ui, -apple-system, sans-serif`
  }
  const fwRaw = sp.get('glFontWeight')
  if (fwRaw) {
    const n = Number(fwRaw)
    if (Number.isFinite(n)) fontWeight = Math.max(100, Math.min(900, Math.round(n / 100) * 100))
  }
  return { fontFamily, fontWeight }
}

const { fontFamily, fontWeight } = resolveFontConfig()

const activeProxyBox = computed<V4ItemBox | null>(() => {
  const layout = layoutRef.value
  if (!layout) return null
  const idx = hoverBoxIdx.value >= 0 ? hoverBoxIdx.value : focusBoxIdx.value
  if (idx < 0 || idx >= layout.boxes.length) return null
  return layout.boxes[idx]
})

const proxyStyle = computed(() => {
  const b = activeProxyBox.value
  if (!b) return { display: 'none' }
  const useDrift = floatMode.value !== 'none' && v4RenderPreset.value !== 'ultra'
  const dx = useDrift ? b.dx : 0
  const dy = useDrift ? b.dy : 0
  return {
    transform: `translate3d(${Math.round(b.x + dx)}px, ${Math.round(b.y + dy)}px, 0)`,
    width: `${Math.round(b.w)}px`,
    height: `${Math.round(b.h)}px`,
  }
})

function isBitOn(mask: Uint32Array | null, idx: number): boolean {
  if (!mask) return true
  return ((mask[idx >>> 5] >>> (idx & 31)) & 1) === 1
}

function getNewCutoffSec(): number {
  return Date.now() / 1000 - NEW_MARK_WINDOW_DAYS * 86400
}

function getStatePredicates() {
  const ds = ctx.dataset.value
  const reads = readSet.value
  const favs = favSet.value
  const cutoff = getNewCutoffSec()
  const dimMode = filterMode.value === 'dim' && ctx.filter.value.matchedMask !== null
  const mask = ctx.filter.value.matchedMask

  const isRead = (idx: number) => reads.has(ds.items[idx]?.id)
  const isFav = (idx: number) => favs.has(ds.items[idx]?.id)
  const isNew = (idx: number) => (ds.items[idx]?.modifiedAt || 0) >= cutoff
  const isDim = (idx: number) => dimMode && !isBitOn(mask, idx)
  return { isRead, isFav, isNew, isDim }
}

function syncAllStates() {
  const ds = ctx.dataset.value
  const { isRead, isFav, isNew, isDim } = getStatePredicates()
  if (glEngine) {
    glEngine.uploadAllEntryStates(ds.items.length, isRead, isFav, isNew, isDim)
  } else if (c2dEngine) {
    c2dEngine.setStateFns(isRead, isFav, isNew, isDim)
  }
}

function syncRenderFlags() {
  const flags = {
    detailModal: false,
    colorblind: colorblindMode.value,
    showRead: showReadMark.value,
    showFav: showFavMark.value,
    showTags: showEntryTags.value,
    showNew: showNewMark.value,
    floatOn: floatMode.value !== 'none',
    ultra: v4RenderPreset.value === 'ultra',
    reducedMotion: reducedMotion.value,
  }
  glEngine?.setFlags(flags)
  c2dEngine?.setFlags(flags)
}

function measureAdvance(ch: string, px: number): number {
  const atlas = atlasHandle?.atlas
  if (atlas) {
    const cell = atlas.charToCell.get(ch)
    if (cell !== undefined) {
      const adv = atlas.advances[cell]
      if (adv > 0) return adv * px
    }
  }
  if (!measureCtx && typeof document !== 'undefined') {
    const c = document.createElement('canvas')
    measureCtx = c.getContext('2d')
  }
  if (measureCtx) {
    measureCtx.font = `${fontWeight} ${px}px ${fontFamily}`
    return measureCtx.measureText(ch).width
  }
  return ch.charCodeAt(0) < 128 ? px * 0.56 : px
}

function updateStageDocCoords() {
  const el = stageRef.value
  if (!el) return
  const r = el.getBoundingClientRect()
  stageTopDoc = r.top + window.scrollY
  stageTopDocRef.value = stageTopDoc
  stageLeftDoc = r.left + window.scrollX
  scrollTopCache = Math.max(0, window.scrollY - stageTopDoc)
}

function rebuildLayout() {
  const ds = ctx.dataset.value
  if (!ds.items.length) {
    layoutRef.value = null
    headersRef.value = []
    worldH.value = 0
    ctx.tierBands.value = []
    return
  }

  const vw = Math.max(320, lastStageW || stageRef.value?.clientWidth || window.innerWidth)
  const bitset = ctx.bitsetIndex.value
  const rowOf = gradLut?.rowOf ?? new Map<string, number>()

  const layout = computeV4Layout(
    ds,
    {
      viewportW: vw,
      fontSizePx: FONT_SCALE_PX[fontSize.value] || 16,
      density: v4Density.value,
      align: v4Align.value,
      scatter: scatterMode.value,
      scatterSalt: scatterSalt.value,
      sort: sortMode.value as V3Sort,
      floatOn: floatMode.value !== 'none' && v4RenderPreset.value !== 'ultra',
      colorblind: colorblindMode.value,
      showEntryTags: showEntryTags.value,
      filterMode: filterMode.value === 'dim' ? 'dim' : 'hide',
      matchedMask: ctx.filter.value.matchedMask,
      idToIdx: bitset.idToIdx,
      tuning: v4Tuning.value,
    },
    measureAdvance,
    rowOf,
  )

  layoutRef.value = layout
  headersRef.value = layout.headers
  worldH.value = layout.worldH
  ctx.tierBands.value = layout.tierBands as V4TierBand[]

  // 同步更新悬浮/聚焦索引以防筛选重排越界
  if (hoverBoxIdx.value >= layout.boxes.length) hoverBoxIdx.value = -1
  if (focusBoxIdx.value >= layout.boxes.length) focusBoxIdx.value = -1

  if (glEngine) {
    glEngine.uploadLayout(layout)
    glEngine.resize(vw, window.innerHeight)
  } else if (c2dEngine) {
    c2dEngine.setLayout(layout)
    c2dEngine.resize(vw, window.innerHeight)
  }
  syncAllStates()
  updateStageDocCoords()
  glEngine?.syncScroll(scrollTopCache)
  c2dEngine?.syncScroll(scrollTopCache)
}

function initFallback2D() {
  const canvas = canvasRef.value
  if (!canvas || disposed) return
  if (glEngine) {
    glEngine.destroy()
    glEngine = null
  }
  backendMode.value = 'canvas2d'
  ctx.perfStats.value = { ...ctx.perfStats.value, backend: 'canvas2d', atlasStage: 'fallback', atlasProgress: 1 }
  c2dEngine = new V4Canvas2DFallback(canvas, (st) => {
    ctx.perfStats.value = {
      ...ctx.perfStats.value,
      ...st,
      backend: 'canvas2d',
    }
  })
  c2dEngine.setScrollTopGetter(() => scrollTopCache)
  c2dEngine.setRenderClarity(v4Tuning.value.renderClarity)
  syncRenderFlags()
  rebuildLayout()
}

function initEngines() {
  const canvas = canvasRef.value
  if (!canvas || disposed) return
  try {
    glEngine = new V4WebGLWallEngine({
      canvas,
      overscanRatio: 0.34,
      onStats(st) {
        ctx.perfStats.value = {
          ...ctx.perfStats.value,
          ...st,
          backend: 'webgl2',
        }
      },
      onContextLost() {
        initFallback2D()
      },
    })
    backendMode.value = 'webgl2'
    glEngine.setScrollTopGetter(() => scrollTopCache)
    glEngine.setTuning(v4Tuning.value)
    syncRenderFlags()
  } catch (err) {
    console.warn('[V4Wall] WebGL2 init failed, falling back to Canvas2D:', err)
    initFallback2D()
  }
}

let atlasKeyBuilt = ''

function buildAssetsAndAtlas() {
  const ds = ctx.dataset.value
  if (!ds.items.length || disposed) return

  // 图标图集（Emoji + 15色盲几何标 + 收藏星标）
  const emojis: string[] = []
  const gradStops: string[] = []
  for (let i = 0; i < ds.items.length; i++) {
    const it = ds.items[i]
    if (it.emojis?.length) emojis.push(...it.emojis)
    if (it.gradStops) gradStops.push(it.gradStops)
  }
  iconAtlas = buildIconAtlas(emojis)
  cachedGradStops = gradStops
  const tVal = v4Tuning.value
  gradLut = buildGradientLut(gradStops, {
    mode: tVal.gradMode,
    soft: tVal.gradSoft,
    vibrancy: tVal.gradVibrancy,
  })
  lastTuningSnapshot = { ...tVal }
  glEngine?.uploadIconAtlas(iconAtlas)
  glEngine?.uploadGradientLut(gradLut)

  // 渐进 SDF 字形图集（优先烘焙首屏第一层级作为 Stage-0 极速首帧）
  const stage0Chars: string[] = []
  const fullChars: string[] = []
  for (let ti = 0; ti < ds.tierOrder.length; ti++) {
    const list = ds.tiers[ds.tierOrder[ti]] || []
    for (let i = 0; i < list.length; i++) {
      const chars = splitGraphemes(list[i].title)
      for (let ci = 0; ci < chars.length; ci++) {
        if (ti < 1) stage0Chars.push(chars[ci])
        fullChars.push(chars[ci])
      }
    }
  }
  const key = `${ds.items.length}:${ds.generatedAt}:${fullChars.length}`
  if (key === atlasKeyBuilt && atlasHandle) {
    rebuildLayout()
    return
  }
  atlasKeyBuilt = key
  atlasHandle?.cancel()
  ctx.perfStats.value = { ...ctx.perfStats.value, atlasStage: 'loading', atlasProgress: 0 }

  atlasHandle = createProgressiveSdfAtlas(stage0Chars, fullChars, fontFamily, fontWeight)
  glEngine?.uploadSdfAtlas(atlasHandle.atlas)

  let stage0LayoutDone = false
  atlasHandle.onPatch((cellIndices, cellPixels) => {
    if (disposed) return
    glEngine?.patchSdfCells(cellIndices, cellPixels)
  })
  atlasHandle.onStage((stage, progress) => {
    if (disposed) return
    ctx.perfStats.value = { ...ctx.perfStats.value, atlasStage: stage, atlasProgress: progress }
    if (stage === 'ready' && atlasHandle?.atlas) {
      glEngine?.uploadSdfAtlas(atlasHandle.atlas)
      rebuildLayout()
      return
    }
    if (stage === 'partial') {
      // 仅在首屏 Stage-0 就绪时重排一次，后台流式补全字形仅需 texSubImage2D + 重绘，避免滚动期间反复全墙重排卡顿
      if (!stage0LayoutDone) {
        stage0LayoutDone = true
        rebuildLayout()
      } else {
        glEngine?.markDirty()
      }
    }
  })

  // 即使字形图集在后台烘焙，先做一次几何排版避免首屏空白跳动
  rebuildLayout()
}

function getBoxClientRect(boxIdx: number): DOMRect | null {
  const layout = layoutRef.value
  const el = stageRef.value
  if (!layout || !el || boxIdx < 0 || boxIdx >= layout.boxes.length) return null
  const r = el.getBoundingClientRect()
  const useDrift = floatMode.value !== 'none' && v4RenderPreset.value !== 'ultra'
  const b = layout.boxes[boxIdx]
  const left = r.left + b.x + (useDrift ? b.dx : 0)
  const top = r.top + b.y + (useDrift ? b.dy : 0)
  return new DOMRect(left, top, b.w, b.h)
}

function setHoverVisual(boxIdx: number) {
  hoverBoxIdx.value = boxIdx
  const layout = layoutRef.value
  const itemIdx = layout && boxIdx >= 0 && boxIdx < layout.boxes.length
    ? layout.boxes[boxIdx].itemIdx
    : -1
  glEngine?.setHoverItem(itemIdx)
  c2dEngine?.setHoverItem(itemIdx)
}

function onStagePointerMove(e: PointerEvent) {
  if (e.pointerType === 'touch') return
  const layout = layoutRef.value
  const el = stageRef.value
  if (!layout || !el) return
  const r = el.getBoundingClientRect()
  const lx = e.clientX - r.left
  const ly = e.clientY - r.top
  const hit = hitTestV4(layout, lx, ly)
  if (hit !== hoverBoxIdx.value) {
    setHoverVisual(hit)
    if (hit >= 0) {
      const b = layout.boxes[hit]
      emit('hover', b.item.id, b)
    } else {
      emit('hoverLeave')
    }
  }
}

function onStagePointerLeave() {
  if (hoverBoxIdx.value !== -1 && !tooltipActiveId) {
    setHoverVisual(-1)
    emit('hoverLeave')
  }
}

function onStagePointerDown(e: PointerEvent) {
  lastPointerTouch = e.pointerType === 'touch'
  emit('locateClear')
  const layout = layoutRef.value
  if (!layout) return
  updateStageDocCoords()
  const lx = e.clientX - stageLeftDoc + window.scrollX
  const ly = e.clientY - stageTopDoc + window.scrollY
  const hit = hitTestV4(layout, lx, ly)
  if (hit >= 0) {
    ctx.prefetchTier(layout.boxes[hit].item.tierIndex)
  }
}

function onStageClick(e: MouseEvent) {
  const layout = layoutRef.value
  const el = stageRef.value
  if (!layout || !el) return
  const r = el.getBoundingClientRect()
  const lx = e.clientX - r.left
  const ly = e.clientY - r.top
  const hit = hitTestV4(layout, lx, ly)
  if (hit >= 0) {
    const b = layout.boxes[hit]
    focusBoxIdx.value = -1
    if (lastPointerTouch) {
      setHoverVisual(-1)
    }
    emit('open', b.item.id)
  }
}

function onProxyClick() {
  const b = activeProxyBox.value
  if (b) emit('open', b.item.id)
}

function onProxyKeydown(e: KeyboardEvent) {
  const layout = layoutRef.value
  if (!layout || !layout.boxes.length) return
  const cur = focusBoxIdx.value >= 0 ? focusBoxIdx.value : (hoverBoxIdx.value >= 0 ? hoverBoxIdx.value : 0)
  if (e.key === 'ArrowRight') {
    e.preventDefault()
    const next = Math.min(layout.boxes.length - 1, cur + 1)
    focusBoxIdx.value = next
    setHoverVisual(next)
    scrollToBox(next)
  } else if (e.key === 'ArrowLeft') {
    e.preventDefault()
    const next = Math.max(0, cur - 1)
    focusBoxIdx.value = next
    setHoverVisual(next)
    scrollToBox(next)
  } else if (e.key === 'ArrowDown') {
    e.preventDefault()
    const next = Math.min(layout.boxes.length - 1, cur + 6)
    focusBoxIdx.value = next
    setHoverVisual(next)
    scrollToBox(next)
  } else if (e.key === 'ArrowUp') {
    e.preventDefault()
    const next = Math.max(0, cur - 6)
    focusBoxIdx.value = next
    setHoverVisual(next)
    scrollToBox(next)
  }
}

function scrollToBox(boxIdx: number) {
  const layout = layoutRef.value
  if (!layout || boxIdx < 0 || boxIdx >= layout.boxes.length) return
  const b = layout.boxes[boxIdx]
  const targetY = stageTopDoc + b.y - window.innerHeight * 0.4
  window.scrollTo({ top: Math.max(0, targetY), behavior: 'auto' })
}

function onWindowScroll() {
  scrollTopCache = Math.max(0, window.scrollY - stageTopDoc)
  glEngine?.syncScroll(scrollTopCache)
  c2dEngine?.syncScroll(scrollTopCache)
}

function onVisibility() {
  const hidden = document.hidden
  glEngine?.setPaused(hidden)
  c2dEngine?.setPaused(hidden)
}

// ── 暴露给 IndexV4View 的兼容 API ──
function flush() {
  rebuildLayout()
}

function patchSingleItem(id: string) {
  const idx = ctx.bitsetIndex.value.idToIdx.get(id)
  if (idx === undefined) return
  const { isRead, isFav, isNew, isDim } = getStatePredicates()
  if (glEngine) {
    glEngine.patchEntryState(idx, isRead(idx), isFav(idx), isNew(idx), isDim(idx))
  } else {
    c2dEngine?.markDirty()
  }
}

function markRead(id: string) { patchSingleItem(id) }
function markFav(id: string) { patchSingleItem(id) }

function setTooltipActive(id: string | null) {
  const prevId = tooltipActiveId
  tooltipActiveId = id
  if (!id) {
    const curHoverId = hoverBoxIdx.value >= 0 ? layoutRef.value?.boxes[hoverBoxIdx.value]?.item.id : null
    if (!curHoverId || curHoverId === prevId) {
      setHoverVisual(-1)
    }
    return
  }
  const layout = layoutRef.value
  if (!layout) return
  const itemIdx = ctx.bitsetIndex.value.idToIdx.get(id)
  if (itemIdx === undefined) return
  const boxIdx = layout.itemIdxToBoxIdx[itemIdx]
  if (boxIdx >= 0) setHoverVisual(boxIdx)
}

function getAnchorRect(id: string): V4AnchorTarget | null {
  const layout = layoutRef.value
  if (!layout) return null
  const itemIdx = ctx.bitsetIndex.value.idToIdx.get(id)
  if (itemIdx === undefined) return null
  const boxIdx = layout.itemIdxToBoxIdx[itemIdx]
  if (boxIdx < 0) return null
  return {
    getBoundingClientRect: () => getBoxClientRect(boxIdx) || new DOMRect(0, 0, 0, 0),
  }
}

function getEl(_id: string): HTMLElement | null {
  return proxyBtnRef.value
}

function getWall() {
  const layout = layoutRef.value
  return {
    ids: ctx.dataset.value.items.map((it) => it.id),
    order: layout?.navOrder ?? ctx.dataset.value.items.map((it) => it.id),
    scatter: scatterMode.value,
  }
}

function setPaused(paused: boolean) {
  glEngine?.setPaused(paused)
  c2dEngine?.setPaused(paused)
}

function pingItem(id: string, mode: 'locate' | 'show' = 'locate') {
  if (!glEngine) return
  updateStageDocCoords()
  const idx = ctx.bitsetIndex.value.idToIdx.get(id)
  if (idx === undefined) return
  const layout = layoutRef.value
  let centerX: number | undefined
  let centerY: number | undefined
  let halfW: number | undefined
  let halfH: number | undefined
  if (layout) {
    const boxIdx = layout.itemIdxToBoxIdx[idx]
    if (boxIdx >= 0 && boxIdx < layout.boxes.length) {
      const b = layout.boxes[boxIdx]
      const useDrift = floatMode.value !== 'none' && v4RenderPreset.value !== 'ultra'
      const driftX = useDrift ? b.dx : 0
      const driftY = useDrift ? b.dy : 0
      const theatrical = mode === 'show'
      const sc = theatrical ? Math.max(1, v4Tuning.value.hoverScale || 1) : 1
      centerX = b.x + driftX + b.w * 0.5
      centerY = b.y + driftY + b.h * 0.5 - (theatrical ? 0.6 : 0)
      halfW = b.w * 0.5 * sc
      halfH = b.h * 0.5 * sc
    }
  }
  glEngine.triggerPing(idx, { centerX, centerY, halfW, halfH, mode })
}

function pickVisibleIds(count: number, excludeId?: string): string[] {
  const layout = layoutRef.value
  if (!layout || !layout.boxes.length || count <= 0) return []
  const viewTop = Math.max(0, window.scrollY - stageTopDoc)
  const viewBot = viewTop + window.innerHeight
  const pool: string[] = []
  for (let i = 0; i < layout.boxes.length; i++) {
    const b = layout.boxes[i]
    if (b.y + b.h < viewTop + 32 || b.y > viewBot - 32) continue
    if (b.item.id === excludeId) continue
    pool.push(b.item.id)
  }
  if (!pool.length) return []
  const out: string[] = []
  const n = Math.min(count, pool.length)
  for (let i = 0; i < n; i++) {
    const pickIdx = i + Math.floor(Math.random() * (pool.length - i))
    const tmp = pool[i]
    pool[i] = pool[pickIdx]
    pool[pickIdx] = tmp
    out.push(pool[i])
  }
  return out
}

function highlightItem(id: string | null) {
  if (!id) {
    focusBoxIdx.value = -1
    setHoverVisual(-1)
    if (typeof document !== 'undefined' && document.activeElement === proxyBtnRef.value) {
      proxyBtnRef.value?.blur()
    }
    return
  }
  const layout = layoutRef.value
  if (!layout) return
  const itemIdx = ctx.bitsetIndex.value.idToIdx.get(id)
  if (itemIdx === undefined) return
  const boxIdx = layout.itemIdxToBoxIdx[itemIdx]
  if (boxIdx >= 0) setHoverVisual(boxIdx)
}

async function captureViewportPng(): Promise<boolean> {
  if (typeof document === 'undefined' || !stageRef.value) return false
  updateStageDocCoords()
  const vw = Math.max(320, lastStageW || stageRef.value.clientWidth || window.innerWidth)
  const vh = Math.max(320, window.innerHeight || 720)
  const scale = Math.min((window.devicePixelRatio || 1) * Math.max(1, v4Tuning.value.renderClarity || 1), 2.5)
  const out = document.createElement('canvas')
  out.width = Math.round(vw * scale)
  out.height = Math.round(vh * scale)
  const dctx = out.getContext('2d')
  if (!dctx) return false

  const scrollInStage = window.scrollY - stageTopDoc
  const depthFrac = Math.max(0, Math.min(1, scrollInStage / Math.max(1, worldH.value - vh)))
  const bg = dctx.createLinearGradient(0, 0, 0, out.height)
  const bTop = Math.round(10 + depthFrac * 6)
  const bBot = Math.round(4 + depthFrac * 10)
  bg.addColorStop(0, `rgb(2, 5, ${bTop})`)
  bg.addColorStop(1, `rgb(0, 2, ${bBot})`)
  dctx.fillStyle = bg
  dctx.fillRect(0, 0, out.width, out.height)

  if (glEngine) {
    glEngine.renderSnapshotSlice(dctx, vw, vh, scrollInStage)
  } else if (canvasRef.value) {
    const srcCssY = Math.max(0, scrollInStage)
    dctx.drawImage(canvasRef.value, 0, srcCssY, vw, vh, 0, 0, out.width, out.height)
  }

  // 叠加当前视口内层级标题
  dctx.save()
  dctx.scale(scale, scale)
  dctx.textAlign = 'center'
  dctx.textBaseline = 'top'
  dctx.font = `400 12px ${fontFamily}`
  dctx.fillStyle = 'rgba(255, 255, 255, 0.45)'
  const headers = headersRef.value
  for (let i = 0; i < headers.length; i++) {
    const h = headers[i]
    const sy = h.y - scrollInStage
    if (sy > -40 && sy < vh + 20) {
      dctx.fillText(tierDisplayName(h.name).split('').join(' '), vw * 0.5, sy + 2)
    }
  }
  dctx.textAlign = 'right'
  dctx.textBaseline = 'bottom'
  dctx.font = `500 11px ${fontFamily}`
  dctx.fillStyle = 'rgba(255, 255, 255, 0.38)'
  dctx.fillText(t('v4WallSnapshotStamp'), vw - 14, vh - 12)
  dctx.restore()

  return await new Promise<boolean>((resolve) => {
    out.toBlob((blob) => {
      if (!blob) { resolve(false); return }
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `iceberg-v4-depth-${Math.round(depthFrac * 100)}pct.png`
      document.body.appendChild(a)
      a.click()
      a.remove()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
      resolve(true)
    }, 'image/png')
  })
}

function onWindowResize() {
  updateStageDocCoords()
  const vw = stageRef.value?.clientWidth || window.innerWidth
  if (Math.abs(vw - lastStageW) > 1) {
    lastStageW = vw
    rebuildLayout()
  } else {
    glEngine?.resize(vw, window.innerHeight)
    c2dEngine?.resize(vw, window.innerHeight)
  }
}

watch(() => ctx.dataset.value.items, () => {
  buildAssetsAndAtlas()
})
watch(
  [
    () => ctx.filter.value.matchedMask,
    filterMode,
    fontSize,
    v4Density,
    v4Align,
    scatterMode,
    scatterSalt,
    sortMode,
    colorblindMode,
    showEntryTags,
  ],
  ([nextMask, nextMode], [prevMask, prevMode]) => {
    const hadLayout = Boolean(layoutRef.value)
    rebuildLayout()
    if (
      hadLayout
      && nextMode !== 'dim'
      && (nextMask !== prevMask || nextMode !== prevMode)
    ) {
      glEngine?.triggerFilterReveal()
    }
  },
)
watch(
  [readSet, favSet, showReadMark, showFavMark, showNewMark],
  () => {
    syncAllStates()
    syncRenderFlags()
  },
)
watch(
  [floatMode, v4RenderPreset, reducedMotion],
  () => {
    syncRenderFlags()
    rebuildLayout()
  },
)
watch(
  v4Tuning,
  (next) => {
    // 1) 着色器参数始终 O(1) 实时生效（零重建）
    glEngine?.setTuning(next)
    c2dEngine?.setRenderClarity(next.renderClarity)
    const prev = lastTuningSnapshot
    lastTuningSnapshot = { ...next }
    if (!prev) return

    // 2) 仅在渐变参数变动时重建 256×K 查找表（~1ms）
    const gradChanged = V4_GRAD_KEYS.some((k) => next[k] !== prev[k])
    if (gradChanged && cachedGradStops.length > 0) {
      gradLut = buildGradientLut(cachedGradStops, {
        mode: next.gradMode,
        soft: next.gradSoft,
        vibrancy: next.gradVibrancy,
      })
      glEngine?.uploadGradientLut(gradLut)
    }

    // 3) 仅在排版/间距/漂浮参数变动时 rAF 节流重排
    const layoutChanged = V4_LAYOUT_KEYS.some((k) => next[k] !== prev[k])
    if (layoutChanged) {
      if (layoutTuningRaf) cancelAnimationFrame(layoutTuningRaf)
      layoutTuningRaf = requestAnimationFrame(() => {
        layoutTuningRaf = 0
        if (!disposed) rebuildLayout()
      })
    }
  },
  { deep: true },
)

onMounted(() => {
  initEngines()
  lastStageW = stageRef.value?.clientWidth || window.innerWidth
  updateStageDocCoords()

  if (typeof ResizeObserver === 'function' && stageRef.value) {
    resizeObs = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width ?? 0
      // 仅在水平宽度变化时重排（避免移动端地址栏高度变化触发全墙重排）
      if (w > 0 && Math.abs(w - lastStageW) > 1) {
        lastStageW = w
        rebuildLayout()
      }
    })
    resizeObs.observe(stageRef.value)
    const mastEl = document.querySelector('.v4-mast')
    if (mastEl) {
      mastResizeObs = new ResizeObserver(() => {
        updateStageDocCoords()
        glEngine?.syncScroll(scrollTopCache)
        c2dEngine?.syncScroll(scrollTopCache)
      })
      mastResizeObs.observe(mastEl)
    }
  }

  window.addEventListener('scroll', onWindowScroll, { passive: true })
  window.addEventListener('resize', onWindowResize, { passive: true })
  document.addEventListener('visibilitychange', onVisibility)

  if (ctx.dataset.value.items.length) {
    buildAssetsAndAtlas()
  } else {
    // 确保即便首帧数据尚未返回，也同步一次引擎状态
    syncRenderFlags()
  }

  if (typeof document !== 'undefined' && document.fonts?.ready) {
    document.fonts.ready.then(() => {
      if (!disposed) rebuildLayout()
    }).catch(() => {})
  }
})

onBeforeUnmount(() => {
  disposed = true
  resizeObs?.disconnect()
  resizeObs = null
  mastResizeObs?.disconnect()
  mastResizeObs = null
  window.removeEventListener('scroll', onWindowScroll)
  window.removeEventListener('resize', onWindowResize)
  document.removeEventListener('visibilitychange', onVisibility)
  if (layoutTuningRaf) cancelAnimationFrame(layoutTuningRaf)
  atlasHandle?.cancel()
  atlasHandle = null
  glEngine?.destroy()
  glEngine = null
  c2dEngine?.destroy()
  c2dEngine = null
})

defineExpose({
  flush,
  markRead,
  markFav,
  setTooltipActive,
  getEl,
  getAnchorRect,
  getWall,
  setPaused,
  pingItem,
  highlightItem,
  pickVisibleIds,
  captureViewportPng,
  backendMode,
  stageLeftDoc: () => stageLeftDoc,
})
</script>

<template>
  <div id="v4-strata" class="v4-wall-wrap">
    <div v-if="ctx.loading.value && !ctx.dataset.value.items.length" class="v4-loading">
      {{ t('loadingShort') }}
    </div>

    <div v-else-if="ctx.loadError.value" class="v4-load-err">
      <p>{{ t('loadFailedShort') }}</p>
      <button type="button" class="v4-nav-tool" @click="ctx.retryLoad()">{{ t('retry') }}</button>
    </div>

    <div
      v-show="!ctx.loadError.value && !(ctx.loading.value && !ctx.dataset.value.items.length)"
      ref="stageRef"
      class="v4-wall-stage"
      :style="{ height: worldH + 'px' }"
      @pointerdown.passive="onStagePointerDown"
      @pointermove="onStagePointerMove"
      @pointerleave="onStagePointerLeave"
      @click="onStageClick"
    >
      <canvas ref="canvasRef" class="v4-wall-canvas" aria-hidden="true" />

      <div class="v4-wall-headers" aria-hidden="true">
        <template v-for="h in headersRef" :key="h.name">
          <h2
            class="v4-tier-name"
            :data-tier="h.name"
            :style="{ top: h.y + 'px' }"
          >{{ tierDisplayName(h.name) }}</h2>
          <p
            v-if="h.isEmpty"
            class="v4-tier-empty"
            :style="{ top: h.emptyY + 'px' }"
          >{{ t('noResults') }}</p>
        </template>
      </div>

      <!-- 单个透明语义代理按钮：零多余 DOM 实现焦点框、键盘导航、读屏可读 -->
      <button
        ref="proxyBtnRef"
        type="button"
        class="v4-proxy-btn"
        :style="proxyStyle"
        :tabindex="activeProxyBox ? 0 : -1"
        :aria-label="activeProxyBox ? activeProxyBox.item.title : undefined"
        @click.stop="onProxyClick"
        @keydown="onProxyKeydown"
      />

      <!-- 轻量读屏摘要：避免在 DOM 中堆积上千个隐藏按钮拖慢点击与焦点查询 -->
      <p class="v4-sr-only" role="status">
        {{ t('v4WallSrSummary').replace('{count}', String(ctx.dataset.value.items.length)) }}
      </p>
    </div>

    <V4Minimap
      v-if="showMinimap && !ctx.loadError.value"
      :layout="layoutRef"
      :matchedMask="ctx.filter.value.matchedMask"
      :filterMode="filterMode"
      :stageTopDoc="stageTopDocRef"
    />
  </div>
</template>

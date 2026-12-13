<script setup lang="ts">
/**
 * 3D 冰山 —— 碎冰解构 Motion Page。
 *
 * 视口三明治构图与三态流转：
 *   - 底层背景（z-index: 1）：极地暮色平滑过渡至深海幽渊，由摄影机潜深实时驱动；
 *   - 中景文字（z-index: 5）：碎裂态时为中心及每枚关联碎片背后分别紧贴大号衬线词条，被前景碎冰真实遮挡；
 *   - 前景画布（z-index: 10）：透明背景 WebGL2，440 枚多边形块面构成雕塑级冰山，支持自由 360° 拖转/平移/缩放；
 *   - 极简交互：首次点击冰块后无关块面高速飞离屏幕，二次点击中心碎片阅读，点击周边碎片重解构切换，空白处平滑重组。
 */
import { computed, onActivated, onBeforeUnmount, onDeactivated, onMounted, provide, ref, shallowRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type { QuoteStyle } from '../lib/data'
import {
  buildV3DatasetFromShards,
  getLoadedTierShards,
  isTierShardLoaded,
  isTierShardLoading,
  loadTierShard,
  loadWallIndex,
} from '../lib/dataLoader'
import type { BergGraphPayload } from '../lib/iceberg3d/bergGraph'
import { BergScene, type BergPhase, type BergReadingLayout, type HoverScreenPos, type StageShardProjection } from '../lib/iceberg3d/engine'
import { isEditableKeyboardTarget, isInteractiveElement } from '../lib/iceberg3d/stageKeyboard'
import { cssVars } from '../lib/iceberg3d/theme'
import { DEFAULT_BERG_PARAMS, clampBergParams, cloneBergParams, type BergTuningParams } from '../lib/iceberg3d/tuning'
import type { EntryView } from '../lib/iceberg/entryView'
import { toEntryView } from '../lib/iceberg/entryView'
import type { ContributorRecord, ExtraRecord, ReadingRecord } from '../lib/iceberg/appendix'
import { itemCategories } from '../lib/iceberg/extraCategories'
import { computeFocalTitleLayout } from '../lib/iceberg/mirror'
import {
  CATEGORY_COLORS_KEY,
  CONTRIBUTORS_MAP_KEY,
  DEFAULT_COLOR_KEY,
  EXTRA_MAP_KEY,
  READING_MAP_KEY,
  REFERENCES_MAP_KEY,
  type ReferenceLink,
} from '../lib/injectionKeys'
import { prefersReducedMotion } from '../lib/motion'
import { parseContributors } from '../lib/reprint'
import { quoteStyle } from '../lib/settingsStore'
import { useI18n } from '../lib/useI18n'
import { reportError } from '../lib/report'
import BergBackdrop from '../components/iceberg3d/BergBackdrop.vue'
import BergEntryPanel from '../components/iceberg3d/BergEntryPanel.vue'
import BergTopBar from '../components/iceberg3d/BergTopBar.vue'
import BergTunerPanel from '../components/iceberg3d/BergTunerPanel.vue'
import MirrorText from '../components/ui/MirrorText.vue'

const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const QUERY_KEY = 'item'

const themeVars = cssVars()

const pageRef = ref<HTMLDivElement>()
const containerRef = ref<HTMLDivElement>()
const heroTitleRef = ref<HTMLElement>()
const backdropRef = ref<InstanceType<typeof BergBackdrop>>()
const entryPanelRef = ref<InstanceType<typeof BergEntryPanel>>()
const isLoading = ref(true)
const webglUnavailable = ref(false)
const phase = ref<BergPhase>('berg')
const submerge = ref(0)
const diveProgress = ref(0)
const focusedId = ref<string | null>(null)
const hoveredId = ref<string | null>(null)
const hoverPos = ref<HoverScreenPos | null>(null)
const stageShards = shallowRef<StageShardProjection[]>([])
const READING_LAYOUT_STORAGE_KEY = 'berg3d:readingLayout'
const TEMPERAMENT_STORAGE_KEY = 'berg3d:temperament:v2'

function loadReadingLayout(): BergReadingLayout {
  if (typeof window === 'undefined') return 'showcase'
  try {
    return window.localStorage.getItem(READING_LAYOUT_STORAGE_KEY) === 'split' ? 'split' : 'showcase'
  } catch {
    return 'showcase'
  }
}

function loadStoredTuningParams(): BergTuningParams {
  if (typeof window === 'undefined') return cloneBergParams(DEFAULT_BERG_PARAMS)
  try {
    const raw = window.localStorage.getItem(TEMPERAMENT_STORAGE_KEY)
    if (!raw) return cloneBergParams(DEFAULT_BERG_PARAMS)
    const parsed = JSON.parse(raw) as Partial<BergTuningParams>
    if (!parsed || typeof parsed !== 'object') return cloneBergParams(DEFAULT_BERG_PARAMS)
    return clampBergParams(parsed, DEFAULT_BERG_PARAMS)
  } catch {
    return cloneBergParams(DEFAULT_BERG_PARAMS)
  }
}

function saveStoredTuningParams(params: BergTuningParams | null) {
  if (typeof window === 'undefined') return
  try {
    if (!params) {
      window.localStorage.removeItem(TEMPERAMENT_STORAGE_KEY)
    } else {
      window.localStorage.setItem(TEMPERAMENT_STORAGE_KEY, JSON.stringify(params))
    }
  } catch {
    // ignore storage failure
  }
}

const revealSettled = ref(false)
let revealTimer = 0
const scrollCueHidden = ref(false)
let scrollCueTimer = 0
const orbitMode = ref(false)
const zenMode = ref(false)
const tunerOpen = ref(false)
const readingLayout = ref<BergReadingLayout>(loadReadingLayout())
const tuningParams = ref<BergTuningParams>(loadStoredTuningParams())
const heroTitleHovered = ref(false)
const heroTitlePressed = ref(false)
const heroInfoRevealed = ref(false)
let heroDwellTimer = 0
let heroLeaveTimer = 0
const prefaceOpen = ref(false)
const introText = ref('')
const pointerNdcX = ref(0)
const pointerNdcY = ref(0)
const viewportSize = ref({
  w: typeof window !== 'undefined' ? window.innerWidth : 1440,
  h: typeof window !== 'undefined' ? window.innerHeight : 900,
})
const isMobileLayout = computed(() => viewportSize.value.w <= 760)
const archiveMeta = ref({
  entries: 0,
  updatedLabel: '',
})

let cachedGrainUrl: string | null = null
function getFilmGrainStyle(opacity: number): Record<string, string> | undefined {
  if (typeof document === 'undefined') return undefined
  if (!cachedGrainUrl) {
    const size = 96
    const c = document.createElement('canvas')
    c.width = size
    c.height = size
    const ctx = c.getContext('2d')
    if (ctx) {
      const img = ctx.createImageData(size, size)
      let s = 0x5f3759df
      for (let i = 0; i < img.data.length; i += 4) {
        s = (Math.imul(s, 1664525) + 1013904223) | 0
        const v = 112 + ((s >>> 24) & 31)
        img.data[i] = v
        img.data[i + 1] = v
        img.data[i + 2] = v
        img.data[i + 3] = 255
      }
      ctx.putImageData(img, 0, 0)
      cachedGrainUrl = c.toDataURL('image/png')
    }
  }
  return cachedGrainUrl
    ? { backgroundImage: `url("${cachedGrainUrl}")`, opacity: opacity.toFixed(3) }
    : undefined
}
const grainStyle = computed(() => getFilmGrainStyle(tuningParams.value.grainOpacity))

const appendix = {
  categoryColors: {} as Record<string, string>,
  defaultColor: '#FFFFFF',
  references: new Map<string, ReferenceLink[]>(),
  reading: new Map<string, ReadingRecord[]>(),
  extra: new Map<string, ExtraRecord[]>(),
  contributors: new Map<string, ContributorRecord[]>(),
}
provide(CATEGORY_COLORS_KEY, appendix.categoryColors)
provide(DEFAULT_COLOR_KEY, appendix.defaultColor)
provide(REFERENCES_MAP_KEY, appendix.references)
provide(READING_MAP_KEY, appendix.reading)
provide(EXTRA_MAP_KEY, appendix.extra)
provide(CONTRIBUTORS_MAP_KEY, appendix.contributors)

let engine: BergScene | null = null
let disposed = false
let wantPaused = false
let listenersBound = false
let idAliases: Record<string, string> = {}
const itemTierMap = new Map<string, number>()
const itemLookup = new Map<
  string,
  { title: string; desc: string; link: string; category: string; categoryColor: string; categories?: string[]; tags: string[]; tier: string }
>()
const orderedItemIds = shallowRef<string[]>([])
const itemOrderIndex = new Map<string, number>()
const hydrateTick = ref(0)

function clamp01(v: number): number {
  return v <= 0 ? 0 : v >= 1 ? 1 : v
}

function onPagePointerMove(e: PointerEvent) {
  if (typeof window === 'undefined') return
  const w = Math.max(1, window.innerWidth)
  const h = Math.max(1, window.innerHeight)
  pointerNdcX.value = (e.clientX / w) * 2 - 1
  pointerNdcY.value = -((e.clientY / h) * 2 - 1)
}

const backdropProps = computed(() => {
  const ember = tuningParams.value.backdropEmber
  const emberOffsetDelta = (1 - ember) * 0.28
  const emberSpanScale = 0.72 + ember * 0.28
  const curId = focusedId.value || ''

  if (phase.value !== 'berg') {
    const tierIdx = Math.max(0, Math.min(7, itemTierMap.get(curId) ?? 0))
    const k = tierIdx / 7
    return {
      offset: clamp01(k * 0.68 + emberOffsetDelta),
      span: Math.max(0.18, Math.min(1.0, (0.9 - k * 0.58) * emberSpanScale)),
      veilAlpha: phase.value === 'reading' ? 0.52 : 0.16,
      shatterMix: 1,
      flowSpeed: tuningParams.value.backdropFlowSpeed,
      vignetteScale: tuningParams.value.backdropAura,
    }
  }

  const p = clamp01(diveProgress.value)
  const sub = clamp01(submerge.value)
  const envDepth = clamp01(p * 0.85 + sub * 0.15)
  return {
    offset: clamp01(envDepth * 0.72 + emberOffsetDelta),
    span: Math.max(0.18, Math.min(1.0, (0.96 - envDepth * 0.62) * emberSpanScale)),
    veilAlpha: prefaceOpen.value ? 0.54 : 0.0,
    shatterMix: 0,
    flowSpeed: tuningParams.value.backdropFlowSpeed,
    vignetteScale: tuningParams.value.backdropAura,
  }
})

const heroMountable = computed(
  () =>
    !isLoading.value &&
    revealSettled.value &&
    !webglUnavailable.value &&
    phase.value === 'berg' &&
    !orbitMode.value &&
    diveProgress.value < 0.048 &&
    !prefaceOpen.value &&
    !zenMode.value,
)

const showHeroTitle = computed(() => heroMountable.value && diveProgress.value < 0.015)

const heroScrollRatio = computed(() => clamp01(diveProgress.value / 0.048))

const heroLayerScrollStyle = computed(() => {
  const r = heroScrollRatio.value
  if (r <= 0.001) return undefined
  if (prefersReducedMotion()) {
    return { opacity: (1 - r).toFixed(3), pointerEvents: 'none' as const }
  }
  const opacity = Math.max(0, 1 - Math.pow(r, 0.9))
  const liftY = -r * 24
  return {
    opacity: opacity.toFixed(3),
    transform: `translate3d(0, ${liftY.toFixed(2)}px, 0)`,
    pointerEvents: 'none' as const,
  }
})

const showScrollCue = computed(() => showHeroTitle.value && !scrollCueHidden.value && !heroInfoRevealed.value)

function clearHeroInfoTimers() {
  if (typeof window === 'undefined') return
  window.clearTimeout(heroDwellTimer)
  window.clearTimeout(heroLeaveTimer)
  heroDwellTimer = 0
  heroLeaveTimer = 0
}

watch(
  [heroTitleHovered, showHeroTitle, hoveredId],
  ([hovered, active, blockHover]) => {
    if (typeof window === 'undefined') return
    if (!active) {
      clearHeroInfoTimers()
      heroInfoRevealed.value = false
      heroTitlePressed.value = false
      return
    }
    if (hovered) {
      window.clearTimeout(heroLeaveTimer)
      heroLeaveTimer = 0
      if (!heroInfoRevealed.value && !heroDwellTimer) {
        heroDwellTimer = window.setTimeout(() => {
          heroDwellTimer = 0
          if (!disposed && heroTitleHovered.value && showHeroTitle.value) {
            heroInfoRevealed.value = true
          }
        }, 95)
      }
      return
    }
    window.clearTimeout(heroDwellTimer)
    heroDwellTimer = 0
    if (blockHover) {
      window.clearTimeout(heroLeaveTimer)
      heroLeaveTimer = 0
      heroInfoRevealed.value = false
      return
    }
    if (heroInfoRevealed.value && !heroLeaveTimer) {
      heroLeaveTimer = window.setTimeout(() => {
        heroLeaveTimer = 0
        if (!disposed && !heroTitleHovered.value) {
          heroInfoRevealed.value = false
        }
      }, 90)
    }
  },
)

watch(
  showScrollCue,
  (visible) => {
    window.clearTimeout(scrollCueTimer)
    scrollCueTimer = 0
    if (visible && typeof window !== 'undefined') {
      scrollCueTimer = window.setTimeout(() => {
        scrollCueTimer = 0
        if (!disposed) scrollCueHidden.value = true
      }, 6500)
    }
  },
  { immediate: true },
)

watch(diveProgress, (p) => {
  if (p >= 0.05) scrollCueHidden.value = true
})

const assetBaseUrl = (import.meta.env.BASE_URL || '/').replace(/\/?$/, '/')
const heroLogoUrl = `${assetBaseUrl}assets/typede.svg`
const heroLogoTopUrl = `${assetBaseUrl}assets/typede-top.svg`
const heroLogoBottomUrl = `${assetBaseUrl}assets/typede-bottom.svg`

const prefaceParagraphs = computed(() => {
  const raw = introText.value.trim()
  if (!raw) return [] as string[]
  const idx = raw.search(/\n*\s*参与创作者/)
  const body = idx >= 0 ? raw.slice(0, idx).trim() : raw
  return body.split(/\n+/).map((s) => s.trim()).filter(Boolean)
})

const prefaceRoster = computed(() => parseContributors(introText.value))

const heroEntriesText = computed(() =>
  t('berg3dHeroEntries').replace('{count}', archiveMeta.value.entries.toLocaleString()),
)

const heroUpdatedText = computed(() =>
  archiveMeta.value.updatedLabel ? t('berg3dHeroUpdated').replace('{date}', archiveMeta.value.updatedLabel) : '',
)

const focusedTitle = computed(() => {
  const id = focusedId.value
  if (!id) return ''
  return itemLookup.get(id)?.title || ''
})

const focalStage = computed(() => {
  const focal = stageShards.value.find((s) => s.isFocal)
  if (!focal) return null
  const it = itemLookup.get(focal.id)
  if (!it) return null
  const cats = itemCategories(it)
  const layout = computeFocalTitleLayout(it.title, viewportSize.value.w, viewportSize.value.h)
  return {
    ...focal,
    title: it.title,
    titleFontSize: layout.fontSize,
    titleMaxWidth: layout.maxWidth,
    categoryLine: cats.join(' · ') || it.category || '',
    categoryColor: it.categoryColor || '#FF6A06',
  }
})

const entryNeighbors = computed(() => {
  const id = focusedId.value
  const list = orderedItemIds.value
  if (!id || !list.length) return { prevId: null as string | null, nextId: null as string | null }
  const pos = itemOrderIndex.get(id)
  if (pos === undefined) return { prevId: null, nextId: null }
  return {
    prevId: pos > 0 ? list[pos - 1] : null,
    nextId: pos < list.length - 1 ? list[pos + 1] : null,
  }
})

const focusedView = computed<EntryView | null>(() => {
  if (phase.value !== 'reading') return null
  const id = focusedId.value
  if (!id) return null
  void hydrateTick.value
  const it = itemLookup.get(id)
  if (!it) return null
  const { prevId, nextId } = entryNeighbors.value
  return toEntryView(
    {
      id,
      title: it.title,
      tier: it.tier,
      desc: it.desc,
      category: it.category,
      categoryColor: it.categoryColor,
      categories: itemCategories(it),
      tags: it.tags,
      link: it.link,
    },
    { prevId, nextId },
  )
})

const hoveredHint = computed(() => {
  const id = hoveredId.value
  if (!id || !hoverPos.value) return null
  if (phase.value !== 'berg' && id === focusedId.value) return null
  const it = itemLookup.get(id)
  if (!it) return null
  const cat = phase.value !== 'berg' ? (itemCategories(it)[0] || it.category || '') : ''
  return { title: it.title, cat }
})

const hoverLabelStyle = computed(() => {
  const pos = hoverPos.value
  if (!pos) return undefined
  const w = typeof window !== 'undefined' ? window.innerWidth : 1280
  const h = typeof window !== 'undefined' ? window.innerHeight : 720
  const x = Math.min(w - 200, Math.max(16, pos.x + 12))
  const y = Math.min(h - 32, Math.max(56, pos.y - 10))
  return { transform: `translate3d(${x}px, ${y}px, 0)` }
})

const hydrating = computed(() => {
  void hydrateTick.value
  const id = focusedId.value
  if (!id) return false
  const tierIndex = itemTierMap.get(id)
  if (tierIndex === undefined || tierIndex < 0) return false
  return !isTierShardLoaded(tierIndex) && isTierShardLoading(tierIndex)
})

function resolveId(rawId: string | null): string | null {
  if (!rawId) return null
  return idAliases[rawId] || rawId
}

function applyShardToItem(id: string, shard: Awaited<ReturnType<typeof loadTierShard>>): boolean {
  const entry = shard.items[id]
  if (!entry) return false
  const q = (quoteStyle.value as QuoteStyle) || 'corner'
  const desc = (q === 'curly' ? (entry.descCurly ?? entry.desc) : entry.desc) || ''
  const refItem = itemLookup.get(id)
  if (refItem && (refItem.desc !== desc || refItem.link !== (entry.link || refItem.link))) {
    refItem.desc = desc
    if (entry.link) refItem.link = entry.link
    return true
  }
  return false
}

async function hydrateItemById(id: string): Promise<void> {
  const tierIndex = itemTierMap.get(id)
  if (tierIndex === undefined) return
  const cached = getLoadedTierShards().get(tierIndex)
  if (cached) {
    if (applyShardToItem(id, cached)) hydrateTick.value++
    return
  }
  try {
    const shard = await loadTierShard(tierIndex)
    if (disposed) return
    if (applyShardToItem(id, shard)) hydrateTick.value++
  } catch {
    // ignore offline shard failure
  }
}

async function hydrateFocusedItem(id: string) {
  await hydrateItemById(id)
  if (disposed) return
  const pos = itemOrderIndex.get(id)
  const list = orderedItemIds.value
  if (pos === undefined || !list.length) return
  if (pos > 0) void hydrateItemById(list[pos - 1])
  if (pos < list.length - 1) void hydrateItemById(list[pos + 1])
}

async function loadGraph(): Promise<BergGraphPayload> {
  const base = import.meta.env.BASE_URL || '/'
  const prefix = base.endsWith('/') ? base : `${base}/`
  const res = await fetch(`${prefix}data/berg-graph.json`)
  if (!res.ok) throw new Error(`Failed to load berg-graph.json: ${res.status}`)
  return res.json() as Promise<BergGraphPayload>
}

function syncUrl(id: string | null) {
  const next = { ...route.query }
  if (id) next[QUERY_KEY] = id
  else delete next[QUERY_KEY]
  router.replace({ query: next }).catch(() => {})
}

watch(
  () => route.query[QUERY_KEY],
  (item) => {
    if (!engine) return
    const target = resolveId(typeof item === 'string' ? item : null)
    if (target !== engine.focusedId) engine.focusById(target)
  },
)

function resetView() {
  prefaceOpen.value = false
  engine?.resetView()
}

function toggleOrbit() {
  prefaceOpen.value = false
  engine?.setOrbitMode(!orbitMode.value)
}

function toggleZen() {
  zenMode.value = !zenMode.value
  if (zenMode.value) {
    prefaceOpen.value = false
    tunerOpen.value = false
  }
}

function toggleTuner() {
  tunerOpen.value = !tunerOpen.value
  if (tunerOpen.value) {
    prefaceOpen.value = false
    if (phase.value === 'reading') {
      engine?.exitReading()
    }
  }
}

function onParamsUpdate(partial: Partial<BergTuningParams>) {
  if (engine) {
    engine.applyParams(partial)
    tuningParams.value = engine.getParams()
  } else {
    tuningParams.value = clampBergParams(partial, tuningParams.value)
  }
  saveStoredTuningParams(tuningParams.value)
}

function onParamsReset() {
  if (engine) {
    engine.resetParams()
    tuningParams.value = engine.getParams()
  } else {
    tuningParams.value = cloneBergParams(DEFAULT_BERG_PARAMS)
  }
  saveStoredTuningParams(null)
}

function isPointInsideHeroTitle(clientX: number, clientY: number): boolean {
  if (!showHeroTitle.value || !heroTitleRef.value) return false
  const rect = heroTitleRef.value.getBoundingClientRect()
  return clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom
}

function triggerHeroPreface() {
  revealSettled.value = true
  heroTitlePressed.value = false
  heroTitleHovered.value = false
  heroInfoRevealed.value = false
  clearHeroInfoTimers()
  prefaceOpen.value = true
}

function toggleReadingLayout() {
  const next: BergReadingLayout = readingLayout.value === 'showcase' ? 'split' : 'showcase'
  readingLayout.value = next
  try {
    window.localStorage.setItem(READING_LAYOUT_STORAGE_KEY, next)
  } catch {
    // ignore storage failure
  }
  engine?.setReadingLayout(next)
}

function navigateEntry(targetId: string, explicitDir?: -1 | 1) {
  let dir: -1 | 1 = explicitDir ?? 1
  if (!explicitDir && focusedId.value) {
    const curPos = itemOrderIndex.get(focusedId.value)
    const nextPos = itemOrderIndex.get(targetId)
    if (curPos !== undefined && nextPos !== undefined && nextPos < curPos) {
      dir = -1
    }
  }
  engine?.focusById(targetId, { preserveReading: phase.value === 'reading', direction: dir })
}

function onRootKeydown(e: KeyboardEvent) {
  if (e.isComposing || e.keyCode === 229) return
  if (isLoading.value || webglUnavailable.value) return
  if (typeof document !== 'undefined' && document.querySelector('.modal-overlay')) return

  const editable = isEditableKeyboardTarget(e.target)

  if (e.key === 'Escape') {
    if (editable && document.activeElement instanceof HTMLElement) {
      e.preventDefault()
      document.activeElement.blur()
      return
    }
    if (zenMode.value) {
      e.preventDefault()
      zenMode.value = false
      return
    }
    if (tunerOpen.value) {
      e.preventDefault()
      tunerOpen.value = false
      return
    }
    if (prefaceOpen.value) {
      e.preventDefault()
      prefaceOpen.value = false
      return
    }
    if (phase.value === 'reading') {
      e.preventDefault()
      engine?.exitReading()
      return
    }
    if (phase.value === 'shattered') {
      e.preventDefault()
      engine?.reassemble()
      return
    }
    return
  }

  if (editable || e.ctrlKey || e.metaKey || e.altKey) return

  if (e.key === 'h' || e.key === 'H') {
    e.preventDefault()
    toggleZen()
    return
  }

  if (tunerOpen.value || prefaceOpen.value) return

  const interactive = isInteractiveElement(e.target)

  if (phase.value === 'shattered') {
    switch (e.key) {
      case 'ArrowLeft':
        e.preventDefault()
        engine?.stepStageSelection('left')
        return
      case 'ArrowRight':
        e.preventDefault()
        engine?.stepStageSelection('right')
        return
      case 'ArrowUp':
        e.preventDefault()
        engine?.stepStageSelection('up')
        return
      case 'ArrowDown':
        e.preventDefault()
        engine?.stepStageSelection('down')
        return
      case 'j':
      case 'J':
        e.preventDefault()
        engine?.stepStageSelection('next')
        return
      case 'k':
      case 'K':
        e.preventDefault()
        engine?.stepStageSelection('prev')
        return
      case '[':
        if (entryNeighbors.value.prevId) {
          e.preventDefault()
          navigateEntry(entryNeighbors.value.prevId)
        }
        return
      case ']':
        if (entryNeighbors.value.nextId) {
          e.preventDefault()
          navigateEntry(entryNeighbors.value.nextId)
        }
        return
      case 'Enter':
      case ' ':
        if (!interactive) {
          e.preventDefault()
          engine?.confirmStageSelection()
        }
        return
      case 'Backspace':
        if (!interactive) {
          e.preventDefault()
          engine?.reassemble()
        }
        return
    }
    return
  }

  if (phase.value === 'reading') {
    switch (e.key) {
      case 'ArrowLeft':
      case '[':
        if (entryNeighbors.value.prevId) {
          e.preventDefault()
          navigateEntry(entryNeighbors.value.prevId, -1)
        }
        return
      case 'ArrowRight':
      case ']':
        if (entryNeighbors.value.nextId) {
          e.preventDefault()
          navigateEntry(entryNeighbors.value.nextId, 1)
        }
        return
      case 'ArrowDown':
      case 'j':
      case 'J':
        e.preventDefault()
        entryPanelRef.value?.scrollBy(130)
        return
      case 'ArrowUp':
      case 'k':
      case 'K':
        e.preventDefault()
        entryPanelRef.value?.scrollBy(-130)
        return
      case 'PageDown':
        e.preventDefault()
        entryPanelRef.value?.scrollBy(380)
        return
      case 'PageUp':
        e.preventDefault()
        entryPanelRef.value?.scrollBy(-380)
        return
      case ' ':
        if (!interactive) {
          e.preventDefault()
          entryPanelRef.value?.scrollBy(e.shiftKey ? -340 : 340)
        }
        return
      case 'Home':
        if (!interactive) {
          e.preventDefault()
          entryPanelRef.value?.scrollToEdge('top')
        }
        return
      case 'End':
        if (!interactive) {
          e.preventDefault()
          entryPanelRef.value?.scrollToEdge('bottom')
        }
        return
      case 'Backspace':
        if (!interactive) {
          e.preventDefault()
          engine?.exitReading()
        }
        return
      case 'v':
      case 'V':
        if (!isMobileLayout.value) {
          e.preventDefault()
          toggleReadingLayout()
        }
        return
      case 'f':
      case 'F':
        if (isMobileLayout.value || readingLayout.value !== 'showcase') {
          e.preventDefault()
          entryPanelRef.value?.toggleFav()
        }
        return
      case 'c':
      case 'C':
        if (isMobileLayout.value || readingLayout.value !== 'showcase') {
          e.preventDefault()
          entryPanelRef.value?.toggleComments()
        }
        return
      case 'l':
      case 'L':
        if (isMobileLayout.value || readingLayout.value !== 'showcase') {
          e.preventDefault()
          entryPanelRef.value?.toggleLike()
        }
        return
      case 'y':
      case 'Y':
        if (isMobileLayout.value || readingLayout.value !== 'showcase') {
          e.preventDefault()
          entryPanelRef.value?.copyLink()
        }
        return
    }
  }
}

function onVisibilityChange() {
  if (document.hidden) {
    engine?.pause()
    backdropRef.value?.pause()
  } else if (!wantPaused) {
    engine?.resume()
    backdropRef.value?.resume()
  }
}

function onWindowResize() {
  if (typeof window === 'undefined') return
  viewportSize.value = { w: window.innerWidth, h: window.innerHeight }
}

function bindListeners() {
  if (listenersBound) return
  listenersBound = true
  onWindowResize()
  document.addEventListener('visibilitychange', onVisibilityChange)
  window.addEventListener('keydown', onRootKeydown)
  window.addEventListener('resize', onWindowResize, { passive: true })
}

function unbindListeners() {
  if (!listenersBound) return
  listenersBound = false
  document.removeEventListener('visibilitychange', onVisibilityChange)
  window.removeEventListener('keydown', onRootKeydown)
  window.removeEventListener('resize', onWindowResize)
}

onMounted(async () => {
  const container = containerRef.value
  if (!container) return

  bindListeners()

  if (!BergScene.supportsWebGL2()) {
    webglUnavailable.value = true
    isLoading.value = false
    return
  }

  try {
    const [wi, graph] = await Promise.all([loadWallIndex(), loadGraph()])
    if (disposed) return

    const v3Ds = buildV3DatasetFromShards(wi, getLoadedTierShards(), (quoteStyle.value as QuoteStyle) || 'corner')
    introText.value = v3Ds.introText || ''
    idAliases = v3Ds.idAliases
    const genMs = wi.generatedAt > 1e12 ? wi.generatedAt : wi.generatedAt * 1000
    const genDate = Number.isFinite(genMs) && genMs > 0 ? new Date(genMs) : null
    const updatedLabel =
      genDate && !Number.isNaN(genDate.getTime())
        ? `${genDate.getFullYear()}.${String(genDate.getMonth() + 1).padStart(2, '0')}`
        : ''
    archiveMeta.value = {
      entries: v3Ds.items.length,
      updatedLabel,
    }
    itemTierMap.clear()
    itemLookup.clear()
    itemOrderIndex.clear()
    const ids: string[] = []
    for (const it of v3Ds.items) {
      itemTierMap.set(it.id, it.tierIndex)
      itemLookup.set(it.id, it)
      itemOrderIndex.set(it.id, ids.length)
      ids.push(it.id)
    }
    orderedItemIds.value = ids

    Object.assign(appendix.categoryColors, v3Ds.categoryColors)
    appendix.defaultColor = v3Ds.defaultColor
    appendix.references.clear()
    for (const [k, v] of v3Ds.references) appendix.references.set(k, v)
    appendix.reading.clear()
    for (const [k, v] of v3Ds.reading) appendix.reading.set(k, v)
    appendix.extra.clear()
    for (const [k, v] of v3Ds.extra) appendix.extra.set(k, v)
    appendix.contributors.clear()
    for (const [k, v] of v3Ds.contributors) appendix.contributors.set(k, v)

    const initial = resolveId(typeof route.query[QUERY_KEY] === 'string' ? route.query[QUERY_KEY] : null)
    const assetPrefix = (import.meta.env.BASE_URL || '/').replace(/\/?$/, '/')
    const spawnAbyssFish = route.query.fish === '1' || Math.random() < 0.03

    engine = new BergScene({
      container,
      graph,
      colorOf: (id) => itemLookup.get(id)?.categoryColor || v3Ds.defaultColor,
      skipOpeningReveal: Boolean(initial),
      abyssFishUrl: spawnAbyssFish ? `${assetPrefix}assets/particles/iceberg-fish.svg` : undefined,
      onPhaseChange: (nextPhase, id) => {
        const prevPhase = phase.value
        revealSettled.value = true
        if (id) void hydrateFocusedItem(id)
        phase.value = nextPhase
        focusedId.value = id
        if (nextPhase !== 'berg') prefaceOpen.value = false
        if (nextPhase === 'reading') tunerOpen.value = false
        if (prevPhase === 'reading' && nextPhase !== 'reading') {
          pageRef.value?.focus({ preventScroll: true })
        }
        syncUrl(id)
      },
      onStageShardsChange: (list) => {
        stageShards.value = list
      },
      onHoverChange: (id, pos) => {
        hoveredId.value = id
        hoverPos.value = pos
      },
      onSubmergeChange: (s) => {
        submerge.value = s
      },
      onDiveProgressChange: (p) => {
        diveProgress.value = p
      },
      onOrbitModeChange: (orbit) => {
        revealSettled.value = true
        orbitMode.value = orbit
        if (orbit) {
          heroTitleHovered.value = false
          heroTitlePressed.value = false
        }
      },
      isPointOnHeroTitle: isPointInsideHeroTitle,
      onHeroTitleHover: (hovered) => {
        heroTitleHovered.value = hovered
      },
      onHeroTitlePressChange: (pressed) => {
        heroTitlePressed.value = pressed
      },
      onHeroTitleClick: triggerHeroPreface,
      onPrefaceDismiss: () => {
        prefaceOpen.value = false
      },
      onReady: () => {
        isLoading.value = false
        window.clearTimeout(revealTimer)
        if (prefersReducedMotion() || initial) {
          revealSettled.value = true
        } else {
          revealTimer = window.setTimeout(() => {
            revealTimer = 0
            if (!disposed) revealSettled.value = true
          }, 260)
        }
      },
      onError: () => {
        webglUnavailable.value = true
        isLoading.value = false
        revealSettled.value = true
      },
      onContextRestored: () => {
        webglUnavailable.value = false
      },
    })
    engine.init()
    engine.applyParams(tuningParams.value)
    engine.setReadingLayout(readingLayout.value)

    watch(prefaceOpen, (open) => {
      if (open) tunerOpen.value = false
      engine?.setPrefaceMode(open)
    })

    if (initial) engine.focusById(initial)
    if (wantPaused) engine.pause()
  } catch (err) {
    reportError('iceberg3d', err, { phase: 'load' })
    isLoading.value = false
    revealSettled.value = true
    webglUnavailable.value = true
  }
})

onActivated(() => {
  wantPaused = false
  bindListeners()
  engine?.resume()
  backdropRef.value?.resume()
})

onDeactivated(() => {
  wantPaused = true
  unbindListeners()
  engine?.pause()
  backdropRef.value?.pause()
})

onBeforeUnmount(() => {
  disposed = true
  window.clearTimeout(revealTimer)
  window.clearTimeout(scrollCueTimer)
  clearHeroInfoTimers()
  unbindListeners()
  engine?.dispose()
  engine = null
})
</script>

<template>
  <div ref="pageRef" class="berg-page" :style="themeVars" tabindex="-1" @pointermove="onPagePointerMove">
    <!-- 底层 1：极简极地天幕着色器（一/二/三幕平滑阻尼过渡 + IGN 防断层） + 电影级微粒肌理 -->
    <BergBackdrop
      ref="backdropRef"
      :offset="backdropProps.offset"
      :span="backdropProps.span"
      :veil-alpha="backdropProps.veilAlpha"
      :shatter-mix="backdropProps.shatterMix"
      :flow-speed="backdropProps.flowSpeed"
      :vignette-scale="backdropProps.vignetteScale"
      :pointer-x="pointerNdcX"
      :pointer-y="pointerNdcY"
    />
    <div class="berg-grain" :style="grainStyle" aria-hidden="true" />

    <!-- 中层 2A：初始镜头背景标志字标（typede.svg），位于高耸冰峰之后形成空间遮挡；悬停左右仅展露词条数与更新时间 -->
    <Transition name="berg-hero">
      <div
        v-if="heroMountable"
        class="berg-hero-layer"
        :class="{ 'is-scrolling-out': heroScrollRatio > 0.01 }"
        :style="heroLayerScrollStyle"
      >
        <button
          ref="heroTitleRef"
          type="button"
          class="berg-hero-trigger"
          :class="{
            'is-hovered': heroTitleHovered,
            'is-pressed': heroTitlePressed,
            'is-revealed': heroInfoRevealed,
          }"
          :tabindex="showHeroTitle ? 0 : -1"
          :aria-label="t('berg3dHeroTitle')"
          @click="triggerHeroPreface"
          @focus="heroTitleHovered = true"
          @blur="heroTitleHovered = false"
        >
          <img
            :src="heroLogoUrl"
            width="1620"
            height="301"
            alt=""
            class="berg-hero-logo berg-hero-logo--wide"
            draggable="false"
          />
          <span class="berg-hero-logo-stack" aria-hidden="true">
            <img
              :src="heroLogoTopUrl"
              width="1001"
              height="301"
              alt=""
              class="berg-hero-logo berg-hero-logo--top"
              draggable="false"
            />
            <img
              :src="heroLogoBottomUrl"
              width="620"
              height="301"
              alt=""
              class="berg-hero-logo berg-hero-logo--bottom"
              draggable="false"
            />
          </span>
        </button>

        <div
          class="berg-hero-flanks"
          :class="{ 'is-visible': heroInfoRevealed && showHeroTitle }"
          aria-hidden="true"
        >
          <div class="berg-hero-flank is-left">
            <p class="berg-flank-meta">{{ heroEntriesText }}</p>
          </div>
          <div class="berg-hero-flank is-right">
            <p v-if="heroUpdatedText" class="berg-flank-meta">{{ heroUpdatedText }}</p>
          </div>
        </div>
      </div>
    </Transition>

    <!-- 中层 2B：碎裂舞台 —— 中心主碎片背后紧贴极简类别导语 + 思源黑体 900 巨型词条标题 -->
    <Transition name="berg-stage">
      <div
        v-if="phase !== 'berg' && focalStage"
        class="berg-stage-layer"
        :class="{
          'is-reading': phase === 'reading',
          'is-showcase': phase === 'reading' && !isMobileLayout && readingLayout === 'showcase',
        }"
        aria-hidden="true"
      >
        <div
          class="berg-shard-anchor"
          :style="{ transform: `translate3d(${focalStage.x}px, ${focalStage.y}px, 0)` }"
        >
          <div
            class="berg-stage-pose"
            :class="{ 'is-hovered': focalStage.hovered }"
            :style="{ transform: `scale(${focalStage.scale})` }"
          >
            <div class="berg-stage-swap-box">
              <Transition name="stage-swap">
                <div :key="focalStage.id" class="berg-stage-swap-slot">
                  <div class="berg-stage-swap">
                    <Transition name="stage-cat">
                      <div v-if="phase === 'shattered' && focalStage.categoryLine" class="berg-stage-cat">
                        <span class="berg-stage-cat-rule" :style="{ backgroundColor: focalStage.categoryColor }" />
                        <span class="berg-stage-cat-text"><MirrorText :text="focalStage.categoryLine" /></span>
                      </div>
                    </Transition>
                    <p
                      class="berg-shard-title is-focal"
                      :style="{
                        fontSize: `${focalStage.titleFontSize}px`,
                        maxWidth: `${focalStage.titleMaxWidth}px`,
                      }"
                    >
                      <MirrorText :text="focalStage.title" squeeze />
                    </p>
                  </div>
                </div>
              </Transition>
            </div>
          </div>
        </div>
      </div>
    </Transition>

    <!-- 顶层 3：透明前景 WebGL 画布 -->
    <div
      ref="containerRef"
      class="berg-canvas"
      role="application"
      :aria-label="t('homeCta2Title')"
    />

    <Transition name="berg-curtain">
      <div
        v-if="isLoading"
        class="berg-status berg-curtain"
        role="status"
        aria-live="polite"
        :aria-label="t('loading3d')"
      >
        <span class="berg-loader-line" aria-hidden="true" />
      </div>
    </Transition>
    <div v-if="!isLoading && webglUnavailable" class="berg-status" role="alert">
      <span>{{ t('webglUnsupported') }}</span>
      <router-link to="/" class="berg-status-link">{{ t('otdBackToIceberg') }}</router-link>
    </div>

    <BergTopBar
      :phase="phase"
      :reading-layout="readingLayout"
      :can-toggle-layout="!isMobileLayout"
      :orbit-mode="orbitMode"
      :zen-mode="zenMode"
      :tuner-open="tunerOpen"
      @reset="resetView"
      @toggle-orbit="toggleOrbit"
      @toggle-zen="toggleZen"
      @toggle-tuner="toggleTuner"
      @toggle-reading-layout="toggleReadingLayout"
    />

    <BergTunerPanel
      :open="tunerOpen && !zenMode"
      :params="tuningParams"
      @close="tunerOpen = false"
      @update="onParamsUpdate"
      @reset="onParamsReset"
    />

    <!-- 第一幕中下极简滚轮提示：开场短暂停留后自动淡出，有任何下潜/悬停信息展露/交互立即隐去 -->
    <Transition name="berg-scroll-cue">
      <div v-if="showScrollCue" class="berg-scroll-cue" aria-hidden="true">
        <span class="berg-wheel-shell">
          <span class="berg-wheel-dot" />
        </span>
        <span class="berg-scroll-cue-label">{{ t('berg3dScrollCue') }}</span>
      </div>
    </Transition>

    <!-- 悬停多边形块面 / 周边碎冰时，贴旁浮现一行纯净词条名（碎裂态下附带轻量类别后缀） -->
    <span
      v-if="hoveredHint && !zenMode"
      class="berg-hover-pin"
      :style="hoverLabelStyle"
      aria-hidden="true"
    >
      <span>{{ hoveredHint.title }}</span>
      <span v-if="hoveredHint.cat" class="berg-hover-cat"> · {{ hoveredHint.cat }}</span>
    </span>

    <!-- 说明流大气渐隐遮罩：无实体边界，确保窄屏与浅色冰面前的白色排版对比清晰 -->
    <Transition name="berg-preface-scrim">
      <div v-if="prefaceOpen" class="berg-preface-scrim" aria-hidden="true" />
    </Transition>

    <!-- 无背景、无边框说明流（宽屏右侧与顶栏右对齐，窄屏居下与上移冰山呼应） -->
    <Transition name="berg-preface">
      <section
        v-if="prefaceOpen"
        class="berg-preface-flow"
        role="dialog"
        aria-modal="false"
        :aria-label="t('berg3dHeroTitle')"
      >
        <div class="berg-preface-body no-scrollbar">
          <div class="berg-preface-inner">
            <h2 class="berg-preface-title">{{ t('berg3dHeroTitle') }}</h2>
            <p v-for="(para, idx) in prefaceParagraphs" :key="idx" class="berg-preface-p">
              <MirrorText :text="para" />
            </p>
            <div v-if="prefaceRoster.length" class="berg-preface-roster">
              <h3 class="berg-preface-subhead">{{ t('berg3dContributors') }}</h3>
              <p class="berg-preface-names">{{ prefaceRoster.join('、') }}</p>
            </div>
          </div>
        </div>
      </section>
    </Transition>

    <BergEntryPanel
      ref="entryPanelRef"
      :view="focusedView"
      :hydrating="hydrating"
      :layout="isMobileLayout ? 'split' : readingLayout"
      @navigate="navigateEntry"
    />

    <p class="berg-sr-only" role="status" aria-live="polite" aria-atomic="true">
      {{ focusedTitle }}
    </p>
  </div>
</template>

<style scoped>
.berg-page {
  position: fixed;
  inset: 0;
  overflow: hidden;
  background-color: #000000;
  color: var(--color-text-primary);
  font-family: var(--font-sans);
  -webkit-font-smoothing: antialiased;
  outline: none;
}

/* backdrop styles handled by BergBackdrop */

.berg-grain {
  position: absolute;
  inset: 0;
  z-index: 2;
  background-repeat: repeat;
  background-size: 96px 96px;
  opacity: 0.036;
  mix-blend-mode: overlay;
  pointer-events: none;
}

.berg-hero-layer {
  position: absolute;
  inset: 0;
  z-index: 5;
  pointer-events: none;
  user-select: none;
  will-change: opacity, transform;
}

.berg-hero-layer.is-scrolling-out .berg-hero-trigger,
.berg-hero-layer.is-scrolling-out .berg-hero-flanks {
  pointer-events: none;
}

.berg-hero-trigger {
  position: absolute;
  top: 34%;
  left: 50%;
  transform: translate3d(-50%, -50%, 0) scale(1);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  max-width: none;
  padding: 0.45rem 0;
  border: none;
  background: transparent;
  color: inherit;
  cursor: pointer;
  pointer-events: auto;
  will-change: transform;
  transition: transform 0.54s cubic-bezier(0.05, 0.96, 0.14, 1);
}

.berg-hero-trigger.is-hovered,
.berg-hero-trigger:hover {
  transform: translate3d(-50%, calc(-50% - 8px), 0) scale(1.028);
}

.berg-hero-trigger.is-pressed,
.berg-hero-trigger:active {
  transform: translate3d(-50%, calc(-50% + 2px), 0) scale(0.968);
  transition-duration: 0.2s;
  transition-timing-function: cubic-bezier(0.05, 0.96, 0.14, 1);
}

.berg-hero-trigger:focus-visible {
  outline: 1px solid rgba(214, 238, 255, 0.45);
  outline-offset: 8px;
}

.berg-hero-logo {
  display: block;
  max-width: none;
  height: auto;
  opacity: 0.88;
  pointer-events: none;
  transition: opacity 0.46s cubic-bezier(0.06, 0.96, 0.16, 1);
}

.berg-hero-logo--wide {
  width: min(86vw, calc(29vh * 1620 / 301));
  aspect-ratio: 1620 / 301;
}

.berg-hero-logo-stack {
  display: none;
}

.berg-hero-trigger.is-hovered .berg-hero-logo,
.berg-hero-trigger:hover .berg-hero-logo {
  opacity: 1;
}

.berg-hero-trigger.is-pressed .berg-hero-logo,
.berg-hero-trigger:active .berg-hero-logo {
  opacity: 0.92;
}

.berg-hero-flanks {
  position: absolute;
  top: calc(34% + min(14.5vh, 43vw * 301 / 1620) + clamp(10px, 1.8vh, 20px));
  left: 50%;
  width: min(86vw, calc(29vh * 1620 / 301));
  transform: translateX(-50%);
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  pointer-events: none;
}

.berg-hero-flank {
  width: 42%;
  max-width: 360px;
  min-width: 0;
  color: rgba(244, 248, 252, 0.92);
}

.berg-hero-flank.is-left {
  text-align: left;
}

.berg-hero-flank.is-right {
  text-align: right;
}

.berg-flank-meta {
  margin: 0;
  opacity: 0;
  transform: translate3d(0, 14px, 0) scale(0.985);
  font-size: clamp(0.92rem, 1.25vw, 1.12rem);
  font-weight: 500;
  letter-spacing: 0.04em;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  color: rgba(244, 248, 252, 0.94);
  line-height: 1.4;
  transition:
    opacity 0.44s cubic-bezier(0.06, 0.96, 0.16, 1),
    transform 0.56s cubic-bezier(0.05, 0.96, 0.14, 1);
}

.berg-hero-flanks.is-visible .berg-flank-meta {
  opacity: 1;
  transform: translate3d(0, 0, 0) scale(1);
}

@media (max-width: 760px), (orientation: portrait) {
  .berg-hero-trigger {
    top: 31%;
    padding: 0.4rem 0;
  }

  .berg-hero-logo--wide {
    display: none;
  }

  .berg-hero-logo-stack {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: clamp(6px, 1.2vh, 12px);
    width: min(84vw, 40vh);
  }

  .berg-hero-logo--top {
    width: 100%;
    aspect-ratio: 1001 / 301;
  }

  .berg-hero-logo--bottom {
    width: 100%;
    aspect-ratio: 620 / 301;
  }

  .berg-hero-flanks {
    top: calc(31% + min(33.15vw, 15.8vh) + 16px);
    width: min(84vw, 40vh);
  }

  .berg-hero-flank {
    width: 48%;
  }

  .berg-flank-meta {
    font-size: 0.85rem;
    letter-spacing: 0.03em;
  }
}

.berg-hero-enter-active {
  transition: opacity 0.56s cubic-bezier(0.06, 0.96, 0.16, 1), transform 0.68s cubic-bezier(0.05, 0.96, 0.14, 1);
}

.berg-hero-leave-active {
  transition: opacity 0.42s cubic-bezier(0.08, 0.94, 0.18, 1), transform 0.48s cubic-bezier(0.05, 0.96, 0.14, 1);
}

.berg-hero-enter-from {
  opacity: 0;
  transform: translate3d(0, 18px, 0) scale(0.97);
}

.berg-hero-leave-to {
  opacity: 0;
  transform: translate3d(0, -24px, 0) scale(1.032);
}

.berg-stage-layer {
  position: absolute;
  inset: 0;
  z-index: 5;
  overflow: hidden;
  pointer-events: none;
  user-select: none;
}

.berg-shard-anchor {
  position: fixed;
  top: 0;
  left: 0;
  will-change: transform;
}

.berg-stage-pose {
  position: relative;
  width: 0;
  height: 0;
  transform-origin: 0 0;
  will-change: transform;
}

.berg-stage-swap-box {
  position: relative;
  width: 0;
  height: 0;
}

.berg-stage-swap-slot {
  position: absolute;
  top: 0;
  left: 0;
  width: 0;
  height: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  transform-origin: 0 0;
}

.berg-stage-swap {
  position: relative;
  flex: none;
  display: flex;
  flex-direction: column;
  align-items: center;
}

.berg-stage-cat {
  position: absolute;
  bottom: 100%;
  left: 50%;
  transform: translateX(-50%);
  margin-bottom: clamp(0.65rem, 1.35vw, 1.25rem);
  display: inline-flex;
  align-items: center;
  gap: 0.65rem;
  white-space: nowrap;
}

.stage-cat-enter-active,
.stage-cat-leave-active {
  transition: opacity 0.24s cubic-bezier(0.22, 1, 0.36, 1);
}

.stage-cat-enter-from,
.stage-cat-leave-to {
  opacity: 0;
}

.berg-stage-cat-rule {
  width: 6px;
  height: 6px;
  flex: none;
}

.berg-stage-cat-text {
  color: rgba(237, 242, 247, 0.78);
  font-family: 'Noto Sans SC', sans-serif;
  font-size: clamp(0.75rem, 1.05vw, 0.92rem);
  font-weight: 500;
  letter-spacing: 0.22em;
}

.berg-shard-title {
  margin: 0;
  width: max-content;
  text-align: center;
  font-family: 'Noto Sans SC', sans-serif;
  font-feature-settings: 'palt' 1, 'chws' 1;
  text-spacing-trim: trim-all;
  text-wrap: balance;
  overflow-wrap: anywhere;
  transition: color 0.24s ease;
}

.berg-shard-title.is-focal {
  color: rgba(244, 248, 252, 0.9);
  font-weight: 900;
  line-height: 1;
  letter-spacing: -0.04em;
  white-space: normal;
}

.berg-stage-pose.is-hovered .berg-shard-title.is-focal {
  color: rgba(255, 255, 255, 0.98);
}

.berg-stage-layer.is-reading .berg-shard-title.is-focal {
  color: rgba(244, 248, 252, 0.94);
}

.berg-stage-enter-active {
  transition: opacity 0.48s cubic-bezier(0.16, 1, 0.3, 1);
}

.berg-stage-leave-active {
  transition: opacity 0.28s cubic-bezier(0.22, 1, 0.36, 1);
}

.berg-stage-enter-from,
.berg-stage-leave-to {
  opacity: 0;
}

.stage-swap-enter-active {
  will-change: opacity, transform;
  transition:
    opacity 0.34s cubic-bezier(0.22, 1, 0.36, 1) 0.04s,
    transform 0.4s cubic-bezier(0.22, 1, 0.36, 1) 0.04s;
}

.stage-swap-leave-active {
  pointer-events: none;
  will-change: opacity, transform;
  transition:
    opacity 0.22s cubic-bezier(0.22, 1, 0.36, 1),
    transform 0.24s cubic-bezier(0.22, 1, 0.36, 1);
}

.stage-swap-enter-from {
  opacity: 0;
  transform: scale(1.014);
}

.stage-swap-leave-to {
  opacity: 0;
  transform: scale(0.986);
}

@media (prefers-reduced-motion: reduce) {
  .stage-swap-enter-active,
  .stage-swap-leave-active {
    transition: none;
    transform: none;
  }
}

.berg-canvas {
  position: absolute;
  inset: 0;
  z-index: 10;
  background: transparent;
  touch-action: none;
  outline: none;
}

.berg-page .berg-canvas:focus-visible {
  outline: 1px solid var(--color-accent);
  outline-offset: -4px;
}

.berg-hover-pin {
  position: fixed;
  top: 0;
  left: 0;
  z-index: 15;
  max-width: 22rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: #f4f7fa;
  font-size: var(--font-xs);
  font-weight: 500;
  letter-spacing: 0.02em;
  text-shadow: 0 1px 4px rgba(0, 0, 0, 0.28);
  pointer-events: none;
}

.berg-hover-cat {
  color: rgba(237, 242, 247, 0.56);
  font-weight: 400;
}

/* 无边框渐隐大气遮罩（穿透点击到上移冰山空白处可直接收起序言） */
.berg-preface-scrim {
  position: absolute;
  inset: 0;
  z-index: 23;
  pointer-events: none;
  background: linear-gradient(90deg, transparent 34%, rgba(2, 8, 18, 0.52) 64%, rgba(2, 8, 18, 0.72) 100%);
}

.berg-preface-scrim-enter-active,
.berg-preface-scrim-leave-active {
  transition: opacity 0.52s cubic-bezier(0.06, 0.96, 0.16, 1);
}

.berg-preface-scrim-enter-from,
.berg-preface-scrim-leave-to {
  opacity: 0;
}

/* 无背景说明流（宽屏右侧与顶栏右对齐，窄屏底部自然铺陈） */
.berg-preface-flow {
  position: absolute;
  top: calc(4.6rem + env(safe-area-inset-top, 0px));
  right: calc(1.4rem + env(safe-area-inset-right, 0px));
  bottom: calc(2.2rem + env(safe-area-inset-bottom, 0px));
  z-index: 24;
  display: flex;
  flex-direction: column;
  width: min(38rem, 45vw);
  color: #f4f8fc;
}

.berg-preface-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  -webkit-overflow-scrolling: touch;
  padding-right: 0.25rem;
  display: flex;
  flex-direction: column;
}

.berg-preface-inner {
  margin: auto 0;
  padding: 1.25rem 0;
}

.berg-preface-title {
  margin: 0 0 1.45rem;
  font-family: 'Noto Sans SC', sans-serif;
  font-size: clamp(1.7rem, 2.8vw, 2.35rem);
  font-weight: 900;
  line-height: 1.05;
  letter-spacing: -0.04em;
  color: #f8fbff;
}

.berg-preface-p {
  margin: 0 0 1rem;
  font-size: 0.98rem;
  line-height: 1.92;
  color: rgba(248, 251, 255, 0.92);
}

.berg-preface-p:last-child {
  margin-bottom: 0;
}

.berg-preface-roster {
  margin-top: 1.65rem;
  padding-top: 0.5rem;
}

.berg-preface-subhead {
  margin: 0 0 0.5rem;
  font-size: 0.74rem;
  font-weight: 500;
  letter-spacing: 0.08em;
  color: rgba(244, 248, 252, 0.56);
}

.berg-preface-names {
  margin: 0;
  font-size: 0.84rem;
  line-height: 1.88;
  color: rgba(244, 248, 252, 0.82);
}

.berg-preface-enter-active,
.berg-preface-leave-active {
  transition:
    opacity 0.5s cubic-bezier(0.06, 0.96, 0.16, 1),
    transform 0.62s cubic-bezier(0.05, 0.96, 0.14, 1);
}

.berg-preface-enter-from,
.berg-preface-leave-to {
  opacity: 0;
  transform: translateX(32px);
}

@media (max-width: 760px) {
  .berg-preface-scrim {
    background: linear-gradient(
      to bottom,
      transparent 14%,
      rgba(2, 8, 18, 0.72) 32%,
      rgba(2, 7, 15, 0.9) 56%,
      rgba(1, 5, 12, 0.94) 100%
    );
  }

  .berg-preface-flow {
    top: 32vh;
    left: calc(1.25rem + env(safe-area-inset-left, 0px));
    right: calc(1.15rem + env(safe-area-inset-right, 0px));
    bottom: calc(1rem + env(safe-area-inset-bottom, 0px));
    width: auto;
  }

  .berg-preface-body {
    mask-image: linear-gradient(to bottom, transparent 0%, #000 1.2rem, #000 calc(100% - 1.4rem), transparent 100%);
    -webkit-mask-image: linear-gradient(
      to bottom,
      transparent 0%,
      #000 1.2rem,
      #000 calc(100% - 1.4rem),
      transparent 100%
    );
  }

  .berg-preface-inner {
    margin: 0;
    padding: 1.1rem 0 1.5rem;
  }

  .berg-preface-title {
    margin-bottom: 1.1rem;
    text-shadow: 0 2px 14px rgba(2, 8, 18, 0.65);
  }

  .berg-preface-p {
    font-size: 0.94rem;
    line-height: 1.84;
    color: rgba(248, 251, 255, 0.94);
    text-shadow: 0 1px 10px rgba(2, 8, 18, 0.55);
  }

  .berg-preface-names {
    color: rgba(244, 248, 252, 0.84);
    text-shadow: 0 1px 8px rgba(2, 8, 18, 0.5);
  }

  .berg-preface-enter-from,
  .berg-preface-leave-to {
    transform: translateY(26px);
  }
}

.berg-status {
  position: absolute;
  inset: 0;
  z-index: 40;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 0.9rem;
  padding: 1.5rem;
  color: var(--white-52);
  font-size: var(--font-xs);
  letter-spacing: 0.12em;
  text-align: center;
  pointer-events: none;
}

.berg-curtain {
  background: radial-gradient(ellipse 110% 95% at 50% 48%, rgba(8, 22, 38, 0.96) 0%, #02070f 75%, #000000 100%);
  transform-origin: center center;
}

.berg-curtain-leave-active {
  pointer-events: none;
  transition:
    opacity 0.78s cubic-bezier(0.16, 1, 0.3, 1),
    transform 0.88s cubic-bezier(0.16, 1, 0.3, 1);
}

.berg-curtain-leave-to {
  opacity: 0;
  transform: scale(1.03);
}

.berg-status-link {
  color: var(--color-accent-soft);
  font-size: var(--font-xs);
  text-decoration: none;
  pointer-events: auto;
}

.berg-loader-line {
  width: 2.5rem;
  height: 1px;
  background: linear-gradient(90deg, transparent, var(--color-accent), transparent);
  animation: berg-loader-pulse 1.5s ease-in-out infinite;
}

@keyframes berg-loader-pulse {
  0%,
  100% {
    opacity: 0.42;
    transform: scaleX(0.75);
  }
  50% {
    opacity: 1;
    transform: scaleX(1.15);
  }
}

.berg-scroll-cue {
  position: absolute;
  left: 50%;
  bottom: calc(1.75rem + env(safe-area-inset-bottom, 0px));
  z-index: 12;
  transform: translateX(-50%);
  display: inline-flex;
  flex-direction: column;
  align-items: center;
  gap: 0.55rem;
  pointer-events: none;
  user-select: none;
}

.berg-wheel-shell {
  position: relative;
  width: 14px;
  height: 23px;
  border: 1px solid rgba(237, 242, 247, 0.44);
  border-radius: 999px;
}

.berg-wheel-dot {
  position: absolute;
  top: 4px;
  left: 50%;
  width: 2px;
  height: 4px;
  margin-left: -1px;
  border-radius: 999px;
  background: rgba(244, 248, 252, 0.86);
  animation: berg-wheel-drop 2.2s cubic-bezier(0.22, 1, 0.36, 1) infinite;
}

.berg-scroll-cue-label {
  color: rgba(237, 242, 247, 0.46);
  font-size: 10px;
  font-weight: 500;
  letter-spacing: 0.26em;
  text-indent: 0.26em;
  line-height: 1;
  white-space: nowrap;
}

@keyframes berg-wheel-drop {
  0% {
    opacity: 0;
    transform: translateY(0);
  }
  22% {
    opacity: 0.92;
    transform: translateY(0);
  }
  75% {
    opacity: 0.72;
    transform: translateY(8px);
  }
  100% {
    opacity: 0;
    transform: translateY(10px);
  }
}

.berg-scroll-cue-enter-active {
  transition: opacity 0.85s cubic-bezier(0.16, 1, 0.3, 1) 0.12s, transform 0.85s cubic-bezier(0.16, 1, 0.3, 1) 0.12s;
}

.berg-scroll-cue-leave-active {
  transition: opacity 0.48s cubic-bezier(0.22, 1, 0.36, 1), transform 0.48s cubic-bezier(0.22, 1, 0.36, 1);
}

.berg-scroll-cue-enter-from,
.berg-scroll-cue-leave-to {
  opacity: 0;
  transform: translate(-50%, 6px);
}

@media (prefers-reduced-motion: reduce) {
  .berg-curtain-leave-active,
  .berg-hero-enter-active,
  .berg-hero-leave-active,
  .berg-preface-scrim-enter-active,
  .berg-preface-scrim-leave-active,
  .berg-scroll-cue-enter-active,
  .berg-scroll-cue-leave-active,
  .berg-hero-trigger,
  .berg-hero-logo,
  .berg-flank-meta {
    transition: none;
    transform: none;
  }

  .berg-loader-line,
  .berg-wheel-dot {
    animation: none;
  }
}

.berg-sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  border: 0;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
</style>

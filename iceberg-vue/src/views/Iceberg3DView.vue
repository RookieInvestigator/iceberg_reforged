<script setup lang="ts">
import { computed, ref, watch, onMounted, onUnmounted, onActivated, onDeactivated } from 'vue'
import { ArrowLeft, Compass, ExternalLink, Radar, Waves } from '@lucide/vue'
import { useRoute, useRouter } from 'vue-router'
import type { QuoteStyle } from '../lib/data'
import {
  buildIcebergDataFromV3,
  buildV3DatasetFromShards,
  getLoadedTierShards,
  getShardLoadTick,
  isTierShardLoaded,
  isTierShardLoading,
  loadTierShard,
  loadWallIndex,
} from '../lib/dataLoader'
import { Iceberg3DEngine, type DiveHud, type FocusState, type Iceberg3DMode } from '../lib/iceberg3d/engine'
import { quoteStyle } from '../lib/settingsStore'
import RichText from '../components/ui/RichText.vue'
import { useI18n } from '../lib/useI18n'
import { reportError } from '../lib/report'

const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const QUERY_KEY = 'item'
const MODE_KEY = 'mode'

const containerRef = ref<HTMLDivElement>()
const isLoading = ref(true)
const webglUnavailable = ref(false)
const selectedEntry = ref<FocusState | null>(null)
const mode = ref<Iceberg3DMode>(route.query[MODE_KEY] === 'dive' ? 'dive' : 'cruise')
const tierOrder = ref<string[]>([])
const diveHud = ref<DiveHud>({
  depthM: 36,
  tierIndex: 0,
  speedKn: 0,
  sonarTitle: null,
  sonarDistM: null,
})

let engine: Iceberg3DEngine | null = null
let disposed = false
const itemTierMap = new Map<string, number>()
let itemLookup = new Map<string, { desc: string; link: string }>()
let idAliases: Record<string, string> = {}

const diveTierLabel = computed(() => tierOrder.value[diveHud.value.tierIndex] || '')

const selectedHydrating = computed(() => {
  getShardLoadTick()
  const id = selectedEntry.value?.item.id
  if (!id) return false
  const tierIndex = itemTierMap.get(id)
  if (tierIndex === undefined || tierIndex < 0) return false
  return !isTierShardLoaded(tierIndex) && isTierShardLoading(tierIndex)
})

// ── 移动端细节 ──
const HINT_KEY = 'iceberg3d-touch-hint-seen'
const showTouchHint = ref(false)
let hintTimer = 0
const isCoarsePointer = () =>
  typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches

function dismissTouchHint() {
  window.clearTimeout(hintTimer)
  showTouchHint.value = false
  try { localStorage.setItem(HINT_KEY, '1') } catch {}
}

function initTouchHint() {
  if (!isCoarsePointer()) return
  try { if (localStorage.getItem(HINT_KEY)) return } catch {}
  showTouchHint.value = true
  hintTimer = window.setTimeout(dismissTouchHint, 5200)
}

const sheetDrag = ref(0)
let grabStartY = 0
const isBottomSheet = () =>
  typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 640px)').matches

function onGrabStart(e: TouchEvent) {
  if (!isBottomSheet()) return
  grabStartY = e.touches[0]?.clientY ?? 0
  sheetDrag.value = 0
}
function onGrabMove(e: TouchEvent) {
  if (!grabStartY) return
  const dy = (e.touches[0]?.clientY ?? 0) - grabStartY
  sheetDrag.value = Math.max(0, dy)
}
function onGrabEnd() {
  if (!grabStartY) return
  const shouldClose = sheetDrag.value > 72
  grabStartY = 0
  sheetDrag.value = 0
  if (shouldClose) engine?.focusById(null)
}

function resolveId(rawId: string | null): string | null {
  if (!rawId) return null
  return idAliases[rawId] || rawId
}

async function hydrateFocusedItem(id: string) {
  const tierIndex = itemTierMap.get(id)
  if (tierIndex === undefined || isTierShardLoaded(tierIndex)) return
  try {
    const shard = await loadTierShard(tierIndex)
    if (disposed) return
    const entry = shard.items[id]
    if (!entry) return
    const q = (quoteStyle.value as QuoteStyle) || 'corner'
    const desc = (q === 'curly' ? (entry.descCurly ?? entry.desc) : entry.desc) || ''
    const refItem = itemLookup.get(id)
    if (refItem) {
      refItem.desc = desc
      if (entry.link) refItem.link = entry.link
    }
    if (selectedEntry.value?.item.id === id) {
      selectedEntry.value = {
        ...selectedEntry.value,
        item: {
          ...selectedEntry.value.item,
          desc,
          link: entry.link ?? selectedEntry.value.item.link,
        },
      }
    }
  } catch {
    // 离线无缓存分片时保留索引基本信息，不阻塞 3D 浏览
  }
}

function syncUrl(focus: FocusState | null) {
  if (!engine) return
  const query = { ...route.query }
  const id = focus?.item.id
  if (id) query[QUERY_KEY] = id
  else delete query[QUERY_KEY]
  router.replace({ query }).catch(() => {})
}

function switchMode(next: Iceberg3DMode) {
  if (mode.value === next) return
  mode.value = next
  heldKeys.clear()
  engine?.setMode(next)
  const query = { ...route.query }
  if (next === 'dive') query[MODE_KEY] = 'dive'
  else delete query[MODE_KEY]
  router.replace({ query }).catch(() => {})
}

watch(
  () => route.query[MODE_KEY],
  (rawMode) => {
    const next: Iceberg3DMode = rawMode === 'dive' ? 'dive' : 'cruise'
    if (next !== mode.value) {
      mode.value = next
      heldKeys.clear()
      engine?.setMode(next)
    }
  },
)

watch(
  () => route.query[QUERY_KEY],
  (item) => {
    if (!engine) return
    const target = resolveId(typeof item === 'string' ? item : null)
    if (target !== engine.focusedId) engine.focusById(target)
  },
)

// ── 深潜键盘 + 触控操控 ──
const heldKeys = new Set<string>()

function syncKeysToDive() {
  if (!engine || mode.value !== 'dive') return
  const thrust =
    (heldKeys.has('KeyW') || heldKeys.has('ArrowUp') ? 1 : 0) +
    (heldKeys.has('KeyS') || heldKeys.has('ArrowDown') ? -1 : 0)
  const yaw =
    (heldKeys.has('KeyD') || heldKeys.has('ArrowRight') ? 1 : 0) +
    (heldKeys.has('KeyA') || heldKeys.has('ArrowLeft') ? -1 : 0)
  const vertical =
    (heldKeys.has('Space') ? 1 : 0) +
    (heldKeys.has('ShiftLeft') || heldKeys.has('ShiftRight') ? -1 : 0)
  engine.setDiveInput({ thrust, yaw, vertical })
}

function onKeyDown(e: KeyboardEvent) {
  if (mode.value !== 'dive') {
    if (e.key === 'Escape' && selectedEntry.value) {
      e.preventDefault()
      engine?.focusById(null)
    }
    return
  }
  const tag = (e.target as HTMLElement | null)?.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA') return

  if (e.code === 'Escape' && selectedEntry.value) {
    e.preventDefault()
    engine?.focusById(null)
    return
  }
  if (e.code === 'Enter' && !selectedEntry.value) {
    if (engine?.openSonar()) e.preventDefault()
    return
  }
  if (
    e.code === 'KeyW' || e.code === 'KeyA' || e.code === 'KeyS' || e.code === 'KeyD' ||
    e.code === 'ArrowUp' || e.code === 'ArrowDown' || e.code === 'ArrowLeft' || e.code === 'ArrowRight' ||
    e.code === 'Space' || e.code === 'ShiftLeft' || e.code === 'ShiftRight'
  ) {
    if (e.code === 'Space' || e.code.startsWith('Arrow')) e.preventDefault()
    heldKeys.add(e.code)
    syncKeysToDive()
  }
}

function onKeyUp(e: KeyboardEvent) {
  if (heldKeys.delete(e.code)) {
    syncKeysToDive()
  }
}

function onWindowBlur() {
  if (heldKeys.size > 0) {
    heldKeys.clear()
    engine?.clearDiveInput()
  }
}

function setTouchInput(axis: 'thrust' | 'yaw' | 'vertical', value: number) {
  if (!engine || mode.value !== 'dive') return
  engine.setDiveInput({ [axis]: value })
}

onMounted(async () => {
  const container = containerRef.value
  if (!container) return

  if (!Iceberg3DEngine.supportsWebGL2()) {
    webglUnavailable.value = true
    isLoading.value = false
    return
  }

  try {
    const wi = await loadWallIndex()
    if (disposed) return

    const v3Ds = buildV3DatasetFromShards(wi, getLoadedTierShards(), (quoteStyle.value as QuoteStyle) || 'corner')
    tierOrder.value = v3Ds.tierOrder
    idAliases = v3Ds.idAliases
    itemTierMap.clear()
    itemLookup = new Map()
    for (const it of v3Ds.items) {
      itemTierMap.set(it.id, it.tierIndex)
      itemLookup.set(it.id, it)
    }

    const icebergData = buildIcebergDataFromV3(v3Ds)
    engine = new Iceberg3DEngine({
      container,
      data: icebergData,
      mode: mode.value,
      onFocusChange: (focus) => {
        selectedEntry.value = focus
        syncUrl(focus)
        if (focus) void hydrateFocusedItem(focus.item.id)
      },
      onDiveHud: (hud) => {
        diveHud.value = hud
      },
      onReady: () => {
        isLoading.value = false
      },
      onError: () => {
        webglUnavailable.value = true
        isLoading.value = false
      },
      onContextRestored: () => {
        webglUnavailable.value = false
      },
    })
    engine.init()
    initTouchHint()

    const initial = resolveId(typeof route.query[QUERY_KEY] === 'string' ? route.query[QUERY_KEY] : null)
    if (initial) engine.focusById(initial)
  } catch (err) {
    reportError('iceberg3d', err, { phase: 'load-index' })
    isLoading.value = false
    webglUnavailable.value = true
  }
})

watch(selectedEntry, (entry) => { if (entry) dismissTouchHint() })

onActivated(() => engine?.resume())
onDeactivated(() => {
  heldKeys.clear()
  engine?.clearDiveInput()
  engine?.pause()
})

function onVisibilityChange() {
  if (document.hidden) {
    heldKeys.clear()
    engine?.clearDiveInput()
    engine?.pause()
  } else {
    engine?.resume()
  }
}

onMounted(() => {
  document.addEventListener('visibilitychange', onVisibilityChange)
  window.addEventListener('keydown', onKeyDown)
  window.addEventListener('keyup', onKeyUp)
  window.addEventListener('blur', onWindowBlur)
})
onUnmounted(() => {
  disposed = true
  window.clearTimeout(hintTimer)
  document.removeEventListener('visibilitychange', onVisibilityChange)
  window.removeEventListener('keydown', onKeyDown)
  window.removeEventListener('keyup', onKeyUp)
  window.removeEventListener('blur', onWindowBlur)
  engine?.dispose()
  engine = null
})
</script>

<template>
  <div class="iceberg-3d-page" :class="{ 'is-dive': mode === 'dive' }">
    <h1 class="sr-only">{{ t('nav3d') }}</h1>

    <div v-if="isLoading" class="scene-loading">
      <div class="scene-loading-spinner"></div>
      <p>{{ t('loading3d') }}</p>
    </div>
    <div v-else-if="webglUnavailable" class="scene-error">
      <p>{{ t('webglUnsupported') }}</p>
    </div>

    <div class="scene-sky" aria-hidden="true">
      <span class="scene-sky-layer"></span>
      <span class="scene-sky-overlay"></span>
    </div>

    <div ref="containerRef" class="canvas-container" role="img" :aria-label="t('nav3d') + ' · ICEBERG'"></div>

    <div v-if="mode === 'cruise'" class="scene-atmosphere" aria-hidden="true"></div>

    <div class="scene-ui" :class="{ 'hidden': !!selectedEntry }">
      <router-link to="/home" class="back-btn">
        <ArrowLeft :size="16" :stroke-width="2" />
        <span>{{ t('backToHome') }}</span>
      </router-link>

      <div class="scene-controls-right">
        <div class="mode-switch" role="group" :aria-label="t('nav3d')">
          <button
            type="button"
            class="mode-btn"
            :class="{ 'is-active': mode === 'cruise' }"
            :aria-pressed="mode === 'cruise'"
            @click="switchMode('cruise')"
          >
            <Compass :size="14" :stroke-width="1.9" />
            <span>{{ t('modeCruise') }}</span>
          </button>
          <button
            type="button"
            class="mode-btn"
            :class="{ 'is-active': mode === 'dive' }"
            :aria-pressed="mode === 'dive'"
            @click="switchMode('dive')"
          >
            <Waves :size="14" :stroke-width="1.9" />
            <span>{{ t('modeDive') }}</span>
          </button>
        </div>

        <div class="scene-brand" aria-hidden="true">
          <span>{{ t('nav3d') }} · ICEBERG</span>
        </div>
      </div>
    </div>

    <!-- 深潜 HUD：深度 / 层级 / 航速 / 声呐最近接触目标 -->
    <div v-if="mode === 'dive' && !isLoading && !webglUnavailable && !selectedEntry" class="dive-hud">
      <div class="dive-telemetry tabular-nums">
        <span class="dive-depth">-{{ diveHud.depthM }}m</span>
        <span v-if="diveTierLabel" class="dive-sep" aria-hidden="true">·</span>
        <span v-if="diveTierLabel" class="dive-tier">{{ diveTierLabel }}</span>
        <span class="dive-sep" aria-hidden="true">·</span>
        <span class="dive-speed">{{ diveHud.speedKn }} kn</span>
      </div>
      <button
        type="button"
        class="dive-sonar-btn"
        :disabled="!diveHud.sonarTitle"
        @click="engine?.openSonar()"
      >
        <Radar :size="14" :stroke-width="1.9" />
        <span v-if="diveHud.sonarTitle" class="dive-sonar-title">{{ diveHud.sonarTitle }}</span>
        <span v-else>{{ t('diveNoSonar') }}</span>
        <span v-if="diveHud.sonarDistM !== null" class="dive-sonar-dist tabular-nums">{{ diveHud.sonarDistM }}m</span>
      </button>
    </div>

    <!-- 深潜移动端触控按钮（粗指针或窄屏显示） -->
    <div v-if="mode === 'dive' && !isLoading && !webglUnavailable && !selectedEntry" class="dive-touch-pad" aria-hidden="true">
      <div class="dive-pad-cluster">
        <button
          type="button"
          class="dive-pad-btn"
          @pointerdown.prevent="setTouchInput('yaw', -1)"
          @pointerup="setTouchInput('yaw', 0)"
          @pointerleave="setTouchInput('yaw', 0)"
          @pointercancel="setTouchInput('yaw', 0)"
        >◀</button>
        <div class="dive-pad-col">
          <button
            type="button"
            class="dive-pad-btn"
            @pointerdown.prevent="setTouchInput('thrust', 1)"
            @pointerup="setTouchInput('thrust', 0)"
            @pointerleave="setTouchInput('thrust', 0)"
            @pointercancel="setTouchInput('thrust', 0)"
          >▲</button>
          <button
            type="button"
            class="dive-pad-btn"
            @pointerdown.prevent="setTouchInput('thrust', -1)"
            @pointerup="setTouchInput('thrust', 0)"
            @pointerleave="setTouchInput('thrust', 0)"
            @pointercancel="setTouchInput('thrust', 0)"
          >▼</button>
        </div>
        <button
          type="button"
          class="dive-pad-btn"
          @pointerdown.prevent="setTouchInput('yaw', 1)"
          @pointerup="setTouchInput('yaw', 0)"
          @pointerleave="setTouchInput('yaw', 0)"
          @pointercancel="setTouchInput('yaw', 0)"
        >▶</button>
      </div>
      <div class="dive-pad-col">
        <button
          type="button"
          class="dive-pad-btn"
          @pointerdown.prevent="setTouchInput('vertical', 1)"
          @pointerup="setTouchInput('vertical', 0)"
          @pointerleave="setTouchInput('vertical', 0)"
          @pointercancel="setTouchInput('vertical', 0)"
        >↑</button>
        <button
          type="button"
          class="dive-pad-btn"
          @pointerdown.prevent="setTouchInput('vertical', -1)"
          @pointerup="setTouchInput('vertical', 0)"
          @pointerleave="setTouchInput('vertical', 0)"
          @pointercancel="setTouchInput('vertical', 0)"
        >↓</button>
      </div>
    </div>

    <div v-if="mode === 'dive' && !isLoading && !webglUnavailable && !selectedEntry" class="dive-hint-bar" aria-hidden="true">
      {{ t('diveHint') }}
    </div>

    <div v-if="showTouchHint && mode === 'cruise'" class="touch-hint" aria-hidden="true">{{ t('touch3dHint') }}</div>

    <aside
      class="detail-panel"
      :class="{ 'open': !!selectedEntry }"
      :style="sheetDrag ? { transition: 'none', transform: `translateY(${sheetDrag}px)` } : undefined"
    >
      <div
        class="panel-grabber"
        aria-hidden="true"
        @touchstart.passive="onGrabStart"
        @touchmove.passive="onGrabMove"
        @touchend="onGrabEnd"
        @touchcancel="onGrabEnd"
      ><span></span></div>
      <transition name="panel-switch" mode="out-in">
        <div class="panel-inner" v-if="selectedEntry" :key="selectedEntry.item.id || selectedEntry.item.title">

          <div class="panel-top">
            <span
              class="cat-badge"
              :style="{ color: '#' + selectedEntry.tierColor.toString(16).padStart(6, '0'), borderColor: '#' + selectedEntry.tierColor.toString(16).padStart(6, '0') }"
            >{{ selectedEntry.item.category }}</span>
            <button class="close-btn" @click="engine?.focusById(null)" :aria-label="t('close')">&times;</button>
          </div>

          <h2 class="panel-title"><MirrorText :text="selectedEntry.item.title" /></h2>

          <div class="panel-tags" v-if="selectedEntry.item.tags?.length">
            <span v-for="tag in selectedEntry.item.tags" :key="tag">#{{ tag }}</span>
          </div>

          <div class="panel-desc">
            <RichText v-if="selectedEntry.item.desc" :text="selectedEntry.item.desc" />
            <p v-else-if="selectedHydrating" class="panel-desc-loading" role="status" aria-live="polite">{{ t('loadingEntryDesc') }}</p>
            <p v-else class="panel-desc-empty">{{ t('noDescription') }}</p>
          </div>

          <a v-if="selectedEntry.item.link" :href="selectedEntry.item.link" target="_blank" rel="noopener" class="panel-link">
            <ExternalLink :size="12" :stroke-width="2" />
            {{ t('openLinkShort') }}
          </a>

        </div>
      </transition>
    </aside>
  </div>
</template>

<style scoped>
/* ═══ 3D 冰山：橙-蓝-黑深海主题界面（零 backdrop-filter，保证 WebGL 合成性能） ═══ */
.iceberg-3d-page {
  position: fixed; inset: 0; background: #000;
  overflow: hidden;
  font-family: var(--font-sans);
  -webkit-font-smoothing: antialiased;
  color: var(--color-text-primary);
}

.scene-sky {
  position: absolute; inset: 0; z-index: 0; overflow: hidden;
}
.scene-sky-layer {
  position: absolute; inset: -12%;
  background:
    radial-gradient(38% 32% at 18% 22%, rgba(255, 107, 6, 0.28), transparent 70%),
    radial-gradient(45% 40% at 78% 28%, rgba(10, 90, 153, 0.45), transparent 70%),
    radial-gradient(30% 30% at 55% 82%, rgba(125, 181, 220, 0.22), transparent 70%),
    linear-gradient(180deg, #0a2a4a 0%, #04101c 55%, #000 100%);
  will-change: transform;
  animation: sky-flow 28s ease-in-out infinite alternate;
}
@keyframes sky-flow {
  from { transform: translate3d(-1.5%, -1%, 0) scale(1.04); }
  to { transform: translate3d(1.5%, 1%, 0) scale(1.07); }
}
.scene-sky-overlay {
  position: absolute; inset: 0; pointer-events: none;
  background: linear-gradient(180deg, rgba(0,0,0,0.45) 0%, rgba(0,0,0,0.2) 20%, rgba(0,0,0,0.2) 80%, rgba(0,0,0,0.7) 100%);
}

@media (prefers-reduced-motion: reduce) {
  .scene-sky-layer { animation: none; }
}

.canvas-container {
  position: absolute; inset: 0; z-index: 1;
  touch-action: none;
}

.scene-atmosphere {
  position: absolute; inset: 0; z-index: 2; pointer-events: none;
  mix-blend-mode: screen;
  background:
    radial-gradient(42% 38% at 18% 12%, rgba(255, 107, 6, 0.16) 0%, transparent 70%),
    radial-gradient(55% 50% at 82% 88%, rgba(10, 90, 153, 0.22) 0%, transparent 70%),
    radial-gradient(30% 28% at 70% 18%, rgba(125, 181, 220, 0.1) 0%, transparent 70%);
}

.scene-loading, .scene-error {
  position: absolute; inset: 0; z-index: 50;
  display: flex; flex-direction: column; align-items: center; justify-content: center;
  gap: 1rem;
  background: rgba(2, 5, 10, 0.94);
}
.scene-loading p, .scene-error p {
  color: var(--white-55); font-size: var(--font-sm); letter-spacing: 0.04em;
}
.scene-loading-spinner {
  width: 32px; height: 32px;
  border: 2px solid var(--white-10);
  border-top-color: var(--color-accent);
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
}
@keyframes spin { to { transform: rotate(360deg); } }

.scene-ui {
  position: absolute; top: 0; left: 0; right: 0; z-index: 10;
  display: flex; justify-content: space-between; align-items: center; gap: 0.75rem;
  padding: calc(1.25rem + env(safe-area-inset-top, 0px)) calc(1.25rem + env(safe-area-inset-right, 0px)) 1rem calc(1.25rem + env(safe-area-inset-left, 0px));
  pointer-events: none;
  transition: opacity 0.3s ease;
}
.scene-ui.hidden { opacity: 0; pointer-events: none; }

.scene-controls-right {
  display: inline-flex; align-items: center; gap: 0.65rem;
  pointer-events: auto;
}

.back-btn {
  pointer-events: auto;
  display: inline-flex; align-items: center; gap: 0.5rem;
  padding: 0.45rem 0.9rem; border-radius: 8px;
  border: 1px solid var(--white-10);
  background: rgba(5, 10, 18, 0.86);
  color: var(--white-70); text-decoration: none; font-size: var(--font-sm);
  transition: color 0.2s, border-color 0.2s, background 0.2s;
}
.back-btn:hover {
  color: var(--color-accent-soft);
  border-color: var(--white-20);
  background: rgba(10, 16, 28, 0.94);
}

.mode-switch {
  display: inline-flex; align-items: center;
  padding: 0.2rem; border-radius: 8px;
  border: 1px solid var(--white-10);
  background: rgba(5, 10, 18, 0.86);
  gap: 0.2rem;
}
.mode-btn {
  display: inline-flex; align-items: center; gap: 0.35rem;
  padding: 0.35rem 0.7rem; border-radius: 6px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--white-55); font-size: var(--font-xs); font-weight: 500;
  cursor: pointer;
  transition: color 0.16s, background 0.16s, border-color 0.16s;
}
.mode-btn:hover { color: var(--white-90); }
.mode-btn.is-active {
  color: var(--color-accent-soft);
  background: rgba(255, 107, 6, 0.14);
  border-color: rgba(255, 179, 111, 0.32);
}

.scene-brand {
  display: inline-flex; align-items: center;
  padding: 0.48rem 0.85rem; border-radius: 8px;
  border: 1px solid var(--white-08);
  background: rgba(5, 10, 18, 0.82);
  color: var(--white-45); font-size: var(--font-tiny); letter-spacing: 0.12em;
  text-transform: uppercase;
}

.dive-hud {
  position: absolute;
  left: calc(1.25rem + env(safe-area-inset-left, 0px));
  bottom: calc(3.1rem + env(safe-area-inset-bottom, 0px));
  z-index: 11;
  display: flex; flex-direction: column; align-items: flex-start; gap: 0.45rem;
  max-width: min(320px, calc(100vw - 2.5rem));
}
.dive-telemetry {
  display: inline-flex; align-items: center; flex-wrap: wrap; gap: 0.45rem;
  padding: 0.4rem 0.75rem; border-radius: 8px;
  border: 1px solid var(--white-10);
  background: rgba(5, 10, 18, 0.86);
  font-size: var(--font-xs); color: var(--white-80);
}
.dive-depth { font-weight: 700; color: var(--color-accent-soft); }
.dive-sep { color: var(--white-25); }
.dive-tier { color: var(--white-65); }
.dive-speed { color: var(--white-55); }

.dive-sonar-btn {
  display: inline-flex; align-items: center; gap: 0.45rem;
  padding: 0.45rem 0.8rem; border-radius: 8px;
  border: 1px solid rgba(127, 224, 195, 0.35);
  background: rgba(5, 14, 22, 0.9);
  color: #9ff0d8; font-size: var(--font-xs);
  cursor: pointer; max-width: 100%;
  transition: border-color 0.16s, background 0.16s;
}
.dive-sonar-btn:hover:not(:disabled) {
  border-color: rgba(127, 224, 195, 0.7);
  background: rgba(8, 22, 32, 0.95);
}
.dive-sonar-btn:disabled {
  border-color: var(--white-08);
  color: var(--white-40);
  cursor: default;
}
.dive-sonar-title {
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.dive-sonar-dist {
  color: var(--white-55); flex-shrink: 0;
}

.dive-hint-bar {
  position: absolute;
  left: 50%;
  bottom: calc(1rem + env(safe-area-inset-bottom, 0px));
  transform: translateX(-50%);
  z-index: 10;
  padding: 0.35rem 0.85rem;
  border-radius: 6px;
  border: 1px solid var(--white-08);
  background: rgba(5, 10, 18, 0.82);
  color: var(--white-55);
  font-size: var(--font-tiny);
  white-space: nowrap;
  pointer-events: none;
}

.dive-touch-pad {
  display: none;
}

@media (pointer: coarse), (max-width: 768px) {
  .scene-brand, .dive-hint-bar { display: none; }
  .dive-hud {
    bottom: calc(1rem + env(safe-area-inset-bottom, 0px));
    left: calc(0.85rem + env(safe-area-inset-left, 0px));
  }
  .dive-touch-pad {
    position: absolute;
    right: calc(0.85rem + env(safe-area-inset-right, 0px));
    bottom: calc(1rem + env(safe-area-inset-bottom, 0px));
    z-index: 12;
    display: flex; align-items: flex-end; gap: 0.6rem;
    touch-action: none;
  }
  .dive-pad-cluster {
    display: flex; align-items: center; gap: 0.25rem;
  }
  .dive-pad-col {
    display: flex; flex-direction: column; gap: 0.25rem;
  }
  .dive-pad-btn {
    width: 40px; height: 40px; border-radius: 8px;
    border: 1px solid var(--white-12);
    background: rgba(5, 10, 18, 0.86);
    color: var(--white-80); font-size: 0.9rem;
    display: grid; place-items: center;
    touch-action: none;
  }
  .dive-pad-btn:active {
    background: rgba(255, 107, 6, 0.25);
    border-color: var(--color-accent-soft);
  }
}

.touch-hint {
  position: absolute; left: 50%; z-index: 15;
  bottom: calc(1.75rem + env(safe-area-inset-bottom, 0px));
  transform: translateX(-50%);
  padding: 0.55rem 1rem;
  border: 1px solid var(--white-10);
  border-radius: 8px;
  background: rgba(5, 10, 18, 0.88);
  color: var(--white-65);
  font-size: var(--font-xs); letter-spacing: 0.06em; white-space: nowrap;
  pointer-events: none;
  animation: hint-in 0.5s var(--ease-out) both;
}
@keyframes hint-in { from { opacity: 0; transform: translate(-50%, 8px); } to { opacity: 1; transform: translate(-50%, 0); } }
@media (prefers-reduced-motion: reduce) {
  .touch-hint { animation: none; }
}

.detail-panel {
  position: absolute; top: 0; right: 0; bottom: 0; z-index: 20;
  width: 420px; max-width: 90vw;
  background: rgba(5, 9, 16, 0.94);
  border-left: 1px solid var(--white-08);
  box-shadow: -24px 0 60px rgba(0, 0, 0, 0.55);
  transform: translateX(100%);
  transition: transform 0.35s var(--ease-emphatic);
  display: flex; flex-direction: column;
}
.detail-panel.open { transform: translateX(0); }

.panel-inner {
  padding: 2.5rem 2rem; height: 100%;
  box-sizing: border-box; overflow-y: auto;
  -webkit-overflow-scrolling: touch;
  overscroll-behavior: contain;
  display: flex; flex-direction: column;
}

.panel-top {
  display: flex; justify-content: space-between; align-items: flex-start;
  margin-bottom: 1.5rem;
}

.cat-badge {
  font-size: var(--font-xs); font-weight: 700;
  border: 1px solid; padding: 0.25rem 0.65rem; border-radius: 6px;
  background: rgba(0, 0, 0, 0.3);
  transition: opacity 0.3s ease, transform 0.3s ease;
}
.panel-switch-enter-from .cat-badge,
.panel-switch-leave-to .cat-badge { opacity: 0; transform: translateY(8px); }

.close-btn {
  background: none; border: none; color: var(--white-60); cursor: pointer;
  font-size: 1.5rem; line-height: 1;
  min-width: 44px; min-height: 44px;
  display: inline-flex; align-items: center; justify-content: center;
  margin: -0.5rem -0.75rem -0.5rem 0;
  border-radius: 8px;
  transition: color 0.15s;
}
.close-btn:hover { color: var(--color-accent-soft); }

.panel-title {
  margin: 0 0 1rem; font-size: 1.25rem; font-weight: 700;
  line-height: 1.35; color: var(--white-92); letter-spacing: 0.01em;
  transition: opacity 0.3s ease 0.04s, transform 0.3s ease 0.04s;
}
.panel-switch-enter-from .panel-title,
.panel-switch-leave-to .panel-title { opacity: 0; transform: translateY(8px); }

.panel-tags {
  display: flex; flex-wrap: wrap; gap: 0.5rem 0.75rem; margin-bottom: 1.25rem;
  transition: opacity 0.3s ease 0.08s, transform 0.3s ease 0.08s;
}
.panel-tags span { font-size: var(--font-xs); color: var(--white-45); }
.panel-switch-enter-from .panel-tags,
.panel-switch-leave-to .panel-tags { opacity: 0; transform: translateY(8px); }

.panel-desc {
  font-size: var(--font-sm); line-height: 1.7; color: var(--white-60);
  margin: 0; flex: 1;
  transition: opacity 0.3s ease 0.12s, transform 0.3s ease 0.12s;
}
.panel-desc-loading { margin: 0; color: var(--white-45); }
.panel-desc-empty { margin: 0; color: var(--white-35); font-style: italic; }
.panel-switch-enter-from .panel-desc,
.panel-switch-leave-to .panel-desc { opacity: 0; transform: translateY(8px); }

.panel-link {
  display: inline-flex; align-items: center; gap: 0.5rem;
  margin-top: 1.5rem; padding: 0.5rem 1.25rem;
  border: 1px solid var(--white-18); border-radius: 8px;
  font-size: var(--font-xs); font-weight: 700; color: var(--white-65); text-decoration: none;
  transition: background 0.15s, color 0.15s, border-color 0.15s, opacity 0.3s ease 0.16s, transform 0.3s ease 0.16s;
  align-self: flex-start;
}
.panel-link:hover {
  background: var(--white-08); color: var(--color-accent-soft); border-color: var(--color-accent-soft);
}
.panel-switch-enter-from .panel-link,
.panel-switch-leave-to .panel-link { opacity: 0; transform: translateY(8px); }

.panel-inner::-webkit-scrollbar { width: 4px; }
.panel-inner::-webkit-scrollbar-track { background: transparent; }
.panel-inner::-webkit-scrollbar-thumb { background: var(--white-12); border-radius: 999px; }

.panel-switch-enter-active, .panel-switch-leave-active {
  transition: opacity 0.2s ease;
}
.panel-switch-enter-from, .panel-switch-leave-to { opacity: 0; }

.panel-grabber { display: none; }

@media (max-width: 640px) {
  .detail-panel {
    width: 100%; max-width: none; border-left: none; border-top: 1px solid var(--white-08);
    top: auto;
    height: 70vh; height: 70dvh;
    transform: translateY(100%);
  }
  .detail-panel.open { transform: translateY(0); }
  .panel-grabber {
    display: flex; align-items: center; justify-content: center;
    flex: 0 0 auto; height: 28px; margin-top: 6px;
    touch-action: none;
  }
  .panel-grabber span {
    width: 40px; height: 4px; border-radius: 999px;
    background: var(--white-18);
  }
  .panel-inner {
    flex: 1 1 auto; min-height: 0; height: auto;
    padding: 1rem 1.5rem calc(1.5rem + env(safe-area-inset-bottom, 0px));
  }
  .panel-title { font-size: 1.15rem; }
}
</style>

<script setup lang="ts">
/**
 * 3D 冰山 / 潜航 —— 界面层。
 *
 * 3D 核心（lib/iceberg3d）是「同一座冰山，两种介质」：cruise 与 dive 共用同一场景 / 相机 /
 * 后处理链，setMode() 只是让相机穿过水面。这里只负责浮在画布上的界面：
 *   左上 返回 + 标题 · 顶部居中 模式分段控件 · 右上 声呐 / 随机词条 / 快捷键提示 ·
 *   左下 仪表簇（罗盘 + 层级阶梯 + 深度 / 航速） · 右下 聚焦词条卡（移动端为底部抽屉）·
 *   潜航 + 触屏时的触控板。
 * 颜色 / 字号 / 圆角 / 间距 / 时长全部来自 lib/iceberg3d/theme.ts（cssVars() → --berg-*）。
 */
import { computed, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from 'vue'
import { ArrowLeft } from '@lucide/vue'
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
import { cssVars } from '../lib/iceberg3d/theme'
import { tierDisplayName } from '../lib/iceberg/tierDisplay'
import { quoteStyle } from '../lib/settingsStore'
import { useI18n } from '../lib/useI18n'
import { reportError } from '../lib/report'
import BergFocusCard from '../components/iceberg3d/BergFocusCard.vue'
import BergGaugeCluster from '../components/iceberg3d/BergGaugeCluster.vue'
import BergModeSwitch from '../components/iceberg3d/BergModeSwitch.vue'
import BergTopActions from '../components/iceberg3d/BergTopActions.vue'
import BergTouchPad from '../components/iceberg3d/BergTouchPad.vue'
import '../components/iceberg3d/berg-hud.css'

const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const QUERY_KEY = 'item'
const MODE_KEY = 'mode'

/** theme.ts 是唯一设计真源：根元素一次性注入 --berg-*，样式里只写 var(--berg-*) */
const themeVars = cssVars()

const containerRef = ref<HTMLDivElement>()
const isLoading = ref(true)
const webglUnavailable = ref(false)
const selectedEntry = ref<FocusState | null>(null)
const mode = ref<Iceberg3DMode>(route.query[MODE_KEY] === 'dive' ? 'dive' : 'cruise')
const tierOrder = ref<string[]>([])
/** 引擎是否已上报过仪表读数（cruise 下引擎只在聚焦 / 切模式时上报） */
const hasHud = ref(false)
const canvasFocused = ref(false)
const diveHud = ref<DiveHud>({
  depthM: 0,
  tierIndex: 0,
  speedKn: 0,
  sonarTitle: null,
  sonarDistM: null,
  underwater: mode.value === 'dive' ? 1 : 0,
  headingDeg: 0,
  lockedId: null,
})

let engine: Iceberg3DEngine | null = null
let disposed = false
/** keep-alive 失活期间不恢复渲染循环 */
let wantPaused = false
let listenersBound = false
const itemTierMap = new Map<string, number>()
let itemLookup = new Map<string, { desc: string; link: string }>()
let idAliases: Record<string, string> = {}

const selectedHydrating = computed(() => {
  getShardLoadTick()
  const id = selectedEntry.value?.item.id
  if (!id) return false
  const tierIndex = itemTierMap.get(id)
  if (tierIndex === undefined || tierIndex < 0) return false
  return !isTierShardLoaded(tierIndex) && isTierShardLoading(tierIndex)
})

const selectedTierLabel = computed(() => {
  const id = selectedEntry.value?.item.id
  const tierIndex = id ? itemTierMap.get(id) : undefined
  if (tierIndex === undefined) return ''
  return tierDisplayName(tierOrder.value[tierIndex] || '')
})

// ── 移动端细节 ──
const HINT_KEY = 'iceberg3d-touch-hint-seen'
const showTouchHint = ref(false)
let hintTimer = 0
const isCoarsePointer = () =>
  typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches
const isCoarse = ref(false)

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
  releaseAll()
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
      releaseAll()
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

// ── 潜航键盘操控：只在画布容器持有焦点时接管 ──
/** 不在 window 上 preventDefault：容器失焦时方向键 / 空格照常归页面与读屏 */
const DIVE_KEYS = new Set([
  'KeyW', 'KeyA', 'KeyS', 'KeyD',
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
  'Space', 'ShiftLeft', 'ShiftRight',
])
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

function releaseAll() {
  if (heldKeys.size > 0) heldKeys.clear()
  engine?.clearDiveInput()
}

function onCanvasKeyDown(e: KeyboardEvent) {
  if (mode.value !== 'dive') return
  // 浏览器 / 读屏快捷键一律不碰
  if (e.ctrlKey || e.metaKey || e.altKey) return
  if (e.code === 'Enter') {
    if (!selectedEntry.value && engine?.openSonar()) e.preventDefault()
    return
  }
  if (!DIVE_KEYS.has(e.code)) return
  e.preventDefault()
  heldKeys.add(e.code)
  syncKeysToDive()
}

function onCanvasKeyUp(e: KeyboardEvent) {
  if (heldKeys.delete(e.code)) syncKeysToDive()
}

function onCanvasBlur() {
  canvasFocused.value = false
  releaseAll()
}

/** 指针点画布时把焦点交给容器（OrbitControls 不抢焦点，但不同内核行为不一致，这里显式兜底） */
function focusCanvas() {
  containerRef.value?.focus({ preventScroll: true })
}

/** Esc 关闭词条卡：挂在页面根上（只在焦点位于本页内时生效，不吞全局按键） */
function onRootKeydown(e: KeyboardEvent) {
  if (e.key !== 'Escape' || !selectedEntry.value) return
  e.preventDefault()
  engine?.focusById(null)
}

function onWindowBlur() {
  releaseAll()
}

function onVisibilityChange() {
  if (document.hidden) {
    releaseAll()
    engine?.pause()
  } else if (!wantPaused) {
    engine?.resume()
  }
}

function setTouchInput(axis: 'thrust' | 'yaw' | 'vertical', value: number) {
  if (!engine || mode.value !== 'dive') return
  engine.setDiveInput({ [axis]: value })
}

function openSonar() {
  engine?.openSonar()
}

function closeFocus() {
  engine?.focusById(null)
}

function pickRandom() {
  if (!engine) return
  const ids = [...itemLookup.keys()]
  if (!ids.length) return
  const current = selectedEntry.value?.item.id
  const pool = current ? ids.filter((id) => id !== current) : ids
  engine.focusById(pool[Math.floor(Math.random() * pool.length)])
}

// ── 生命周期：监听只绑一次，keep-alive 失活即解绑 ──
function bindListeners() {
  if (listenersBound) return
  listenersBound = true
  document.addEventListener('visibilitychange', onVisibilityChange)
  window.addEventListener('blur', onWindowBlur)
}

function unbindListeners() {
  if (!listenersBound) return
  listenersBound = false
  document.removeEventListener('visibilitychange', onVisibilityChange)
  window.removeEventListener('blur', onWindowBlur)
}

onMounted(async () => {
  const container = containerRef.value
  if (!container) return

  bindListeners()
  isCoarse.value = isCoarsePointer()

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
        hasHud.value = true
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
    if (wantPaused) engine.pause()
  } catch (err) {
    reportError('iceberg3d', err, { phase: 'load-index' })
    isLoading.value = false
    webglUnavailable.value = true
  }
})

watch(selectedEntry, (entry) => { if (entry) dismissTouchHint() })

onActivated(() => {
  wantPaused = false
  bindListeners()
  engine?.resume()
})

onDeactivated(() => {
  wantPaused = true
  releaseAll()
  unbindListeners()
  engine?.pause()
})

onBeforeUnmount(() => {
  disposed = true
  window.clearTimeout(hintTimer)
  unbindListeners()
  engine?.dispose()
  engine = null
})
</script>

<template>
  <div
    class="berg-page"
    :class="[mode === 'dive' ? 'is-dive' : 'is-cruise', { 'is-focused': !!selectedEntry }]"
    :style="themeVars"
    @keydown="onRootKeydown"
  >
    <h1 class="berg-sr-only">{{ t('homeCta2Title') }}</h1>

    <div v-if="isLoading" class="berg-status" role="status" aria-live="polite">
      <span class="berg-spinner" aria-hidden="true"></span>
      <span>{{ t('loading3d') }}</span>
    </div>
    <div v-else-if="webglUnavailable" class="berg-status" role="alert">
      <span>{{ t('webglUnsupported') }}</span>
      <router-link to="/home" class="berg-btn">{{ t('backToHome') }}</router-link>
    </div>

    <!-- 画布容器：可聚焦，持有焦点时才接管潜航键盘 -->
    <div
      ref="containerRef"
      class="berg-canvas"
      tabindex="0"
      role="application"
      :aria-label="t('homeCta2Title')"
      :aria-describedby="mode === 'dive' ? 'berg-canvas-hint' : undefined"
      @pointerdown="focusCanvas"
      @focus="canvasFocused = true"
      @blur="onCanvasBlur"
      @keydown="onCanvasKeyDown"
      @keyup="onCanvasKeyUp"
    ></div>

    <header class="berg-topbar">
      <div class="berg-topbar-left">
        <router-link to="/home" class="berg-btn">
          <ArrowLeft :size="14" :stroke-width="2" aria-hidden="true" />
          <span>{{ t('backToHome') }}</span>
        </router-link>
        <span class="berg-title">{{ t('homeCta2Title') }}</span>
      </div>

      <BergModeSwitch class="berg-topbar-center" :mode="mode" @change="switchMode" />

      <BergTopActions
        class="berg-topbar-right"
        :mode="mode"
        :hud="diveHud"
        :canvas-focused="canvasFocused"
        :show-keys="!isCoarse"
        @sonar="openSonar"
        @random="pickRandom"
      />
    </header>

    <p v-if="mode === 'dive'" id="berg-canvas-hint" class="berg-sr-only">{{ t('diveHint') }}</p>

    <BergGaugeCluster
      v-if="!isLoading && !webglUnavailable"
      :mode="mode"
      :hud="diveHud"
      :tier-order="tierOrder"
      :known="hasHud"
    />

    <BergTouchPad
      v-if="mode === 'dive' && !isLoading && !webglUnavailable && !selectedEntry"
      @axis="setTouchInput"
    />

    <div v-if="showTouchHint && mode === 'cruise'" class="berg-hint berg-frame berg-label" aria-hidden="true">
      {{ t('touch3dHint') }}
    </div>

    <BergFocusCard
      :entry="selectedEntry"
      :tier-label="selectedTierLabel"
      :hydrating="selectedHydrating"
      @close="closeFocus"
    />
  </div>
</template>

<style scoped>
.berg-page {
  position: fixed;
  inset: 0;
  overflow: hidden;
  background-color: var(--berg-abyssDeep);
  color: var(--berg-text);
  font-family: var(--berg-font-sans);
  -webkit-font-smoothing: antialiased;
}

/* 画布铺满视口；天空 / 水体都在 WebGL 内渲染，界面层不再叠 CSS 天空 */
.berg-canvas {
  position: absolute;
  inset: 0;
  touch-action: none;
  outline: none;
}

.berg-page .berg-canvas:focus-visible {
  outline: calc(var(--berg-stroke) * 2) solid var(--berg-beam);
  outline-offset: calc(var(--berg-stroke) * -6);
}

.berg-topbar {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  z-index: 10;
  display: grid;
  grid-template-columns: 1fr auto 1fr;
  align-items: start;
  gap: var(--berg-space-4);
  padding:
    calc(var(--berg-space-4) + env(safe-area-inset-top, 0px))
    calc(var(--berg-space-4) + env(safe-area-inset-right, 0px))
    0
    calc(var(--berg-space-4) + env(safe-area-inset-left, 0px));
  pointer-events: none;
}

.berg-topbar > * {
  pointer-events: auto;
}

.berg-topbar-left {
  justify-self: start;
  display: flex;
  align-items: center;
  gap: var(--berg-space-3);
  min-width: 0;
}

.berg-topbar-center {
  justify-self: center;
}

.berg-topbar-right {
  justify-self: end;
  min-width: 0;
}

.berg-title {
  font-size: var(--berg-label);
  line-height: 1.2;
  letter-spacing: var(--berg-track);
  text-transform: uppercase;
  color: var(--berg-ink-dim);
  white-space: nowrap;
}

.berg-status {
  position: absolute;
  inset: 0;
  z-index: 50;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--berg-space-4);
  padding: var(--berg-space-6);
  background-color: var(--berg-abyssDeep);
  color: var(--berg-ink-dim);
  font-size: var(--berg-fs-body);
  letter-spacing: var(--berg-track);
  text-align: center;
}

.berg-spinner {
  width: calc(var(--berg-readout) * 1.6);
  height: calc(var(--berg-readout) * 1.6);
  border: var(--berg-stroke) solid var(--berg-hair);
  border-top-color: var(--berg-ice);
  border-radius: 50%;
  animation: berg-spin calc(var(--berg-dur-slow) * 2) linear infinite;
}

@keyframes berg-spin {
  to { transform: rotate(360deg); }
}

.berg-hint {
  position: absolute;
  left: 50%;
  bottom: calc(var(--berg-space-6) + env(safe-area-inset-bottom, 0px));
  z-index: 12;
  transform: translateX(-50%);
  pointer-events: none;
  white-space: nowrap;
}

/* 触屏 / 窄屏：潜航时仪表簇给触控板让位；巡航时的触控提示抬到仪表簇之上 */
@media (pointer: coarse), (max-width: 768px) {
  .berg-page.is-dive .berg-cluster {
    bottom: calc(var(--berg-pad-size) * 2 + var(--berg-space-4) * 2 + env(safe-area-inset-bottom, 0px));
  }

  .berg-hint {
    bottom: calc(var(--berg-readout) * 9 + env(safe-area-inset-bottom, 0px));
  }
}

@media (max-width: 640px) {
  .berg-topbar {
    grid-template-columns: 1fr auto;
    grid-template-areas:
      'left right'
      'center center';
    row-gap: var(--berg-space-3);
  }

  .berg-topbar-left {
    grid-area: left;
  }

  .berg-topbar-center {
    grid-area: center;
  }

  .berg-topbar-right {
    grid-area: right;
  }

  .berg-title {
    display: none;
  }

  /* 抽屉升起时盖住左下仪表簇 */
  .berg-page.is-focused .berg-cluster {
    opacity: 0;
    pointer-events: none;
  }
}
</style>

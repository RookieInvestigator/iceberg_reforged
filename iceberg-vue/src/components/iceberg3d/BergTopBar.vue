<script setup lang="ts">
/**
 * 3D 冰山 · 自动隐匿发丝顶栏。
 *
 * - 移除检索框，仅保留返回与三枚无边框透明控制图标（自由环绕 / 复原 / 纯净视图）；
 * - 常态：指针静止片刻后整栏自动淡出；移动、轻触或键盘聚焦时悄然浮现；
 * - 纯净视图：彻底隐藏一切界面与底框；仅指针掠过顶部边缘时浮现纯透明恢复按钮，无任何黑框遮挡。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ArrowLeft, Columns2, Compass, Eye, EyeOff, LayoutPanelTop, RotateCcw, SlidersHorizontal } from '@lucide/vue'
import type { BergPhase, BergReadingLayout } from '../../lib/iceberg3d/engine'
import { useI18n } from '../../lib/useI18n'

const props = withDefaults(
  defineProps<{
    phase: BergPhase
    readingLayout: BergReadingLayout
    canToggleLayout?: boolean
    orbitMode: boolean
    zenMode: boolean
    tunerOpen: boolean
  }>(),
  {
    canToggleLayout: true,
  },
)

const emit = defineEmits<{
  reset: []
  toggleOrbit: []
  toggleZen: []
  toggleTuner: []
  toggleReadingLayout: []
}>()

const { t } = useI18n()

const hudVisible = ref(true)
const hoveringBar = ref(false)
const zenPeeking = ref(false)
let hideTimer = 0
let zenTimer = 0

function clearTimers() {
  window.clearTimeout(hideTimer)
  window.clearTimeout(zenTimer)
}

function scheduleAutoHide() {
  window.clearTimeout(hideTimer)
  if (props.zenMode || hoveringBar.value || props.tunerOpen) return
  hideTimer = window.setTimeout(() => {
    hudVisible.value = false
  }, 2200)
}

function scheduleZenHide() {
  window.clearTimeout(zenTimer)
  if (!props.zenMode || hoveringBar.value) return
  zenTimer = window.setTimeout(() => {
    zenPeeking.value = false
  }, 1500)
}

function wakeHud() {
  if (props.zenMode) return
  hudVisible.value = true
  scheduleAutoHide()
}

function wakeZenPeek() {
  if (!props.zenMode) return
  zenPeeking.value = true
  scheduleZenHide()
}

function onGlobalPointer(e: PointerEvent) {
  if (props.zenMode) {
    if (e.clientY <= 84) {
      wakeZenPeek()
    }
    return
  }
  wakeHud()
}

function onGlobalTouch() {
  if (props.zenMode) return
  wakeHud()
}

function onBarEnter() {
  hoveringBar.value = true
  window.clearTimeout(hideTimer)
  window.clearTimeout(zenTimer)
  if (!props.zenMode) hudVisible.value = true
  else zenPeeking.value = true
}

function onBarLeave() {
  hoveringBar.value = false
  if (props.zenMode) scheduleZenHide()
  else scheduleAutoHide()
}

function onBarFocusIn() {
  if (props.zenMode) {
    zenPeeking.value = true
  } else {
    hudVisible.value = true
    window.clearTimeout(hideTimer)
  }
}

function onBarFocusOut() {
  if (props.zenMode) scheduleZenHide()
  else scheduleAutoHide()
}

watch(
  () => props.zenMode,
  (zen) => {
    clearTimers()
    hoveringBar.value = false
    if (zen) {
      hudVisible.value = false
      zenPeeking.value = false
    } else {
      zenPeeking.value = false
      hudVisible.value = true
      scheduleAutoHide()
    }
  },
)

watch(
  () => props.tunerOpen,
  (open) => {
    if (props.zenMode) return
    if (open) {
      window.clearTimeout(hideTimer)
      hudVisible.value = true
    } else {
      scheduleAutoHide()
    }
  },
)

const isBarHidden = computed(() => (props.zenMode ? !zenPeeking.value : !hudVisible.value))

onMounted(() => {
  window.addEventListener('pointermove', onGlobalPointer, { passive: true })
  window.addEventListener('pointerdown', onGlobalPointer, { passive: true })
  window.addEventListener('touchstart', onGlobalTouch, { passive: true })
  if (!props.zenMode) scheduleAutoHide()
})

onBeforeUnmount(() => {
  clearTimers()
  window.removeEventListener('pointermove', onGlobalPointer)
  window.removeEventListener('pointerdown', onGlobalPointer)
  window.removeEventListener('touchstart', onGlobalTouch)
})
</script>

<template>
  <header
    class="berg-top"
    :class="{ 'is-zen': zenMode, 'is-idle': isBarHidden }"
    @mouseenter="onBarEnter"
    @mouseleave="onBarLeave"
    @focusin="onBarFocusIn"
    @focusout="onBarFocusOut"
  >
    <router-link
      v-if="!zenMode"
      to="/home"
      class="berg-back"
      :title="t('backToHome')"
      :aria-label="t('backToHome')"
    >
      <ArrowLeft :size="15" :stroke-width="1.8" aria-hidden="true" />
    </router-link>
    <span v-else aria-hidden="true" />

    <div v-if="!zenMode" class="berg-right">
      <div class="berg-tools" role="toolbar" :aria-label="t('homeCta2Title')">
        <button
          v-if="phase === 'reading' && canToggleLayout"
          type="button"
          class="berg-tool berg-layout-toggle"
          :class="{ 'is-on': readingLayout === 'showcase' }"
          :title="readingLayout === 'showcase' ? t('berg3dLayoutSplit') : t('berg3dLayoutShowcase')"
          :aria-label="readingLayout === 'showcase' ? t('berg3dLayoutSplit') : t('berg3dLayoutShowcase')"
          :aria-pressed="readingLayout === 'showcase'"
          @click="emit('toggleReadingLayout')"
        >
          <Columns2 v-if="readingLayout === 'showcase'" :size="14" :stroke-width="1.8" aria-hidden="true" />
          <LayoutPanelTop v-else :size="14" :stroke-width="1.8" aria-hidden="true" />
        </button>
        <button
          type="button"
          class="berg-tool"
          :class="{ 'is-on': orbitMode }"
          :title="orbitMode ? t('berg3dDiveMode') : t('berg3dOrbitMode')"
          :aria-label="orbitMode ? t('berg3dDiveMode') : t('berg3dOrbitMode')"
          :aria-pressed="orbitMode"
          @click="emit('toggleOrbit')"
        >
          <Compass :size="14" :stroke-width="1.8" aria-hidden="true" />
        </button>
        <button
          type="button"
          class="berg-tool"
          :title="t('wordsFit')"
          :aria-label="t('wordsFit')"
          @click="emit('reset')"
        >
          <RotateCcw :size="14" :stroke-width="1.8" aria-hidden="true" />
        </button>
        <button
          type="button"
          class="berg-tool"
          :class="{ 'is-on': tunerOpen }"
          :title="t('berg3dTuner')"
          :aria-label="t('berg3dTuner')"
          :aria-pressed="tunerOpen"
          @click="emit('toggleTuner')"
        >
          <SlidersHorizontal :size="14" :stroke-width="1.8" aria-hidden="true" />
        </button>
        <button
          type="button"
          class="berg-tool"
          :title="t('berg3dZenMode')"
          :aria-label="t('berg3dZenMode')"
          @click="emit('toggleZen')"
        >
          <EyeOff :size="14" :stroke-width="1.8" aria-hidden="true" />
        </button>
      </div>
    </div>

    <div v-else class="berg-zen-restore">
      <button
        type="button"
        class="berg-tool is-zen-btn"
        :title="t('berg3dShowHud')"
        :aria-label="t('berg3dShowHud')"
        @click="emit('toggleZen')"
      >
        <Eye :size="14" :stroke-width="1.8" aria-hidden="true" />
      </button>
    </div>
  </header>
</template>

<style scoped>
.berg-top {
  position: absolute;
  inset: 0 0 auto 0;
  z-index: 20;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
  padding:
    calc(1.05rem + env(safe-area-inset-top, 0px))
    calc(1.4rem + env(safe-area-inset-right, 0px))
    0
    calc(1.4rem + env(safe-area-inset-left, 0px));
  pointer-events: none;
  opacity: 1;
  transform: translateY(0);
  transition:
    opacity 0.42s cubic-bezier(0.16, 1, 0.3, 1),
    transform 0.42s cubic-bezier(0.16, 1, 0.3, 1);
}

.berg-top.is-idle {
  opacity: 0;
  transform: translateY(-5px);
}

.berg-top > * {
  pointer-events: auto;
}

.berg-top.is-idle > * {
  pointer-events: none;
}

.berg-back {
  display: grid;
  place-items: center;
  width: 2rem;
  height: 2rem;
  margin-left: -0.4rem;
  color: rgba(237, 242, 247, 0.56);
  text-decoration: none;
  transition: color 0.18s ease;
}

.berg-back:hover {
  color: rgba(248, 251, 255, 0.98);
}

.berg-right {
  display: flex;
  align-items: center;
  min-width: 0;
}

.berg-tools {
  display: flex;
  align-items: center;
  gap: 0.25rem;
}

.berg-tool {
  display: grid;
  place-items: center;
  width: 1.95rem;
  height: 1.95rem;
  padding: 0;
  border: none;
  background: transparent;
  color: rgba(237, 242, 247, 0.56);
  cursor: pointer;
  transition: color 0.18s ease, transform 0.2s cubic-bezier(0.16, 1, 0.3, 1);
}

.berg-tool:hover {
  color: rgba(248, 251, 255, 0.98);
}

.berg-tool.is-on {
  color: var(--color-accent-bright);
}

.berg-zen-restore {
  display: flex;
  align-items: center;
}

.berg-tool.is-zen-btn {
  border: none;
  background: transparent;
  color: rgba(237, 242, 247, 0.62);
}

.berg-tool.is-zen-btn:hover {
  color: rgba(248, 251, 255, 0.98);
}

@media (max-width: 760px) {
  .berg-top {
    padding-left: calc(0.9rem + env(safe-area-inset-left, 0px));
    padding-right: calc(0.9rem + env(safe-area-inset-right, 0px));
    gap: 0.5rem;
  }

  .berg-layout-toggle {
    display: none;
  }
}
</style>

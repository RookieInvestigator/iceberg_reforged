<script setup lang="ts">
import { computed, inject, onBeforeUnmount, ref, watch } from 'vue'
import { useEventListener } from '@vueuse/core'
import { Filter, Shuffle, Zap, Sparkles, Settings, ArrowUp } from '@lucide/vue'
import { useI18n } from '../../lib/useI18n'
import { showRandomBtn, immersiveMode, hasActiveFilterAtom, v4RandomMode, type V4RandomMode } from '../../lib/v4/store'
import { prefersReducedMotion } from '../../lib/motion'
import { V4_CTX_KEY } from '../../lib/v4/keys'

const injectedCtx = inject(V4_CTX_KEY)
if (!injectedCtx) throw new Error('[V4FloatingButtons] 缺少 V4_CTX_KEY')
const ctx = injectedCtx

const { t } = useI18n()
const showRandom = showRandomBtn
const immersive = immersiveMode
const filterActive = hasActiveFilterAtom
const randomMode = v4RandomMode
const scrolled = ref(false)
const randTrayOpen = ref(false)
const randWrapEl = ref<HTMLElement | null>(null)
const dialogOpen = computed(() => Boolean(ctx.activeView.value))

let closeTimer = 0
function clearCloseTimer() {
  if (closeTimer) {
    window.clearTimeout(closeTimer)
    closeTimer = 0
  }
}

function openTray() {
  clearCloseTimer()
  randTrayOpen.value = true
}

function scheduleCloseTray(delay = 180) {
  clearCloseTimer()
  closeTimer = window.setTimeout(() => {
    closeTimer = 0
    randTrayOpen.value = false
  }, delay)
}

function closeTrayNow() {
  clearCloseTimer()
  randTrayOpen.value = false
}

function onRandFocusIn(e: FocusEvent) {
  // 仅键盘 Tab 聚焦时展开模式托盘，避免鼠标点击后 focus 钉死托盘
  const target = e.target as HTMLElement | null
  if (target && target.matches(':focus-visible')) {
    openTray()
  }
}

function onRandFocusOut(e: FocusEvent) {
  const next = e.relatedTarget as Node | null
  if (next && randWrapEl.value?.contains(next)) return
  scheduleCloseTray(80)
}

function runRandom(e: MouseEvent, mode?: V4RandomMode) {
  ;(e.currentTarget as HTMLElement | null)?.blur()
  closeTrayNow()
  if (mode) {
    v4RandomMode.set(mode)
    ctx.pickAndShowRandom(mode)
    return
  }
  ctx.pickAndShowRandom()
}

// 状态变化时强制收起托盘，防止 FAB 隐藏后托盘孤立滞留
watch([immersive, showRandom, dialogOpen], () => {
  closeTrayNow()
})

let scrollTick = 0
function onScroll() {
  if (immersive.value && randTrayOpen.value) closeTrayNow()
  if (scrollTick) return
  scrollTick = requestAnimationFrame(() => {
    scrollTick = 0
    const next = window.scrollY > 400
    if (scrolled.value !== next) scrolled.value = next
  })
}

function onPointerDownOutside(e: PointerEvent) {
  if (!randTrayOpen.value) return
  const target = e.target as Node | null
  if (target && randWrapEl.value?.contains(target)) return
  closeTrayNow()
}

function onWindowKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape' && randTrayOpen.value) closeTrayNow()
}

function scrollTop() {
  window.scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'auto' : 'smooth' })
}

function scrollBottom() {
  void ctx.scrollToBottom()
}

useEventListener(window, 'scroll', onScroll, { passive: true })
useEventListener(window, 'pointerdown', onPointerDownOutside, { passive: true })
useEventListener(window, 'keydown', onWindowKeydown)
useEventListener(window, 'blur', closeTrayNow)
onBeforeUnmount(clearCloseTimer)
</script>

<template>
  <div
    class="v4-fab-group fixed z-[10001] flex flex-col gap-2.5 bottom-5 max-sm:gap-2 max-sm:bottom-4"
    :class="{ 'immersive-group': immersive, 'is-dialog-open': dialogOpen }"
    style="right: 20px; padding-bottom: env(safe-area-inset-bottom, 0px);"
  >
    <button
      type="button"
      class="fab-btn relative w-11 h-11 rounded-full flex items-center justify-center cursor-pointer border-none text-white-40 bg-white-04 transition-colors duration-150 hover:text-white-70 hover:bg-white-08 active:scale-[0.94]"
      :class="{ 'v4-fab-has-dot': filterActive }"
      :title="`${t('filter')} (F)`"
      :aria-label="t('filter')"
      @mousedown.stop
      @click="ctx.toggleFilterPanel('fab')"
    >
      <Filter :size="20" :stroke-width="2" />
    </button>

    <div
      v-if="showRandom"
      ref="randWrapEl"
      class="v4-rand-wrap"
      :class="{ 'is-open': randTrayOpen }"
      @mouseenter="openTray"
      @mouseleave="scheduleCloseTray(180)"
      @focusin="onRandFocusIn"
      @focusout="onRandFocusOut"
    >
      <!-- 无缝透明悬停桥接层：消除按钮与托盘之间的鼠标死区 -->
      <div class="v4-rand-bridge" :aria-hidden="!randTrayOpen">
        <div class="v4-rand-tray" role="group" :aria-label="t('v4FabRandModeAria')">
          <button
            type="button"
            class="v4-rand-opt"
            :class="{ 'is-active': randomMode === 'quick' }"
            :tabindex="randTrayOpen ? 0 : -1"
            :title="t('v4FabQuickTitle')"
            @click="runRandom($event, 'quick')"
          >
            <Zap :size="13" :stroke-width="2" />
            <span>{{ t('v4FabQuickShort') }}</span>
          </button>
          <button
            type="button"
            class="v4-rand-opt"
            :class="{ 'is-active': randomMode === 'show' }"
            :tabindex="randTrayOpen ? 0 : -1"
            :title="t('v4FabShowTitle')"
            @click="runRandom($event, 'show')"
          >
            <Sparkles :size="13" :stroke-width="2" />
            <span>{{ t('v4FabShowShort') }}</span>
          </button>
        </div>
      </div>

      <button
        type="button"
        class="fab-btn relative w-11 h-11 rounded-full flex items-center justify-center cursor-pointer border-none text-white-40 bg-white-04 transition-colors duration-150 hover:text-white-70 hover:bg-white-08 active:scale-[0.94]"
        :title="randomMode === 'quick' ? t('v4FabRandQuickTitle') : t('v4FabRandShowTitle')"
        :aria-label="t('randomEntry')"
        @click="runRandom($event)"
      >
        <Zap v-if="randomMode === 'quick'" :size="19" :stroke-width="2" />
        <Shuffle v-else :size="20" :stroke-width="2" />
      </button>
    </div>

    <button
      type="button"
      class="fab-btn w-11 h-11 rounded-full flex items-center justify-center cursor-pointer border-none text-white-40 bg-white-04 transition-colors duration-150 hover:text-white-70 hover:bg-white-08 active:scale-[0.94]"
      :title="t('settings')"
      :aria-label="t('settings')"
      @click="ctx.openSettings()"
    >
      <Settings :size="20" :stroke-width="2" />
    </button>

    <button
      type="button"
      class="fab-btn w-11 h-11 rounded-full flex items-center justify-center cursor-pointer border-none text-white-40 bg-white-04 transition-colors duration-150 hover:text-white-70 hover:bg-white-08 active:scale-[0.94]"
      :aria-label="t('backToTop')"
      @click="scrolled ? scrollTop() : scrollBottom()"
    >
      <ArrowUp
        :size="20"
        :stroke-width="2"
        class="transition-transform duration-200 ease-out"
        :class="{ 'rotate-180': !scrolled }"
      />
    </button>
  </div>
</template>

<style scoped>
.v4-fab-group {
  contain: layout style;
}
.v4-fab-group .fab-btn {
  border: 1px solid rgba(255, 255, 255, 0.1);
  background: rgba(10, 12, 16, 0.72);
  color: rgba(255, 255, 255, 0.62);
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.32);
}
.v4-fab-group .fab-btn:hover {
  color: rgba(255, 255, 255, 0.94);
  background: rgba(20, 22, 28, 0.9);
  border-color: rgba(255, 132, 48, 0.38);
}
.v4-fab-group .fab-btn:focus-visible {
  outline: 2px solid var(--color-accent, #ff6a06);
  outline-offset: 2px;
}
.v4-fab-has-dot::after {
  content: '';
  position: absolute;
  top: 8px;
  right: 8px;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--color-accent, #ff6a06);
  box-shadow: 0 0 0 2px rgba(10, 12, 16, 0.9);
}

.v4-rand-wrap {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: flex-end;
}

.v4-rand-bridge {
  position: absolute;
  right: 100%;
  top: 50%;
  transform: translateY(-50%);
  padding: 6px 10px 6px 6px;
  display: flex;
  align-items: center;
  pointer-events: none;
  visibility: hidden;
  transition: visibility 0s linear 160ms;
}

.v4-rand-wrap.is-open .v4-rand-bridge {
  pointer-events: auto;
  visibility: visible;
  transition-delay: 0s;
}

.v4-rand-tray {
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 3px;
  border-radius: 999px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(12, 15, 22, 0.88);
  backdrop-filter: blur(14px) saturate(135%);
  -webkit-backdrop-filter: blur(14px) saturate(135%);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.44);
  opacity: 0;
  pointer-events: none;
  transform: translate3d(6px, 0, 0) scale(0.96);
  transition: opacity 140ms ease, transform 160ms cubic-bezier(0.22, 1, 0.36, 1);
  white-space: nowrap;
}

.v4-rand-wrap.is-open .v4-rand-tray {
  opacity: 1;
  pointer-events: auto;
  transform: translate3d(0, 0, 0) scale(1);
}

.v4-rand-opt {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 5px 10px;
  border: none;
  border-radius: 999px;
  background: transparent;
  color: rgba(215, 224, 234, 0.76);
  font-size: 11px;
  font-family: inherit;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 120ms ease, color 120ms ease;
}

.v4-rand-opt:hover {
  color: #fff;
  background: rgba(255, 255, 255, 0.1);
}

.v4-rand-opt.is-active {
  color: #fff;
  background: var(--color-accent, #ff6a06);
  font-weight: 600;
}

@media (hover: none) {
  .v4-rand-bridge {
    display: none;
  }
}

@media (hover: hover) {
  .immersive-group .fab-btn {
    opacity: 0;
    transform: translate3d(0, 6px, 0);
    will-change: transform, opacity;
    transition: opacity var(--v4-t-base, 200ms) var(--v4-ease, ease-out),
      background-color var(--v4-t-fast, 140ms) ease,
      color var(--v4-t-fast, 140ms) ease,
      transform var(--v4-t-base, 200ms) var(--v4-ease, ease-out);
  }
  .immersive-group:not(.is-dialog-open):not(:hover) .v4-rand-bridge,
  .immersive-group:not(.is-dialog-open):not(:hover) .v4-rand-tray {
    opacity: 0 !important;
    pointer-events: none !important;
    visibility: hidden !important;
  }
  .immersive-group:hover .fab-btn {
    opacity: 1;
    transform: translate3d(0, 0, 0);
  }
}

/* 桌面端弹窗打开时，保留右下角随机按钮（含模式切换托盘）可点击 */
@media (min-width: 1024px) {
  .v4-fab-group.is-dialog-open {
    z-index: 99995;
    pointer-events: none;
  }
  .v4-fab-group.is-dialog-open > .fab-btn {
    opacity: 0 !important;
    pointer-events: none;
    transform: translate3d(0, 6px, 0) scale(0.92);
  }
  .v4-fab-group.is-dialog-open .v4-rand-wrap {
    pointer-events: auto;
  }
  .v4-fab-group.is-dialog-open .v4-rand-wrap .fab-btn {
    opacity: 1 !important;
    transform: translate3d(0, 0, 0);
    pointer-events: auto;
    border-color: rgba(255, 132, 48, 0.32);
    background: rgba(16, 18, 24, 0.9);
    color: rgba(255, 255, 255, 0.88);
  }
}
</style>

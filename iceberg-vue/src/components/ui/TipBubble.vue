<script setup lang="ts">
// TipBubble：气泡 tooltip 的**唯一实现**（徽章释义与标记备注共用）。
//
// 组件负责结构 + 三条展开路径（hover / 键盘聚焦 / 触屏点击）+ 视口级固定定位，
// 通过 Teleport 至 body 避免被弹窗 / 侧栏的 overflow 容器裁切，并同步透传 .surface-light。
import { nextTick, onScopeDispose, ref, watch } from 'vue'
import { clearFixedTip, placeFixedTip } from '../../lib/fitTip'

const props = defineProps<{
  /** 气泡文案；空串则不渲染气泡（也不占位） */
  text?: string
  /** 单行省略号截断：胶囊名称这类短标签用，长名不再把气泡撑大 */
  truncate?: boolean
}>()

const root = ref<HTMLElement | null>(null)
const tipRef = ref<HTMLElement | null>(null)
const open = ref(false)
const below = ref(false)
const isLight = ref(false)
let hideTimer: number | null = null
let listening = false

function clearHideTimer() {
  if (hideTimer !== null && typeof window !== 'undefined') {
    window.clearTimeout(hideTimer)
    hideTimer = null
  }
}

function onViewportChange() {
  if (open.value) hide()
}

function bindViewportListeners() {
  if (listening || typeof window === 'undefined') return
  listening = true
  window.addEventListener('scroll', onViewportChange, { capture: true, passive: true })
  window.addEventListener('resize', onViewportChange, { passive: true })
}

function unbindViewportListeners() {
  if (!listening || typeof window === 'undefined') return
  listening = false
  window.removeEventListener('scroll', onViewportChange, { capture: true })
  window.removeEventListener('resize', onViewportChange)
}

function syncPlacement() {
  const host = root.value
  const tip = tipRef.value
  if (!host || !tip) return
  isLight.value = Boolean(host.closest('.surface-light'))
  below.value = placeFixedTip(host, tip)
}

function show() {
  if (!props.text) return
  clearHideTimer()
  syncPlacement()
  open.value = true
  bindViewportListeners()
  const tip = tipRef.value
  if (tip && tip.getBoundingClientRect().height === 0) {
    void nextTick(() => syncPlacement())
  }
}

function hide() {
  open.value = false
  unbindViewportListeners()
  clearHideTimer()
  if (typeof window === 'undefined') {
    below.value = false
    clearFixedTip(tipRef.value)
    return
  }
  hideTimer = window.setTimeout(() => {
    hideTimer = null
    if (!open.value) {
      below.value = false
      clearFixedTip(tipRef.value)
    }
  }, 180)
}

/** 触屏：点一下切换（无 hover）；桌面点击也会切，移开时由 mouseleave 收掉 */
function toggle() {
  if (open.value) hide()
  else show()
}

watch(() => props.text, (val) => {
  if (!val) hide()
  else if (open.value) void nextTick(() => syncPlacement())
})

onScopeDispose(() => {
  clearHideTimer()
  unbindViewportListeners()
})
</script>

<template>
  <span
    ref="root"
    class="tip-anchor"
    :class="{ open }"
    @mouseenter="show" @mouseleave="hide"
    @focusin="show" @focusout="hide"
    @click="toggle"
  >
    <slot />
    <Teleport to="body">
      <span
        v-if="text"
        ref="tipRef"
        class="tip-bubble"
        :class="{ 'tip-bubble--open': open, 'tip-bubble--below': below, 'tip-bubble--truncate': truncate, 'surface-light': isLight }"
        role="tooltip"
      >{{ text }}</span>
    </Teleport>
  </span>
</template>

<style>
.tip-anchor {
  position: relative;
  display: inline-flex;
  align-items: center;
}
.tip-bubble {
  position: fixed;
  top: 0;
  left: 0;
  z-index: 100005;
  width: max-content;
  max-width: min(300px, calc(100vw - 16px));
  max-height: calc(100vh - 16px);
  overflow-y: auto;
  padding: 0.45rem 0.68rem;
  border-radius: 8px;
  border: 1px solid var(--tip-border);
  background: var(--tip-bg);
  color: var(--tip-fg);
  box-shadow: var(--tip-shadow);
  font-size: var(--font-tiny);
  font-weight: 400;
  line-height: 1.55;
  letter-spacing: 0;
  text-align: left;
  white-space: normal;
  overflow-wrap: anywhere;
  pointer-events: none;
  opacity: 0;
  visibility: hidden;
  transform: translateY(4px);
  transition: opacity 0.16s ease, transform 0.16s ease, visibility 0s linear 0.16s;
}
.tip-bubble.tip-bubble--open {
  opacity: 1;
  visibility: visible;
  transform: translateY(0);
  transition: opacity 0.16s ease, transform 0.16s ease, visibility 0s;
}
.tip-bubble.tip-bubble--truncate {
  max-width: min(220px, calc(100vw - 16px));
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  overflow-wrap: normal;
}
.tip-bubble.tip-bubble--below {
  transform: translateY(-4px);
}
.tip-bubble.tip-bubble--open.tip-bubble--below {
  transform: translateY(0);
}
</style>

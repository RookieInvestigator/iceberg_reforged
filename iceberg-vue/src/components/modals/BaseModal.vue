<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch, useId } from 'vue'
import { useMediaQuery } from '@vueuse/core'
import { X } from '@lucide/vue'
import { lockOverlay } from '../../lib/overlayLock'
import { useI18n } from '../../lib/useI18n'

const props = defineProps<{
  title: string
  size?: 'sm' | 'md' | 'lg'
  showFooter?: boolean
  titleClass?: string
  titleClick?: () => void
  /** light：阅读层浅色表面（S13 实验项）；不传或 dark 时与现在逐字一致 */
  surface?: 'dark' | 'light'
  /** 移动端（<1024px）自动切换为底部抽屉 */
  mobileSheet?: boolean
  /**
   * 内容标识（词条 id）。关闭过渡还没走完时又打开了别的条目，父组件的 v-if
   * 一直为真、实例被复用 —— 旧定时器会把刚打开的新内容一起关掉。
   * 拿到新标识就撤销这次关闭、重新淡入。
   */
  token?: string
}>();

const emit = defineEmits(['close']);

const { t } = useI18n();
const isMobileViewport = useMediaQuery('(max-width: 1023px)')
const isSheet = computed(() => Boolean(props.mobileSheet && isMobileViewport.value))

// 关闭分两步：先把内容淡出，再通知父组件卸载。
// 直接 emit('close') 的话，父组件的 `v-if` 会立刻销毁本组件，包在外层的 Transition
// 收不到 leave —— 于是「打开有淡入、关闭是硬消失」。现在关闭点（X / Esc / 点遮罩）
// 都走 requestClose，等 after-leave 再把 close 抛上去。
const shown = ref(true)
let closeTimer = 0
const CLOSE_FALLBACK_MS = 220

// 关闭途中又被要求打开：撤销这次关闭，重新淡入
const bodyRef = ref<HTMLElement | null>(null)

watch(
  () => props.token,
  (next, prev) => {
    if (next && !shown.value) {
      window.clearTimeout(closeTimer)
      shown.value = true
    }
    // 换内容要把滚动位置归零：弹窗被复用（父级 v-if 一直为真），
    // .modal-body 会把上一条的 scrollTop 带给新词条，开头半截在视野外
    if (next && prev && next !== prev) {
      nextTick(() => { if (bodyRef.value) bodyRef.value.scrollTop = 0 })
    }
  },
)

function finishClose() {
  window.clearTimeout(closeTimer)
  emit('close')
}

function requestClose() {
  if (!shown.value) return
  shown.value = false
  window.clearTimeout(closeTimer)
  // 兜底：过渡被 prefers-reduced-motion 关掉、或 after-leave 没触发时也要能关掉
  closeTimer = window.setTimeout(finishClose, CLOSE_FALLBACK_MS)
}

let overlayPressFromSelf = false
function onOverlayPointerDown(e: PointerEvent) {
  overlayPressFromSelf = e.target === e.currentTarget
}
function onOverlayClick(e: MouseEvent) {
  const fromSelf = overlayPressFromSelf
  overlayPressFromSelf = false
  if (fromSelf && e.target === e.currentTarget) {
    requestClose()
  }
}

// P1-7：dialog 语义 + 焦点管理（打开时移入面板、Tab 循环、关闭后还原到触发元素）
const panelRef = ref<HTMLElement | null>(null)
const titleId = `modal-title-${useId()}`

function getFocusable(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(
    'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'
  ))
}

let previousFocus: HTMLElement | null = null

function onKey(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    requestClose()
    return
  }
  if (e.key !== 'Tab') return
  const panel = panelRef.value
  if (!panel) return
  const focusable = getFocusable(panel)
  if (focusable.length === 0) {
    e.preventDefault()
    panel.focus()
    return
  }
  const first = focusable[0]
  const last = focusable[focusable.length - 1]
  const active = document.activeElement
  if (e.shiftKey) {
    if (active === first || !panel.contains(active)) {
      e.preventDefault()
      last.focus()
    }
  } else if (active === last || !panel.contains(active)) {
    e.preventDefault()
    first.focus()
  }
}

// F20：模块级滚动锁（token 管理，任意叠加层数下最后一层释放才恢复滚动）+ Esc 键
let unlockOverlay: (() => void) | null = null
onMounted(() => {
  unlockOverlay = lockOverlay()
  previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
  document.addEventListener('keydown', onKey);
  nextTick(() => {
    const panel = panelRef.value
    if (!panel) return
    const focusable = getFocusable(panel)
    if (focusable.length > 0) focusable[0].focus()
    else panel.focus()
  })
})
let dragStartY = 0
let dragPanY = 0
let dragActive = false
let dragRaf = 0

function onSheetTouchStart(e: TouchEvent, fromHead = false) {
  if (!isSheet.value || e.touches.length !== 1) return
  if (fromHead) {
    const target = e.target as HTMLElement | null
    if (target?.closest('button, a, input, [role="button"]')) return
  }
  dragActive = true
  dragStartY = e.touches[0].clientY
  dragPanY = 0
}
function onSheetTouchMove(e: TouchEvent) {
  if (!dragActive || !isSheet.value || e.touches.length !== 1) return
  dragPanY = Math.max(0, e.touches[0].clientY - dragStartY)
  if (dragPanY > 6 && !dragRaf && panelRef.value) {
    dragRaf = requestAnimationFrame(() => {
      dragRaf = 0
      if (dragActive && panelRef.value) {
        panelRef.value.style.transition = 'none'
        panelRef.value.style.transform = `translate3d(0, ${dragPanY}px, 0)`
      }
    })
  }
}
function onSheetTouchEnd() {
  if (!dragActive) return
  dragActive = false
  if (dragRaf) {
    cancelAnimationFrame(dragRaf)
    dragRaf = 0
  }
  if (panelRef.value) {
    panelRef.value.style.transition = ''
    panelRef.value.style.transform = ''
  }
  const pan = dragPanY
  dragPanY = 0
  if (pan > 72) requestClose()
}
function onSheetTouchCancel() {
  dragActive = false
  dragPanY = 0
  if (dragRaf) {
    cancelAnimationFrame(dragRaf)
    dragRaf = 0
  }
  if (panelRef.value) {
    panelRef.value.style.transition = ''
    panelRef.value.style.transform = ''
  }
}

onUnmounted(() => {
  window.clearTimeout(closeTimer)
  if (dragRaf) cancelAnimationFrame(dragRaf)
  unlockOverlay?.()
  document.removeEventListener('keydown', onKey);
  try {
    previousFocus?.focus()
  } catch {
    // 触发元素可能已被移除（路由切换等），静默降级
  }
})
</script>

<template>
  <Teleport to="body">
    <!-- Transition 要包在一直渲染的节点上、由内部的 v-if 触发 enter/leave。
        原先 v-if 在父组件（弹窗内容随 modalItem 整体销毁），一 emit('close')
        整个组件就被销毁，Transition 根本来不及播 leave —— 打开有淡入、关闭硬消失。 -->
    <Transition name="fade-up" appear @after-leave="finishClose">
      <div
        v-if="shown"
        class="modal-overlay"
        :class="{ 'is-sheet-mobile': isSheet }"
        @pointerdown.capture="onOverlayPointerDown"
        @click.self="onOverlayClick"
        @touchmove.self.prevent
      >
        <div
          ref="panelRef"
          :class="['modal-panel no-scrollbar', `modal-${size}`, { 'surface-light': surface === 'light', 'is-sheet-mobile': isSheet }]"
          role="dialog"
          aria-modal="true"
          :aria-labelledby="titleId"
          tabindex="-1"
          @click.stop
        >
          <div
            v-if="isSheet"
            class="v4-sheet-handle-wrap is-modal"
            @touchstart.passive="onSheetTouchStart"
            @touchmove.passive="onSheetTouchMove"
            @touchend="onSheetTouchEnd"
            @touchcancel="onSheetTouchCancel"
          >
            <div class="sheet-handle" />
          </div>

          <div
            class="modal-header"
            @touchstart.passive="onSheetTouchStart($event, true)"
            @touchmove.passive="onSheetTouchMove"
            @touchend="onSheetTouchEnd"
            @touchcancel="onSheetTouchCancel"
          >
            <!-- 增加 truncate 防止标题过长挤压右侧按钮 -->
            <h2 :id="titleId" class="pr-3" :class="[titleClass, titleClick ? 'cursor-pointer hover:opacity-70' : '']" @click="titleClick"><MirrorText :text="title" /></h2>
            
            <!-- 动作按钮区（插槽 + 关闭按钮） -->
            <div class="flex items-center gap-1.5 shrink-0">
              <slot name="header-actions" />
              <button type="button" class="modal-close" :aria-label="t('close')" @click="requestClose"><X :size="20" :stroke-width="2" /></button>
            </div>
          </div>

          <div ref="bodyRef" class="modal-body no-scrollbar">
            <slot />
          </div>

          <footer v-if="$slots.footer" class="modal-footer">
            <slot name="footer" />
          </footer>

          <div v-else-if="showFooter" class="modal-footer-hint">
            <slot name="footer-hint" />
          </div>

        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style>
/* 弹窗过渡动画：打开「淡入 + 微微上浮」，关闭「淡出 + 微微下沉」。
   两条边必须对称 —— 只有淡入没有淡出，关闭会像被直接掐掉。
   时长取 0.16s / 0.18s：短到不阻塞操作，长到眼睛能看见它是「收起来了」。 */
.fade-up-enter-active { transition: opacity 0.16s ease-out, transform 0.16s var(--ease-out); }
.fade-up-leave-active { transition: opacity 0.18s ease-in, transform 0.18s ease-in; pointer-events: none; }
.fade-up-enter-from { opacity: 0; transform: translateY(8px) scale(0.985); }
.fade-up-leave-to { opacity: 0; transform: translateY(6px) scale(0.99); }
.fade-up-enter-to, .fade-up-leave-from { opacity: 1; transform: none; }

.v4-sheet-handle-wrap.is-modal {
  display: flex;
  flex-shrink: 0;
  justify-content: center;
  padding: 0.55rem 0 0.2rem;
  touch-action: none;
}

@media (max-width: 1023px) {
  .modal-overlay.is-sheet-mobile.fade-up-enter-active {
    transition: opacity 220ms cubic-bezier(0.22, 1, 0.36, 1);
  }
  .modal-overlay.is-sheet-mobile.fade-up-leave-active {
    transition: opacity 180ms ease-in;
    pointer-events: none;
  }
  .modal-overlay.is-sheet-mobile.fade-up-enter-from,
  .modal-overlay.is-sheet-mobile.fade-up-leave-to {
    opacity: 0;
    transform: none;
  }
  .modal-overlay.is-sheet-mobile.fade-up-enter-active .modal-panel.is-sheet-mobile {
    transition: transform 220ms cubic-bezier(0.22, 1, 0.36, 1);
  }
  .modal-overlay.is-sheet-mobile.fade-up-leave-active .modal-panel.is-sheet-mobile {
    transition: transform 180ms ease-in;
  }
  .modal-overlay.is-sheet-mobile.fade-up-enter-from .modal-panel.is-sheet-mobile,
  .modal-overlay.is-sheet-mobile.fade-up-leave-to .modal-panel.is-sheet-mobile {
    transform: translate3d(0, 100%, 0);
  }
}
</style>
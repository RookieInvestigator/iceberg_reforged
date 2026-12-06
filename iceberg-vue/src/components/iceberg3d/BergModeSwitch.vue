<script setup lang="ts">
/**
 * 模式分段控件（环绕 / 潜航）。
 *
 * 两种介质共用同一台相机，控件只负责把意图交给视图（emit('change')）。
 * ARIA 用 radiogroup + radio + aria-checked + 漫游 tabindex：
 * 方向键在组内移动并选中，Tab 只进出一次（不会逐个按钮停留）。
 */
import { Compass, Waves } from '@lucide/vue'
import type { Iceberg3DMode } from '../../lib/iceberg3d/engine'
import { useI18n } from '../../lib/useI18n'
import './berg-hud.css'

const props = defineProps<{ mode: Iceberg3DMode }>()
const emit = defineEmits<{ (e: 'change', mode: Iceberg3DMode): void }>()

const { t } = useI18n()

function pick(next: Iceberg3DMode) {
  if (next !== props.mode) emit('change', next)
}

/** 组内方向键：左右/上下切换并把焦点移到新选中项（Home/End 跳到首尾） */
function onKeydown(e: KeyboardEvent, current: Iceberg3DMode) {
  const order: Iceberg3DMode[] = ['cruise', 'dive']
  const i = order.indexOf(current)
  let next = -1
  if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = (i + 1) % order.length
  else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = (i - 1 + order.length) % order.length
  else if (e.key === 'Home') next = 0
  else if (e.key === 'End') next = order.length - 1
  if (next < 0) return
  e.preventDefault()
  pick(order[next])
  const group = (e.currentTarget as HTMLElement | null)?.parentElement
  group?.querySelectorAll<HTMLElement>('[role="radio"]')[next]?.focus()
}
</script>

<template>
  <div class="berg-seg" role="radiogroup" :aria-label="t('modeGroupLabel')">
    <span class="berg-seg-indicator" :style="{ '--seg-index': mode === 'dive' ? 1 : 0 }" aria-hidden="true"></span>

    <button
      type="button"
      role="radio"
      class="berg-seg-btn"
      :class="{ 'is-active': mode === 'cruise' }"
      :aria-checked="mode === 'cruise'"
      :tabindex="mode === 'cruise' ? 0 : -1"
      @click="pick('cruise')"
      @keydown="onKeydown($event, 'cruise')"
    >
      <Compass :size="14" :stroke-width="1.9" aria-hidden="true" />
      <span>{{ t('modeCruise') }}</span>
    </button>

    <button
      type="button"
      role="radio"
      class="berg-seg-btn"
      :class="{ 'is-active': mode === 'dive' }"
      :aria-checked="mode === 'dive'"
      :tabindex="mode === 'dive' ? 0 : -1"
      @click="pick('dive')"
      @keydown="onKeydown($event, 'dive')"
    >
      <Waves :size="14" :stroke-width="1.9" aria-hidden="true" />
      <span>{{ t('modeDive') }}</span>
    </button>
  </div>
</template>

<style scoped>
.berg-seg {
  position: relative;
  display: grid;
  grid-template-columns: 1fr 1fr;
  padding: calc(var(--berg-space-1) * 0.75);
  border: var(--berg-stroke) solid var(--berg-hair);
  border-radius: var(--berg-radius);
  background-color: var(--berg-panel);
}

/* 滑动指示器：只做 transform 过渡（240ms = MOTION.base） */
.berg-seg-indicator {
  position: absolute;
  top: calc(var(--berg-space-1) * 0.75);
  bottom: calc(var(--berg-space-1) * 0.75);
  left: calc(var(--berg-space-1) * 0.75);
  width: calc((100% - var(--berg-space-1) * 1.5) / 2);
  border: var(--berg-stroke) solid var(--berg-hair-strong);
  border-radius: calc(var(--berg-radius) - var(--berg-space-1));
  background-color: var(--berg-water);
  transform: translateX(calc(var(--seg-index) * 100%));
  transition: transform var(--berg-dur-base) var(--berg-ease);
  pointer-events: none;
}

.berg-seg-btn {
  position: relative;
  z-index: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--berg-space-2);
  padding: calc(var(--berg-pad-y) * 0.6) var(--berg-space-4);
  border: 0;
  background: none;
  color: var(--berg-ink-dim);
  font-family: var(--berg-font-sans);
  font-size: var(--berg-label);
  line-height: 1.2;
  letter-spacing: var(--berg-track);
  white-space: nowrap;
  cursor: pointer;
  transition: color var(--berg-dur-base) var(--berg-ease);
}

.berg-seg-btn:hover:not(.is-active) {
  color: var(--berg-ink);
}

.berg-seg-btn.is-active {
  color: var(--berg-ice);
}
</style>

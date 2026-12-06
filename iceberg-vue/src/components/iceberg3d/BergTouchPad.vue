<script setup lang="ts">
/**
 * 潜航触控板（推进 / 转向 / 升降）。
 *
 * 每个键都是真正的 <button>：可聚焦、有 aria-label、按住期间 aria-pressed=true，
 * 指针按住 = 持续输入，键盘 Space / Enter 按住同样有效（不是 aria-hidden 的装饰）。
 */
import { ref } from 'vue'
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp } from '@lucide/vue'
import { useI18n } from '../../lib/useI18n'
import './berg-hud.css'

type Axis = 'thrust' | 'yaw' | 'vertical'

const emit = defineEmits<{ (e: 'axis', axis: Axis, value: number): void }>()

const { t } = useI18n()

const held = ref<Record<string, boolean>>({})

function press(axis: Axis, value: number) {
  held.value[`${axis}:${value}`] = true
  emit('axis', axis, value)
}

function release(axis: Axis, value: number) {
  const key = `${axis}:${value}`
  if (!held.value[key]) return
  delete held.value[key]
  emit('axis', axis, 0)
}

function onKeyDown(e: KeyboardEvent, axis: Axis, value: number) {
  if (e.key !== ' ' && e.key !== 'Enter') return
  e.preventDefault()
  if (!e.repeat) press(axis, value)
}

function onKeyUp(e: KeyboardEvent, axis: Axis, value: number) {
  if (e.key !== ' ' && e.key !== 'Enter') return
  e.preventDefault()
  release(axis, value)
}
</script>

<template>
  <div class="berg-pad" role="group" :aria-label="t('padLabel')">
    <div class="berg-pad-cross">
      <button
        type="button"
        class="berg-pad-btn is-left"
        :aria-label="t('padLeft')"
        :aria-pressed="!!held['yaw:-1']"
        @pointerdown.prevent="press('yaw', -1)"
        @pointerup="release('yaw', -1)"
        @pointerleave="release('yaw', -1)"
        @pointercancel="release('yaw', -1)"
        @keydown="onKeyDown($event, 'yaw', -1)"
        @keyup="onKeyUp($event, 'yaw', -1)"
        @blur="release('yaw', -1)"
      >
        <ChevronLeft :size="16" :stroke-width="2" aria-hidden="true" />
      </button>

      <button
        type="button"
        class="berg-pad-btn is-up"
        :aria-label="t('padForward')"
        :aria-pressed="!!held['thrust:1']"
        @pointerdown.prevent="press('thrust', 1)"
        @pointerup="release('thrust', 1)"
        @pointerleave="release('thrust', 1)"
        @pointercancel="release('thrust', 1)"
        @keydown="onKeyDown($event, 'thrust', 1)"
        @keyup="onKeyUp($event, 'thrust', 1)"
        @blur="release('thrust', 1)"
      >
        <ChevronUp :size="16" :stroke-width="2" aria-hidden="true" />
      </button>

      <button
        type="button"
        class="berg-pad-btn is-down"
        :aria-label="t('padBackward')"
        :aria-pressed="!!held['thrust:-1']"
        @pointerdown.prevent="press('thrust', -1)"
        @pointerup="release('thrust', -1)"
        @pointerleave="release('thrust', -1)"
        @pointercancel="release('thrust', -1)"
        @keydown="onKeyDown($event, 'thrust', -1)"
        @keyup="onKeyUp($event, 'thrust', -1)"
        @blur="release('thrust', -1)"
      >
        <ChevronDown :size="16" :stroke-width="2" aria-hidden="true" />
      </button>

      <button
        type="button"
        class="berg-pad-btn is-right"
        :aria-label="t('padRight')"
        :aria-pressed="!!held['yaw:1']"
        @pointerdown.prevent="press('yaw', 1)"
        @pointerup="release('yaw', 1)"
        @pointerleave="release('yaw', 1)"
        @pointercancel="release('yaw', 1)"
        @keydown="onKeyDown($event, 'yaw', 1)"
        @keyup="onKeyUp($event, 'yaw', 1)"
        @blur="release('yaw', 1)"
      >
        <ChevronRight :size="16" :stroke-width="2" aria-hidden="true" />
      </button>
    </div>

    <div class="berg-pad-vert">
      <button
        type="button"
        class="berg-pad-btn"
        :aria-label="t('padRise')"
        :aria-pressed="!!held['vertical:1']"
        @pointerdown.prevent="press('vertical', 1)"
        @pointerup="release('vertical', 1)"
        @pointerleave="release('vertical', 1)"
        @pointercancel="release('vertical', 1)"
        @keydown="onKeyDown($event, 'vertical', 1)"
        @keyup="onKeyUp($event, 'vertical', 1)"
        @blur="release('vertical', 1)"
      >
        <ChevronUp :size="16" :stroke-width="2" aria-hidden="true" />
      </button>

      <button
        type="button"
        class="berg-pad-btn"
        :aria-label="t('padSink')"
        :aria-pressed="!!held['vertical:-1']"
        @pointerdown.prevent="press('vertical', -1)"
        @pointerup="release('vertical', -1)"
        @pointerleave="release('vertical', -1)"
        @pointercancel="release('vertical', -1)"
        @keydown="onKeyDown($event, 'vertical', -1)"
        @keyup="onKeyUp($event, 'vertical', -1)"
        @blur="release('vertical', -1)"
      >
        <ChevronDown :size="16" :stroke-width="2" aria-hidden="true" />
      </button>
    </div>
  </div>
</template>

<style scoped>
.berg-pad {
  position: absolute;
  right: calc(var(--berg-space-4) + env(safe-area-inset-right, 0px));
  bottom: calc(var(--berg-space-4) + env(safe-area-inset-bottom, 0px));
  z-index: 12;
  display: none;
  align-items: flex-end;
  gap: var(--berg-space-3);
  touch-action: none;
}

/* 只在触屏 / 窄屏出现：桌面端用键盘操控 */
@media (pointer: coarse), (max-width: 768px) {
  .berg-pad {
    display: flex;
  }
}

.berg-pad-cross {
  display: grid;
  grid-template-columns: repeat(3, var(--berg-pad-size));
  grid-template-rows: repeat(2, var(--berg-pad-size));
  gap: var(--berg-space-1);
}

.berg-pad-vert {
  display: grid;
  grid-template-rows: repeat(2, var(--berg-pad-size));
  gap: var(--berg-space-1);
}

.berg-pad-btn {
  display: grid;
  place-items: center;
  width: var(--berg-pad-size);
  height: var(--berg-pad-size);
  padding: 0;
  border: var(--berg-stroke) solid var(--berg-hair);
  border-radius: var(--berg-radius);
  background-color: var(--berg-panel);
  color: var(--berg-ink);
  cursor: pointer;
  touch-action: none;
  transition:
    color var(--berg-dur-fast) var(--berg-ease),
    border-color var(--berg-dur-fast) var(--berg-ease),
    background-color var(--berg-dur-fast) var(--berg-ease);
}

.berg-pad-btn:hover {
  border-color: var(--berg-hair-strong);
  color: var(--berg-ice);
}

/* 按住 = 当前输入：琥珀 */
.berg-pad-btn[aria-pressed='true'] {
  border-color: var(--berg-amber);
  color: var(--berg-amber);
}

.berg-pad-btn.is-left {
  grid-area: 1 / 1 / 3 / 2;
  align-self: center;
}

.berg-pad-btn.is-up {
  grid-area: 1 / 2 / 2 / 3;
}

.berg-pad-btn.is-down {
  grid-area: 2 / 2 / 3 / 3;
}

.berg-pad-btn.is-right {
  grid-area: 1 / 3 / 3 / 4;
  align-self: center;
}
</style>

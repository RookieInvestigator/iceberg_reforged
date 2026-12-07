<script setup lang="ts">
/**
 * 潜航触控板（仅触屏 / 粗指针显示）：推进 / 转向 / 升降 三组极简细线按钮。
 *
 * 每个键都是真正的 <button>：可聚焦、有 aria-label、按住期间 aria-pressed=true，
 * 指针按住 = 持续输入，键盘 Space / Enter 按住同样有效（不是 aria-hidden 的装饰）。
 */
import { ref, type Component } from 'vue'
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp } from '@lucide/vue'
import { useI18n } from '../../lib/useI18n'
import './berg-hud.css'

type Axis = 'thrust' | 'yaw' | 'vertical'

interface PadKey {
  id: string
  axis: Axis
  value: number
  labelKey: string
  icon: Component
}

interface PadGroup {
  id: string
  labelKey: string
  keys: PadKey[]
}

const GROUPS: PadGroup[] = [
  {
    id: 'thrust',
    labelKey: 'padGroupThrust',
    keys: [
      { id: 'thrust:1', axis: 'thrust', value: 1, labelKey: 'padForward', icon: ChevronUp },
      { id: 'thrust:-1', axis: 'thrust', value: -1, labelKey: 'padBackward', icon: ChevronDown },
    ],
  },
  {
    id: 'yaw',
    labelKey: 'padGroupYaw',
    keys: [
      { id: 'yaw:-1', axis: 'yaw', value: -1, labelKey: 'padLeft', icon: ChevronLeft },
      { id: 'yaw:1', axis: 'yaw', value: 1, labelKey: 'padRight', icon: ChevronRight },
    ],
  },
  {
    id: 'vertical',
    labelKey: 'padGroupVertical',
    keys: [
      { id: 'vertical:1', axis: 'vertical', value: 1, labelKey: 'padRise', icon: ChevronUp },
      { id: 'vertical:-1', axis: 'vertical', value: -1, labelKey: 'padSink', icon: ChevronDown },
    ],
  },
]

const emit = defineEmits<{ (e: 'axis', axis: Axis, value: number): void }>()

const { t } = useI18n()

const held = ref<Record<string, boolean>>({})

function press(key: PadKey) {
  held.value[key.id] = true
  emit('axis', key.axis, key.value)
}

function release(key: PadKey) {
  if (!held.value[key.id]) return
  delete held.value[key.id]
  emit('axis', key.axis, 0)
}

function onKeyDown(e: KeyboardEvent, key: PadKey) {
  if (e.key !== ' ' && e.key !== 'Enter') return
  e.preventDefault()
  if (!e.repeat) press(key)
}

function onKeyUp(e: KeyboardEvent, key: PadKey) {
  if (e.key !== ' ' && e.key !== 'Enter') return
  e.preventDefault()
  release(key)
}
</script>

<template>
  <div class="berg-pad" role="group" :aria-label="t('padLabel')">
    <div
      v-for="group in GROUPS"
      :key="group.id"
      class="berg-pad-group"
      role="group"
      :aria-label="t(group.labelKey)"
    >
      <span class="berg-pad-label" aria-hidden="true">{{ t(group.labelKey) }}</span>

      <div class="berg-pad-keys">
        <button
          v-for="key in group.keys"
          :key="key.id"
          type="button"
          class="berg-line-btn berg-pad-btn"
          :aria-label="t(key.labelKey)"
          :aria-pressed="!!held[key.id]"
          @pointerdown.prevent="press(key)"
          @pointerup="release(key)"
          @pointerleave="release(key)"
          @pointercancel="release(key)"
          @keydown="onKeyDown($event, key)"
          @keyup="onKeyUp($event, key)"
          @blur="release(key)"
        >
          <component :is="key.icon" class="berg-pad-icon" aria-hidden="true" />
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.berg-pad {
  position: absolute;
  left: calc(var(--berg-pad) + env(safe-area-inset-left, 0px));
  bottom: calc(var(--berg-pad) + env(safe-area-inset-bottom, 0px));
  z-index: 12;
  display: none;
  align-items: flex-end;
  gap: var(--berg-space-3);
  touch-action: none;
}

/* 只在触屏 / 粗指针出现：桌面端用键盘操控 */
@media (pointer: coarse) {
  .berg-pad {
    display: flex;
  }
}

.berg-pad-group {
  display: flex;
  flex-direction: column;
  gap: var(--berg-space-1);
}

.berg-pad-label {
  font-family: var(--berg-font-sans);
  font-size: var(--berg-fs-label);
  line-height: 1.2;
  letter-spacing: var(--berg-track-label);
  color: var(--berg-inkFaint);
  white-space: nowrap;
}

.berg-pad-keys {
  display: flex;
  gap: var(--berg-space-1);
}

.berg-pad-btn {
  width: var(--berg-touch);
  height: var(--berg-touch);
  padding: 0;
}

/* 按住 = 当前输入：唯一强调色 */
.berg-pad-btn[aria-pressed='true'] {
  border-color: var(--berg-accent);
  color: var(--berg-accent);
}

.berg-pad-icon {
  width: var(--berg-fs-readout);
  height: var(--berg-fs-readout);
}
</style>

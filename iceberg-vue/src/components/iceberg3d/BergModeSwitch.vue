<script setup lang="ts">
/**
 * 顶部居中 · 模式切换：两个词 + 下方一条 1px 指示线。
 *
 * 没有分段框、没有底板：当前项 100% 不透明、另一项 40%；指示线跟着选中项的实测宽度滑动
 * （transform + width 过渡，随时可被打断）。ARIA 用 radiogroup + radio + aria-checked + 漫游
 * tabindex：方向键在组内移动并选中，Tab 只进出一次。
 */
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { Iceberg3DMode } from '../../lib/iceberg3d/engine'
import { useI18n } from '../../lib/useI18n'
import './berg-hud.css'

const props = defineProps<{ mode: Iceberg3DMode }>()
const emit = defineEmits<{ (e: 'change', mode: Iceberg3DMode): void }>()

const { t } = useI18n()

const ORDER: Iceberg3DMode[] = ['cruise', 'dive']

const groupRef = ref<HTMLElement>()
const cruiseRef = ref<HTMLButtonElement>()
const diveRef = ref<HTMLButtonElement>()
/** 指示线的位置与宽度（相对 radiogroup 的实测值） */
const line = ref({ x: 0, w: 0 })

function measure() {
  const group = groupRef.value
  const btn = props.mode === 'dive' ? diveRef.value : cruiseRef.value
  if (!group || !btn) return
  const g = group.getBoundingClientRect()
  const b = btn.getBoundingClientRect()
  if (g.width <= 0 || b.width <= 0) return
  line.value = { x: b.left - g.left, w: b.width }
}

let observer: ResizeObserver | null = null

onMounted(() => {
  measure()
  if (typeof ResizeObserver === 'function' && groupRef.value) {
    observer = new ResizeObserver(measure)
    observer.observe(groupRef.value)
    if (cruiseRef.value) observer.observe(cruiseRef.value)
    if (diveRef.value) observer.observe(diveRef.value)
  }
})

onBeforeUnmount(() => {
  observer?.disconnect()
  observer = null
})

/* 换语言会改变词宽：重新量一次 */
watch(() => [props.mode, t('modeCruise'), t('modeDive')], measure)

function pick(next: Iceberg3DMode) {
  if (next !== props.mode) emit('change', next)
}

/** 组内方向键：左右 / 上下切换并把焦点移到新选中项（Home / End 跳到首尾） */
function onKeydown(e: KeyboardEvent, current: Iceberg3DMode) {
  const i = ORDER.indexOf(current)
  let next = -1
  if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = (i + 1) % ORDER.length
  else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = (i - 1 + ORDER.length) % ORDER.length
  else if (e.key === 'Home') next = 0
  else if (e.key === 'End') next = ORDER.length - 1
  if (next < 0) return
  e.preventDefault()
  pick(ORDER[next])
  ;(next === 0 ? cruiseRef.value : diveRef.value)?.focus()
}
</script>

<template>
  <div ref="groupRef" class="berg-mode" role="radiogroup" :aria-label="t('modeGroupLabel')">
    <span
      class="berg-mode-line"
      aria-hidden="true"
      :style="{ transform: `translateX(${line.x}px)`, width: `${line.w}px` }"
    ></span>

    <button
      ref="cruiseRef"
      type="button"
      role="radio"
      class="berg-mode-word"
      :class="{ 'is-current': mode === 'cruise' }"
      :aria-checked="mode === 'cruise'"
      :tabindex="mode === 'cruise' ? 0 : -1"
      @click="pick('cruise')"
      @keydown="onKeydown($event, 'cruise')"
    >
      {{ t('modeCruise') }}
    </button>

    <button
      ref="diveRef"
      type="button"
      role="radio"
      class="berg-mode-word"
      :class="{ 'is-current': mode === 'dive' }"
      :aria-checked="mode === 'dive'"
      :tabindex="mode === 'dive' ? 0 : -1"
      @click="pick('dive')"
      @keydown="onKeydown($event, 'dive')"
    >
      {{ t('modeDive') }}
    </button>
  </div>
</template>

<style scoped>
.berg-mode {
  position: relative;
  display: flex;
  align-items: baseline;
  gap: var(--berg-space-4);
}

/* 指示线：1px 发丝线，跟着选中词滑动（弹簧感 = dur-base + ease） */
.berg-mode-line {
  position: absolute;
  left: 0;
  bottom: 0;
  height: var(--berg-hair);
  background-color: var(--berg-accent);
  transition:
    transform var(--berg-dur-base) var(--berg-ease),
    width var(--berg-dur-base) var(--berg-ease);
  pointer-events: none;
}

.berg-mode-word {
  padding: 0 0 var(--berg-space-1);
  border: 0;
  background: none;
  color: var(--berg-ink);
  font-family: var(--berg-font-sans);
  font-size: var(--berg-fs-readout);
  font-weight: 500;
  line-height: 1.2;
  letter-spacing: var(--berg-track-label);
  white-space: nowrap;
  opacity: 0.4;
  cursor: pointer;
  transition:
    opacity var(--berg-dur-base) var(--berg-ease),
    color var(--berg-dur-base) var(--berg-ease);
}

.berg-mode-word:hover:not(.is-current) {
  opacity: 0.72;
}

.berg-mode-word.is-current {
  opacity: 1;
}
</style>

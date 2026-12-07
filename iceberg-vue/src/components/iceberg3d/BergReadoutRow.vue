<script setup lang="ts">
/**
 * 底部 · 单行读数：深度 · 航速 · 方位 · 层。
 *
 * 极小等宽数字，用「·」分隔，无背景无边框；数值变化时轻微淡入（keyed 重建 + 一条 opacity 动画，
 * 8Hz 上报也不会积压）。深度 / 航速在水上（cruise）时按 underwater 压暗，与标尺的交叉淡入同源。
 */
import { computed } from 'vue'
import type { DiveHud, Iceberg3DMode } from '../../lib/iceberg3d/engine'
import { tierDisplayName } from '../../lib/iceberg/tierDisplay'
import { useI18n } from '../../lib/useI18n'
import './berg-hud.css'

const props = defineProps<{
  mode: Iceberg3DMode
  hud: DiveHud
  tierOrder: string[]
  known: boolean
}>()

const { t } = useI18n()

const underwater = computed(() => props.hud.underwater ?? (props.mode === 'dive' ? 1 : 0))
const depthText = computed(() => (props.known ? String(Math.max(0, Math.round(props.hud.depthM))) : '—'))
const speedText = computed(() => (props.known ? String(Math.round(props.hud.speedKn)) : '—'))
const headingText = computed(() => {
  if (!props.known || props.hud.headingDeg === undefined) return '—'
  return String(Math.round(props.hud.headingDeg)).padStart(3, '0')
})
const tierText = computed(() =>
  props.known ? tierDisplayName(props.tierOrder[props.hud.tierIndex] || '') || '—' : '—',
)
</script>

<template>
  <div class="berg-row" :style="{ '--uw': underwater }">
    <span class="berg-row-cell is-dive">
      <span class="berg-row-label">{{ t('hudDepth') }}</span>
      <span :key="`d${depthText}`" class="berg-row-val berg-num">{{ depthText }}</span>
      <span class="berg-row-unit">m</span>
    </span>

    <span class="berg-row-sep" aria-hidden="true">·</span>

    <span class="berg-row-cell is-dive">
      <span class="berg-row-label">{{ t('hudSpeed') }}</span>
      <span :key="`s${speedText}`" class="berg-row-val berg-num">{{ speedText }}</span>
      <span class="berg-row-unit">kn</span>
    </span>

    <span class="berg-row-sep" aria-hidden="true">·</span>

    <span class="berg-row-cell">
      <span class="berg-row-label">{{ t('hudHeading') }}</span>
      <span :key="`h${headingText}`" class="berg-row-val berg-num">{{ headingText }}</span>
      <span class="berg-row-unit">°</span>
    </span>

    <span class="berg-row-sep" aria-hidden="true">·</span>

    <span class="berg-row-cell">
      <span class="berg-row-label">{{ t('hudTier') }}</span>
      <span :key="`t${tierText}`" class="berg-row-val is-text">{{ tierText }}</span>
    </span>
  </div>
</template>

<style scoped>
.berg-row {
  position: absolute;
  left: 50%;
  bottom: calc(var(--berg-pad) + env(safe-area-inset-bottom, 0px));
  z-index: 11;
  display: flex;
  align-items: baseline;
  gap: var(--berg-space-3);
  transform: translateX(-50%);
  white-space: nowrap;
  pointer-events: none;
  transition: opacity var(--berg-dur-base) var(--berg-ease);
}

.berg-row-cell {
  display: inline-flex;
  align-items: baseline;
  gap: var(--berg-space-1);
  transition: opacity var(--berg-dur-fast) var(--berg-ease);
}

/* 水上时深度 / 航速恒为 0：按穿水进度压暗，不硬切 */
.berg-row-cell.is-dive {
  opacity: calc(0.4 + 0.6 * var(--uw));
}

.berg-row-label,
.berg-row-unit {
  font-family: var(--berg-font-sans);
  font-size: var(--berg-fs-label);
  line-height: 1;
  letter-spacing: var(--berg-track-label);
  color: var(--berg-inkFaint);
}

.berg-row-val {
  font-size: var(--berg-fs-label);
  color: var(--berg-ink);
  /* 数值变化时的轻微淡入 */
  animation: berg-val-in var(--berg-dur-fast) var(--berg-ease);
}

.berg-row-val.is-text {
  font-family: var(--berg-font-sans);
  letter-spacing: var(--berg-track-label);
}

.berg-row-sep {
  font-size: var(--berg-fs-label);
  line-height: 1;
  color: var(--berg-hairStrong);
}

@keyframes berg-val-in {
  from {
    opacity: 0.3;
  }

  to {
    opacity: 1;
  }
}

/* 触屏：给左下触控板让位 */
@media (pointer: coarse) {
  .berg-row {
    bottom: calc(
      var(--berg-pad) + var(--berg-touch) + var(--berg-space-6) + env(safe-area-inset-bottom, 0px)
    );
  }
}
</style>

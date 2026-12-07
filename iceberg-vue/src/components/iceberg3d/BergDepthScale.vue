<script setup lang="ts">
/**
 * 左侧 · 垂直深度标尺。
 *
 * 一列 1px 发丝刻度 + 当前读数（等宽、tabular-nums）。刻度带是一条只做 transform 的长带，
 * 读数变化时平滑滚动（可随时被打断）；中间那条强调色发丝线是「当前」。
 * cruise 显示层、dive 显示深度：两者按引擎上报的 underwater（穿水进度 0..1）交叉淡入，不硬切。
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
  /** 引擎是否已上报过读数（未上报时显示「—」，不编造数值） */
  known: boolean
}>()

const { t } = useI18n()

/** 每 10m 一格；0..800m 覆盖整个可潜范围（标尺带只做 transform，不随读数重建 DOM） */
const TICKS = Array.from({ length: 81 }, (_, i) => i)

/** 0 = 水上，1 = 水下；模式切换途中连续变化 */
const underwater = computed(() => props.hud.underwater ?? (props.mode === 'dive' ? 1 : 0))
const depthM = computed(() => Math.max(0, Math.round(props.hud.depthM)))
const depthText = computed(() => (props.known ? String(depthM.value) : '—'))
const tierName = computed(() => {
  if (!props.known) return '—'
  return tierDisplayName(props.tierOrder[props.hud.tierIndex] || '') || '—'
})
</script>

<template>
  <div
    class="berg-scale"
    :style="{ '--uw': underwater, '--m': known ? depthM : 0 }"
    :aria-label="t('hudDepth')"
    role="group"
  >
    <div class="berg-scale-window" aria-hidden="true">
      <div class="berg-scale-strip">
        <i
          v-for="i in TICKS"
          :key="i"
          class="berg-scale-tick"
          :class="{ 'is-major': i % 5 === 0 }"
          :style="{ '--i': i }"
        ></i>
      </div>
      <span class="berg-scale-mark"></span>
    </div>

    <div class="berg-scale-read">
      <span class="berg-scale-depth berg-num" :aria-hidden="underwater < 0.5">
        {{ depthText }}<em class="berg-scale-unit">m</em>
      </span>
      <span class="berg-scale-tier" :aria-hidden="underwater >= 0.5">{{ tierName }}</span>
    </div>
  </div>
</template>

<style scoped>
.berg-scale {
  position: absolute;
  left: calc(var(--berg-pad) + env(safe-area-inset-left, 0px));
  top: 50%;
  z-index: 11;
  display: flex;
  align-items: center;
  gap: var(--berg-space-3);
  transform: translateY(-50%);
  pointer-events: none;
}

.berg-scale-window {
  position: relative;
  width: calc(var(--berg-gap) * 1.5);
  height: var(--berg-scale-h);
  overflow: hidden;
  /* 两端渐隐：mask 只用 alpha，不参与配色 */
  mask-image: linear-gradient(to bottom, transparent 0%, black 26%, black 74%, transparent 100%);
}

/* 刻度带：0m 对齐窗口中线，读数变化时只动一条 transform */
.berg-scale-strip {
  position: absolute;
  top: 50%;
  left: 0;
  width: 100%;
  transform: translateY(calc(var(--m) * var(--berg-scale-step) * -1));
  transition: transform var(--berg-dur-base) var(--berg-ease);
  will-change: transform;
}

.berg-scale-tick {
  position: absolute;
  left: 0;
  top: calc(var(--i) * var(--berg-scale-step));
  width: calc(var(--berg-gap) * 0.5);
  height: var(--berg-hair);
  background-color: var(--berg-inkFaint);
}

.berg-scale-tick.is-major {
  width: var(--berg-gap);
  background-color: var(--berg-ink-dim);
}

/* 「当前」：唯一强调色 */
.berg-scale-mark {
  position: absolute;
  top: 50%;
  left: 0;
  width: calc(var(--berg-gap) * 1.5);
  height: var(--berg-hair);
  background-color: var(--berg-accent);
  transform: translateY(-50%);
}

.berg-scale-read {
  display: grid;
  align-items: center;
  min-width: calc(var(--berg-fs-readout-lg) * 2.4);
}

.berg-scale-depth,
.berg-scale-tier {
  grid-area: 1 / 1;
  transition: opacity var(--berg-dur-fast) var(--berg-ease);
}

.berg-scale-depth {
  font-size: var(--berg-fs-readout-lg);
  opacity: var(--uw);
}

.berg-scale-unit {
  margin-left: var(--berg-space-1);
  font-size: var(--berg-fs-label);
  font-style: normal;
  color: var(--berg-ink-dim);
}

.berg-scale-tier {
  font-size: var(--berg-fs-readout);
  letter-spacing: var(--berg-track-label);
  color: var(--berg-ink);
  white-space: nowrap;
  opacity: calc(1 - var(--uw));
}
</style>

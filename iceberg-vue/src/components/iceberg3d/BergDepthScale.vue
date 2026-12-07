<script setup lang="ts">
/**
 * 3D 冰山 · 深度标尺（左侧）。
 *
 * 一列 1px 发丝刻度 + 当前层名 + 深度。刻度带只做 transform，读数变化时平滑滚动
 * （可随时被打断）；中间那条强调色发丝线是「当前」。
 *
 * 层级名来自数据（tierOrder），只显示当前注视点所在的那一层；
 * 读数用等宽数字（tabular-nums），不随数值跳动改变宽度。
 */
import { computed } from 'vue'
import { depthMeters } from '../../lib/iceberg3d/bergShape'
import { tierDisplayName } from '../../lib/iceberg/tierDisplay'

const props = defineProps<{
  /** 注视点高度（世界单位，> 0 在水面之上） */
  lookY: number
  tierIndex: number
  tierOrder: string[]
  /** 引擎是否已上报过读数（未上报时显示「—」，不编造数值） */
  known: boolean
}>()

/** 每 20m 一格；-200..400m 覆盖整个可看范围（标尺带只做 transform） */
const TICKS = Array.from({ length: 31 }, (_, i) => i * 20 - 200)
/** 每 1m 对应多少 px（1 世界单位 = 2m；刻度间距 20m = TICK_STEP px） */
const PX_PER_M = 0.3
const TICK_STEP = 20 * PX_PER_M
/** 刻度带原点（0m）相对带顶的偏移：带顶是 -200m */
const ORIGIN = 200 * PX_PER_M

const depthM = computed(() => depthMeters(props.lookY))
const tierName = computed(() => {
  if (!props.known) return '—'
  return tierDisplayName(props.tierOrder[props.tierIndex] || '') || '—'
})
</script>

<template>
  <div class="berg-scale" role="group" aria-label="深度">
    <div class="berg-scale-window" aria-hidden="true">
      <div
        class="berg-scale-strip"
        :style="{ transform: `translateY(${known ? -depthM * PX_PER_M : 0}px)` }"
      >
        <i
          v-for="m in TICKS"
          :key="m"
          class="berg-scale-tick"
          :class="{ 'is-major': m % 100 === 0, 'is-water': m === 0 }"
          :style="{ top: `${ORIGIN + m * PX_PER_M}px` }"
        ></i>
      </div>
      <span class="berg-scale-mark"></span>
    </div>

    <div class="berg-scale-read">
      <span class="berg-scale-tier">{{ tierName }}</span>
      <span class="berg-scale-depth">
        <b>{{ known ? depthM : '—' }}</b><em>m</em>
      </span>
    </div>
  </div>
</template>

<style scoped>
.berg-scale {
  position: absolute;
  left: calc(1.1rem + env(safe-area-inset-left, 0px));
  top: 50%;
  z-index: 15;
  display: flex;
  align-items: center;
  gap: 0.7rem;
  transform: translateY(-50%);
  pointer-events: none;
}

.berg-scale-window {
  position: relative;
  width: 0.75rem;
  height: 11rem;
  overflow: hidden;
  /* 两端渐隐：mask 只用 alpha，不参与配色 */
  mask-image: linear-gradient(to bottom, transparent 0%, black 24%, black 76%, transparent 100%);
  -webkit-mask-image: linear-gradient(to bottom, transparent 0%, black 24%, black 76%, transparent 100%);
}

/* 刻度带：0m 对齐窗口中线，读数变化时只动一条 transform */
.berg-scale-strip {
  position: absolute;
  top: 50%;
  left: 0;
  width: 100%;
  transition: transform 0.26s var(--ease-out);
  will-change: transform;
}

.berg-scale-tick {
  position: absolute;
  left: 0;
  width: 0.3rem;
  height: 1px;
  background-color: var(--white-18);
}

.berg-scale-tick.is-major {
  width: 0.55rem;
  background-color: var(--white-35);
}

/* 水面：冰蓝，与水面线同色 */
.berg-scale-tick.is-water {
  width: 0.75rem;
  background-color: var(--berg-ice-edge);
}

/* 「当前」：唯一强调色 */
.berg-scale-mark {
  position: absolute;
  top: 50%;
  left: 0;
  width: 0.75rem;
  height: 1px;
  background-color: var(--color-accent);
  transform: translateY(-50%);
}

.berg-scale-read {
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
}

.berg-scale-tier {
  font-size: var(--font-xs);
  letter-spacing: 0.08em;
  color: var(--white-72);
  white-space: nowrap;
}

.berg-scale-depth {
  display: inline-flex;
  align-items: baseline;
  gap: 0.15rem;
  color: var(--white-38);
  font-family: var(--berg-font-mono);
  font-size: var(--font-micro);
  font-variant-numeric: tabular-nums;
}

.berg-scale-depth b {
  color: var(--white-55);
  font-weight: 400;
}

.berg-scale-depth em {
  font-style: normal;
}

@media (max-width: 720px) {
  .berg-scale {
    left: calc(0.75rem + env(safe-area-inset-left, 0px));
  }

  .berg-scale-window {
    height: 8rem;
  }
}
</style>

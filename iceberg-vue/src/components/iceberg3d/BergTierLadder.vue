<script setup lang="ts">
/**
 * 层级阶梯：tier 0..2 在水面之上、tier 3..7 在水面之下（分界位置直接取核心的 ABOVE_TIER_COUNT）。
 *
 * 当前所在层用琥珀标出；水上 / 水下两组按引擎的 `underwater`（0..1，模式切换途中连续变化）
 * 做交叉淡入，不硬切。
 */
import { computed } from 'vue'
import { ABOVE_TIER_COUNT } from '../../lib/iceberg3d/diveLayout'
import { tierDisplayName } from '../../lib/iceberg/tierDisplay'
import { useI18n } from '../../lib/useI18n'
import './berg-hud.css'

const props = defineProps<{
  tierIndex: number
  tierOrder: string[]
  /** 0 = 水上，1 = 水下；中间值为穿水过渡进度 */
  underwater: number
  /** 引擎是否已上报过读数（未上报时不标「当前层」） */
  known: boolean
}>()

const { t } = useI18n()

const rows = computed(() =>
  props.tierOrder.map((name, i) => ({ i, name: tierDisplayName(name), above: i < ABOVE_TIER_COUNT })),
)
</script>

<template>
  <ol class="berg-ladder" :class="{ 'is-unknown': !known }" :style="{ '--uw': underwater }">
    <template v-for="row in rows" :key="row.i">
      <li
        class="berg-ladder-row"
        :class="{
          'is-above': row.above,
          'is-current': known && row.i === tierIndex,
        }"
      >
        <i class="berg-ladder-tick"></i>
        <span class="berg-ladder-name">{{ row.name }}</span>
      </li>
      <li v-if="row.i === ABOVE_TIER_COUNT - 1" class="berg-ladder-water" aria-hidden="true">
        <span class="berg-label">{{ t('hudAboveWater') }}</span>
        <i class="berg-ladder-water-line"></i>
        <span class="berg-label">{{ t('hudBelowWater') }}</span>
      </li>
    </template>
  </ol>
</template>

<style scoped>
.berg-ladder {
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: calc(var(--berg-space-1) * 0.5);
  margin: 0;
  padding: 0;
  flex: 0 0 auto;
  transition: opacity var(--berg-dur-base) var(--berg-ease);
}

.berg-ladder-row {
  display: flex;
  align-items: center;
  gap: var(--berg-space-2);
  height: calc(var(--berg-label) * 1.35);
  transition: opacity var(--berg-dur-base) var(--berg-ease);
}

/* 介质交叉淡入：水上组随下潜渐暗，水下组渐亮 */
.berg-ladder-row.is-above {
  opacity: calc(1 - var(--uw) * 0.45);
}

.berg-ladder-row:not(.is-above) {
  opacity: calc(0.55 + var(--uw) * 0.45);
}

.berg-ladder-tick {
  width: var(--berg-space-3);
  height: var(--berg-stroke);
  background-color: var(--berg-hair-strong);
  transition:
    width var(--berg-dur-base) var(--berg-ease),
    background-color var(--berg-dur-base) var(--berg-ease);
}

.berg-ladder-name {
  font-size: var(--berg-label);
  line-height: 1.2;
  color: var(--berg-ink-dim);
  white-space: nowrap;
}

/* 当前所在层：琥珀（唯一强调色） */
.berg-ladder-row.is-current {
  opacity: 1;
}

.berg-ladder-row.is-current .berg-ladder-tick {
  width: var(--berg-space-4);
  background-color: var(--berg-amber);
}

.berg-ladder-row.is-current .berg-ladder-name {
  color: var(--berg-amber);
}

.berg-ladder-water {
  display: flex;
  align-items: center;
  gap: var(--berg-space-1);
  height: calc(var(--berg-label) * 1.5);
}

.berg-ladder-water-line {
  flex: 1 1 auto;
  min-width: var(--berg-space-2);
  height: var(--berg-stroke);
  background-color: var(--berg-beam);
  opacity: calc(0.35 + var(--uw) * 0.65);
}
</style>

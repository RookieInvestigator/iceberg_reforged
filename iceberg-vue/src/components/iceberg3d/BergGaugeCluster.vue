<script setup lang="ts">
/**
 * 仪表簇（左下）：罗盘刻度带 + 层级阶梯 + 深度 / 航速读数。
 *
 * cruise 与 dive 共用同一套组件、同一位置，只有读数权重变化：
 * cruise 以方位 + 层为主，dive 以深度 + 航速为主（opacity 交叉淡入，不硬切）。
 *
 * 读屏：视觉读数按 8Hz 变化，直接挂 aria-live 会刷屏；这里另起一个隐藏的
 * role="status" 区域，把读数摘要节流到最多 4s 一次，且只在摘要真的变了才播报。
 */
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import type { DiveHud, Iceberg3DMode } from '../../lib/iceberg3d/engine'
import { tierDisplayName } from '../../lib/iceberg/tierDisplay'
import { useI18n } from '../../lib/useI18n'
import BergCompassTape from './BergCompassTape.vue'
import BergTierLadder from './BergTierLadder.vue'
import './berg-hud.css'

const props = defineProps<{
  mode: Iceberg3DMode
  hud: DiveHud
  tierOrder: string[]
  /** 引擎是否已上报过读数 */
  known: boolean
}>()

const { t } = useI18n()

const tierName = computed(() => tierDisplayName(props.tierOrder[props.hud.tierIndex] || ''))

// ── aria-live 节流 ──
const ANNOUNCE_INTERVAL = 4000
const liveText = ref('')
let announceTimer = 0
let lastDigest = ''

function compose(): string {
  const tier = `${t('hudTier')} ${tierName.value}`
  if (props.mode === 'dive') {
    return `${t('hudDepth')} ${props.hud.depthM} m · ${tier} · ${t('hudSpeed')} ${props.hud.speedKn} kn`
  }
  const heading =
    props.known && props.hud.headingDeg !== undefined
      ? `${t('hudHeading')} ${Math.round(props.hud.headingDeg)}°`
      : t('hudHeading')
  return `${heading} · ${tier}`
}

function flush() {
  announceTimer = 0
  // 深度按 5m 分桶、航速只分「动 / 静」，避免微小抖动触发播报
  const digest = [
    props.mode,
    Math.round(props.hud.depthM / 5),
    props.hud.tierIndex,
    props.hud.speedKn > 0 ? 1 : 0,
    props.hud.lockedId ? 1 : 0,
    props.known ? 1 : 0,
  ].join('|')
  if (digest === lastDigest) return
  lastDigest = digest
  liveText.value = compose()
}

watch(
  () => [props.mode, props.hud.depthM, props.hud.tierIndex, props.hud.speedKn, props.hud.lockedId, props.known],
  () => {
    if (!announceTimer) announceTimer = window.setTimeout(flush, ANNOUNCE_INTERVAL)
  },
  { immediate: true },
)

onBeforeUnmount(() => {
  if (announceTimer) window.clearTimeout(announceTimer)
})
</script>

<template>
  <section class="berg-cluster berg-frame" :class="`is-${mode}`">
    <div class="berg-cluster-body">
      <BergTierLadder
        :tier-index="hud.tierIndex"
        :tier-order="tierOrder"
        :underwater="hud.underwater ?? (mode === 'dive' ? 1 : 0)"
        :known="known"
      />

      <div class="berg-cluster-main">
        <BergCompassTape :heading="hud.headingDeg ?? null" :known="known" />

        <div class="berg-cluster-readouts">
          <div class="berg-cell">
            <span class="berg-label">{{ t('hudDepth') }}</span>
            <span class="berg-readout">{{ hud.depthM }}<span class="berg-unit">m</span></span>
          </div>
          <div class="berg-cell">
            <span class="berg-label">{{ t('hudSpeed') }}</span>
            <span class="berg-readout">{{ hud.speedKn }}<span class="berg-unit">kn</span></span>
          </div>
        </div>
      </div>
    </div>

    <p class="berg-sr-only" role="status" aria-live="polite" aria-atomic="true">{{ liveText }}</p>
  </section>
</template>

<style scoped>
.berg-cluster {
  position: absolute;
  left: calc(var(--berg-space-4) + env(safe-area-inset-left, 0px));
  bottom: calc(var(--berg-space-4) + env(safe-area-inset-bottom, 0px));
  z-index: 11;
  width: calc(var(--berg-readout) * 17);
  max-width: calc(100vw - var(--berg-space-4) * 2);
  transition: opacity var(--berg-dur-base) var(--berg-ease);
}

.berg-cluster-body {
  display: flex;
  align-items: stretch;
  gap: var(--berg-space-4);
}

.berg-cluster-main {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: var(--berg-space-3);
}

.berg-cluster-readouts {
  display: flex;
  gap: var(--berg-space-4);
}

.berg-cell {
  display: flex;
  flex-direction: column;
  gap: var(--berg-space-1);
  min-width: 0;
  transition: opacity var(--berg-dur-base) var(--berg-ease);
}

/* 读数权重：cruise 以方位 + 层为主，dive 以深度 + 航速为主 */
.berg-cluster.is-cruise .berg-cell {
  opacity: 0.5;
}

.berg-cluster.is-dive :deep(.berg-compass) {
  opacity: 0.55;
}

.berg-cluster.is-dive :deep(.berg-ladder) {
  opacity: 0.8;
}

.berg-cluster.is-dive :deep(.berg-ladder-row.is-current) {
  opacity: 1;
}
</style>

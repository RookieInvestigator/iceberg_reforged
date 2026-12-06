<script setup lang="ts">
/**
 * 罗盘方位刻度带：heading 由引擎 HUD 给出（约 8Hz）。
 *
 * 刻度带是静态的 -180°..540°（覆盖 ±90° 可视窗 + 环绕），位置变化只靠一条 transform，
 * 8Hz 更新也不会触发 DOM 重建；未知方位（引擎尚未上报）时读数显示「—」而不是编造数值。
 */
import { computed } from 'vue'
import { useI18n } from '../../lib/useI18n'
import './berg-hud.css'

const props = defineProps<{ heading: number | null; known: boolean }>()

const { t } = useI18n()

const CARDINALS: Record<number, string> = {
  0: 'N',
  45: 'NE',
  90: 'E',
  135: 'SE',
  180: 'S',
  225: 'SW',
  270: 'W',
  315: 'NW',
}

const TICKS = (() => {
  const out: { deg: number; major: boolean; label: string }[] = []
  for (let deg = -180; deg <= 540; deg += 15) {
    const norm = ((deg % 360) + 360) % 360
    out.push({ deg, major: norm % 45 === 0, label: CARDINALS[norm] ?? '' })
  }
  return out
})()

const headingText = computed(() =>
  props.known && props.heading !== null ? `${String(Math.round(props.heading)).padStart(3, '0')}°` : '—',
)
</script>

<template>
  <div class="berg-compass" :class="{ 'is-unknown': !known }">
    <div class="berg-compass-window" aria-hidden="true">
      <div class="berg-compass-track" :style="{ '--heading': heading ?? 0 }">
        <span
          v-for="tick in TICKS"
          :key="tick.deg"
          class="berg-tick"
          :class="{ 'is-major': tick.major }"
          :style="{ '--deg': tick.deg }"
        >
          <i></i>
          <em v-if="tick.label">{{ tick.label }}</em>
        </span>
      </div>
      <!-- 当前方位指针：琥珀只表示「当前」 -->
      <span class="berg-compass-caret"></span>
    </div>

    <div class="berg-compass-foot">
      <span class="berg-label">{{ t('hudHeading') }}</span>
      <span class="berg-readout">{{ headingText }}</span>
    </div>
  </div>
</template>

<style scoped>
.berg-compass {
  display: flex;
  flex-direction: column;
  gap: var(--berg-space-2);
  min-width: 0;
  transition: opacity var(--berg-dur-base) var(--berg-ease);
}

.berg-compass-window {
  position: relative;
  height: calc(var(--berg-readout) * 1.5);
  overflow: hidden;
  /* 两端渐隐：mask 只用不透明度，不参与配色 */
  mask-image: linear-gradient(90deg, transparent 0%, black 22%, black 78%, transparent 100%);
}

.berg-compass-track {
  position: absolute;
  top: 0;
  bottom: 0;
  left: 50%;
  transform: translateX(calc(var(--heading) * var(--berg-deg) * -1));
  transition: transform var(--berg-dur-fast) var(--berg-ease);
  will-change: transform;
}

.berg-tick {
  position: absolute;
  top: 0;
  left: calc(var(--deg) * var(--berg-deg));
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--berg-space-1);
  transform: translateX(-50%);
}

.berg-tick i {
  width: var(--berg-stroke);
  height: calc(var(--berg-space-2) * 0.75);
  background-color: var(--berg-hair-strong);
}

.berg-tick.is-major i {
  height: var(--berg-space-2);
  background-color: var(--berg-iceMid);
}

.berg-tick em {
  font-style: normal;
  font-family: var(--berg-font-mono);
  font-size: var(--berg-label);
  line-height: 1;
  color: var(--berg-ink-dim);
}

.berg-compass-caret {
  position: absolute;
  top: 0;
  bottom: 0;
  left: 50%;
  width: calc(var(--berg-stroke) * 2);
  background-color: var(--berg-amber);
  transform: translateX(-50%);
}

.berg-compass.is-unknown .berg-compass-caret {
  opacity: 0.35;
}

.berg-compass-foot {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--berg-space-2);
}
</style>

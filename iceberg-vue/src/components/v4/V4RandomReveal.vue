<script setup lang="ts">
import { computed } from 'vue'
import { ArrowDown, ArrowUp, Sparkles } from '@lucide/vue'
import { tierDisplayName } from '../../lib/iceberg/tierDisplay'
import { useI18n } from '../../lib/useI18n'

const { t } = useI18n()

export interface V4RevealState {
  phase: 'idle' | 'travel' | 'focus' | 'fade'
  direction: 'up' | 'down' | 'stay'
  spotRect: { left: number; top: number; width: number; height: number } | null
  accentColor: string
  tier: string
  category: string
}

const props = defineProps<{
  state: V4RevealState
}>()

const emit = defineEmits<{
  abort: []
  confirm: []
}>()

const isVisible = computed(() => props.state.phase !== 'idle')
const isTravel = computed(() => props.state.phase === 'travel')
const isFocus = computed(() => (props.state.phase === 'focus' || props.state.phase === 'fade') && Boolean(props.state.spotRect))
const isFade = computed(() => props.state.phase === 'fade')

const accent = computed(() => props.state.accentColor || '#ff8c3a')
const tierLabel = computed(() => (props.state.tier ? tierDisplayName(props.state.tier) : ''))

const travelVerb = computed(() => {
  if (props.state.direction === 'up') return t('v4RevealUp')
  if (props.state.direction === 'down') return t('v4RevealDown')
  return t('v4RevealFocus')
})

const spotMeta = computed(() => {
  const parts: string[] = []
  if (tierLabel.value) parts.push(tierLabel.value)
  if (props.state.category) parts.push(props.state.category)
  return parts.join(' · ')
})

const PAD_X = 14
const PAD_Y = 8

const veilStyle = computed(() => {
  const r = props.state.spotRect
  if (!r) return {}
  const cx = Math.round(r.left + r.width / 2)
  const cy = Math.round(r.top + r.height / 2)
  const rx = Math.round(Math.max(180, r.width * 0.95 + 110))
  const ry = Math.round(Math.max(96, r.height * 1.9 + 58))
  return {
    '--cx': `${cx}px`,
    '--cy': `${cy}px`,
    '--rx': `${rx}px`,
    '--ry': `${ry}px`,
    '--spot-c': accent.value,
  }
})

const frameStyle = computed(() => {
  const r = props.state.spotRect
  if (!r) return {}
  return {
    left: `${Math.round(r.left - PAD_X)}px`,
    top: `${Math.round(r.top - PAD_Y)}px`,
    width: `${Math.round(r.width + PAD_X * 2)}px`,
    height: `${Math.round(r.height + PAD_Y * 2)}px`,
    '--spot-c': accent.value,
  }
})

const captionBelow = computed(() => {
  const r = props.state.spotRect
  if (!r) return true
  return r.top < 78
})

function onOverlayClick() {
  if (props.state.phase === 'focus') emit('confirm')
  else emit('abort')
}
</script>

<template>
  <Teleport to="body">
    <Transition name="v4rev">
      <div
        v-if="isVisible"
        class="v4rev"
        :class="{
          'is-travel': isTravel,
          'is-focus': isFocus,
          'is-fade': isFade,
        }"
        aria-hidden="true"
        @click="onOverlayClick"
      >
        <!-- 阶段 1：完全不遮挡词条墙，顶部浮现轻盈航标提示目的地与方向 -->
        <Transition name="v4rev-nav">
          <div v-if="isTravel" class="v4rev-beacon" :style="{ '--spot-c': accent }">
            <span class="v4rev-beacon-icon">
              <ArrowUp v-if="state.direction === 'up'" :size="12" :stroke-width="2.2" />
              <ArrowDown v-else-if="state.direction === 'down'" :size="12" :stroke-width="2.2" />
              <Sparkles v-else :size="11" :stroke-width="2" />
            </span>
            <span class="v4rev-beacon-verb">{{ travelVerb }}</span>
            <span v-if="tierLabel" class="v4rev-beacon-tier">{{ tierLabel }}</span>
            <span v-if="state.category" class="v4rev-beacon-sep">·</span>
            <span v-if="state.category" class="v4rev-beacon-cat">
              <span class="v4rev-dot" />
              <span>{{ state.category }}</span>
            </span>
          </div>
        </Transition>

        <!-- 阶段 2：柔和光学景深径向暗晕，自然把视线聚焦到词条本身 -->
        <div v-if="isFocus" class="v4rev-veil" :style="veilStyle" />

        <!-- 阶段 2：极简编辑级高亮框 + 中心向外展开的底线 + 轻盈分类角标 -->
        <div v-if="isFocus" class="v4rev-frame" :style="frameStyle">
          <div class="v4rev-halo" />
          <div class="v4rev-contour" />
          <div class="v4rev-rule" />
          <div
            v-if="spotMeta"
            class="v4rev-tag"
            :class="{ 'is-below': captionBelow }"
          >
            <span class="v4rev-dot" />
            <span>{{ spotMeta }}</span>
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.v4rev {
  position: fixed;
  inset: 0;
  z-index: 99980;
  cursor: pointer;
  overflow: hidden;
  user-select: none;
  pointer-events: auto;
}
.v4rev.is-fade {
  pointer-events: none;
}

.v4rev-enter-active {
  transition: opacity 200ms cubic-bezier(0.16, 1, 0.3, 1);
}
.v4rev-leave-active {
  transition: opacity 240ms cubic-bezier(0.16, 1, 0.3, 1);
  pointer-events: none;
}
.v4rev-enter-from,
.v4rev-leave-to {
  opacity: 0;
}

/* ── 阶段 1：顶部轻盈目的地航标（零中央遮挡） ── */
.v4rev-beacon {
  position: fixed;
  top: max(18px, env(safe-area-inset-top, 0px));
  left: 50%;
  transform: translate3d(-50%, 0, 0);
  display: inline-flex;
  align-items: center;
  gap: 0.42rem;
  padding: 6px 14px 6px 11px;
  border-radius: 999px;
  background: rgba(12, 16, 24, 0.72);
  backdrop-filter: blur(18px) saturate(140%);
  -webkit-backdrop-filter: blur(18px) saturate(140%);
  border: 1px solid rgba(255, 255, 255, 0.14);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.12),
    0 10px 28px rgba(0, 0, 0, 0.34);
  color: rgba(244, 247, 252, 0.92);
  font-size: 12px;
  font-weight: 500;
  line-height: 1.2;
  letter-spacing: 0.02em;
  white-space: nowrap;
  pointer-events: none;
}

.v4rev-nav-enter-active {
  transition: opacity 220ms cubic-bezier(0.16, 1, 0.3, 1), transform 280ms cubic-bezier(0.16, 1, 0.3, 1);
}
.v4rev-nav-leave-active {
  transition: opacity 160ms ease-out, transform 180ms ease-out;
}
.v4rev-nav-enter-from {
  opacity: 0;
  transform: translate3d(-50%, -10px, 0) scale(0.96);
}
.v4rev-nav-leave-to {
  opacity: 0;
  transform: translate3d(-50%, -6px, 0) scale(0.97);
}

.v4rev-beacon-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: color-mix(in srgb, var(--spot-c) 76%, #fff);
  animation: v4rev-bob 900ms cubic-bezier(0.37, 0, 0.63, 1) infinite alternate;
}

@keyframes v4rev-bob {
  from { transform: translateY(-1px); }
  to { transform: translateY(1.5px); }
}

.v4rev-beacon-verb {
  color: rgba(255, 255, 255, 0.56);
  font-weight: 400;
}

.v4rev-beacon-tier {
  font-variant-numeric: tabular-nums;
  font-weight: 600;
  color: rgba(255, 255, 255, 0.94);
}

.v4rev-beacon-sep {
  color: rgba(255, 255, 255, 0.28);
}

.v4rev-beacon-cat {
  display: inline-flex;
  align-items: center;
  gap: 0.34rem;
  color: rgba(255, 255, 255, 0.78);
  max-width: 46vw;
  overflow: hidden;
  text-overflow: ellipsis;
}

.v4rev-dot {
  display: inline-block;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--spot-c);
  box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.18);
  flex: none;
}

/* ── 阶段 2：柔和光学径向景深暗晕（无硬边挖洞） ── */
.v4rev-veil {
  position: fixed;
  inset: 0;
  background: radial-gradient(
    ellipse var(--rx) var(--ry) at var(--cx) var(--cy),
    transparent 0%,
    transparent 24%,
    rgba(5, 8, 15, 0.22) 60%,
    rgba(4, 6, 12, 0.52) 100%
  );
  animation: v4rev-veil-in 320ms cubic-bezier(0.16, 1, 0.3, 1) both;
  transition: opacity 240ms cubic-bezier(0.16, 1, 0.3, 1);
  pointer-events: none;
}

.v4rev.is-fade .v4rev-veil {
  opacity: 0;
}

@keyframes v4rev-veil-in {
  from { opacity: 0; }
  to { opacity: 1; }
}

/* ── 阶段 2：编辑级柔光轮廓 + 中心展开底线 ── */
.v4rev-frame {
  position: fixed;
  pointer-events: none;
  animation: v4rev-frame-in 300ms cubic-bezier(0.16, 1, 0.3, 1) both;
  transition: opacity 240ms cubic-bezier(0.16, 1, 0.3, 1), transform 260ms cubic-bezier(0.16, 1, 0.3, 1);
  will-change: transform, opacity;
}

.v4rev.is-fade .v4rev-frame {
  opacity: 0;
  transform: scale(1.035);
}

@keyframes v4rev-frame-in {
  from {
    opacity: 0;
    transform: translate3d(0, 4px, 0) scale(0.97);
  }
  to {
    opacity: 1;
    transform: translate3d(0, 0, 0) scale(1);
  }
}

.v4rev-halo {
  position: absolute;
  inset: -16px -22px;
  border-radius: 26px;
  background: radial-gradient(
    ellipse at center,
    color-mix(in srgb, var(--spot-c) 22%, rgba(255, 255, 255, 0.08)) 0%,
    transparent 70%
  );
  opacity: 0.72;
}

.v4rev-contour {
  position: absolute;
  inset: 0;
  border-radius: 12px;
  background: color-mix(in srgb, var(--spot-c) 6%, rgba(255, 255, 255, 0.04));
  border: 1px solid color-mix(in srgb, var(--spot-c) 46%, rgba(255, 255, 255, 0.36));
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.16),
    0 14px 36px rgba(0, 0, 0, 0.28);
}

.v4rev-rule {
  position: absolute;
  left: 16%;
  right: 16%;
  bottom: -1px;
  height: 2px;
  border-radius: 999px;
  background: linear-gradient(
    90deg,
    transparent 0%,
    color-mix(in srgb, var(--spot-c) 76%, #fff) 24%,
    color-mix(in srgb, var(--spot-c) 76%, #fff) 76%,
    transparent 100%
  );
  transform-origin: center center;
  animation: v4rev-rule-draw 460ms cubic-bezier(0.16, 1, 0.3, 1) 70ms both;
}

@keyframes v4rev-rule-draw {
  from {
    opacity: 0;
    transform: scaleX(0.12);
  }
  to {
    opacity: 0.95;
    transform: scaleX(1);
  }
}

/* ── 极简浮标（层级 · 类别） ── */
.v4rev-tag {
  position: absolute;
  left: 50%;
  bottom: calc(100% + 12px);
  transform: translate3d(-50%, 0, 0);
  display: inline-flex;
  align-items: center;
  gap: 0.38rem;
  padding: 4px 10px;
  border-radius: 999px;
  background: rgba(12, 16, 24, 0.72);
  backdrop-filter: blur(14px) saturate(135%);
  -webkit-backdrop-filter: blur(14px) saturate(135%);
  border: 1px solid rgba(255, 255, 255, 0.14);
  box-shadow: 0 8px 22px rgba(0, 0, 0, 0.28);
  color: rgba(244, 247, 252, 0.92);
  font-size: 11.5px;
  font-weight: 500;
  line-height: 1.3;
  letter-spacing: 0.02em;
  white-space: nowrap;
  animation: v4rev-tag-in 300ms cubic-bezier(0.16, 1, 0.3, 1) 60ms both;
}

.v4rev-tag.is-below {
  bottom: auto;
  top: calc(100% + 12px);
}

@keyframes v4rev-tag-in {
  from {
    opacity: 0;
    transform: translate3d(-50%, 5px, 0);
  }
  to {
    opacity: 1;
    transform: translate3d(-50%, 0, 0);
  }
}
</style>

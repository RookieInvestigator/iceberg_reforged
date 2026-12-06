<script setup lang="ts">
/**
 * 聚焦词条卡：桌面端右下浮卡，移动端（≤640px，与核心的 NARROW_WIDTH 同断点）改为底部抽屉。
 *
 * 根元素保留 `detail-panel` 类：核心用它在聚焦飞行时测量遮挡高度做构图让位
 * （见 engine.measureCoveredHeight / cameraFlight.resolveFocusComposition）。
 */
import { computed, ref } from 'vue'
import { ExternalLink, X } from '@lucide/vue'
import type { FocusState } from '../../lib/iceberg3d/engine'
import { useI18n } from '../../lib/useI18n'
import RichText from '../ui/RichText.vue'
import './berg-hud.css'

const props = defineProps<{
  entry: FocusState | null
  tierLabel: string
  hydrating: boolean
}>()

const emit = defineEmits<{ (e: 'close'): void }>()

const { t } = useI18n()

/** 分类胶囊取词条在 3D 场景里的节点色（数据驱动，与场景里的碎片同色） */
const catColor = computed(() =>
  props.entry ? `#${props.entry.tierColor.toString(16).padStart(6, '0')}` : '',
)

// ── 移动端抽屉下拉关闭 ──
const CLOSE_THRESHOLD = 72
const drag = ref(0)
let grabStartY = 0

function onGrabStart(e: TouchEvent) {
  grabStartY = e.touches[0]?.clientY ?? 0
  drag.value = 0
}

function onGrabMove(e: TouchEvent) {
  if (!grabStartY) return
  drag.value = Math.max(0, (e.touches[0]?.clientY ?? 0) - grabStartY)
}

function onGrabEnd() {
  if (!grabStartY) return
  const shouldClose = drag.value > CLOSE_THRESHOLD
  grabStartY = 0
  drag.value = 0
  if (shouldClose) emit('close')
}
</script>

<template>
  <aside
    class="detail-panel berg-card berg-frame"
    :class="{ open: !!entry }"
    :style="drag ? { transition: 'none', transform: `translateY(${drag}px)` } : undefined"
  >
    <div
      class="berg-card-grab"
      aria-hidden="true"
      @touchstart.passive="onGrabStart"
      @touchmove.passive="onGrabMove"
      @touchend="onGrabEnd"
      @touchcancel="onGrabEnd"
    ><span></span></div>

    <transition name="berg-card-switch" mode="out-in">
      <div v-if="entry" :key="entry.item.id || entry.item.title" class="berg-card-inner">
        <header class="berg-card-head">
          <span class="berg-label">{{ t('hudTier') }} · {{ tierLabel }}</span>
          <button type="button" class="berg-icon-btn" :aria-label="t('close')" @click="emit('close')">
            <X :size="14" :stroke-width="2" aria-hidden="true" />
          </button>
        </header>

        <h2 class="berg-card-title"><MirrorText :text="entry.item.title" /></h2>

        <div v-if="entry.item.category || entry.item.tags?.length" class="berg-card-meta">
          <span v-if="entry.item.category" class="berg-capsule is-cat" :style="{ '--cat': catColor }">
            {{ entry.item.category }}
          </span>
          <span v-for="tag in entry.item.tags" :key="tag" class="berg-capsule">#{{ tag }}</span>
        </div>

        <div class="berg-card-desc">
          <RichText v-if="entry.item.desc" :text="entry.item.desc" />
          <p v-else-if="hydrating" class="berg-card-note" role="status" aria-live="polite">
            {{ t('loadingEntryDesc') }}
          </p>
          <p v-else class="berg-card-note">{{ t('noDescription') }}</p>
        </div>

        <a
          v-if="entry.item.link"
          class="berg-btn is-primary"
          :href="entry.item.link"
          target="_blank"
          rel="noopener"
        >
          <ExternalLink :size="12" :stroke-width="2" aria-hidden="true" />
          {{ t('openLinkShort') }}
        </a>
      </div>
    </transition>
  </aside>
</template>

<style scoped>
.berg-card {
  position: absolute;
  right: calc(var(--berg-space-4) + env(safe-area-inset-right, 0px));
  bottom: calc(var(--berg-space-4) + env(safe-area-inset-bottom, 0px));
  z-index: 20;
  display: flex;
  flex-direction: column;
  width: calc(var(--berg-readout) * 18);
  max-width: calc(100vw - var(--berg-space-4) * 2);
  max-height: calc(100vh - var(--berg-space-6) * 4);
  transform: translateY(calc(100% + var(--berg-space-6)));
  opacity: 0;
  pointer-events: none;
  transition:
    transform var(--berg-dur-base) var(--berg-ease),
    opacity var(--berg-dur-base) var(--berg-ease);
}

.berg-card.open {
  transform: translateY(0);
  opacity: 1;
  pointer-events: auto;
}

.berg-card-inner {
  display: flex;
  flex-direction: column;
  gap: var(--berg-space-3);
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
}

.berg-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--berg-space-2);
}

.berg-card-title {
  margin: 0;
  font-size: var(--berg-fs-title);
  font-weight: 600;
  line-height: 1.3;
  color: var(--berg-ice);
}

.berg-card-meta {
  display: flex;
  flex-wrap: wrap;
  gap: var(--berg-space-2);
}

.berg-capsule.is-cat {
  border-color: var(--cat, var(--berg-hair-strong));
  color: var(--cat, var(--berg-iceMid));
}

.berg-card-desc {
  max-height: calc(var(--berg-readout) * 9);
  overflow-y: auto;
  font-size: var(--berg-fs-body);
  line-height: 1.7;
  color: var(--berg-ink-dim);
}

.berg-card-note {
  margin: 0;
}

.berg-btn.is-primary {
  align-self: flex-start;
  border-color: var(--berg-hair-strong);
  color: var(--berg-ice);
}

.berg-card-grab {
  display: none;
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
  height: var(--berg-space-6);
  touch-action: none;
  cursor: grab;
}

.berg-card-grab span {
  width: calc(var(--berg-space-6) * 1.5);
  height: calc(var(--berg-stroke) * 2);
  border-radius: var(--berg-radius);
  background-color: var(--berg-hair-strong);
}

.berg-card-switch-enter-active,
.berg-card-switch-leave-active {
  transition: opacity var(--berg-dur-fast) var(--berg-ease);
}

.berg-card-switch-enter-from,
.berg-card-switch-leave-to {
  opacity: 0;
}

/* 移动端：底部抽屉（断点与核心 NARROW_WIDTH 一致，核心据此把聚焦目标上移到可见区中心） */
@media (max-width: 640px) {
  .berg-card {
    left: 0;
    right: 0;
    bottom: 0;
    width: auto;
    max-width: none;
    max-height: 70vh;
    max-height: 70dvh;
    border-radius: var(--berg-radius) var(--berg-radius) 0 0;
    padding-bottom: calc(var(--berg-pad-y) + env(safe-area-inset-bottom, 0px));
    opacity: 1;
    transform: translateY(100%);
    transition: transform var(--berg-dur-base) var(--berg-ease);
  }

  .berg-card.open {
    transform: translateY(0);
  }

  .berg-card-grab {
    display: flex;
  }
}
</style>

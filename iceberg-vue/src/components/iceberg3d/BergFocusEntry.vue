<script setup lang="ts">
/**
 * 右下 · 聚焦词条：无卡片。
 *
 * 标题（--berg-fs-title / 600）+ 一行元信息（层 · 分类 · 标签）+ 一个细线按钮「打开」。
 * 「打开」展开词条详情（RichText）与主链接；默认只占一行，不遮挡主体。
 * 出现时从右侧滑入并淡入，三个元素按 --berg-stagger 错峰；全部是 CSS 过渡，
 * 快速来回切换随时可被打断（没有 out-in、没有定时器）。
 *
 * 根元素保留 `detail-panel` 类：核心用它在聚焦飞行时测量遮挡高度做构图让位
 * （见 engine.measureCoveredHeight / cameraFlight.resolveFocusComposition）。
 */
import { computed, ref, watch } from 'vue'
import type { FocusState } from '../../lib/iceberg3d/engine'
import { useI18n } from '../../lib/useI18n'
import RichText from '../ui/RichText.vue'
import './berg-hud.css'

const props = defineProps<{
  entry: FocusState | null
  tierLabel: string
  hydrating: boolean
}>()

const { t } = useI18n()

/** 关闭过渡期间保留上一条内容，元素不卸载（保证可打断） */
const shown = ref<FocusState | null>(props.entry)
const expanded = ref(false)

watch(
  () => props.entry,
  (entry) => {
    if (entry) shown.value = entry
  },
)

const open = computed(() => !!props.entry)

const meta = computed(() => {
  const item = shown.value?.item
  if (!item) return ''
  const parts: string[] = []
  if (props.tierLabel) parts.push(props.tierLabel)
  if (item.category) parts.push(item.category)
  for (const tag of item.tags ?? []) parts.push(`#${tag}`)
  return parts.join(' · ')
})
</script>

<template>
  <aside class="detail-panel berg-entry" :class="{ 'is-open': open }">
    <template v-if="shown">
      <div class="berg-entry-main">
        <h2 class="berg-entry-title"><MirrorText :text="shown.item.title" /></h2>
        <p class="berg-entry-meta">{{ meta }}</p>
        <button
          type="button"
          class="berg-line-btn berg-entry-open"
          :aria-expanded="expanded"
          aria-controls="berg-entry-detail"
          @click="expanded = !expanded"
        >
          {{ expanded ? t('foldEntry') : t('openEntry') }}
        </button>
      </div>

      <div v-if="expanded" id="berg-entry-detail" class="berg-entry-detail">
        <RichText v-if="shown.item.desc" :text="shown.item.desc" />
        <p v-else-if="hydrating" role="status" aria-live="polite">{{ t('loadingEntryDesc') }}</p>
        <p v-else>{{ t('noDescription') }}</p>

        <a
          v-if="shown.item.link"
          class="berg-line-btn berg-entry-link"
          :href="shown.item.link"
          target="_blank"
          rel="noopener"
        >
          {{ t('openLinkShort') }}
        </a>
      </div>
    </template>
  </aside>
</template>

<style scoped>
.berg-entry {
  position: absolute;
  right: calc(var(--berg-pad) + env(safe-area-inset-right, 0px));
  bottom: calc(var(--berg-pad) + env(safe-area-inset-bottom, 0px));
  z-index: 20;
  display: flex;
  flex-direction: column;
  gap: var(--berg-space-3);
  width: calc(var(--berg-fs-title) * 9);
  max-width: calc(100vw - var(--berg-pad) * 2);
  /* 关闭后仍占位但不可见 / 不可点；visibility 延迟到过渡结束再切 */
  visibility: hidden;
  pointer-events: none;
  transition: visibility 0s linear var(--berg-dur-base);
}

.berg-entry.is-open {
  visibility: visible;
  pointer-events: auto;
  transition: visibility 0s linear 0s;
}

/* 标题 / 元信息 / 按钮：从右侧滑入 + 淡入，按 --berg-stagger 错峰 */
.berg-entry-title,
.berg-entry-meta,
.berg-entry-open {
  opacity: 0;
  transform: translateX(var(--berg-gap));
  transition:
    opacity var(--berg-dur-base) var(--berg-ease),
    transform var(--berg-dur-base) var(--berg-ease);
}

.berg-entry.is-open .berg-entry-title,
.berg-entry.is-open .berg-entry-meta,
.berg-entry.is-open .berg-entry-open {
  opacity: 1;
  transform: none;
}

.berg-entry.is-open .berg-entry-meta {
  transition-delay: var(--berg-stagger);
}

.berg-entry.is-open .berg-entry-open {
  transition-delay: calc(var(--berg-stagger) * 2);
}

.berg-entry-main {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--berg-space-2);
  min-width: 0;
}

.berg-entry-title {
  margin: 0;
  font-size: var(--berg-fs-title);
  font-weight: 600;
  line-height: 1.25;
  letter-spacing: var(--berg-track-title);
  color: var(--berg-ink);
  overflow-wrap: anywhere;
}

.berg-entry-meta {
  margin: 0;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--berg-fs-label);
  line-height: 1.4;
  letter-spacing: var(--berg-track-label);
  color: var(--berg-ink-dim);
}

/* 详情：只用一条发丝线分隔，无卡片无底色 */
.berg-entry-detail {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--berg-space-3);
  max-height: calc(var(--berg-fs-readout) * 12);
  padding-top: var(--berg-space-3);
  border-top: var(--berg-hair) solid var(--berg-hairStrong);
  overflow-y: auto;
  overscroll-behavior: contain;
  font-size: var(--berg-fs-readout);
  line-height: 1.7;
  color: var(--berg-ink-dim);
}

.berg-entry-detail p {
  margin: 0;
}

.berg-entry-link {
  flex: 0 0 auto;
}

/* 移动端（≤640px，与核心 NARROW_WIDTH 同断点）：底部一行，详情向上展开 */
@media (max-width: 640px) {
  .berg-entry {
    left: calc(var(--berg-pad) + env(safe-area-inset-left, 0px));
    right: calc(var(--berg-pad) + env(safe-area-inset-right, 0px));
    width: auto;
    max-width: none;
    flex-direction: column-reverse;
  }

  .berg-entry-main {
    flex-direction: row;
    align-items: center;
    gap: var(--berg-space-3);
  }

  .berg-entry-title {
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: var(--berg-fs-readout);
  }

  .berg-entry-meta {
    display: none;
  }

  .berg-entry-open {
    flex: 0 0 auto;
  }
}
</style>

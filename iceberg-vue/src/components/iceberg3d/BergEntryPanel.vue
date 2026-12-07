<script setup lang="ts">
/**
 * 3D 冰山 · 详情面板（右侧 / 移动端底部）。
 *
 * 复用站点成熟的词条详情组件：`EntryBody`（徽章行 + 正文 + 参考链接 + 推荐书目 + 关联词条）
 * 与 `EntryActions`（收藏 / 评论 / 点赞 / 复制 / 纠错 / 上一条下一条），交互状态由
 * `useEntryInteractions` 单实例提供 —— 3D 页不另写一套详情。
 *
 * 面板本身只是一块毛玻璃：标题（点按复制）+ 关闭 + 关联词条（来自构建期的语义图，
 * 点按即在 3D 里飞过去）+ 复用组件。
 *
 * 根元素保留 `detail-panel` 类：引擎用它在聚焦飞行时测量遮挡高度做构图让位
 * （见 engine.measureCoveredHeight / cameraFlight.resolveFocusComposition）。
 */
import { computed, provide, ref, toRef, watch } from 'vue'
import { ArrowUpRight, X } from '@lucide/vue'
import type { EntryView } from '../../lib/iceberg/entryView'
import { ENTRY_IA_KEY } from '../../lib/injectionKeys'
import { useEntryInteractions } from '../../lib/useEntryInteractions'
import { v2DetailSurface } from '../../lib/v3/store'
import { useI18n } from '../../lib/useI18n'
import EntryActions from '../items/EntryActions.vue'
import EntryBody from '../items/EntryBody.vue'
import EntrySearchButton from '../items/EntrySearchButton.vue'
import MirrorText from '../ui/MirrorText.vue'

const props = defineProps<{
  /** 当前聚焦词条；null = 收起 */
  view: EntryView | null
  /** 3D 邻域里的关联词条（点按在 3D 里飞过去） */
  neighbors: Array<{ id: string; title: string }>
  hydrating: boolean
}>()

const emit = defineEmits<{
  close: []
  navigate: [id: string]
}>()

const { t } = useI18n()
const surf = v2DetailSurface

/** 关闭过渡期间保留上一条内容，元素不卸载（保证可打断） */
const shown = ref<EntryView | null>(props.view)
watch(
  () => props.view,
  (view) => {
    if (view) shown.value = view
  },
)
const open = computed(() => !!props.view)

// 单实例交互状态（点赞 / 评论 / 收藏 / 复制），经 ENTRY_IA_KEY 下发至 EntryBody / EntryActions
const itemId = toRef(() => shown.value?.id)
const ia = useEntryInteractions(itemId)
provide(ENTRY_IA_KEY, ia)
const { titleCopied, copyTitle } = ia

const bodyRef = ref<HTMLElement | null>(null)
const commentSectionEl = ref<HTMLElement | null>(null)
function setCommentEl(el: HTMLElement | null) {
  commentSectionEl.value = el
}

// 切词条滚回顶部
watch(
  () => shown.value?.id,
  (id, prev) => {
    if (id && prev && id !== prev && bodyRef.value) bodyRef.value.scrollTop = 0
  },
)
</script>

<template>
  <aside
    class="detail-panel berg-entry"
    :class="[`is-${surf}`, { 'is-open': open }]"
    :aria-hidden="!open"
    :inert="!open || undefined"
  >
    <template v-if="shown">
      <header class="berg-entry-head">
        <button
          type="button"
          class="berg-entry-title-btn"
          :aria-label="titleCopied ? t('titleCopied') : t('copyTitle')"
          :title="titleCopied ? t('titleCopied') : t('copyTitle')"
          @click="copyTitle(shown.title)"
        >
          <h2 class="berg-entry-title">
            <MirrorText :text="titleCopied ? t('titleCopied') : shown.title" />
          </h2>
        </button>

        <div class="berg-entry-head-actions">
          <EntrySearchButton :title="shown.title" />
          <button type="button" class="berg-entry-x" :aria-label="t('close')" @click="emit('close')">
            <X :size="16" :stroke-width="2" />
          </button>
        </div>
      </header>

      <div ref="bodyRef" class="berg-entry-body no-scrollbar">
        <EntryBody :item="shown" :hydrating="hydrating" @navigate="({ id }) => emit('navigate', id)" @comment-el="setCommentEl" />

        <!-- 3D 邻域：来自构建期语义图，点按在场景里飞过去 -->
        <section v-if="neighbors.length" class="berg-entry-neighbors">
          <h3 class="berg-entry-sec-title">{{ t('wordsConnectedStars') }}</h3>
          <ul class="berg-entry-neighbor-list">
            <li v-for="nb in neighbors" :key="nb.id">
              <button type="button" class="berg-entry-neighbor" @click="emit('navigate', nb.id)">
                <span class="berg-entry-neighbor-title"><MirrorText :text="nb.title" /></span>
                <ArrowUpRight :size="12" :stroke-width="2" aria-hidden="true" />
              </button>
            </li>
          </ul>
        </section>
      </div>

      <footer class="berg-entry-foot">
        <EntryActions :item="shown" @navigate="({ id }) => emit('navigate', id)" />
      </footer>
    </template>
  </aside>
</template>

<style scoped>
.berg-entry {
  position: absolute;
  top: 4.5rem;
  right: calc(1.1rem + env(safe-area-inset-right, 0px));
  bottom: calc(1.1rem + env(safe-area-inset-bottom, 0px));
  z-index: 18;
  display: flex;
  flex-direction: column;
  width: min(23rem, calc(100vw - 2.2rem));
  border: 1px solid var(--white-08);
  border-radius: var(--radius-xl);
  background: var(--v2-surface);
  backdrop-filter: blur(var(--v2-blur));
  -webkit-backdrop-filter: blur(var(--v2-blur));
  box-shadow: var(--v2-shadow-sm);
  overflow: hidden;
  /* 关闭后仍占位但不可见 / 不可点；visibility 延迟到过渡结束再切 */
  visibility: hidden;
  opacity: 0;
  transform: translateX(1rem);
  pointer-events: none;
  transition:
    opacity 0.22s var(--ease-out),
    transform 0.26s var(--ease-out),
    visibility 0s linear 0.26s;
}

.berg-entry.is-open {
  visibility: visible;
  opacity: 1;
  transform: none;
  pointer-events: auto;
  transition:
    opacity 0.22s var(--ease-out),
    transform 0.26s var(--ease-out),
    visibility 0s linear 0s;
}

.berg-entry-head {
  flex: none;
  display: flex;
  align-items: flex-start;
  gap: 0.5rem;
  padding: 0.85rem 0.9rem 0.7rem 1rem;
  border-bottom: 1px solid var(--white-06);
}

.berg-entry-title-btn {
  flex: 1;
  min-width: 0;
  padding: 0;
  border: none;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: opacity 0.14s var(--ease-out);
}

.berg-entry-title-btn:hover {
  opacity: 0.78;
}

.berg-entry-title {
  margin: 0;
  font-size: 1.05rem;
  font-weight: 700;
  line-height: 1.38;
  letter-spacing: 0.01em;
  color: var(--color-text-primary);
  overflow-wrap: anywhere;
}

.berg-entry-head-actions {
  flex: none;
  display: flex;
  align-items: center;
  gap: 0.15rem;
  margin: -0.2rem -0.25rem 0 0;
}

.berg-entry-x {
  display: grid;
  place-items: center;
  width: 1.9rem;
  height: 1.9rem;
  padding: 0;
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--white-45);
  cursor: pointer;
  transition: color 0.14s var(--ease-out), background-color 0.14s var(--ease-out);
}

.berg-entry-x:hover {
  color: var(--white-90);
  background: var(--white-06);
}

.berg-entry-body {
  flex: 1;
  min-height: 0;
  overflow-x: hidden;
  overflow-y: auto;
  overscroll-behavior: contain;
  -webkit-overflow-scrolling: touch;
  padding: 0.8rem 1rem 0.9rem;
}

.berg-entry-neighbors {
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
  margin-top: 0.85rem;
  padding-top: 0.7rem;
  border-top: 1px solid var(--white-05);
}

.berg-entry-sec-title {
  margin: 0;
  font-size: var(--font-tiny);
  font-weight: 500;
  letter-spacing: 0.06em;
  color: var(--white-38);
}

.berg-entry-neighbor-list {
  display: flex;
  flex-direction: column;
  gap: 0.1rem;
  margin: 0;
  padding: 0;
  list-style: none;
}

.berg-entry-neighbor {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.4rem;
  width: 100%;
  padding: 0.32rem 0.4rem;
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--white-72);
  font: inherit;
  font-size: var(--font-xs);
  text-align: left;
  cursor: pointer;
  transition: color 0.14s var(--ease-out), background-color 0.14s var(--ease-out);
}

.berg-entry-neighbor:hover {
  color: var(--color-accent-soft);
  background: var(--white-05);
}

.berg-entry-neighbor-title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.berg-entry-foot {
  flex: none;
  padding: 0.5rem 0.8rem;
  border-top: 1px solid var(--white-06);
}

/* 移动端：底部抽屉（与桌面同一套内容，只是锚点不同） */
@media (max-width: 720px) {
  .berg-entry {
    top: auto;
    left: calc(0.6rem + env(safe-area-inset-left, 0px));
    right: calc(0.6rem + env(safe-area-inset-right, 0px));
    bottom: calc(0.6rem + env(safe-area-inset-bottom, 0px));
    width: auto;
    max-height: 68vh;
    border-radius: var(--radius-xl);
    transform: translateY(1rem);
  }

  .berg-entry-foot {
    padding-bottom: calc(0.5rem + env(safe-area-inset-bottom, 0px));
  }
}
</style>

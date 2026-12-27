<script setup lang="ts">
/**
 * 3D 冰山 · 第三幕无边界阅读流。
 *
 * 右侧（宽屏）或下侧（窄屏）直接在渐变天幕上呈递核心内容：
 * 层级、类别、标签、正文描述、参考链接与互动页脚；
 * 以克制的排版阶梯、上下淡出滚动遮罩、微距链接反馈与段落级联入场塑造极简阅读质感。
 */
import { computed, inject, provide, ref, toRef, watch } from 'vue'
import { useRoute } from 'vue-router'
import { ArrowUpRight } from '@lucide/vue'
import { isSafeHttpUrl } from '../../lib/data'
import { handbookLink, termTip } from '../../lib/handbook'
import { pickLinks } from '../../lib/iceberg/entryLinks'
import type { EntryView } from '../../lib/iceberg/entryView'
import { extraBadges } from '../../lib/iceberg/extraCategories'
import { tierDisplayName } from '../../lib/iceberg/tierDisplay'
import type { ReadingRecord } from '../../lib/iceberg/appendix'
import {
  CATEGORY_COLORS_KEY,
  DEFAULT_COLOR_KEY,
  ENTRY_IA_KEY,
  READING_MAP_KEY,
  REFERENCES_MAP_KEY,
  type ReferenceLink,
} from '../../lib/injectionKeys'
import { linkDisplay } from '../../lib/sourceLabel'
import { useEntryInteractions } from '../../lib/useEntryInteractions'
import { useI18n } from '../../lib/useI18n'
import type { BergReadingLayout } from '../../lib/iceberg3d/engine'
import CommentPanel from '../items/CommentPanel.vue'
import EntryActions from '../items/EntryActions.vue'
import EntryMarks from '../items/EntryMarks.vue'
import TipBubble from '../ui/TipBubble.vue'
import RichText from '../ui/RichText.vue'

const props = defineProps<{
  view: EntryView | null
  hydrating: boolean
  layout?: BergReadingLayout
}>()

const isShowcase = computed(() => props.layout === 'showcase')

const emit = defineEmits<{
  navigate: [id: string]
}>()

const route = useRoute()
const { t } = useI18n()

const categoryColors = inject(CATEGORY_COLORS_KEY, {} as Record<string, string>)
const defaultColor = inject(DEFAULT_COLOR_KEY, '#FFFFFF')
const refsMap = inject(REFERENCES_MAP_KEY, new Map<string, ReferenceLink[]>())
const readingMap = inject(READING_MAP_KEY, new Map<string, ReadingRecord[]>())

const shown = ref<EntryView | null>(props.view)
watch(
  () => props.view,
  (view) => {
    if (view) shown.value = view
  },
)
const open = computed(() => !!props.view)

const tierLabel = computed(() => {
  if (!shown.value?.tier) return ''
  return tierDisplayName(shown.value.tier) || shown.value.tier
})

const secondaryCategories = computed(() =>
  shown.value ? extraBadges(shown.value, categoryColors, defaultColor || '#FFFFFF') : [],
)

const handbookFrom = computed(() => {
  if (route.path === '/') return 'v3'
  if (route.path.startsWith('/stars')) return 'stars'
  return undefined
})

const displayLinks = computed(() => {
  if (!shown.value) return [] as Array<{ url: string; name: string; host: string; showHost: boolean }>
  const picked = pickLinks(shown.value.link, refsMap.get(shown.value.id) || shown.value.references)
  const out: Array<{ url: string; name: string; host: string; showHost: boolean }> = []
  const seen = new Set<string>()
  const push = (label: string | undefined, rawUrl: string | undefined) => {
    const url = (rawUrl || '').trim()
    if (!url || !isSafeHttpUrl(url) || seen.has(url)) return
    seen.add(url)
    out.push({ url, ...linkDisplay(label, url) })
  }
  if (picked.main) push(picked.main.label, picked.main.url)
  for (const r of picked.refs) push(r.label, r.url)
  return out
})

const readings = computed(() => (shown.value ? readingMap.get(shown.value.id) || [] : []))

const itemId = toRef(() => shown.value?.id)
const ia = useEntryInteractions(itemId)
provide(ENTRY_IA_KEY, ia)
const { commentsOpen } = ia

const bodyRef = ref<HTMLElement | null>(null)
watch(
  () => shown.value?.id,
  (id, prev) => {
    if (id && prev && id !== prev && bodyRef.value) bodyRef.value.scrollTop = 0
  },
)

function scrollBy(deltaY: number) {
  bodyRef.value?.scrollBy({ top: deltaY, behavior: 'smooth' })
}

function scrollToEdge(edge: 'top' | 'bottom') {
  const el = bodyRef.value
  if (!el) return
  el.scrollTo({ top: edge === 'top' ? 0 : el.scrollHeight, behavior: 'smooth' })
}

function toggleFav() {
  if (shown.value?.id) ia.toggleFav(shown.value.id)
}

function toggleLike() {
  if (ia.supabaseReady && !ia.updatingLike.value) void ia.toggleItemLike()
}

function toggleComments() {
  if (ia.supabaseReady) ia.openComments()
}

function copyLink() {
  if (shown.value?.id) void ia.copyShareLink(shown.value.id)
}

defineExpose({
  scrollBy,
  scrollToEdge,
  toggleFav,
  toggleLike,
  toggleComments,
  copyLink,
})
</script>

<template>
  <aside
    class="detail-panel berg-reading-flow"
    :class="{ 'is-open': open, 'is-showcase': isShowcase }"
    :aria-hidden="!open"
    :inert="!open || undefined"
  >
    <template v-if="shown">
      <div ref="bodyRef" class="flow-body no-scrollbar">
        <div class="flow-swap-stage">
          <Transition name="flow-swap">
            <div :key="shown.id" class="flow-inner">
            <div class="flow-meta flow-stagger-1">
              <span v-if="tierLabel" class="flow-tier">{{ tierLabel }}</span>

              <TipBubble v-if="shown.category" :text="termTip(shown.category)" truncate>
              <router-link
                :to="handbookLink('criteria', shown.category, handbookFrom)"
                class="flow-cat"
                :style="{ '--cat': shown.categoryColor || defaultColor }"
              >
                <span class="flow-cat-dot" aria-hidden="true" />
                <span>{{ shown.category }}</span>
              </router-link>
              </TipBubble>

              <TipBubble v-for="extra in secondaryCategories" :key="extra.category" :text="termTip(extra.category)" truncate>
              <router-link
                :to="handbookLink('criteria', extra.category, handbookFrom)"
                class="flow-cat"
                :style="{ '--cat': extra.color }"
              >
                <span class="flow-cat-dot" aria-hidden="true" />
                <span>{{ extra.category }}</span>
              </router-link>
              </TipBubble>

              <TipBubble v-for="tag in shown.tags || []" :key="tag" :text="termTip(tag)" truncate>
              <router-link
                :to="handbookLink('criteria', tag, handbookFrom)"
                class="flow-tag"
              >
                #{{ tag }}
              </router-link>
              </TipBubble>

              <EntryMarks v-if="!isShowcase" :itemId="shown.id" />
            </div>

            <div class="flow-prose flow-stagger-2">
              <RichText v-if="shown.desc" :text="shown.desc" />
              <p v-else-if="hydrating" class="flow-muted is-loading" role="status" aria-live="polite">
                {{ t('loadingEntryDesc') }}
              </p>
              <p v-else class="flow-muted is-empty">
                {{ t('noDescription') }}
              </p>
            </div>

            <section v-if="displayLinks.length" class="flow-section flow-stagger-3">
              <h3 class="flow-sec-label">{{ t('referenceLinks') }}</h3>
              <ul class="flow-list">
                <li v-for="lnk in displayLinks" :key="lnk.url">
                  <a :href="lnk.url" target="_blank" rel="noopener noreferrer" class="flow-row-link">
                    <span class="flow-link-name">{{ lnk.name }}</span>
                    <span v-if="lnk.showHost" class="flow-link-host">{{ lnk.host }}</span>
                    <ArrowUpRight :size="12" :stroke-width="1.75" class="flow-link-arrow" aria-hidden="true" />
                  </a>
                </li>
              </ul>
            </section>

            <section v-if="readings.length" class="flow-section flow-stagger-3">
              <h3 class="flow-sec-label">{{ t('readingSection') }}</h3>
              <ul class="flow-reading-list">
                <li v-for="(book, bi) in readings" :key="`${book.title}-${bi}`" class="flow-reading-item">
                  <div class="flow-reading-line">
                    <a
                      v-if="book.url && isSafeHttpUrl(book.url)"
                      :href="book.url"
                      target="_blank"
                      rel="noopener noreferrer"
                      class="flow-reading-title is-link"
                    >
                      <span>{{ book.title }}</span>
                      <ArrowUpRight :size="11" :stroke-width="1.75" class="flow-link-arrow" aria-hidden="true" />
                    </a>
                    <span v-else class="flow-reading-title">{{ book.title }}</span>
                    <span v-if="book.by" class="flow-reading-sub">{{ book.by }}</span>
                    <span v-if="book.at" class="flow-reading-sub">({{ book.at }})</span>
                    <span v-if="book.recommender" class="flow-reading-sub">· {{ book.recommender }} {{ t('readingRecommender') }}</span>
                  </div>
                  <p v-if="book.note" class="flow-reading-note">{{ book.note }}</p>
                </li>
              </ul>
            </section>

            <div v-if="!isShowcase && commentsOpen" class="flow-section flow-stagger-4">
              <CommentPanel :itemId="shown.id" :opened="commentsOpen" />
            </div>

            <footer v-if="!isShowcase" class="flow-foot flow-stagger-4">
              <EntryActions :item="shown" @navigate="({ id }) => emit('navigate', id)" />
            </footer>
            </div>
          </Transition>
        </div>
      </div>
    </template>
  </aside>
</template>

<style scoped>
.berg-reading-flow {
  position: absolute;
  top: calc(4.2rem + env(safe-area-inset-top, 0px));
  right: calc(clamp(1.4rem, 3.8vw, 3.6rem) + env(safe-area-inset-right, 0px));
  bottom: calc(1.8rem + env(safe-area-inset-bottom, 0px));
  z-index: 18;
  display: flex;
  flex-direction: column;
  width: min(35.5rem, 43vw);
  border: none;
  background: transparent;
  box-shadow: none;
  color: #f4f8fc;
  visibility: hidden;
  opacity: 0;
  transform: translate3d(14px, 0, 0);
  pointer-events: none;
  transition:
    opacity 0.36s cubic-bezier(0.22, 1, 0.36, 1),
    transform 0.44s cubic-bezier(0.22, 1, 0.36, 1),
    visibility 0s linear 0.44s;
}

.berg-reading-flow.is-open {
  visibility: visible;
  opacity: 1;
  transform: none;
  pointer-events: auto;
  transition:
    opacity 0.42s cubic-bezier(0.22, 1, 0.36, 1),
    transform 0.5s cubic-bezier(0.22, 1, 0.36, 1),
    visibility 0s linear 0s;
}

.berg-reading-flow.is-showcase {
  top: 66.67vh;
  left: calc(clamp(1.25rem, 3.2vw, 3rem) + env(safe-area-inset-left, 0px));
  right: calc(clamp(1.25rem, 3.2vw, 3rem) + env(safe-area-inset-right, 0px));
  bottom: calc(1.05rem + env(safe-area-inset-bottom, 0px));
  width: auto;
  transform: translate3d(0, 14px, 0);
}

.berg-reading-flow.is-showcase.is-open {
  transform: translate3d(0, 0, 0);
}

.flow-body {
  flex: 1;
  min-height: 0;
  overflow-x: hidden;
  overflow-y: auto;
  overscroll-behavior: contain;
  -webkit-overflow-scrolling: touch;
  padding: 0 0.25rem 0 0;
  display: flex;
  flex-direction: column;
  -webkit-mask-image: linear-gradient(
    to bottom,
    transparent 0%,
    #000 1.4rem,
    #000 calc(100% - 1.65rem),
    transparent 100%
  );
  mask-image: linear-gradient(
    to bottom,
    transparent 0%,
    #000 1.4rem,
    #000 calc(100% - 1.65rem),
    transparent 100%
  );
}

.berg-reading-flow.is-showcase .flow-body {
  padding: 0;
  -webkit-mask-image: linear-gradient(
    to bottom,
    transparent 0%,
    #000 0.95rem,
    #000 calc(100% - 1.25rem),
    transparent 100%
  );
  mask-image: linear-gradient(
    to bottom,
    transparent 0%,
    #000 0.95rem,
    #000 calc(100% - 1.25rem),
    transparent 100%
  );
}

.flow-swap-stage {
  position: relative;
  margin: auto 0;
  width: 100%;
}

.flow-inner {
  padding: 1.55rem 0 2rem;
  display: flex;
  flex-direction: column;
  gap: 1.75rem;
}

.berg-reading-flow.is-showcase .flow-inner {
  padding: 0.95rem 0 1.25rem;
  gap: 1.05rem;
}

.flow-stagger-1,
.flow-stagger-2,
.flow-stagger-3,
.flow-stagger-4 {
  opacity: 0;
  transform: translateY(8px);
  transition:
    opacity 0.42s cubic-bezier(0.16, 1, 0.3, 1),
    transform 0.5s cubic-bezier(0.16, 1, 0.3, 1);
}

.berg-reading-flow.is-open .flow-stagger-1 {
  opacity: 1;
  transform: none;
  transition-delay: 0.04s;
}

.berg-reading-flow.is-open .flow-stagger-2 {
  opacity: 1;
  transform: none;
  transition-delay: 0.09s;
}

.berg-reading-flow.is-open .flow-stagger-3 {
  opacity: 1;
  transform: none;
  transition-delay: 0.14s;
}

.berg-reading-flow.is-open .flow-stagger-4 {
  opacity: 1;
  transform: none;
  transition-delay: 0.18s;
}

.flow-swap-enter-active {
  will-change: opacity;
  transition: opacity 0.34s cubic-bezier(0.22, 1, 0.36, 1) 0.04s;
}

.flow-swap-leave-active {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  pointer-events: none;
  will-change: opacity;
  transition: opacity 0.2s cubic-bezier(0.22, 1, 0.36, 1);
}

.flow-swap-enter-from,
.flow-swap-leave-to {
  opacity: 0;
}

.flow-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.42rem 0.85rem;
}

.flow-tier {
  display: inline-flex;
  align-items: center;
  min-height: 1.25rem;
  font-family: inherit;
  font-size: 0.76rem;
  font-variant-numeric: tabular-nums;
  line-height: 1.25;
  letter-spacing: 0.06em;
  color: rgba(237, 242, 247, 0.56);
}

.flow-cat {
  display: inline-flex;
  align-items: center;
  min-height: 1.25rem;
  gap: 0.38rem;
  font-size: 0.76rem;
  font-weight: 500;
  line-height: 1.25;
  letter-spacing: 0.02em;
  color: rgba(244, 248, 252, 0.88);
  text-decoration: none;
  transition: color 0.16s ease;
}

.flow-cat:hover {
  color: #ffffff;
}

.flow-cat-dot {
  width: 5px;
  height: 5px;
  background: var(--cat, #ff6a06);
  flex: none;
}

.flow-tag {
  display: inline-flex;
  align-items: center;
  min-height: 1.25rem;
  font-size: 0.76rem;
  line-height: 1.25;
  color: rgba(237, 242, 247, 0.48);
  text-decoration: none;
  transition: color 0.16s ease;
}

.flow-tag:hover {
  color: rgba(248, 251, 255, 0.92);
}

.flow-meta :deep(.marks) {
  align-self: center;
}

.flow-prose {
  font-size: clamp(0.95rem, 1.04vw, 1.035rem);
  line-height: 1.96;
  letter-spacing: 0.014em;
  color: rgba(244, 248, 252, 0.91);
  font-feature-settings: 'palt' 1;
  overflow-wrap: anywhere;
}

.flow-prose :deep(.rt > * + *) {
  margin-top: 1.05em;
}

.flow-prose :deep(.rt-quote) {
  padding: 0.1em 0 0.1em 1.05em;
  border-left-color: rgba(244, 248, 252, 0.16);
  color: rgba(237, 242, 247, 0.72);
  font-size: 0.94em;
}

.flow-prose :deep(.rt a) {
  color: rgba(248, 251, 255, 0.98);
  text-decoration: underline;
  text-decoration-color: rgba(244, 248, 252, 0.28);
  text-underline-offset: 4px;
  transition: text-decoration-color 0.16s ease;
}

.flow-prose :deep(.rt a:hover) {
  text-decoration-color: rgba(255, 255, 255, 0.78);
}

.flow-muted {
  margin: 0;
  font-size: var(--font-sm);
  color: rgba(244, 248, 252, 0.5);
}

.flow-muted.is-loading {
  animation: flowPulse 1.8s ease-in-out infinite;
}

.flow-muted.is-empty {
  font-style: italic;
}

@keyframes flowPulse {
  0%, 100% { opacity: 0.45; }
  50% { opacity: 0.85; }
}

.flow-section {
  display: flex;
  flex-direction: column;
  gap: 0.6rem;
  padding-top: 0.35rem;
}

.flow-sec-label {
  margin: 0;
  font-size: 0.7rem;
  font-weight: 500;
  letter-spacing: 0.12em;
  color: rgba(237, 242, 247, 0.42);
}

.flow-list,
.flow-reading-list {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 0.32rem;
}

.flow-row-link {
  display: inline-flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 0.45rem;
  padding: 0.24rem 0;
  color: rgba(244, 248, 252, 0.82);
  font-size: 0.87rem;
  text-decoration: none;
  transition:
    color 0.16s ease,
    transform 0.24s cubic-bezier(0.16, 1, 0.3, 1);
}

.flow-row-link:hover {
  color: #ffffff;
  transform: translateX(3px);
}

.flow-link-name {
  overflow-wrap: anywhere;
}

.flow-link-host {
  font-family: var(--berg-font-mono);
  font-size: 0.69rem;
  letter-spacing: 0.03em;
  color: rgba(237, 242, 247, 0.36);
}

.flow-link-arrow {
  flex: none;
  align-self: center;
  opacity: 0.34;
  transition:
    opacity 0.16s ease,
    transform 0.24s cubic-bezier(0.16, 1, 0.3, 1);
}

.flow-row-link:hover .flow-link-arrow,
.flow-reading-title.is-link:hover .flow-link-arrow {
  opacity: 0.92;
  transform: translate(1.5px, -1.5px);
}

.flow-reading-list {
  gap: 0.72rem;
}

.flow-reading-item {
  display: flex;
  flex-direction: column;
  gap: 0.22rem;
}

.flow-reading-line {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0.42rem;
  font-size: 0.86rem;
}

.flow-reading-title {
  color: rgba(248, 251, 255, 0.92);
  text-decoration: none;
}

.flow-reading-title.is-link {
  display: inline-flex;
  align-items: baseline;
  gap: 0.22rem;
  transition: color 0.16s ease;
}

.flow-reading-title.is-link:hover {
  color: #ffffff;
}

.flow-reading-sub {
  font-size: 0.75rem;
  color: rgba(237, 242, 247, 0.48);
}

.flow-reading-note {
  margin: 0;
  font-size: 0.78rem;
  line-height: 1.68;
  color: rgba(237, 242, 247, 0.6);
}

.flow-foot {
  margin-left: -0.45rem;
  padding-top: 0.2rem;
  opacity: 0.72;
  transition: opacity 0.2s ease;
}

.flow-foot:hover,
.flow-foot:focus-within {
  opacity: 1;
}

.flow-foot :deep(.v2act-btn) {
  border: none;
  background: transparent;
}

.flow-foot :deep(.v2act-btn:hover:not(:disabled)) {
  background: rgba(255, 255, 255, 0.06);
}

.berg-reading-flow.is-showcase .flow-prose {
  font-size: clamp(0.92rem, 1vw, 1rem);
  line-height: 1.82;
}

.berg-reading-flow.is-showcase .flow-section {
  padding-top: 0.1rem;
  gap: 0.45rem;
}

@media (max-width: 760px) {
  .berg-reading-flow,
  .berg-reading-flow.is-showcase {
    top: 43vh;
    left: calc(1.2rem + env(safe-area-inset-left, 0px));
    right: calc(1.2rem + env(safe-area-inset-right, 0px));
    bottom: calc(0.9rem + env(safe-area-inset-bottom, 0px));
    width: auto;
    transform: translate3d(0, 14px, 0);
  }

  .berg-reading-flow.is-open,
  .berg-reading-flow.is-showcase.is-open {
    transform: translate3d(0, 0, 0);
  }

  .berg-reading-flow .flow-body,
  .berg-reading-flow.is-showcase .flow-body {
    padding: 0;
    -webkit-mask-image: linear-gradient(
      to bottom,
      transparent 0%,
      #000 1.25rem,
      #000 calc(100% - 1.45rem),
      transparent 100%
    );
    mask-image: linear-gradient(
      to bottom,
      transparent 0%,
      #000 1.25rem,
      #000 calc(100% - 1.45rem),
      transparent 100%
    );
  }

  .berg-reading-flow .flow-inner,
  .berg-reading-flow.is-showcase .flow-inner {
    padding: 1.05rem 0 1.45rem;
    gap: 1.3rem;
  }
}

@media (prefers-reduced-motion: reduce) {
  .flow-stagger-1,
  .flow-stagger-2,
  .flow-stagger-3,
  .flow-stagger-4,
  .flow-swap-enter-active,
  .flow-swap-leave-active {
    transition: none;
    transform: none;
  }

  .flow-muted.is-loading {
    animation: none;
  }
}
</style>

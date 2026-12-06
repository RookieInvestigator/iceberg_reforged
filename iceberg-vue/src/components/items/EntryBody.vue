<script setup lang="ts">
import { computed, inject, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { ExternalLink } from '@lucide/vue'
import handbookRaw from '../../data/handbook.md?raw'
import { isSafeHttpUrl } from '../../lib/data'
import type { ContributorRecord, ExtraRecord, ReadingRecord } from '../../lib/iceberg/appendix'
import { pickLinks } from '../../lib/iceberg/entryLinks'
import type { EntryView } from '../../lib/iceberg/entryView'
import { extraBadges } from '../../lib/iceberg/extraCategories'
import { getCriteriaDescMap, getShortMap, handbookLink, toPlainText } from '../../lib/handbook'
import {
  CATEGORY_COLORS_KEY,
  CONTRIBUTORS_MAP_KEY,
  DEFAULT_COLOR_KEY,
  ENTRY_IA_KEY,
  EXTRA_MAP_KEY,
  READING_MAP_KEY,
  REFERENCES_MAP_KEY,
  type ReferenceLink,
} from '../../lib/injectionKeys'
import { linkDisplay } from '../../lib/sourceLabel'
import { useI18n } from '../../lib/useI18n'
import CommentPanel from './CommentPanel.vue'
import EntryMarks from './EntryMarks.vue'
import MirrorText from '../ui/MirrorText.vue'
import RichText from '../ui/RichText.vue'
import TipBubble from '../ui/TipBubble.vue'

const props = defineProps<{
  item: EntryView
  layout?: 'card' | 'sheet'
  hydrating?: boolean
}>()

const emit = defineEmits<{
  navigate: [payload: { id: string; from?: string }]
  'comment-el': [el: HTMLElement | null]
}>()

const route = useRoute()
const { t } = useI18n()

const ia = inject(ENTRY_IA_KEY, null)
const categoryColors = inject(CATEGORY_COLORS_KEY, {} as Record<string, string>)
const defaultColor = inject(DEFAULT_COLOR_KEY, '#FFFFFF')
const refsMap = inject(REFERENCES_MAP_KEY, new Map<string, ReferenceLink[]>())
const readingMap = inject(READING_MAP_KEY, new Map<string, ReadingRecord[]>())
// Inject extra/contributors passively so children (EntryMarks) continue to find them when provided
inject(EXTRA_MAP_KEY, new Map<string, ExtraRecord[]>())
inject(CONTRIBUTORS_MAP_KEY, new Map<string, ContributorRecord[]>())

const shortMap = getShortMap(handbookRaw)
const criteriaDescMap = getCriteriaDescMap(handbookRaw)

function criteriaTip(term: string): string {
  const short = shortMap[term]
  if (short) return toPlainText(short).trim()
  const full = criteriaDescMap[term]
  if (!full) return ''
  const plain = toPlainText(full).trim()
  const first = plain.split(/[。！？\n]/)[0]?.trim()
  if (!first) return plain
  return plain.length > first.length && plain.startsWith(first) ? `${first}。` : plain
}

const handbookFrom = computed(() => {
  if (route.path === '/') return 'v3'
  if (route.path.startsWith('/stars')) return 'stars'
  return undefined
})

const secondaryCategories = computed(() =>
  extraBadges(props.item, categoryColors, defaultColor || '#FFFFFF'),
)

const pickedLinks = computed(() =>
  pickLinks(props.item.link, refsMap.get(props.item.id) || props.item.references),
)

const displayLinks = computed(() => {
  const out: Array<{ url: string; name: string; host: string; showHost: boolean }> = []
  const seen = new Set<string>()
  const push = (label: string | undefined, rawUrl: string | undefined) => {
    const url = (rawUrl || '').trim()
    if (!url || !isSafeHttpUrl(url) || seen.has(url)) return
    seen.add(url)
    const disp = linkDisplay(label, url)
    out.push({ url, ...disp })
  }
  if (pickedLinks.value.main) {
    push(pickedLinks.value.main.label, pickedLinks.value.main.url)
  }
  for (const r of pickedLinks.value.refs) {
    push(r.label, r.url)
  }
  return out
})

const readings = computed(() => readingMap.get(props.item.id) || [])
const commentsOpen = computed(() => Boolean(ia?.commentsOpen.value))

const commentWrap = ref<HTMLElement | null>(null)
watch(commentWrap, (el) => {
  emit('comment-el', el)
}, { immediate: true })
</script>

<template>
  <div class="v2entry-body">
    <div class="meta-row">
      <span v-if="item.tier" class="meta-item meta-chip meta-chip--tier">{{ item.tier }}</span>

      <TipBubble v-if="item.category" :text="criteriaTip(item.category)">
        <router-link
          :to="handbookLink('criteria', item.category, handbookFrom)"
          class="meta-item meta-chip meta-chip--category"
          :style="{ '--cat': item.categoryColor || defaultColor }"
        >
          <span class="meta-cat-dot" aria-hidden="true" />
          <span>{{ item.category }}</span>
        </router-link>
      </TipBubble>

      <TipBubble v-for="extra in secondaryCategories" :key="extra.category" :text="criteriaTip(extra.category)">
        <router-link
          :to="handbookLink('criteria', extra.category, handbookFrom)"
          class="meta-item meta-chip meta-chip--category"
          :style="{ '--cat': extra.color }"
        >
          <span class="meta-cat-dot" aria-hidden="true" />
          <span>{{ extra.category }}</span>
        </router-link>
      </TipBubble>

      <TipBubble v-for="tag in item.tags || []" :key="tag" :text="criteriaTip(tag)">
        <router-link
          :to="handbookLink('criteria', tag, handbookFrom)"
          class="meta-item meta-chip meta-chip--tag"
        >
          #{{ tag }}
        </router-link>
      </TipBubble>

      <EntryMarks :itemId="item.id" />
    </div>

    <div class="v2entry-desc">
      <RichText v-if="item.desc" :text="item.desc" />
      <p v-else-if="hydrating" class="v2entry-loading" role="status" aria-live="polite">
        {{ t('loadingEntryDesc') }}
      </p>
      <p v-else class="v2entry-empty">
        {{ t('noDescription') }}
      </p>
    </div>

    <section v-if="displayLinks.length" class="v2entry-links">
      <h3 class="v2entry-sec-title">{{ t('referenceLinks') }}</h3>
      <ul class="v2entry-linklist">
        <li v-for="lnk in displayLinks" :key="lnk.url">
          <a :href="lnk.url" target="_blank" rel="noopener noreferrer" class="v2entry-link">
            <ExternalLink :size="12" :stroke-width="2" class="v2entry-link-ico" aria-hidden="true" />
            <span class="v2entry-link-name">{{ lnk.name }}</span>
            <span v-if="lnk.showHost" class="v2entry-link-host">{{ lnk.host }}</span>
          </a>
        </li>
      </ul>
    </section>

    <section v-if="readings.length" class="v2entry-sec">
      <h3 class="v2entry-sec-title">{{ t('readingSection') }}</h3>
      <ul class="v2reading-list">
        <li v-for="(book, bi) in readings" :key="`${book.title}-${bi}`" class="v2reading-item">
          <div class="v2reading-head">
            <a
              v-if="book.url && isSafeHttpUrl(book.url)"
              :href="book.url"
              target="_blank"
              rel="noopener noreferrer"
              class="v2reading-title is-link"
            >
              <span>{{ book.title }}</span>
              <ExternalLink :size="11" :stroke-width="2" aria-hidden="true" />
            </a>
            <span v-else class="v2reading-title">{{ book.title }}</span>
            <span v-if="book.by" class="v2reading-meta">{{ book.by }}</span>
            <span v-if="book.at" class="v2reading-meta">({{ book.at }})</span>
            <span v-if="book.recommender" class="v2reading-rec">{{ book.recommender }} {{ t('readingRecommender') }}</span>
          </div>
          <p v-if="book.note" class="v2reading-note">{{ book.note }}</p>
        </li>
      </ul>
    </section>

    <section v-if="item.related?.length || item.recommended?.length" class="v2entry-rel-sec">
      <div v-if="item.related?.length" class="v2entry-rel-row">
        <span class="v2entry-rel-label">{{ t('relatedItem') }}</span>
        <div class="v2entry-rel-list">
          <template v-for="(rel, ri) in item.related" :key="rel.id">
            <span v-if="ri > 0" class="v2entry-rel-sep" aria-hidden="true">·</span>
            <button
              type="button"
              class="v2entry-rel-link"
              @click="emit('navigate', { id: rel.id, from: item.id })"
            >
              <MirrorText :text="rel.title" />
            </button>
          </template>
        </div>
      </div>

      <div v-if="item.recommended?.length" class="v2entry-rel-row">
        <span class="v2entry-rel-label">{{ t('recommendedItem') }}</span>
        <div class="v2entry-rel-list">
          <template v-for="(rec, ri) in item.recommended" :key="rec.id">
            <span v-if="ri > 0" class="v2entry-rel-sep" aria-hidden="true">·</span>
            <button
              type="button"
              class="v2entry-rel-link"
              @click="emit('navigate', { id: rec.id, from: item.id })"
            >
              <MirrorText :text="rec.title" />
            </button>
          </template>
        </div>
      </div>
    </section>

    <div v-if="commentsOpen" ref="commentWrap" class="v2entry-comments">
      <CommentPanel :itemId="item.id" :opened="commentsOpen" />
    </div>
  </div>
</template>

<style scoped>
.v2entry-body {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
  min-width: 0;
}
.meta-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.25rem 0.4rem;
}
.meta-item {
  display: inline-flex;
  align-items: center;
  gap: 0.28rem;
  text-decoration: none;
  line-height: 1.3;
}
.meta-chip {
  padding: 1px 0.48rem;
  border-radius: 999px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--white-55);
  font-size: var(--font-tiny);
  transition: color 0.14s ease, border-color 0.14s ease, background-color 0.14s ease;
}
a.meta-chip:hover,
a.meta-chip:focus-visible {
  color: var(--white-92);
  background: var(--white-06);
}
.meta-chip--tier {
  padding: 1.5px 0.52rem;
  border-color: var(--white-08);
  background: var(--white-03);
  font-variant-numeric: tabular-nums;
  color: var(--white-50);
}
.meta-chip--category {
  padding: 1.5px 0.58rem;
  color: color-mix(in srgb, var(--cat) 86%, #fff);
  border-color: color-mix(in srgb, var(--cat) 28%, transparent);
  background: color-mix(in srgb, var(--cat) 8%, transparent);
}
a.meta-chip--category:hover,
a.meta-chip--category:focus-visible {
  border-color: color-mix(in srgb, var(--cat) 55%, transparent);
  background: color-mix(in srgb, var(--cat) 14%, transparent);
}
.meta-cat-dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--cat, var(--white-50));
  flex: none;
}
.meta-chip--tag {
  padding: 1px 0.36rem;
  color: var(--white-48);
}
.v2entry-desc {
  padding: 0.1rem 0 0.2rem;
  font-size: 0.9375rem;
  line-height: 1.82;
  color: var(--color-text-primary);
  overflow-wrap: anywhere;
}
.v2entry-loading {
  margin: 0;
  font-size: var(--font-sm);
  color: var(--white-45);
}
.v2entry-empty {
  margin: 0;
  font-size: var(--font-sm);
  color: var(--white-35);
  font-style: italic;
}
.v2entry-links,
.v2entry-sec,
.v2entry-rel-sec {
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
  padding-top: 0.55rem;
  border-top: 1px solid var(--white-05);
}
.v2entry-sec-title {
  margin: 0;
  font-size: var(--font-tiny);
  font-weight: 500;
  letter-spacing: 0.06em;
  color: var(--white-38);
}
.v2entry-linklist,
.v2reading-list {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
}
.v2entry-link {
  display: inline-flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 0.3rem;
  font-size: var(--font-xs);
  color: var(--white-70);
  text-decoration: none;
  transition: color 0.14s ease;
}
.v2entry-link:hover {
  color: var(--color-accent-soft);
}
.v2entry-link-ico {
  flex: none;
  align-self: center;
  opacity: 0.6;
}
.v2entry-link-host {
  font-size: var(--font-tiny);
  color: var(--white-32);
}
.v2reading-item {
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
}
.v2reading-head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0.3rem;
  font-size: var(--font-xs);
  color: var(--white-75);
}
.v2reading-title {
  font-weight: 600;
}
.v2reading-title.is-link {
  display: inline-flex;
  align-items: center;
  gap: 0.2rem;
  color: var(--white-85);
  text-decoration: none;
}
.v2reading-title.is-link:hover {
  color: var(--color-accent-soft);
}
.v2reading-meta {
  font-size: var(--font-tiny);
  color: var(--white-42);
}
.v2reading-rec {
  font-size: var(--font-tiny);
  color: var(--color-accent-soft);
}
.v2reading-note {
  margin: 0;
  font-size: var(--font-tiny);
  line-height: 1.5;
  color: var(--white-50);
}
.v2entry-rel-row {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 0.2rem 0.55rem;
  font-size: var(--font-xs);
  line-height: 1.55;
}
.v2entry-rel-label {
  flex: none;
  font-size: var(--font-tiny);
  color: var(--white-38);
  letter-spacing: 0.04em;
}
.v2entry-rel-list {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0.1rem 0.38rem;
  min-width: 0;
}
.v2entry-rel-sep {
  color: var(--white-22);
  user-select: none;
}
.v2entry-rel-link {
  padding: 0;
  border: none;
  background: transparent;
  color: var(--white-72);
  font: inherit;
  text-align: left;
  cursor: pointer;
  text-decoration: none;
  transition: color 0.14s ease;
}
.v2entry-rel-link:hover,
.v2entry-rel-link:focus-visible {
  color: var(--color-accent-soft);
  text-decoration: underline;
  text-underline-offset: 3px;
}
.v2entry-comments {
  padding-top: 0.6rem;
  border-top: 1px solid var(--white-05);
}
</style>

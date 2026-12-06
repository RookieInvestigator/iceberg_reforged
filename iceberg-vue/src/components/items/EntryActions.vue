<script setup lang="ts">
import { computed, defineAsyncComponent, inject, ref } from 'vue'
import { Check, ChevronLeft, ChevronRight, Copy, Heart, MessageCircle, PenLine, Star } from '@lucide/vue'
import type { EntryView } from '../../lib/iceberg/entryView'
import { ENTRY_IA_KEY } from '../../lib/injectionKeys'
import { useI18n } from '../../lib/useI18n'
import type { FeedbackSource } from '../modals/FeedbackModal.vue'

const FeedbackModal = defineAsyncComponent(() => import('../modals/FeedbackModal.vue'))

const props = defineProps<{
  item: EntryView
  layout?: 'card' | 'sheet'
}>()

const emit = defineEmits<{
  navigate: [payload: { id: string; from?: string }]
}>()

const { t } = useI18n()
const ia = inject(ENTRY_IA_KEY, null)
const feedbackOpen = ref(false)

const isFav = computed(() => Boolean(ia?.favs.value.includes(props.item.id)))
const isLiked = computed(() => Boolean(ia?.liked.value))
const likeN = computed(() => ia?.likeCount.value ?? 0)
const commentN = computed(() => ia?.commentCount.value ?? 0)
const isCopied = computed(() => Boolean(ia?.copied.value))
const commentsOpen = computed(() => Boolean(ia?.commentsOpen.value))
const updatingLike = computed(() => Boolean(ia?.updatingLike.value))
const supabaseReady = computed(() => Boolean(ia?.supabaseReady))

const feedbackSource = computed<FeedbackSource>(() => ({
  id: props.item.id,
  title: props.item.title,
  desc: props.item.desc || '',
  category: props.item.category,
  tags: props.item.tags,
  link: props.item.link,
}))
</script>

<template>
  <div class="v2act-bar" :class="{ 'v2act-bar--sheet': props.layout === 'sheet' }">
    <div class="v2act-group">
      <button
        type="button"
        class="v2act-btn"
        :class="{ 'is-fav': isFav }"
        :aria-pressed="isFav"
        :title="isFav ? t('unfavorite') : t('favorite')"
        :aria-label="isFav ? t('unfavorite') : t('favorite')"
        @click="ia?.toggleFav(item.id)"
      >
        <Star :size="16" :stroke-width="1.9" :fill="isFav ? 'currentColor' : 'none'" />
      </button>

      <button
        v-if="supabaseReady"
        type="button"
        class="v2act-btn"
        :class="{ 'is-active': commentsOpen }"
        :aria-expanded="commentsOpen"
        :title="t('commentsTitle')"
        :aria-label="t('commentsTitle')"
        @click="ia?.openComments()"
      >
        <MessageCircle :size="16" :stroke-width="1.9" />
        <span v-if="commentN > 0" class="v2act-n tabular-nums">{{ commentN }}</span>
      </button>

      <button
        v-if="supabaseReady"
        type="button"
        class="v2act-btn"
        :class="{ 'is-liked': isLiked }"
        :disabled="updatingLike"
        :aria-pressed="isLiked"
        :title="isLiked ? t('unlike') : t('like')"
        :aria-label="isLiked ? t('unlike') : t('like')"
        @click="ia?.toggleItemLike()"
      >
        <Heart :size="16" :stroke-width="1.9" :fill="isLiked ? 'currentColor' : 'none'" />
        <span v-if="likeN > 0" class="v2act-n tabular-nums">{{ likeN }}</span>
      </button>

      <button
        type="button"
        class="v2act-btn"
        :class="{ 'is-active': isCopied }"
        :title="isCopied ? t('linkCopied') : t('copyLink')"
        :aria-label="isCopied ? t('linkCopied') : t('copyLink')"
        @click="ia?.copyShareLink(item.id)"
      >
        <Check v-if="isCopied" :size="15" :stroke-width="2.1" />
        <Copy v-else :size="15" :stroke-width="1.9" />
      </button>

      <button
        type="button"
        class="v2act-btn"
        :title="t('feedback')"
        :aria-label="t('feedback')"
        @click="feedbackOpen = true"
      >
        <PenLine :size="15" :stroke-width="1.9" />
      </button>
    </div>

    <div class="v2act-nav">
      <button
        type="button"
        class="v2act-btn"
        :disabled="!item.prevId"
        :title="t('prevEntry')"
        :aria-label="t('prevEntry')"
        @click="item.prevId && emit('navigate', { id: item.prevId, from: item.id })"
      >
        <ChevronLeft :size="17" :stroke-width="2" />
      </button>
      <button
        type="button"
        class="v2act-btn"
        :disabled="!item.nextId"
        :title="t('nextEntry')"
        :aria-label="t('nextEntry')"
        @click="item.nextId && emit('navigate', { id: item.nextId, from: item.id })"
      >
        <ChevronRight :size="17" :stroke-width="2" />
      </button>
    </div>

    <FeedbackModal v-if="feedbackOpen" :item="feedbackSource" @close="feedbackOpen = false" />
  </div>
</template>

<style scoped>
.v2act-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
}
.v2act-group,
.v2act-nav {
  display: inline-flex;
  align-items: center;
  gap: 0.2rem;
}
.v2act-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.28rem;
  min-width: 32px;
  height: 32px;
  padding: 0 0.4rem;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--white-55);
  font-size: var(--font-tiny);
  font-family: inherit;
  cursor: pointer;
  transition: color 0.14s ease, background-color 0.14s ease, transform 0.12s ease;
}
.v2act-bar--sheet .v2act-btn {
  min-width: 40px;
  height: 40px;
}
.v2act-btn:hover:not(:disabled) {
  color: var(--white-92);
  background: var(--white-06);
}
.v2act-btn:active:not(:disabled) {
  transform: scale(0.94);
}
.v2act-btn:disabled {
  opacity: 0.25;
  cursor: default;
}
.v2act-btn.is-fav {
  color: var(--color-fav);
}
.v2act-btn.is-liked {
  color: var(--color-danger);
}
.v2act-btn.is-active {
  color: var(--color-accent-soft);
}
.v2act-n {
  line-height: 1;
  font-size: var(--font-tiny);
}
</style>

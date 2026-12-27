<script setup>
import { defineAsyncComponent, reactive, ref, onMounted, onUnmounted } from 'vue';
import { useRoute } from 'vue-router';
import { ArrowRight, ChevronDown, MessageSquarePlus } from '@lucide/vue';
import BaseModal from './BaseModal.vue';
import BulletinAvatar from '../layout/BulletinAvatar.vue';
import { useI18n } from '../../lib/useI18n';
import { markBulletinSeen } from '../../lib/bulletins';

const FeedbackModal = defineAsyncComponent(() => import('./FeedbackModal.vue'));

const props = defineProps({
  bulletins: { type: Array, default: () => [] },
});
const emit = defineEmits(['close']);

const { t } = useI18n();
const route = useRoute();
const expanded = reactive({});
const showFeedback = ref(false);

function toggle(idx) { expanded[idx] = !expanded[idx]; }

onMounted(() => {
  document.getElementById('iceberg-bg')?.classList.add('paused');
  if (props.bulletins.length > 0) expanded[0] = true;
  const latest = props.bulletins[0];
  if (latest && latest.id) markBulletinSeen(latest.id);
});
onUnmounted(() => {
  document.getElementById('iceberg-bg')?.classList.remove('paused');
});
</script>

<template>
  <BaseModal :title="t('bulletinTitle')" size="md" @close="$emit('close')">
    <div v-if="bulletins.length === 0" class="text-sm text-white-55 text-center py-4">{{ t('noBulletins') }}</div>
    <div v-else class="divide-y divide-white-08">
      <div v-for="(b, i) in bulletins" :key="b.id || i">
        <button class="w-full text-left py-2.5 flex items-center justify-between gap-2 cursor-pointer select-none hover:bg-white/[0.02] transition-colors" @click="toggle(i)">
          <span class="min-w-0 flex items-center gap-2">
            <span
              v-if="b.special"
              class="shrink-0 px-1.5 py-0.5 rounded text-[11px] font-semibold leading-none tracking-wide"
              style="background: color-mix(in srgb, var(--color-accent) 20%, transparent); color: color-mix(in srgb, var(--color-accent-soft, #ff9a3c) 95%, #fff); border: 1px solid color-mix(in srgb, var(--color-accent) 36%, transparent);"
            >
              {{ t('bulletinSpecialTag') }}
            </span>
            <span class="text-sm font-bold text-white-80 truncate">{{ b.title }}</span>
          </span>
          <ChevronDown :size="14" :stroke-width="2"
            class="shrink-0 text-white-60 transition-transform duration-300"
            :style="{ transform: expanded[i] ? 'rotate(180deg)' : 'rotate(0deg)' }" />
        </button>
        <div v-if="expanded[i]" class="pb-3.5">
          <div v-if="b.date || b.author || b.avatar" class="flex items-center gap-2 text-[length:var(--font-micro)] text-white-50 mb-2">
            <BulletinAvatar v-if="b.avatar || b.author" :author="b.author" :avatar="b.avatar" :size="22" />
            <span v-if="b.author" class="font-medium text-white-70">{{ b.author }}</span>
            <span v-if="b.author && b.date" aria-hidden="true" class="text-white-25">·</span>
            <span v-if="b.date" class="tabular-nums text-white-40">{{ b.date }}</span>
          </div>
          <p class="text-sm text-white-55 leading-relaxed whitespace-pre-line">{{ b.content }}</p>
          <div v-if="(b.ctaTo && route.path !== b.ctaTo) || i === 0" class="mt-3 flex flex-wrap items-center gap-2">
            <router-link
              v-if="b.ctaTo && route.path !== b.ctaTo"
              :to="b.ctaTo"
              class="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold text-white no-underline transition-all duration-150 hover:brightness-110 active:scale-[0.97]"
              style="background: var(--color-accent, #ff6a06);"
              @click="emit('close')"
            >
              <span>{{ b.ctaLabel || t('bulletinCtaDefault') }}</span>
              <ArrowRight :size="13" :stroke-width="2.2" aria-hidden="true" />
            </router-link>
            <button
              v-if="i === 0"
              type="button"
              class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-white-80 bg-white-08 border border-white-12 cursor-pointer transition-colors hover:bg-white-15 hover:text-white"
              @click="showFeedback = true"
            >
              <MessageSquarePlus :size="13" :stroke-width="2" aria-hidden="true" />
              <span>{{ t('feedbackSiteBtn') }}</span>
            </button>
          </div>
          <p v-if="b.ctaTo && route.path === b.ctaTo" class="mt-2.5 text-xs text-white-45">{{ t('bulletinAlreadyOnPage') }}</p>
        </div>
      </div>
    </div>
    <FeedbackModal v-if="showFeedback" @close="showFeedback = false" />
  </BaseModal>
</template>
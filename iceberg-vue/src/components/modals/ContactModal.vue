<script setup>
import { defineAsyncComponent, ref } from 'vue';
import BaseModal from './BaseModal.vue';
import { useI18n } from '../../lib/useI18n';

const FeedbackModal = defineAsyncComponent(() => import('./FeedbackModal.vue'));

defineEmits(['close']);
const { t } = useI18n();
const showFeedback = ref(false);

const contacts = [
  { label: 'IcebergThreads', url: 'https://icebergthreads.com/zh/iceberg/fel4BTCqlMAGSa2gelRJ' },
  { labelKey: 'contactGitHub', url: 'https://github.com/RookieInvestigator' },
];
</script>

<template>
  <BaseModal :title="t('contactTitle')" size="sm" @close="$emit('close')">
    <div class="space-y-3.5 text-sm text-white-55 leading-relaxed">
      <p>{{ t('contactIntro') }}</p>
      <div class="border-t border-white-05 pt-3.5 space-y-2.5 text-xs">
        <div v-for="(c, i) in contacts" :key="i" class="flex items-center gap-2">
          <span class="text-white-30 w-24 shrink-0">{{ c.label || t(c.labelKey) }}</span>
          <span v-if="!c.url" class="text-white-15 italic">—</span>
          <a v-else :href="c.url" target="_blank" rel="noopener noreferrer" class="text-white-50 hover:text-white-80 transition-colors truncate">{{ c.url }}</a>
        </div>
      </div>
      <div class="border-t border-white-05 pt-3.5">
        <button
          type="button"
          class="w-full py-2 rounded-md text-xs font-medium bg-white-10 text-white-85 hover:bg-white-20 transition-colors cursor-pointer"
          @click="showFeedback = true"
        >
          {{ t('contactFeedbackAction') }}
        </button>
      </div>
    </div>
    <FeedbackModal v-if="showFeedback" @close="showFeedback = false" />
  </BaseModal>
</template>
<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { WifiOff } from '@lucide/vue'
import { useI18n } from '../../lib/useI18n'

const { t } = useI18n()
const offline = ref(typeof navigator !== 'undefined' ? !navigator.onLine : false)

function syncOnline() {
  offline.value = typeof navigator !== 'undefined' ? !navigator.onLine : false
}

onMounted(() => {
  syncOnline()
  window.addEventListener('online', syncOnline)
  window.addEventListener('offline', syncOnline)
})

onBeforeUnmount(() => {
  window.removeEventListener('online', syncOnline)
  window.removeEventListener('offline', syncOnline)
})
</script>

<template>
  <div v-if="offline" class="offline-banner" role="status" aria-live="polite">
    <WifiOff :size="13" :stroke-width="2" aria-hidden="true" />
    <span>{{ t('offlineModeHint') }}</span>
  </div>
</template>

<style scoped>
.offline-banner {
  position: fixed;
  left: 50%;
  bottom: calc(0.75rem + env(safe-area-inset-bottom, 0px));
  z-index: 9500;
  transform: translateX(-50%);
  display: inline-flex;
  align-items: center;
  gap: 0.45rem;
  max-width: calc(100vw - 2rem);
  padding: 0.45rem 0.85rem;
  border: 1px solid var(--white-12);
  border-radius: 8px;
  background: rgba(10, 12, 16, 0.92);
  color: var(--white-75);
  font-size: var(--font-xs);
  line-height: 1.4;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45);
  pointer-events: none;
}
</style>

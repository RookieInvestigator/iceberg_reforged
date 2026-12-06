<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { Download, X } from '@lucide/vue'
import { useI18n } from '../../lib/useI18n'

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}

defineOptions({ inheritAttrs: false })

const props = withDefaults(
  defineProps<{
    variant?: 'inline' | 'block'
  }>(),
  { variant: 'inline' },
)

const { t } = useI18n()
const deferredPrompt = ref<BeforeInstallPromptEvent | null>(null)
const iosHintOpen = ref(false)
const installed = ref(false)

const isIosSafari = computed(() => {
  if (typeof navigator === 'undefined' || typeof window === 'undefined') return false
  const ua = navigator.userAgent
  const ios = /iPad|iPhone|iPod/.test(ua)
  const standalone =
    window.matchMedia?.('(display-mode: standalone)')?.matches ||
    Boolean((navigator as Navigator & { standalone?: boolean }).standalone)
  return ios && !standalone
})

const canInstall = computed(() => !installed.value && (!!deferredPrompt.value || isIosSafari.value))

function onBeforeInstallPrompt(e: Event) {
  e.preventDefault()
  deferredPrompt.value = e as BeforeInstallPromptEvent
}

function onAppInstalled() {
  installed.value = true
  deferredPrompt.value = null
  iosHintOpen.value = false
}

async function handleInstall() {
  if (deferredPrompt.value) {
    const evt = deferredPrompt.value
    deferredPrompt.value = null
    try {
      await evt.prompt()
      const choice = await evt.userChoice
      if (choice.outcome === 'accepted') installed.value = true
    } catch {
      // ignore cancelled prompt errors
    }
    return
  }
  if (isIosSafari.value) {
    iosHintOpen.value = !iosHintOpen.value
  }
}

onMounted(() => {
  if (typeof window === 'undefined') return
  if (window.matchMedia?.('(display-mode: standalone)')?.matches) {
    installed.value = true
    return
  }
  window.addEventListener('beforeinstallprompt', onBeforeInstallPrompt)
  window.addEventListener('appinstalled', onAppInstalled)
})

onBeforeUnmount(() => {
  if (typeof window === 'undefined') return
  window.removeEventListener('beforeinstallprompt', onBeforeInstallPrompt)
  window.removeEventListener('appinstalled', onAppInstalled)
})
</script>

<template>
  <div v-if="canInstall" class="pwa-install-wrap" :class="`pwa-install-wrap--${props.variant}`">
    <button
      type="button"
      v-bind="$attrs"
      class="pwa-install-btn"
      :class="{ 'pwa-install-btn--block': props.variant === 'block' }"
      @click="handleInstall"
    >
      <Download :size="14" :stroke-width="2" aria-hidden="true" />
      <span>{{ t('pwaInstallApp') }}</span>
    </button>

    <div v-if="iosHintOpen" class="pwa-ios-popover" role="region" :aria-label="t('pwaInstallIosTitle')">
      <div class="pwa-ios-head">
        <strong>{{ t('pwaInstallIosTitle') }}</strong>
        <button type="button" class="pwa-ios-close" :aria-label="t('close')" @click="iosHintOpen = false">
          <X :size="13" :stroke-width="2" />
        </button>
      </div>
      <p>{{ t('pwaInstallIosStep1') }}</p>
      <p>{{ t('pwaInstallIosStep2') }}</p>
    </div>
  </div>
</template>

<style scoped>
.pwa-install-wrap {
  position: relative;
  display: inline-flex;
  flex-direction: column;
}
.pwa-install-wrap--block {
  display: flex;
  width: 100%;
  margin-top: 0.35rem;
}
.pwa-install-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.38rem;
  cursor: pointer;
}
.pwa-install-btn--block {
  width: 100%;
  padding: 0.5rem 0.75rem;
  border-radius: 6px;
  border: 1px solid var(--white-10);
  background: var(--white-04);
  color: var(--white-75);
  font-size: var(--font-xs);
  font-weight: 500;
  transition: color 0.15s, border-color 0.15s, background-color 0.15s;
}
.pwa-install-btn--block:hover {
  color: var(--white-95);
  border-color: var(--white-20);
  background: var(--white-08);
}
.pwa-ios-popover {
  margin-top: 0.5rem;
  padding: 0.65rem 0.75rem;
  border-radius: 8px;
  border: 1px solid var(--white-12);
  background: var(--color-modal-bg, #12151b);
  color: var(--white-75);
  font-size: var(--font-xs);
  line-height: 1.55;
  min-width: 220px;
}
.pwa-ios-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 0.35rem;
  color: var(--white-92);
}
.pwa-ios-close {
  display: inline-grid;
  place-items: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--white-50);
  cursor: pointer;
}
.pwa-ios-close:hover {
  color: var(--white-90);
  background: var(--white-06);
}
.pwa-ios-popover p {
  margin: 0.2rem 0 0;
}
</style>

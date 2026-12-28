<script setup lang="ts">
import { computed, defineAsyncComponent, inject, onMounted, ref } from 'vue'
import { useI18n } from '../../lib/useI18n'
import { user as userAtom, isSupabaseReady } from '../../lib/userState'
import { V4_CTX_KEY } from '../../lib/v4/keys'
import V4TitleMark from './V4TitleMark.vue'

const UserModal = defineAsyncComponent(() => import('../modals/UserModal.vue'))
const CopyrightModal = defineAsyncComponent(() => import('../modals/CopyrightModal.vue'))

const { t } = useI18n()
const isDev = import.meta.env.DEV
const ctx = inject(V4_CTX_KEY, null)
const u = userAtom
const supReady = isSupabaseReady()
const showUser = ref(false)
const showCopyright = ref(false)

const resolvedBuildDate = computed(() => ctx?.buildDate.value ?? '')
const resolvedEntryCount = computed(() => (ctx ? ctx.dataset.value.items.length : 0))
const introParts = computed(() => {
  const raw = (ctx ? ctx.dataset.value.introText : '').trim()
  if (!raw) return { lead: '', roster: '' }
  const blocks = raw.split(/\n{2,}/).map(s => s.trim()).filter(Boolean)
  if (blocks.length <= 1) return { lead: raw, roster: '' }
  return { lead: blocks[0], roster: blocks.slice(1).join('\n\n') }
})

onMounted(() => {
  if (!supReady) return
  const preload = () => import('../../lib/authStore')
  if (typeof requestIdleCallback === 'function') requestIdleCallback(preload, { timeout: 3000 })
  else window.setTimeout(preload, 800)
})
</script>

<template>
  <header class="v4-mast">
    <p class="v4-mast-kicker">Chinese Oddities Iceberg · Reforged</p>
    <h1 class="v4-mast-title">
      <span class="v4-sr-only">{{ t('siteTitle') }}</span>
      <V4TitleMark alt="" aria-hidden="true" />
    </h1>
    <p class="v4-mast-meta">{{ resolvedBuildDate }} <span aria-hidden="true">·</span> {{ resolvedEntryCount }} {{ t('entries') }}</p>

    <nav class="v4-mast-nav" :aria-label="t('v4MastNavAria')">
      <RouterLink to="/home">{{ t('navHome') }}</RouterLink>
      <RouterLink v-if="isDev" to="/home-v4">{{ t('homeNavHomeV4') }}</RouterLink>
      <button v-if="ctx" type="button" @click="ctx.openOnThisDay()">{{ t('onThisDay') }}</button>
      <RouterLink v-else to="/on-this-day">{{ t('onThisDay') }}</RouterLink>
      <RouterLink to="/3d">3D</RouterLink>
      <RouterLink to="/handbook">{{ t('handbookTitle') }}</RouterLink>
      <span class="v4-mast-divider" aria-hidden="true" />
      <button type="button" @click="showCopyright = true">{{ t('copyrightLink') }}</button>
      <button v-if="supReady" type="button" @click="showUser = true">
        {{ u ? t('user') + ': ' + u.displayName : t('login') }}
      </button>
    </nav>

    <div v-if="introParts.lead" class="v4-mast-intro-wrap">
      <p class="v4-mast-intro clreq-text" lang="zh-CN">{{ introParts.lead }}</p>
      <p v-if="introParts.roster" class="v4-mast-roster clreq-text" lang="zh-CN">{{ introParts.roster }}</p>
    </div>

    <UserModal v-if="showUser" @close="showUser = false" />
    <CopyrightModal v-if="showCopyright" @close="showCopyright = false" />
  </header>
</template>

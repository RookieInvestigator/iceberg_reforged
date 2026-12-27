<script setup lang="ts">
import { computed, defineAsyncComponent, inject, onMounted, ref } from 'vue'
import { TriangleAlert } from '@lucide/vue'
import { useI18n } from '../../lib/useI18n'
import { SITE_HOST, SITE_ORIGIN, fetchRemoteVersion, hasNewerData, isOnCanonicalOrigin } from '../../lib/site'
import { loadBulletins } from '../../lib/bulletins'
import { V4_CTX_KEY } from '../../lib/v4/keys'
import ExportImageButton from '../items/ExportImageButton.vue'

const BulletinModal = defineAsyncComponent(() => import('../modals/BulletinModal.vue'))
const AboutModal = defineAsyncComponent(() => import('../modals/AboutModal.vue'))
const CopyrightModal = defineAsyncComponent(() => import('../modals/CopyrightModal.vue'))
const ContactModal = defineAsyncComponent(() => import('../modals/ContactModal.vue'))
const TermsModal = defineAsyncComponent(() => import('../modals/TermsModal.vue'))
const FeedbackModal = defineAsyncComponent(() => import('../modals/FeedbackModal.vue'))

const props = defineProps<{
  footerGate?: 'locked' | 'armed' | 'unlocked'
  open?: boolean
}>()
const emit = defineEmits<{
  unlockFooter: []
}>()

const { t } = useI18n()
const ctx = inject(V4_CTX_KEY, null)
const gateState = computed(() => props.footerGate ?? 'locked')
const isOpen = computed(() => Boolean(props.open))

const resolvedBuildDate = computed(() => ctx?.buildDate.value ?? '')
const resolvedEntryCount = computed(() => (ctx ? ctx.dataset.value.items.length : 0))
const resolvedTierCount = computed(() => (ctx ? ctx.dataset.value.tierOrder.length : 0))
const resolvedCatCount = computed(() => (ctx ? Object.keys(ctx.dataset.value.categoryColors).length : 0))
const resolvedIntroText = computed(() => (ctx ? ctx.dataset.value.introText : ''))
const resolvedBulletins = loadBulletins()
const currentYear = new Date().getFullYear()

const showBulletin = ref(false)
const showAbout = ref(false)
const showCopyright = ref(false)
const showContact = ref(false)
const showTerms = ref(false)
const showFeedback = ref(false)

const newerCount = ref(0)
onMounted(async () => {
  const remote = await fetchRemoteVersion()
  if (hasNewerData(remote)) newerCount.value = remote?.total || 0
})
const staleHint = computed(() =>
  newerCount.value ? t('newerData').replace('{count}', String(newerCount.value)) : '',
)
const showLink = computed(() => !isOnCanonicalOrigin())

const GITHUB_URL = 'https://github.com/RookieInvestigator/iceberg_reforged'
const SOURCE_URL = 'https://icebergthreads.com/zh/iceberg/fel4BTCqlMAGSa2gelRJ'
const CC_URL = 'https://creativecommons.org/licenses/by-sa/4.0/deed.zh-hans'
</script>

<template>
  <footer class="v4-colo" :class="{ 'is-open': isOpen }" id="v4-colophon">
    <div
      id="v4-footer-gate"
      class="v4-colo-gate"
      :class="{
        'is-armed': gateState === 'armed',
        'is-unlocked': isOpen,
      }"
    >
      <span class="v4-colo-gate-line" aria-hidden="true" />
      <button
        type="button"
        class="v4-colo-gate-btn"
        :aria-expanded="isOpen"
        @click="emit('unlockFooter')"
      >
        <span v-if="isOpen">{{ t('v4ColoFooter') }}</span>
        <span v-else-if="gateState === 'armed'">{{ t('v4ColoPullMore') }}</span>
        <span v-else>{{ t('v4ColoExpandFooter') }}</span>
        <span v-if="!isOpen" class="v4-colo-gate-arrow" aria-hidden="true">↓</span>
      </button>
      <span class="v4-colo-gate-line" aria-hidden="true" />
    </div>

    <div class="v4-colo-drawer" :class="{ 'is-open': isOpen }">
      <div class="v4-colo-drawer-inner">
        <div class="v4-colo-grid">
          <!-- 左栏：条目统计与许可说明 -->
          <div class="v4-colo-brand">
            <h2 class="v4-colo-title">{{ t('siteTitle') }}</h2>
            <p class="v4-colo-stats">
              {{ t('homeStats').replace('{count}', String(resolvedEntryCount)).replace('{tiers}', String(resolvedTierCount)).replace('{cats}', String(resolvedCatCount)) }}
              <span v-if="resolvedBuildDate" class="v4-colo-date"> · {{ resolvedBuildDate }}</span>
            </p>
            <p v-if="staleHint" class="v4-colo-stale">
              <TriangleAlert :size="12" :stroke-width="2.2" aria-hidden="true" />
              <span>{{ staleHint }}</span>
              <a v-if="showLink" :href="SITE_ORIGIN">{{ SITE_HOST }}</a>
            </p>
            <p class="v4-colo-note">{{ t('licenseNote') }}</p>
          </div>

          <!-- 右侧三列规整导航 -->
          <div class="v4-colo-cols">
            <nav class="v4-colo-col" :aria-label="t('v4ColoNavBrowseAria')">
              <div class="v4-colo-colh">{{ t('v4ColoColBrowse') }}</div>
              <RouterLink class="v4-colo-item" to="/home">{{ t('navHome') }}</RouterLink>
              <RouterLink class="v4-colo-item" to="/3d">{{ t('homeCta2Title') }}</RouterLink>
              <RouterLink class="v4-colo-item" to="/handbook">{{ t('handbookTitle') }}</RouterLink>
              <RouterLink class="v4-colo-item" to="/on-this-day">{{ t('navOnThisDay') }}</RouterLink>
              <button v-if="ctx" type="button" class="v4-colo-item" @click="ctx.switchToV3()">{{ t('v4ColoBackV3') }}</button>
              <RouterLink v-else class="v4-colo-item" to="/">{{ t('navIceberg') }}</RouterLink>
            </nav>

            <nav class="v4-colo-col" :aria-label="t('v4ColoNavToolsAria')">
              <div class="v4-colo-colh">{{ t('v4ColoColTools') }}</div>
              <button type="button" class="v4-colo-item" @click="showBulletin = true">{{ t('bulletinLink') }}</button>
              <ExportImageButton
                linklike
                class="v4-colo-item"
                :coverTitle="t('siteTitle')"
                :coverMeta="`${resolvedBuildDate} · ${resolvedEntryCount} ${t('entries')}`"
                :coverIntro="resolvedIntroText"
              />
              <button type="button" class="v4-colo-item" @click="ctx?.openShortcuts()">{{ `${t('shortcutsTitle')} (?)` }}</button>
              <a class="v4-colo-item" :href="SOURCE_URL" target="_blank" rel="noopener noreferrer">IcebergThreads ↗</a>
              <a class="v4-colo-item" :href="GITHUB_URL" target="_blank" rel="noopener noreferrer">{{ t('aboutRepo') }} ↗</a>
            </nav>

            <nav class="v4-colo-col" :aria-label="t('v4ColoNavArchiveAria')">
              <div class="v4-colo-colh">{{ t('v4ColoColArchive') }}</div>
              <button type="button" class="v4-colo-item" @click="showAbout = true">{{ t('aboutLink') }}</button>
              <button type="button" class="v4-colo-item" @click="showCopyright = true">{{ t('copyrightLink') }}</button>
              <button type="button" class="v4-colo-item" @click="showTerms = true">{{ t('termsLink') }}</button>
              <button type="button" class="v4-colo-item" @click="showContact = true">{{ t('contactLink') }}</button>
              <button type="button" class="v4-colo-item" @click="showFeedback = true">{{ t('feedbackSiteBtn') }}</button>
              <a class="v4-colo-item" :href="CC_URL" target="_blank" rel="noopener noreferrer">CC BY-SA 4.0 ↗</a>
            </nav>
          </div>
        </div>

        <div class="v4-colo-bottom">
          <p class="v4-colo-copy">{{ t('copyrightLine').replace('{year}', String(currentYear)) }}</p>
          <img
            src="https://count.moeyy.cn/@icebergreforged?name=icebergreforged&theme=moebooru&padding=7&offset=0&align=top&scale=1&pixelated=1&darkmode=auto"
            alt=""
            loading="lazy"
            decoding="async"
            class="v4-colo-counter"
          />
        </div>
      </div>
    </div>

    <BulletinModal v-if="showBulletin" :bulletins="resolvedBulletins" @close="showBulletin = false" />
    <AboutModal v-if="showAbout" :buildDate="resolvedBuildDate" :entryCount="resolvedEntryCount" @close="showAbout = false" @open-copyright="showAbout = false; showCopyright = true" />
    <CopyrightModal v-if="showCopyright" @close="showCopyright = false" />
    <ContactModal v-if="showContact" @close="showContact = false" />
    <TermsModal v-if="showTerms" @close="showTerms = false" />
    <FeedbackModal v-if="showFeedback" @close="showFeedback = false" />
  </footer>
</template>

<style scoped>
.v4-colo {
  position: relative;
  z-index: 35;
  padding: 1.5rem var(--header-padding-x) 2.25rem;
  contain: layout style;
}
.v4-colo.is-open {
  padding-bottom: 3rem;
}

/* ── 底部折叠门槛线 ── */
.v4-colo-gate {
  margin: 0 auto;
  max-width: 52rem;
  display: flex;
  align-items: center;
  gap: 0.9rem;
  opacity: 0.56;
  transition: opacity 0.28s ease, margin-bottom 0.28s ease;
}
.v4-colo-gate.is-armed {
  opacity: 1;
}
.v4-colo-gate.is-unlocked {
  margin-bottom: 2.25rem;
  opacity: 0.65;
}
.v4-colo-gate-line {
  flex: 1;
  height: 1px;
  background: linear-gradient(to right, transparent, var(--white-12));
}
.v4-colo-gate-line:last-child {
  background: linear-gradient(to left, transparent, var(--white-12));
}
.v4-colo-gate-btn {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  padding: 0.3rem 0.6rem;
  border: none;
  border-radius: 999px;
  background: none;
  color: var(--white-40);
  font-family: inherit;
  font-size: 11px;
  letter-spacing: 0.18em;
  text-indent: 0.18em;
  cursor: pointer;
  white-space: nowrap;
  transition: color 0.2s ease, background-color 0.2s ease;
}
.v4-colo-gate.is-armed .v4-colo-gate-btn,
.v4-colo-gate-btn:hover {
  color: var(--white-90);
  background: rgba(255, 255, 255, 0.04);
}
.v4-colo-gate-arrow {
  display: inline-block;
  font-size: 11px;
  text-indent: 0;
}
.v4-colo-gate.is-armed .v4-colo-gate-arrow {
  animation: v4-gate-nudge 1.35s ease-in-out infinite;
}
@keyframes v4-gate-nudge {
  0%, 100% { transform: translateY(0); }
  50% { transform: translateY(3px); }
}

/* ── 抽屉主体：保持挂载、零跳变进场 ── */
.v4-colo-drawer {
  height: 0;
  overflow: hidden;
  opacity: 0;
  pointer-events: none;
}
.v4-colo-drawer.is-open {
  height: auto;
  overflow: visible;
  opacity: 1;
  pointer-events: auto;
}
.v4-colo-drawer-inner {
  max-width: 52rem;
  margin: 0 auto;
  text-align: left;
}
.v4-colo-drawer.is-open .v4-colo-drawer-inner {
  animation: v4-colo-rise 420ms cubic-bezier(0.22, 1, 0.36, 1) both;
}
@keyframes v4-colo-rise {
  from {
    opacity: 0;
    transform: translate3d(0, 12px, 0);
  }
  to {
    opacity: 1;
    transform: translate3d(0, 0, 0);
  }
}

/* ── 四栏规整栅格 ── */
.v4-colo-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.45fr) minmax(0, 1.85fr);
  gap: 2rem 3rem;
  align-items: start;
}
.v4-colo-brand {
  display: flex;
  flex-direction: column;
  gap: 0.55rem;
}
.v4-colo-title {
  margin: 0;
  font-size: var(--font-sm);
  font-weight: 700;
  letter-spacing: 0.14em;
  color: var(--white-90);
}
.v4-colo-stats {
  margin: 0;
  font-size: var(--font-xs);
  color: var(--white-55);
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.04em;
}
.v4-colo-date {
  color: var(--white-35);
}
.v4-colo-stale {
  margin: 0.1rem 0 0;
  align-self: flex-start;
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  padding: 0.22rem 0.55rem;
  border-radius: 6px;
  border: 1px solid color-mix(in srgb, var(--color-danger) 32%, transparent);
  background: color-mix(in srgb, var(--color-danger) 8%, transparent);
  font-size: var(--font-micro);
  letter-spacing: 0.04em;
  color: var(--white-65);
}
.v4-colo-stale a {
  color: var(--white-75);
  text-decoration: none;
  border-bottom: 1px solid color-mix(in srgb, var(--color-danger) 45%, transparent);
}
.v4-colo-note {
  margin: 0.35rem 0 0;
  max-width: 24rem;
  font-size: var(--font-micro);
  line-height: 1.75;
  color: var(--white-35);
}

.v4-colo-cols {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 1.25rem 1.5rem;
}
.v4-colo-col {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 0.48rem;
}
.v4-colo-colh {
  margin-bottom: 0.2rem;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.18em;
  color: var(--white-30);
}
.v4-colo-col .v4-colo-item,
.v4-colo-col :deep(.v4-colo-item.export-linklike) {
  background: none;
  border: none;
  padding: 0;
  font-family: inherit;
  font-size: var(--font-xs);
  font-weight: 400;
  line-height: 1.5;
  letter-spacing: 0.04em;
  color: var(--white-50);
  text-decoration: none;
  text-align: left;
  cursor: pointer;
  transition: color 0.15s ease;
}
.v4-colo-col .v4-colo-item:hover,
.v4-colo-col :deep(.v4-colo-item.export-linklike:hover) {
  color: var(--white-95);
}

/* ── 底部版权与计数器横条 ── */
.v4-colo-bottom {
  margin-top: 2rem;
  padding-top: 1.15rem;
  border-top: 1px solid var(--white-08);
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 0.75rem 1.25rem;
}
.v4-colo-copy {
  margin: 0;
  font-size: 11px;
  letter-spacing: 0.14em;
  color: var(--white-25);
}
.v4-colo-counter {
  display: block;
  margin: 0;
  opacity: 0.88;
}

@media (max-width: 760px) {
  .v4-colo-grid {
    grid-template-columns: 1fr;
    gap: 1.75rem;
  }
  .v4-colo-note {
    max-width: none;
  }
  .v4-colo-cols {
    gap: 1.25rem 1rem;
  }
  .v4-colo-bottom {
    flex-direction: column;
    align-items: center;
    text-align: center;
  }
}

@media (max-width: 480px) {
  .v4-colo-cols {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (prefers-reduced-motion: reduce) {
  .v4-colo-gate.is-armed .v4-colo-gate-arrow,
  .v4-colo-drawer.is-open .v4-colo-drawer-inner {
    animation: none;
  }
}
</style>

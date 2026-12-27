<script setup lang="ts">
// BulletinBanner：全站顶部的公告条 —— 最新一条在进站时即可见（不因「已读」而隐藏，
// 只有用户手动关闭才让位，判定见 lib/bulletins.ts 的 shouldShowBanner）。
import { computed } from 'vue'
import { useRoute } from 'vue-router'
import { ArrowRight, X } from '@lucide/vue'
import { useI18n } from '../../lib/useI18n'
import type { Bulletin } from '../../lib/bulletins'
import BulletinAvatar from './BulletinAvatar.vue'

const props = defineProps<{ bulletin: Bulletin }>()
const emit = defineEmits<{ open: []; dismiss: [] }>()

const { t } = useI18n()
const route = useRoute()

const showCta = computed(() => Boolean(props.bulletin.ctaTo && route.path !== props.bulletin.ctaTo))
const labelText = computed(() => (props.bulletin.special ? t('bulletinSpecialLabel') : t('bulletinLatest')))
</script>

<template>
  <div class="bulletin-wrap">
    <div
      class="bulletin-banner"
      :class="{ 'is-special': bulletin.special }"
      role="region"
      :aria-label="t('bulletinTitle')"
    >
      <span class="bb-label" :class="{ 'is-special': bulletin.special }">
        <span class="bb-dot" aria-hidden="true"></span>{{ labelText }}
      </span>
      <button type="button" class="bb-open" @click="emit('open')">
        <BulletinAvatar v-if="bulletin.avatar || bulletin.author" class="bb-avatar" :author="bulletin.author" :avatar="bulletin.avatar" :size="20" />
        <span class="bb-date">{{ bulletin.date }}</span>
        <span class="bb-title">{{ bulletin.title }}</span>
      </button>
      <router-link
        v-if="showCta && bulletin.ctaTo"
        :to="bulletin.ctaTo"
        class="bb-cta"
      >
        <span>{{ bulletin.ctaLabel || t('bulletinCtaDefault') }}</span>
        <ArrowRight :size="13" :stroke-width="2.2" aria-hidden="true" />
      </router-link>
      <button type="button" class="bb-tool bb-view-all" @click="emit('open')">{{ t('viewAll') }}</button>
      <button type="button" class="bb-tool bb-tool-icon" :aria-label="t('close')" @click="emit('dismiss')">
        <X :size="14" :stroke-width="2" />
      </button>
    </div>
  </div>
</template>

<style scoped>
.bulletin-wrap {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  z-index: 90000;
  display: flex;
  justify-content: center;
  padding: calc(env(safe-area-inset-top, 0px) + 10px) 10px 0;
  pointer-events: none;
}

.bulletin-banner {
  display: flex;
  align-items: center;
  gap: 0.6rem;
  width: 100%;
  max-width: 52rem;
  min-height: 3rem;
  padding: 0.5rem 0.75rem;
  pointer-events: auto;
  background: var(--v2-surface);
  border: 1px solid var(--white-10);
  border-radius: var(--v2-r-lg);
  box-shadow: var(--v2-shadow-sm);
  backdrop-filter: blur(var(--v2-blur));
  -webkit-backdrop-filter: blur(var(--v2-blur));
}

.bulletin-banner.is-special {
  border-color: color-mix(in srgb, var(--color-accent) 36%, var(--white-10));
  background: linear-gradient(
    90deg,
    color-mix(in srgb, var(--color-accent) 11%, var(--v2-surface)) 0%,
    var(--v2-surface) 58%
  );
  box-shadow:
    var(--v2-shadow-sm),
    0 0 0 1px color-mix(in srgb, var(--color-accent) 10%, transparent);
}

.bb-label {
  flex: none;
  display: flex;
  align-items: center;
  gap: 0.45rem;
  font-size: var(--font-tiny);
  font-weight: 500;
  letter-spacing: 0.1em;
  color: var(--white-45);
  white-space: nowrap;
}
.bb-label.is-special {
  color: color-mix(in srgb, var(--color-accent-soft, #ff9a3c) 92%, #fff);
  font-weight: 600;
}
.bb-dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--color-accent);
  flex: none;
}
.bb-label.is-special .bb-dot {
  width: 6px;
  height: 6px;
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--color-accent) 24%, transparent);
}

.bb-open {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 0.55rem;
  padding: 0;
  background: transparent;
  border: none;
  cursor: pointer;
  font: inherit;
  text-align: left;
}

.bb-date {
  flex: none;
  font-size: var(--font-tiny);
  font-weight: 500;
  color: var(--white-30);
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.06em;
}

.bb-title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--font-sm);
  color: var(--white-78, var(--white-70));
  transition: color 0.2s;
}
.bb-open:hover .bb-title { color: var(--white-90); }

.bb-cta {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
  padding: 0.34rem 0.72rem;
  border-radius: 999px;
  background: var(--color-accent, #ff6a06);
  color: #fff;
  font-size: var(--font-xs);
  font-weight: 600;
  line-height: 1.2;
  text-decoration: none;
  white-space: nowrap;
  transition: filter 0.15s ease, transform 0.12s ease;
}
.bb-cta:hover { filter: brightness(1.08); }
.bb-cta:active { transform: scale(0.95); }

.bb-tool {
  flex: none;
  display: flex;
  align-items: center;
  gap: 0.35rem;
  background: transparent;
  border: none;
  cursor: pointer;
  padding: 0.375rem 0.75rem;
  border-radius: 0.5rem;
  font-size: var(--font-xs);
  font-weight: 500;
  color: var(--white-45);
  transition: color 0.2s, background-color 0.2s, transform 0.12s ease;
  white-space: nowrap;
}
.bb-tool:hover { color: var(--white-90); background: var(--white-06); }
.bb-tool:active { transform: scale(0.94); }
.bb-tool-icon { padding: 0.375rem 0.5rem; }

@media (max-width: 640px) {
  .bulletin-wrap { padding: calc(env(safe-area-inset-top, 0px) + 8px) 8px 0; }
  .bulletin-banner { gap: 0.45rem; min-height: 2.75rem; padding: 0.4rem 0.6rem; }
  .bb-avatar { display: none; }
  .bb-date { display: none; }
  .bb-view-all { display: none; }
  .bb-cta { padding: 0.32rem 0.6rem; font-size: var(--font-tiny); }
}
</style>

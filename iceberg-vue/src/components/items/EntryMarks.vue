<script setup lang="ts">
// EntryMarks：徽章行尾的**标记图标** —— 警示 / 需补充 / 社区贡献 / 历史上的今天，小圆图标并列。
//
// 数据源：警示与需补充来自 `extra.csv`，社区贡献来自 `contributors.csv`，
// 历史上的今天来自 `on-this-day.csv`（每年当日自动高亮为橙色）。没有标记就整行不渲染。
//
// 气泡一律用 components/ui/TipBubble.vue（与徽章释义同一个组件、同一套样式与展开路径）。
import { computed, inject } from 'vue'
import { useRoute } from 'vue-router'
import { Calendar, CircleDashed, PenLine, TriangleAlert } from '@lucide/vue'
import { useI18n } from '../../lib/useI18n'
import TipBubble from '../ui/TipBubble.vue'
import { CONTRIBUTORS_MAP_KEY, EXTRA_MAP_KEY } from '../../lib/injectionKeys'
import { contributorLabel, type ContributorRecord, type ExtraRecord } from '../../lib/iceberg/appendix'
import otdCsvRaw from '../../data/on-this-day.csv?raw'
import { parseCSV } from '../../lib/csv'
import {
  formatEventFullDate,
  getOnThisDayByItemMap,
  pickPrimaryItemEvent,
  toMMDD,
} from '../../lib/onThisDay'

const props = defineProps<{ itemId: string }>()
const route = useRoute()
const { t, lang } = useI18n()

const extraMap = inject(EXTRA_MAP_KEY, new Map<string, ExtraRecord[]>())
const contributorsMap = inject(CONTRIBUTORS_MAP_KEY, new Map<string, ContributorRecord[]>())

const marks = computed(() => {
  const out: Array<{ key: string; kind: 'warn' | 'need' | 'who'; text: string }> = []
  const extra = extraMap.get(props.itemId) || []
  const warn = extra.find((r) => r.flag === 'warn')
  const need = extra.find((r) => r.flag === 'need')
  if (warn) out.push({ key: 'warn', kind: 'warn', text: warn.note || t('markWarn') })
  if (need) out.push({ key: 'need', kind: 'need', text: need.note || t('markNeed') })
  const who = contributorLabel(contributorsMap.get(props.itemId))
  if (who) out.push({ key: 'who', kind: 'who', text: t('contributedBy').replace('{name}', who) })
  return out
})

const otdMark = computed(() => {
  const itemMap = getOnThisDayByItemMap(otdCsvRaw, parseCSV)
  const hit = pickPrimaryItemEvent(itemMap.get(props.itemId), toMMDD(new Date()))
  if (!hit) return null
  const { event, isToday } = hit
  const text = formatEventFullDate(event.date, event.year, lang.value)
  return {
    isToday,
    text,
    to: {
      path: '/on-this-day',
      query: {
        date: event.date,
        ...(route.path === '/' ? { from: 'v3' } : {}),
      },
    },
  }
})
</script>

<template>
  <div v-if="marks.length || otdMark" class="marks" :aria-label="t('corrections')" role="group">
    <TipBubble v-for="m in marks" :key="m.key" :text="m.text">
      <button type="button" class="mark" :class="m.kind" :aria-label="m.text">
        <TriangleAlert v-if="m.kind === 'warn'" :size="12" :stroke-width="2.2" />
        <CircleDashed v-else-if="m.kind === 'need'" :size="12" :stroke-width="2.2" />
        <PenLine v-else :size="12" :stroke-width="2.2" />
      </button>
    </TipBubble>
    <TipBubble v-if="otdMark" :text="otdMark.text">
      <router-link
        :to="otdMark.to"
        class="mark otd"
        :class="{ 'is-today': otdMark.isToday }"
        :aria-label="otdMark.text"
      >
        <Calendar :size="12" :stroke-width="2.2" />
      </router-link>
    </TipBubble>
  </div>
</template>

<style scoped>
/* 气泡样式不在这里：走 components/ui/TipBubble.vue + styles/v2.css 的 .tip-anchor/.tip-bubble */
.marks { display: inline-flex; align-items: center; gap: 2px; }
.mark {
  display: inline-flex; align-items: center; justify-content: center;
  width: 20px; height: 20px; padding: 0;
  border: 1px solid transparent; border-radius: 4px;
  background: transparent; color: var(--white-45);
  cursor: pointer; text-decoration: none;
  transition: color 0.15s, border-color 0.15s, background-color 0.15s, box-shadow 0.15s;
}
.mark:hover, .mark:focus-visible { background: var(--white-06); border-color: var(--white-14); }
.mark.warn { color: color-mix(in srgb, var(--color-danger) 78%, var(--white-55)); }
.mark.warn:hover, .mark.warn:focus-visible { color: var(--color-danger); border-color: color-mix(in srgb, var(--color-danger) 40%, transparent); }
.mark.need { color: color-mix(in srgb, var(--color-fav) 78%, var(--white-55)); }
.mark.need:hover, .mark.need:focus-visible { color: var(--color-fav); border-color: color-mix(in srgb, var(--color-fav) 40%, transparent); }
.mark.who:hover, .mark.who:focus-visible { color: var(--white-90); }
.mark.otd:hover, .mark.otd:focus-visible { color: var(--color-accent-soft); border-color: color-mix(in srgb, var(--color-accent) 35%, transparent); }
.mark.otd.is-today {
  color: var(--color-accent-bright);
  background: color-mix(in srgb, var(--color-accent) 20%, transparent);
  border-color: color-mix(in srgb, var(--color-accent) 65%, transparent);
  box-shadow: 0 0 8px color-mix(in srgb, var(--color-accent) 32%, transparent);
}
.mark.otd.is-today:hover, .mark.otd.is-today:focus-visible {
  color: #fff;
  background: var(--color-accent);
  border-color: var(--color-accent-bright);
}
:global(.surface-light) .mark.otd.is-today {
  color: var(--color-accent);
  background: color-mix(in srgb, var(--color-accent) 14%, transparent);
}
:global(.surface-light) .mark.otd.is-today:hover,
:global(.surface-light) .mark.otd.is-today:focus-visible {
  color: #fff;
  background: var(--color-accent);
}
</style>

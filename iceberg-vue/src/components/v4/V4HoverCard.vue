<script setup lang="ts">
import { computed, inject, nextTick, onScopeDispose, ref, watch } from 'vue'
import { useI18n } from '../../lib/useI18n'
import { useFadeInOnShow } from '../../lib/iceberg/useFadeInOnShow'
import { buildCategoryShapeMap } from '../../lib/v3/wall'
import { colorblindMode, reducedMotion, v4RenderPreset } from '../../lib/v4/store'
import { V4_CTX_KEY, type V4AnchorTarget } from '../../lib/v4/keys'
import V4RichText from './V4RichText.vue'
import type { EntryView } from '../../lib/iceberg/entryView'

const props = defineProps<{
  view: EntryView | null
  anchorTarget: V4AnchorTarget | null
  categoryColors?: Record<string, string>
}>()

const emit = defineEmits<{
  enter: []
  leave: []
}>()

const { t } = useI18n()
const ctx = inject(V4_CTX_KEY, null)
const cb = colorblindMode
const catShapes = ctx ? ctx.catShapes : computed(() => buildCategoryShapeMap(props.categoryColors || {}))
const rootEl = ref<HTMLElement | null>(null)
const teleported = useFadeInOnShow(() => !!props.view)
const isGliding = ref(false)
const noMotion = computed(() => v4RenderPreset.value === 'ultra' || reducedMotion.value)

const lastView = ref<EntryView | null>(null)
watch(() => props.view, (v, prev) => {
  if (v) {
    lastView.value = v
    isGliding.value = Boolean(prev && prev.id !== v.id && !noMotion.value)
  } else {
    isGliding.value = false
  }
})
const shown = computed(() => props.view || lastView.value)

const isWhiteCat = computed(() => {
  const c = (shown.value?.categoryColor || '#fff').trim().toLowerCase()
  return c === '#fff' || c === '#ffffff' || c === 'white'
})

const dotStyle = computed(() => ({
  '--dot-c': shown.value?.categoryColor || '#fff',
}))

const tagsText = computed(() => (shown.value?.tags || []).join(' · '))
const hydrating = computed(() => Boolean(shown.value?.id && ctx?.isItemHydrating?.(shown.value.id)))

let ro: ResizeObserver | null = null
let raf = 0

function getTopSafe(): number {
  const M = 10
  if (typeof document === 'undefined') return M
  const nav = document.querySelector('.v4-navwrap.is-stuck:not(.is-hidden) .v4-nav')
  if (!nav) return M
  const r = nav.getBoundingClientRect()
  if (r.bottom > 0 && r.bottom < window.innerHeight * 0.3) {
    return Math.round(r.bottom + 10)
  }
  return M
}

function place(allowGlide = false) {
  const tp = rootEl.value
  const el = props.anchorTarget
  if (!tp || !el || !props.view) return

  const M = 10
  const topSafe = getTopSafe()
  const rect = el.getBoundingClientRect()
  const vw = window.innerWidth
  const vh = window.innerHeight

  tp.style.maxHeight = ''
  const h = tp.offsetHeight || 88
  const w = tp.offsetWidth || 0

  const spaceAbove = rect.top - topSafe
  const spaceBelow = vh - rect.bottom - M
  let below = false
  let maxH = 0
  if (spaceAbove < h && spaceBelow >= h) below = true
  else if (spaceAbove < h && spaceBelow < h) {
    below = spaceBelow > spaceAbove
    maxH = Math.max(below ? spaceBelow : spaceAbove, 84)
    tp.style.maxHeight = `${maxH}px`
  }

  const cx = rect.left + rect.width / 2
  const align = cx < vw * 0.25 ? 'left' : cx > vw * 0.75 ? 'right' : 'center'
  let x = align === 'left' ? rect.left : align === 'right' ? rect.right - w : cx - w / 2
  x = Math.min(Math.max(x, M), Math.max(M, vw - w - M))
  const y = below
    ? Math.min(Math.max(rect.bottom + 6, topSafe), Math.max(topSafe, vh - (maxH || h) - M))
    : Math.min(Math.max(rect.top - h - 6, topSafe), Math.max(topSafe, vh - h - M))

  tp.style.left = '0'
  tp.style.top = '0'
  tp.classList.toggle('is-gliding', allowGlide && !noMotion.value)
  tp.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)`
  tp.classList.toggle('tooltip-below', below)
  tp.classList.toggle('tooltip-left', align === 'left')
  tp.classList.toggle('tooltip-right', align === 'right')
}

function stopObserve() {
  if (ro) { ro.disconnect(); ro = null }
  if (raf) { cancelAnimationFrame(raf); raf = 0 }
}

function reposition() {
  if (raf) cancelAnimationFrame(raf)
  raf = requestAnimationFrame(() => { raf = 0; place(false) })
}

watch(() => [props.view?.id, props.anchorTarget] as const, async ([id, el], prev) => {
  stopObserve()
  if (!id || !el) return
  const wasOpen = Boolean(prev && prev[0])
  await nextTick()
  const tp = rootEl.value
  if (!tp) return
  place(wasOpen && isGliding.value)
  if (typeof ResizeObserver === 'function') {
    ro = new ResizeObserver(reposition)
    ro.observe(tp)
    if (el instanceof Element) ro.observe(el)
  }
}, { immediate: true })

onScopeDispose(stopObserve)
defineExpose({ rootEl, reposition })
</script>

<template>
  <Teleport to="body">
    <div
      v-if="shown"
      ref="rootEl"
      class="tooltip-box v2tip v4-hovercard floating"
      :class="{ show: !!view && teleported, 'no-motion': noMotion }"
      role="tooltip"
      @mouseenter="emit('enter')"
      @mouseleave="emit('leave')"
    >
      <div :key="shown.id" class="v2tip-inner" :class="{ 'is-swap': isGliding && !noMotion }">
        <p class="v2tip-meta">
          <span v-if="shown.tier" class="v2tip-tier">{{ shown.tier }}</span>
          <span v-if="shown.tier && shown.category" class="v2tip-sep" aria-hidden="true">·</span>
          <span class="v2tip-cat-wrap">
            <span
              v-if="cb"
              class="v4-cmark"
              :class="'cm-' + (catShapes.get(shown.category) ?? 0)"
              :style="{ '--mark-color': shown.categoryColor || '#fff' }"
              aria-hidden="true"
            />
            <span v-else class="v2tip-dot" :class="{ 'is-white': isWhiteCat }" :style="dotStyle" aria-hidden="true" />
            <span class="v2tip-cat-label">{{ shown.category }}</span>
          </span>
          <span v-if="shown.link" class="v2tip-link" :title="t('hasLink')" :aria-label="t('hasLink')">
            <svg viewBox="0 0 12 12" width="10" height="10" aria-hidden="true">
              <path d="M3 9 L9 3 M4.5 3 H9 V7.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </span>
        </p>
        <p
          class="v2tip-desc"
          :class="{
            'tooltip-desc-loading': !shown.desc && hydrating,
            'tooltip-desc-empty': !shown.desc && !hydrating,
          }"
        >
          <V4RichText inline :text="shown.desc || (hydrating ? t('loadingEntryDesc') : t('noDesc'))" />
        </p>
        <p v-if="tagsText" class="v2tip-tags">{{ tagsText }}</p>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.v2tip {
  display: flex;
  flex-direction: column;
  padding: 0;
  border-radius: var(--v2-r-md);
  overflow: hidden;
  max-width: min(392px, 88vw);
  color: var(--color-tooltip-text);
  will-change: transform, opacity;
  contain: layout style;
}
.v2tip-inner {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 15px 18px;
  transform-origin: center bottom;
  scrollbar-width: thin;
  scrollbar-color: color-mix(in srgb, var(--color-tooltip-text) 24%, transparent) transparent;
}
.v2tip-inner::-webkit-scrollbar {
  width: 8px;
}
.v2tip-inner::-webkit-scrollbar-track {
  background: transparent;
  margin: 10px 0;
}
.v2tip-inner::-webkit-scrollbar-thumb {
  background: color-mix(in srgb, var(--color-tooltip-text) 24%, transparent);
  border-radius: 999px;
  border: 2px solid transparent;
  background-clip: content-box;
}
.v2tip-inner::-webkit-scrollbar-thumb:hover {
  background: color-mix(in srgb, var(--color-tooltip-text) 40%, transparent);
  background-clip: content-box;
}
.tooltip-below .v2tip-inner {
  transform-origin: center top;
}
.v2tip-inner.is-swap {
  animation: v4tip-swap 160ms cubic-bezier(0.22, 1, 0.36, 1) both;
}
@keyframes v4tip-swap {
  from { opacity: 0.35; transform: translate3d(0, 3px, 0) scale(0.985); }
  to { opacity: 1; transform: translate3d(0, 0, 0) scale(1); }
}
.v2tip-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.32rem;
  margin: 0 0 9px;
  padding-bottom: 8px;
  border-bottom: 1px solid color-mix(in srgb, var(--color-tooltip-text) 9%, transparent);
  font-size: var(--font-tiny);
  font-weight: 500;
  line-height: 1.4;
  letter-spacing: 0.04em;
  color: var(--color-tooltip-meta);
}
.v2tip-tier {
  display: inline-flex;
  align-items: center;
  line-height: 1.4;
  font-variant-numeric: tabular-nums;
  opacity: 0.85;
}
.v2tip-sep {
  display: inline-flex;
  align-items: center;
  line-height: 1.4;
  opacity: 0.35;
}
.v2tip-cat-wrap {
  display: inline-flex;
  align-items: center;
  gap: 0.32rem;
  line-height: 1.4;
}
.v2tip-cat-label {
  display: inline-flex;
  align-items: center;
  line-height: 1.4;
}
.v2tip-dot {
  display: inline-block;
  width: 6.5px;
  height: 6.5px;
  border-radius: 50%;
  background: var(--dot-c, #fff);
  box-shadow: 0 0 0 0.5px color-mix(in srgb, var(--color-tooltip-text) 18%, transparent);
  flex: none;
}
.v2tip-dot.is-white {
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--color-tooltip-text) 48%, transparent);
}
.v2tip-cat-wrap .v4-cmark { width: 8px; height: 8px; min-width: 8px; min-height: 8px; flex: none; }
.v2tip-link { display: inline-flex; align-items: center; margin-left: auto; color: var(--color-accent-soft, #ff9a3c); opacity: 0.85; }
.v2tip-link svg { display: block; }
.v2tip-desc {
  margin: 0;
  font-size: var(--font-sm);
  line-height: 1.68;
  letter-spacing: 0.01em;
  color: color-mix(in srgb, var(--color-tooltip-text) 88%, transparent);
  overflow-wrap: break-word;
}
.tooltip-desc-loading { opacity: 0.65; }
.v2tip-tags {
  margin: 11px 0 0;
  padding-top: 8px;
  border-top: 1px solid color-mix(in srgb, var(--color-tooltip-text) 9%, transparent);
  font-size: var(--font-tiny);
  letter-spacing: 0.02em;
  color: var(--color-tooltip-meta);
  opacity: 0.82;
}
</style>

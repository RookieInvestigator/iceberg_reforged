<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, onUnmounted, ref } from 'vue'
import { User } from '@lucide/vue'
import { useRouter } from 'vue-router'
import { url } from '../lib/baseUrl'
import { lang } from '../lib/i18nStore'
import { user as userAtom, isSupabaseReady } from '../lib/userState'
import { useI18n } from '../lib/useI18n'
import { prefersReducedMotion } from '../lib/motion'
import meta from '../data/meta.json'
import type { IcebergMeta } from '../lib/data'
import { formatUnixDate } from '../lib/data'
import csvRaw from '../data/on-this-day.csv?raw'
import { parseCSV } from '../lib/csv'
import AsciiParticles from '../components/home/AsciiParticles.vue'
import AsciiTuner from '../components/home/AsciiTuner.vue'
import V4TitleMark from '../components/v4/V4TitleMark.vue'
import AboutModal from '../components/modals/AboutModal.vue'
import CopyrightModal from '../components/modals/CopyrightModal.vue'
import LinksModal from '../components/modals/LinksModal.vue'

const UserModal = defineAsyncComponent(() => import('../components/modals/UserModal.vue'))

const router = useRouter()
const { t } = useI18n()
const currentLang = lang

const isDev = import.meta.env.DEV
const showAbout = ref(false)
const showCopyright = ref(false)
const showLinks = ref(false)
const showUser = ref(false)
const u = userAtom
const supReady = isSupabaseReady()

const LANGS = [
  { code: 'zh', label: '中文' },
  { code: 'en', label: 'EN' },
  { code: 'ja', label: '日本語' },
]
function setLang(code: string) { lang.set(code as 'zh' | 'en' | 'ja') }

const reforgedUrl = url('/assets/v4-intro-reforged.svg')
const reforgedFailed = ref(false)
const loaded = ref(false)

// ASCII 图形背景（3 张 SVG 图形自动/手动切换 + 鼠标斥力）
const figuresRef = ref<InstanceType<typeof AsciiParticles> | null>(null)
const figureIndex = ref(0)
const figureCount = ref(3)
function onFigureChange(index: number, count: number) {
  figureIndex.value = index
  if (count > 0) figureCount.value = count
}
function pickFigure(index: number) {
  figuresRef.value?.goToGraphic(index)
}

// ── 噪点纹理（与开场页同一套 dither） ──
const grainDataUrl = ref('')
const grainStyle = computed(() => (grainDataUrl.value ? { backgroundImage: `url(${grainDataUrl.value})` } : undefined))
function buildDitherGrainDataUrl(): string {
  try {
    const size = 128
    const canvas = document.createElement('canvas')
    canvas.width = size
    canvas.height = size
    const ctx = canvas.getContext('2d')
    if (!ctx) return ''
    const img = ctx.createImageData(size, size)
    const data = img.data
    let seed = 0x51a7c3d9
    for (let i = 0; i < size * size; i++) {
      seed = (Math.imul(seed ^ (seed >>> 15), 0x85ebca6b) + 0xc2b2ae35) | 0
      const v = (seed >>> 24) & 0xff
      const o = i * 4
      data[o] = v
      data[o + 1] = v
      data[o + 2] = v
      data[o + 3] = 7
    }
    ctx.putImageData(img, 0, 0)
    return canvas.toDataURL('image/png')
  } catch {
    return ''
  }
}

// ── 入口磁吸力学 ──
interface MagnetState {
  el: HTMLElement
  x: number
  y: number
  tx: number
  ty: number
  vx: number
  vy: number
  raf: number
  last: number
}
const magnetStates = new WeakMap<HTMLElement, MagnetState>()
const magnetLive = new Set<MagnetState>()

function tickMagnet(st: MagnetState) {
  st.raf = 0
  const now = performance.now()
  const dt = Math.min(0.032, Math.max(0.001, (now - st.last) / 1000))
  st.last = now
  const stiffness = 280
  const damping = 24
  st.vx += (-stiffness * (st.x - st.tx) - damping * st.vx) * dt
  st.vy += (-stiffness * (st.y - st.ty) - damping * st.vy) * dt
  st.x += st.vx * dt
  st.y += st.vy * dt
  st.el.style.transform = `translate3d(${st.x.toFixed(2)}px, ${st.y.toFixed(2)}px, 0)`
  if (
    Math.abs(st.x - st.tx) > 0.02
    || Math.abs(st.y - st.ty) > 0.02
    || Math.abs(st.vx) > 0.05
    || Math.abs(st.vy) > 0.05
  ) {
    st.raf = requestAnimationFrame(() => tickMagnet(st))
  } else {
    st.x = st.tx
    st.y = st.ty
    st.vx = 0
    st.vy = 0
    st.el.style.transform = `translate3d(${st.x.toFixed(2)}px, ${st.y.toFixed(2)}px, 0)`
    magnetLive.delete(st)
  }
}

function magnetState(el: HTMLElement): MagnetState {
  let st = magnetStates.get(el)
  if (!st) {
    st = { el, x: 0, y: 0, tx: 0, ty: 0, vx: 0, vy: 0, raf: 0, last: 0 }
    magnetStates.set(el, st)
  }
  return st
}

function magnetTo(el: HTMLElement, tx: number, ty: number) {
  const st = magnetState(el)
  st.tx = tx
  st.ty = ty
  if (!st.raf) {
    st.last = performance.now()
    magnetLive.add(st)
    st.raf = requestAnimationFrame(() => tickMagnet(st))
  }
}

function onMagnetMove(e: PointerEvent) {
  if (e.pointerType === 'touch' || prefersReducedMotion()) return
  const el = e.currentTarget as HTMLElement
  const rect = el.getBoundingClientRect()
  if (!rect.width || !rect.height) return
  const strength = Number(el.dataset.hv4Magnet || 4)
  const dx = ((e.clientX - (rect.left + rect.width / 2)) / rect.width) * 2
  const dy = ((e.clientY - (rect.top + rect.height / 2)) / rect.height) * 2
  const clamp = (v: number) => Math.max(-1, Math.min(1, v))
  magnetTo(el, clamp(dx) * strength, clamp(dy) * strength)
}

function onMagnetLeave(e: PointerEvent) {
  magnetTo(e.currentTarget as HTMLElement, 0, 0)
}

function stopMagnets() {
  for (const st of magnetLive) {
    if (st.raf) cancelAnimationFrame(st.raf)
    st.raf = 0
    st.el.style.transform = ''
  }
  magnetLive.clear()
}

// ── 光标圆环：作为画面里的「点」 ──
const ringEl = ref<HTMLDivElement | null>(null)
let ringRaf = 0
let ringMove: ((e: PointerEvent) => void) | null = null
let ringActive = false
function initCursorRing() {
  const el = ringEl.value
  if (!el || ringActive) return
  if (!window.matchMedia('(pointer: fine)').matches) return
  if (prefersReducedMotion()) return
  ringActive = true
  let x = window.innerWidth / 2
  let y = window.innerHeight / 2
  let tx = x
  let ty = y
  function step() {
    if (!el || !ringActive) return
    ringRaf = 0
    x += (tx - x) * 0.16
    y += (ty - y) * 0.16
    el.style.transform = `translate3d(${x}px, ${y}px, 0)`
    if (Math.abs(tx - x) > 0.3 || Math.abs(ty - y) > 0.3) ringRaf = requestAnimationFrame(step)
  }
  function schedule() {
    if (ringActive && !ringRaf) ringRaf = requestAnimationFrame(step)
  }
  ringMove = (e: PointerEvent) => {
    tx = e.clientX
    ty = e.clientY
    schedule()
  }
  window.addEventListener('pointermove', ringMove, { passive: true })
}
function stopCursorRing() {
  ringActive = false
  if (ringRaf) cancelAnimationFrame(ringRaf)
  ringRaf = 0
  if (ringMove) window.removeEventListener('pointermove', ringMove)
  ringMove = null
}

// ── 数据统计与历史上的今天 ──
const data = meta as IcebergMeta
const buildDate = formatUnixDate(data.generatedAt)
const entryCount = computed(() => data.total)
const tierCount = computed(() => data.tierOrder.length)
const categoryCount = computed(() => Object.keys(data.categoryColors).length)
const statsText = computed(() =>
  t('homeStats').replace('{count}', String(entryCount.value)).replace('{tiers}', String(tierCount.value)).replace('{cats}', String(categoryCount.value)))

const allEvents = parseCSV(csvRaw) as Record<string, string>[]
const today = new Date()
const mmdd = String(today.getMonth() + 1).padStart(2, '0') + '-' + String(today.getDate()).padStart(2, '0')
const todayEvent = computed(() => allEvents.find(e => e.date === mmdd) || null)

onMounted(() => {
  grainDataUrl.value = buildDitherGrainDataUrl()

  requestAnimationFrame(() => {
    loaded.value = true
    document.dispatchEvent(new CustomEvent('vue-ready'))
  })

  initCursorRing()

  if (supReady) {
    const preload = () => import('../lib/authStore')
    if (typeof requestIdleCallback === 'function') requestIdleCallback(preload, { timeout: 3000 })
    else window.setTimeout(preload, 800)
  }
})

onUnmounted(() => {
  stopMagnets()
  stopCursorRing()
})
</script>

<template>
  <main class="hv4-home" :class="{ 'hv4-home--loaded': loaded }">
    <!-- 全屏 ASCII 图形背景（原首页粒子效果的 Efecto 块字符版） -->
    <div class="hv4-bg" aria-hidden="true">
      <div class="hv4-ascii-bg">
        <AsciiParticles
          ref="figuresRef"
          :interactive="true"
          :paused="showAbout || showCopyright || showLinks || showUser"
          @change="onFigureChange"
        />
      </div>
      <div class="hv4-grain" :style="grainStyle" />
      <div class="hv4-scrim" />
    </div>

    <div ref="ringEl" class="hv4-ring" aria-hidden="true" />

    <!-- 顶部：登录/用户入口 + 语言切换（退到角落，不和主标题抢位置） -->
    <div class="hv4-top">
      <button v-if="supReady" type="button" class="hv4-user" @click="showUser = true">
        <User v-if="!u" :size="14" :stroke-width="2" aria-hidden="true" />
        <span v-else class="hv4-user-dot" aria-hidden="true"></span>
        <span>{{ u ? u.displayName : t('login') }}</span>
      </button>

      <div class="hv4-lang" role="group" aria-label="Language">
        <button
          v-for="l in LANGS"
          :key="l.code"
          type="button"
          :class="{ 'is-active': currentLang === l.code }"
          @click="setLang(l.code)"
        >{{ l.label }}</button>
      </div>
    </div>

    <!-- 版面构成：左文右形（疏密 / 大小长短 / 虚对实 + 直曲） -->
    <section class="hv4-hero">
      <div class="hv4-col">
        <header class="hv4-head">
          <p class="hv4-eyebrow">Chinese Oddities Iceberg · Reforged</p>
          <div class="hv4-wordmark-slot">
            <div class="hv4-wordmark">
              <h1 class="hv4-tmark-wrap">
                <span class="hv4-sr-only">{{ t('siteTitle') }}</span>
                <V4TitleMark alt="" aria-hidden="true" />
              </h1>
              <img
                v-if="!reforgedFailed"
                :src="reforgedUrl"
                alt=""
                class="hv4-reforged"
                decoding="sync"
                draggable="false"
                @error="reforgedFailed = true"
              >
            </div>
          </div>
          <p class="hv4-stats">{{ statsText }}</p>
        </header>

        <span class="hv4-rule" aria-hidden="true" />

        <div class="hv4-actions">
          <button
            class="hv4-primary"
            type="button"
            data-hv4-magnet="7"
            @pointermove="onMagnetMove"
            @pointerleave="onMagnetLeave"
            @click="router.push('/v4')"
          >
            <span>{{ t('homeIcebergCta') }}</span>
            <span class="hv4-primary-arrow" aria-hidden="true">→</span>
          </button>

          <nav class="hv4-links" aria-label="Secondary">
            <button class="hv4-link" type="button" @click="router.push('/3d')">{{ t('homeCta2Title') }}</button>
            <button class="hv4-link" type="button" @click="router.push('/ancient-book')">{{ t('homeCta3Title') }}</button>
            <button class="hv4-link" type="button" @click="router.push('/stars')">{{ t('homeCtaStarsTitle') }}</button>
            <button class="hv4-link" type="button" @click="router.push('/handbook')">{{ t('homeGlossary') }}</button>
            <button class="hv4-link" type="button" @click="showAbout = true">{{ t('homeAbout') }}</button>
            <button class="hv4-link" type="button" @click="showLinks = true">{{ t('homeLinks') }}</button>
            <button v-if="isDev" class="hv4-link is-dev" type="button" @click="router.push('/dev-data')">DEV</button>
          </nav>
        </div>

        <div class="hv4-meta">
          <button class="hv4-today" type="button" @click="router.push('/on-this-day')">
            <span class="hv4-today-date">{{ String(today.getMonth() + 1).padStart(2, '0') }}.{{ String(today.getDate()).padStart(2, '0') }}</span>
            <span class="hv4-today-sep" aria-hidden="true">/</span>
            <span v-if="todayEvent" class="hv4-today-event">{{ todayEvent.year }} · {{ todayEvent.title }}</span>
            <span v-else class="hv4-today-event">{{ t('navOnThisDay') }}</span>
            <span class="hv4-today-arrow" aria-hidden="true">→</span>
          </button>

          <div class="hv4-figures" role="group" aria-label="ASCII 图形切换">
            <button
              v-for="i in figureCount"
              :key="i"
              type="button"
              class="hv4-figure-dot"
              :class="{ on: figureIndex === i - 1 }"
              :aria-label="`切换 ASCII 图形 ${i}`"
              :aria-pressed="figureIndex === i - 1"
              @click="pickFigure(i - 1)"
            />
          </div>
        </div>

        <div class="hv4-wip">
          <span class="hv4-wip-label">{{ t('homeWip') }}</span>
          <span class="hv4-wip-item" :title="t('homeWipEuus')">{{ t('homeWipEuus') }}</span>
          <span class="hv4-wip-sep" aria-hidden="true">/</span>
          <span class="hv4-wip-item" :title="t('homeWipJpkr')">{{ t('homeWipJpkr') }}</span>
        </div>
      </div>
    </section>

    <AboutModal
      v-if="showAbout"
      :build-date="buildDate"
      :entry-count="entryCount"
      @close="showAbout = false"
      @open-copyright="showAbout = false; showCopyright = true"
    />
    <CopyrightModal v-if="showCopyright" @close="showCopyright = false" />
    <LinksModal v-if="showLinks" @close="showLinks = false" />
    <UserModal v-if="showUser" @close="showUser = false" />
    <AsciiTuner v-if="isDev" />
  </main>
</template>

<style scoped>
.hv4-home {
  position: relative;
  min-height: 100dvh;
  overflow-x: clip;
  background: #03050a;
  color: var(--color-text-primary);
  font-family: var(--font-sans);
  -webkit-font-smoothing: antialiased;
  --hv4-pad: clamp(1.5rem, 5vw, 5rem);
}

.hv4-bg {
  position: fixed;
  inset: 0;
  z-index: 0;
  overflow: hidden;
  background: #03050a;
}
.hv4-ascii-bg {
  position: absolute;
  inset: 0;
  opacity: 0;
  transition: opacity 0.9s ease;
}
.hv4-home--loaded .hv4-ascii-bg { opacity: 1; }
.hv4-grain {
  position: absolute;
  inset: 0;
  background-repeat: repeat;
  background-size: 128px 128px;
  opacity: 0.18;
  pointer-events: none;
}
.hv4-scrim {
  position: absolute;
  inset: 0;
  z-index: 3;
  pointer-events: none;
  background:
    linear-gradient(90deg, rgba(3, 5, 10, 0.9) 0%, rgba(3, 5, 10, 0.72) 30%, rgba(3, 5, 10, 0.24) 58%, rgba(3, 5, 10, 0.46) 100%),
    linear-gradient(180deg, rgba(3, 5, 10, 0.5) 0%, rgba(3, 5, 10, 0.06) 34%, rgba(3, 5, 10, 0.58) 100%);
}

.hv4-ring {
  position: fixed;
  left: -20px;
  top: -20px;
  width: 40px;
  height: 40px;
  border-radius: 50%;
  border: 1.5px solid color-mix(in srgb, var(--color-accent-bright) 36%, transparent);
  pointer-events: none;
  z-index: 9998;
}

/* ── 顶部角落工具 ── */
.hv4-top {
  position: absolute;
  top: calc(1.25rem + var(--bulletin-offset, 0px));
  right: var(--hv4-pad);
  z-index: 8;
  display: flex;
  align-items: center;
  gap: 0.5rem;
}
.hv4-lang {
  display: inline-flex;
  padding: 2px;
  gap: 1px;
  background: rgba(8, 10, 14, 0.52);
  border: 1px solid var(--white-10);
  border-radius: 999px;
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
}
.hv4-lang button {
  border: none;
  background: none;
  cursor: pointer;
  padding: 0.18rem 0.55rem;
  border-radius: 999px;
  font-size: var(--font-tiny);
  font-weight: 400;
  color: var(--white-48);
  transition: all 0.2s ease;
}
.hv4-lang button.is-active { background: var(--white-14); color: var(--color-text-primary); }
.hv4-lang button:focus-visible { outline: 2px solid var(--color-accent); outline-offset: 2px; border-radius: 6px; }
.hv4-user {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  padding: 0.18rem 0.55rem;
  border-radius: 999px;
  border: 1px solid var(--white-10);
  background: rgba(8, 10, 14, 0.52);
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
  font-size: var(--font-tiny);
  font-weight: 400;
  color: var(--white-58);
  cursor: pointer;
  transition: color 0.2s, background 0.2s, border-color 0.2s;
}
.hv4-user:hover {
  color: var(--color-accent-soft);
  background: rgba(16, 20, 28, 0.78);
  border-color: rgba(255, 154, 60, 0.28);
}
.hv4-user:focus-visible { outline: 2px solid var(--color-accent); outline-offset: 2px; border-radius: 999px; }
.hv4-user-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--color-accent-soft);
  box-shadow: 0 0 8px rgba(255, 179, 111, 0.6);
}

/* ── 主体构图：左文右形，大面积负空间留给 ASCII 图形 ── */
.hv4-hero {
  position: relative;
  z-index: 5;
  min-height: 100dvh;
  display: flex;
  align-items: center;
  padding: clamp(6rem, 11vh, 8rem) var(--hv4-pad) clamp(2.5rem, 6vh, 4rem);
}
.hv4-col {
  width: min(540px, 44vw);
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: clamp(1.1rem, 2.5vh, 1.75rem);
  margin-left: clamp(0rem, 2.5vw, 2rem);
}

/* 标题组：大字号字标 vs 微型等宽信息（大小 / 长短） */
.hv4-head {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  width: 100%;
}
.hv4-eyebrow {
  margin: 0 0 clamp(0.7rem, 1.8vh, 1.1rem);
  font-family: var(--font-mono, ui-monospace, monospace);
  font-size: var(--font-micro);
  letter-spacing: 0.34em;
  text-transform: uppercase;
  color: rgba(255, 255, 255, 0.38);
}
.hv4-wordmark-slot {
  width: min(430px, 100%);
  pointer-events: none;
  transform-origin: center center;
}
.hv4-wordmark {
  position: relative;
  width: 100%;
  opacity: 0;
  transform: translateY(14px);
  transition: opacity 0.85s var(--ease-out) 0.06s, transform 0.95s var(--ease-out) 0.06s;
  line-height: 0;
  will-change: transform, opacity;
}
.hv4-home--loaded .hv4-wordmark { opacity: 1; transform: translateY(0); }
.hv4-tmark-wrap {
  position: relative;
  margin: 0;
  width: 100%;
  line-height: 0;
  filter: drop-shadow(0 10px 28px rgba(0, 0, 0, 0.42));
}
.hv4-sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}
.hv4-reforged {
  position: absolute;
  right: -8%;
  top: 48%;
  width: 34%;
  height: auto;
  aspect-ratio: 380.75 / 221.18;
  pointer-events: none;
  user-select: none;
  -webkit-user-select: none;
}
.hv4-stats {
  margin: clamp(0.6rem, 1.6vh, 0.95rem) 0 0;
  font-family: var(--font-mono, ui-monospace, monospace);
  font-size: var(--font-tiny);
  letter-spacing: 0.12em;
  color: rgba(255, 255, 255, 0.5);
  font-variant-numeric: tabular-nums;
  opacity: 0;
  transition: opacity 0.7s ease 0.2s;
}
.hv4-home--loaded .hv4-stats { opacity: 1; }

/* 短横线：直 vs 曲、实线 vs 有机字符块 */
.hv4-rule {
  display: block;
  width: 52px;
  height: 1px;
  background: linear-gradient(90deg, var(--color-accent-soft), rgba(255, 154, 60, 0));
  opacity: 0;
  transition: opacity 0.7s ease 0.3s, width 0.8s var(--ease-out) 0.3s;
  width: 16px;
}
.hv4-home--loaded .hv4-rule { opacity: 1; width: 52px; }

/* 入口区：实心胶囊（实）与幽灵文字链（虚） */
.hv4-actions {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: clamp(1rem, 2.1vh, 1.35rem);
  opacity: 0;
  transform: translateY(12px);
  transition: opacity 0.8s var(--ease-out) 0.22s, transform 0.85s var(--ease-out) 0.22s;
}
.hv4-home--loaded .hv4-actions { opacity: 1; transform: translateY(0); }
.hv4-primary {
  display: inline-flex;
  align-items: center;
  gap: 0.7rem;
  padding: 0.76rem 1.5rem;
  border-radius: 999px;
  border: none;
  background: rgba(242, 246, 252, 0.94);
  color: #070a10;
  font-size: var(--font-sm);
  font-weight: 600;
  letter-spacing: 0.14em;
  cursor: pointer;
  will-change: transform;
  box-shadow: 0 14px 42px rgba(0, 0, 0, 0.42), 0 0 0 1px rgba(255, 255, 255, 0.1);
  transition: background 0.25s ease, box-shadow 0.25s ease, color 0.25s ease;
}
.hv4-primary:hover,
.hv4-primary:focus-visible {
  background: #fff;
  box-shadow: 0 16px 48px rgba(0, 0, 0, 0.5), 0 0 34px rgba(255, 140, 50, 0.22);
  outline: none;
}
.hv4-primary:focus-visible { outline: 2px solid var(--color-accent); outline-offset: 3px; }
.hv4-primary-arrow {
  color: #d2570a;
  transition: transform 0.25s ease;
}
.hv4-primary:hover .hv4-primary-arrow { transform: translateX(3px); }

.hv4-links {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-start;
  gap: 0.35rem 1.05rem;
  max-width: 31rem;
}
.hv4-link {
  padding: 0.16rem 0;
  border: none;
  background: transparent;
  cursor: pointer;
  font-size: var(--font-xs);
  letter-spacing: 0.05em;
  color: rgba(255, 255, 255, 0.48);
  transition: color 0.2s ease;
}
.hv4-link:hover,
.hv4-link:focus-visible { color: #fff; outline: none; }
.hv4-link.is-accent { color: var(--color-accent-soft); }
.hv4-link.is-accent:hover { color: #fff; }
.hv4-link.is-dev { color: var(--white-22); font-family: var(--font-mono, ui-monospace, monospace); font-size: var(--font-micro); letter-spacing: 0.1em; }

/* 底部信息栏：长发丝线 + 稀疏小字 + 图形切换点 */
.hv4-meta {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
  padding-top: 0.85rem;
  border-top: 1px solid rgba(255, 255, 255, 0.12);
  opacity: 0;
  transition: opacity 0.8s ease 0.38s;
}
.hv4-home--loaded .hv4-meta { opacity: 1; }
.hv4-today {
  display: inline-flex;
  align-items: baseline;
  gap: 0.45rem;
  min-width: 0;
  padding: 0;
  border: none;
  background: transparent;
  cursor: pointer;
  text-align: left;
  font-size: var(--font-micro);
  letter-spacing: 0.03em;
  color: rgba(255, 255, 255, 0.42);
  transition: color 0.2s ease;
}
.hv4-today:hover { color: var(--color-accent-soft); }
.hv4-today-date {
  font-family: var(--font-mono, ui-monospace, monospace);
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.08em;
  color: rgba(255, 255, 255, 0.76);
}
.hv4-today-sep { color: var(--white-20); }
.hv4-today-event {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 26ch;
}
.hv4-today-arrow { transition: transform 0.2s ease; }
.hv4-today:hover .hv4-today-arrow { transform: translateX(3px); }

.hv4-figures {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 0.42rem;
}
.hv4-figure-dot {
  width: 5px;
  height: 5px;
  padding: 0;
  border: none;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.24);
  cursor: pointer;
  transition: width 0.22s ease, background-color 0.22s ease;
}
.hv4-figure-dot:hover { background: rgba(255, 255, 255, 0.6); }
.hv4-figure-dot.on { width: 18px; background: var(--color-accent-soft); }
.hv4-figure-dot:focus-visible { outline: 2px solid var(--color-accent); outline-offset: 2px; }

.hv4-wip {
  display: flex;
  align-items: center;
  gap: 0.45rem;
  flex-wrap: wrap;
  font-size: var(--font-micro);
  color: var(--white-22);
  opacity: 0.5;
  user-select: none;
  transition: opacity 0.3s ease, color 0.3s ease;
}
.hv4-wip:hover { opacity: 1; color: var(--white-45); }
.hv4-wip-label {
  font-size: 0.86em;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  border: 1px solid currentColor;
  border-radius: 999px;
  padding: 0.04rem 0.45rem;
}
.hv4-wip-item { position: relative; cursor: default; transition: text-shadow 0.3s ease; }
.hv4-wip:hover .hv4-wip-item { text-shadow: 0 0 8px rgba(255, 179, 111, 0.35); }
.hv4-wip-sep { opacity: 0.5; }

/* ── 中等屏幕：字标略收，保留左文右形 ── */
@media (max-width: 1120px) {
  .hv4-col { width: min(480px, 50vw); }
}

/* ── 窄屏：单列构成，字标在上、图形退为中景、入口沉底 ── */
@media (max-width: 900px) {
  .hv4-home { --hv4-pad: clamp(1.15rem, 5vw, 2rem); }
  .hv4-scrim {
    background:
      linear-gradient(180deg, rgba(3, 5, 10, 0.62) 0%, rgba(3, 5, 10, 0.16) 30%, rgba(3, 5, 10, 0.52) 62%, rgba(3, 5, 10, 0.92) 100%),
      radial-gradient(ellipse 90% 60% at 50% 38%, transparent 20%, rgba(3, 5, 10, 0.54) 100%);
  }
  .hv4-top {
    position: fixed;
    top: max(0.85rem, env(safe-area-inset-top));
    right: 1rem;
    left: auto;
  }
  .hv4-home--loaded .hv4-ascii-bg { opacity: 0.82; }
  .hv4-ring { display: none; }
  .hv4-hero {
    align-items: flex-start;
    min-height: 100dvh;
    padding-top: max(5.5rem, calc(env(safe-area-inset-top) + 4.5rem));
    padding-bottom: max(2rem, env(safe-area-inset-bottom));
  }
  .hv4-col {
    width: 100%;
    margin-left: 0;
    gap: clamp(1.05rem, 2.6vh, 1.5rem);
  }
  .hv4-wordmark-slot { width: min(300px, 78vw); }
  .hv4-reforged { right: -4%; top: 62%; width: 44%; }
  .hv4-links { gap: 0.45rem 0.95rem; max-width: 100%; }
  .hv4-meta { margin-top: auto; }
  .hv4-today-event { max-width: 18ch; }
  .hv4-primary:active { transform: scale(0.98); }
}

/* 高度很矮的横屏：压缩纵向间距 */
@media (max-height: 620px) and (min-width: 901px) {
  .hv4-hero { padding-top: 4.5rem; padding-bottom: 1.5rem; }
  .hv4-col { gap: 0.85rem; }
  .hv4-wordmark-slot { width: min(340px, 100%); }
}

@media (prefers-reduced-motion: reduce) {
  .hv4-ascii-bg,
  .hv4-wordmark,
  .hv4-stats,
  .hv4-rule,
  .hv4-actions,
  .hv4-meta { transition: none !important; opacity: 1 !important; transform: none !important; }
  .hv4-rule { width: 52px !important; }
  .hv4-ring { display: none; }
}
</style>

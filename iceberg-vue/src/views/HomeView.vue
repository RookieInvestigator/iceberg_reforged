<script setup lang="ts">
import { computed, defineAsyncComponent, onActivated, onDeactivated, onMounted, onUnmounted, ref } from 'vue'
import { User } from '@lucide/vue'
import { useRouter } from 'vue-router'
import { lang } from '../lib/i18nStore'
import { user as userAtom, isSupabaseReady } from '../lib/userState'
import { useI18n } from '../lib/useI18n'
// 首页只展示统计数字（词条数 / 层级数 / 分类数 / 生成时间）—— 走轻量 meta.json（~3.5KB）。
// 不导入 iceberg.json：那会拉下 ~800KB 的词条数据 chunk 并进入首屏关键路径。
import meta from '../data/meta.json'
import type { IcebergMeta } from '../lib/data'
import { formatUnixDate } from '../lib/data'
import csvRaw from '../data/on-this-day.csv?raw'
import { parseCSV } from '../lib/csv'
import LiquidGradient from '../components/layout/LiquidGradient.vue'
import { BG_COLORS, BG_TUNING } from '../lib/bgTheme'
import IcebergParticles from '../components/home/IcebergParticles.vue'
import AboutModal from '../components/modals/AboutModal.vue'
import CopyrightModal from '../components/modals/CopyrightModal.vue'
import LinksModal from '../components/modals/LinksModal.vue'
import { prefersReducedMotion } from '../lib/motion'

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

// 移动端检测：≤ 859px 跳过粒子冰山（竖屏构图不适用 + 省性能），液态背景独自承担氛围
const isMobile = ref(false)
let mobileMq: MediaQueryList | null = null
function onMobileChange(e: MediaQueryListEvent) { isMobile.value = e.matches }

const LANGS = [
  { code: 'zh', label: '中文' },
  { code: 'en', label: 'EN' },
  { code: 'ja', label: '日本語' },
]
function setLang(code: string) { lang.set(code as 'zh' | 'en' | 'ja') }

const loaded = ref(false)
onMounted(() => {
  requestAnimationFrame(() => {
    loaded.value = true
    document.dispatchEvent(new CustomEvent('vue-ready'))
  })
  // 移动端检测（SSR 阶段 window 不存在，安全跳过；hydrate 后由 onMounted 修正）
  if (typeof window.matchMedia === 'function') {
    mobileMq = window.matchMedia('(max-width: 859px)')
    isMobile.value = mobileMq.matches
    mobileMq.addEventListener('change', onMobileChange)
  }
  // P1-10: 空闲时加载 authStore（恢复会话/监听登录态），SDK 不进首屏关键路径
  if (supReady) {
    const preload = () => import('../lib/authStore')
    if (typeof requestIdleCallback === 'function') requestIdleCallback(preload, { timeout: 3000 })
    else window.setTimeout(preload, 800)
  }
})

// 液态种子：每次进入页面（含 keep-alive 切回）重新随机，图案不重复
const bgSeed = ref(Math.floor(Math.random() * 1001))
function rerollSeed() { bgSeed.value = Math.floor(Math.random() * 1001) }

onActivated(() => { rerollSeed() })

// 数据统计（来源 meta.json，无需全量词条数据）
const data = meta as IcebergMeta
const buildDate = formatUnixDate(data.generatedAt)
const entryCount = computed(() => data.total)
const tierCount = computed(() => data.tierOrder.length)
const categoryCount = computed(() => Object.keys(data.categoryColors).length)
const statsText = computed(() =>
  t('homeStats').replace('{count}', String(entryCount.value)).replace('{tiers}', String(tierCount.value)).replace('{cats}', String(categoryCount.value)))

// 历史上的今天：今天的事件（无则仅显示日期 + 名称）
const allEvents = parseCSV(csvRaw) as Record<string, string>[]
const today = new Date()
const mmdd = String(today.getMonth() + 1).padStart(2, '0') + '-' + String(today.getDate()).padStart(2, '0')
const todayEvent = computed(() => allEvents.find(e => e.date === mmdd) || null)

// 光标圆环（桌面 pointer:fine，橙色淡环，跟随原 Hero 光标语言）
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
  let x = window.innerWidth / 2, y = window.innerHeight / 2, tx = x, ty = y
  function step() {
    if (!el || !ringActive) return
    ringRaf = 0
    x += (tx - x) * 0.16; y += (ty - y) * 0.16
    el.style.transform = 'translate3d(' + x + 'px, ' + y + 'px, 0)'
    if (Math.abs(tx - x) > 0.3 || Math.abs(ty - y) > 0.3) ringRaf = requestAnimationFrame(step)
  }
  function schedule() { if (ringActive && !ringRaf) ringRaf = requestAnimationFrame(step) }
  ringMove = (e: PointerEvent) => { tx = e.clientX; ty = e.clientY; schedule() }
  window.addEventListener('pointermove', ringMove, { passive: true })
}
function stopCursorRing() {
  ringActive = false
  if (ringRaf) cancelAnimationFrame(ringRaf)
  ringRaf = 0
  if (ringMove) window.removeEventListener('pointermove', ringMove)
  ringMove = null
}

onMounted(initCursorRing)
// keep-alive 切走后停止光标圆环 RAF，切回再恢复
onActivated(() => { if (!ringActive) initCursorRing() })
onDeactivated(stopCursorRing)
onUnmounted(() => {
  stopCursorRing()
  if (mobileMq) mobileMq.removeEventListener('change', onMobileChange)
})
</script>

<template>
  <main class="ds-home" :class="{ 'ds-home--loaded': loaded }">
    <div ref="ringEl" class="ds-ring" aria-hidden="true"></div>

    <!-- 全页液态背景（头尾完全透明融入，叠加 V4 破晓橙 × 冰川蓝微弱氛围层） -->
    <div class="ds-bg" aria-hidden="true">
      <!-- 流体背景：配色与亮暗/饱和统一在 src/lib/bgTheme.ts 调，勿在此改色值 -->
      <LiquidGradient v-bind="BG_COLORS" :seed="bgSeed" :turb-iter="7" :fps="30" :brightness="BG_TUNING.brightness" :saturation="BG_TUNING.saturation" :dark-shift="BG_TUNING.darkShift" />
      <span class="ds-bg-vignette"></span>
    </div>

    <!-- 左上角：登录/用户入口 + 语言切换 -->
    <div class="ds-top-left">
      <button v-if="supReady" type="button" class="ds-user" @click="showUser = true">
        <User v-if="!u" :size="14" :stroke-width="2" aria-hidden="true" />
        <span v-else class="ds-user-dot" aria-hidden="true"></span>
        <span>{{ u ? u.displayName : t('login') }}</span>
      </button>

      <div class="ds-lang" role="group" aria-label="Language">
        <button v-for="l in LANGS" :key="l.code" type="button"
          :class="{ 'is-active': currentLang === l.code }"
          @click="setLang(l.code)">{{ l.label }}</button>
      </div>

    </div>

    <!-- Hero：全屏粒子冰山（包围盒=整个屏幕，放大出屏，屏幕边缘切割）+ 内容层 -->
    <section class="ds-hero">
      <div class="ds-berg-wrap">
        <IcebergParticles v-if="!isMobile" :label="t('homeIcebergCta')" />
      </div>
      <div class="ds-hero-inner">
        <!-- 左栏 -->
        <div class="ds-hero-left">
          <!-- 历史上的今天：一行文字（今天的事件 / 无事件仅日期 + 名称） -->
          <button class="ds-today group inline-flex items-baseline gap-2 border-none bg-transparent cursor-pointer p-0 text-sm text-white-52 text-left transition-colors duration-200 hover:text-accent-soft" @click="router.push('/on-this-day')">
            <span class="font-mono tabular-nums text-white-85 tracking-[0.04em]">{{ String(today.getMonth() + 1).padStart(2, '0') }}.{{ String(today.getDate()).padStart(2, '0') }}</span>
            <span class="text-white-22" aria-hidden="true">｜</span>
            <span v-if="todayEvent" class="max-w-[36ch] overflow-hidden text-ellipsis whitespace-nowrap">{{ todayEvent.year }} · {{ todayEvent.title }}</span>
            <span v-else class="max-w-[36ch] overflow-hidden text-ellipsis whitespace-nowrap">{{ t('navOnThisDay') }}</span>
            <span class="transition-transform duration-200 group-hover:translate-x-[3px]" aria-hidden="true">→</span>
          </button>

          <div class="ds-title-block">
            <p class="ds-kicker">Chinese Oddities Iceberg · Reforged</p>
            <h1 class="m-0 font-sans text-[clamp(2.1rem,5.2vw,3rem)] max-[639px]:text-[2.3rem] font-black tracking-[0.14em] leading-[1.26] text-white-95">{{ t('siteTitle') }}</h1>
            <p class="m-0 mt-2 text-xs text-white-40 tabular-nums tracking-[0.04em]">{{ statsText }}</p>
          </div>

          <!-- 主卡区：冰山图 2×2（左下），3D 冰山 / 古籍各占右上右下（保留经典构图，融入 V4 暗曜石玻璃质感） -->
          <div class="ds-cards">
            <button class="ds-cta ds-card--main" @click="router.push('/')">
              <span class="ds-main-top">
                <span class="ds-cta-title">{{ t('navIceberg') }}</span>
                <span class="ds-cta-desc">{{ t('homeDive') }}</span>
              </span>
              <span class="ds-cta-arrow" aria-hidden="true">→</span>
            </button>
            <button class="ds-cta" @click="router.push('/3d')">
              <span class="ds-cta-title">{{ t('homeCta2Title') }}</span>
              <span class="ds-cta-desc">{{ t('homeCta2Desc') }}</span>
            </button>
            <button class="ds-cta" @click="router.push('/ancient-book')">
              <span class="ds-cta-title">{{ t('homeCta3Title') }}</span>
              <span class="ds-cta-desc">{{ t('homeCta3Desc') }}</span>
            </button>
          </div>

          <!-- 文字入口（新增 V4 快捷入口，保持原清爽横向列表） -->
          <nav class="flex flex-wrap gap-[1.1rem]" aria-label="Secondary">
            <button class="border-none bg-transparent p-0 text-left text-xs text-accent-soft no-underline cursor-pointer transition-colors duration-200 hover:text-white-95" @click="router.push('/v4')">{{ t('homeNavV4') }}</button>
            <button v-if="isDev" class="border-none bg-transparent p-0 text-left text-xs text-white-35 no-underline cursor-pointer transition-colors duration-200 hover:text-white-90" @click="router.push('/home-v4')">{{ t('homeNavHomeV4') }}</button>
            <button class="border-none bg-transparent p-0 text-left text-xs text-white-35 no-underline cursor-pointer transition-colors duration-200 hover:text-white-90" @click="router.push('/stars')">{{ t('homeCtaStarsTitle') }}</button>
            <button class="border-none bg-transparent p-0 text-left text-xs text-white-35 no-underline cursor-pointer transition-colors duration-200 hover:text-white-90" @click="router.push('/handbook')">{{ t('homeGlossary') }}</button>
            <button type="button" class="border-none bg-transparent p-0 text-left text-xs text-white-35 no-underline cursor-pointer transition-colors duration-200 hover:text-white-90" @click="showAbout = true">{{ t('homeAbout') }}</button>
            <button type="button" class="border-none bg-transparent p-0 text-left text-xs text-white-35 no-underline cursor-pointer transition-colors duration-200 hover:text-white-90" @click="showLinks = true">{{ t('homeLinks') }}</button>
            <!-- 开发模式专属：数据总览入口（生产构建不存在） -->
            <button v-if="isDev" type="button" class="border-none bg-transparent p-0 text-left text-xs text-white-20 no-underline cursor-pointer transition-colors duration-200 hover:text-white-70" @click="router.push('/dev-data')">开发数据 <span class="text-white-15">· DEV</span></button>
          </nav>

          <!-- 彩蛋：制作中的冰山图（低调，不醒目；hover 才轻微提亮） -->
          <div class="ds-wip">
            <span class="ds-wip-label">{{ t('homeWip') }}</span>
            <span class="ds-wip-item" :title="t('homeWipEuus')">{{ t('homeWipEuus') }}</span>
            <span class="ds-wip-sep" aria-hidden="true">/</span>
            <span class="ds-wip-item" :title="t('homeWipJpkr')">{{ t('homeWipJpkr') }}</span>
          </div>
        </div>

        <!-- 右栏占位（保持左 52% / 右 48% 布局与底部对齐；视觉由全屏冰山承担） -->
        <div class="ds-berg-space" aria-hidden="true"></div>
      </div>
    </section>

    <AboutModal v-if="showAbout" :build-date="buildDate" :entry-count="entryCount" @close="showAbout = false" @open-copyright="showAbout = false; showCopyright = true" />
    <CopyrightModal v-if="showCopyright" @close="showCopyright = false" />
    <LinksModal v-if="showLinks" @close="showLinks = false" />
    <UserModal v-if="showUser" @close="showUser = false" />
  </main>
</template>

<style scoped>
/* ═══ 基调：原版暗色深海（黑蓝橙） × V4 暗曜石玻璃与破晓渐变微调 ═══ */
.ds-home {
  position: relative; min-height: 100dvh;
  display: flex; flex-direction: column;
  background: #050505;
  color: var(--color-text-primary);
  font-family: var(--font-sans);
  -webkit-font-smoothing: antialiased;
  --page-pad: clamp(1.25rem, 4vw, 2.5rem);
  --page-max: 1280px;
}
.ds-home--loaded .ds-bg,
.ds-home--loaded .ds-berg-wrap { opacity: 1; }

.ds-ring {
  position: fixed; left: -20px; top: -20px;
  width: 40px; height: 40px; border-radius: 50%;
  border: 1.5px solid color-mix(in srgb, var(--color-accent-bright) 35%, transparent);
  pointer-events: none; z-index: 9998;
}

/* 左上角工具组：语言切换 + 登录/用户入口 */
.ds-top-left {
  position: absolute; top: calc(0.9rem + var(--bulletin-offset, 0px)); left: calc(max(var(--page-pad), calc((100vw - var(--page-max)) / 2 + var(--page-pad))) - 0.675rem);
  z-index: 5;
  display: flex; align-items: center; gap: 0.5rem;
}

/* 悬浮语言切换（V4 暗曜石玻璃质感，外缘与文字左缘光学对齐） */
.ds-lang {
  display: inline-flex; padding: 2px; gap: 1px;
  background: rgba(8, 10, 14, 0.58);
  border: 1px solid var(--white-10);
  border-radius: 999px;
  backdrop-filter: blur(12px); -webkit-backdrop-filter: blur(12px);
}
.ds-lang button {
  border: none; background: none; cursor: pointer;
  padding: 0.18rem 0.55rem; border-radius: 999px;
  font-size: var(--font-tiny); font-weight: 400; color: var(--white-48);
  transition: all 0.2s ease;
}
.ds-lang button.is-active { background: var(--white-14); color: var(--color-text-primary); }
.ds-lang button:focus-visible {
  outline: 2px solid var(--color-accent); outline-offset: 2px; border-radius: 6px;
}

/* 登录 / 用户入口（与语言按钮同尺寸） */
.ds-user {
  display: inline-flex; align-items: center; gap: 0.35rem;
  padding: 0.18rem 0.55rem; border-radius: 999px;
  border: 1px solid var(--white-10);
  background: rgba(8, 10, 14, 0.58);
  backdrop-filter: blur(12px); -webkit-backdrop-filter: blur(12px);
  font-size: var(--font-tiny); font-weight: 400; color: var(--white-58);
  cursor: pointer;
  transition: color 0.2s, background 0.2s, border-color 0.2s;
}
.ds-user:hover {
  color: var(--color-accent-soft);
  background: rgba(16, 20, 28, 0.78);
  border-color: rgba(255, 154, 60, 0.28);
}
.ds-user:focus-visible {
  outline: 2px solid var(--color-accent); outline-offset: 2px; border-radius: 999px;
}
.ds-user-dot {
  width: 8px; height: 8px; border-radius: 50%;
  background: var(--color-accent-soft);
  box-shadow: 0 0 8px rgba(255, 179, 111, 0.6);
}

/* ═══ 全页背景（融合 V4 破晓橙 × 冰川蓝微弱氛围斜光） ═══ */
.ds-bg { position: absolute; inset: 0; z-index: 0; overflow: hidden; opacity: 0; transition: opacity 0.65s ease; }
.ds-bg-vignette {
  position: absolute; inset: 0; pointer-events: none;
  background:
    radial-gradient(ellipse 46% 36% at 10% 6%, rgba(255, 106, 6, 0.14) 0%, transparent 70%),
    radial-gradient(ellipse 52% 38% at 88% 8%, rgba(122, 173, 221, 0.12) 0%, transparent 72%),
    radial-gradient(ellipse 120% 80% at 50% 40%, transparent 55%, rgba(0, 0, 10, 0.38) 100%),
    linear-gradient(180deg, rgba(0, 0, 10, 0.45) 0%, rgba(0, 0, 10, 0.20) 50%, rgba(0, 0, 10, 0.74) 100%);
}

/* ═══ Hero ═══ */
.ds-hero { position: relative; z-index: 1; flex: 1; display: flex; align-items: center; }
.ds-hero-inner {
  position: relative; z-index: 2;
  max-width: 1280px; width: 100%; margin: 0 auto;
  padding: clamp(2.4rem, 7vh, 4.5rem) clamp(1.25rem, 4vw, 2.5rem) clamp(2.5rem, 7vh, 5rem);
  display: flex; flex-direction: column; align-items: center; gap: clamp(2rem, 5vh, 3.5rem);
  pointer-events: none;
}
.ds-hero-left {
  width: 100%; max-width: 640px;
  display: flex; flex-direction: column; align-items: flex-start; gap: 1.5rem;
  pointer-events: auto;
}

.ds-title-block {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
}

.ds-kicker {
  margin: 0 0 0.5rem;
  font-size: var(--font-micro);
  letter-spacing: 0.36em;
  text-transform: uppercase;
  color: var(--white-38);
}

/* 主卡区：冰山图 2×2（左下）+ 古籍/3D（右上右下），同步 V4 暗曜石玻璃质感 */
.ds-cards { display: grid; grid-template-columns: 2fr 1fr; grid-template-rows: 1fr 1fr; gap: 0.75rem; width: 100%; }
.ds-card--main {
  grid-row: 1 / 3;
  justify-content: space-between;
  border-color: rgba(255, 154, 60, 0.22);
  background: linear-gradient(145deg, rgba(255, 106, 6, 0.08) 0%, rgba(8, 10, 14, 0.62) 60%);
}
.ds-card--main .ds-cta-title { font-size: 1.25rem; }
.ds-card--main .ds-cta-desc { font-size: var(--font-sm); }
.ds-main-top {
  display: flex; flex-direction: column; gap: 0.35rem;
}
.ds-cta-arrow {
  align-self: flex-end;
  font-size: 1.1rem; line-height: 1;
  color: var(--color-accent-soft);
  transition: transform 0.25s ease;
}
.ds-card--main:hover .ds-cta-arrow { transform: translateX(4px); }
.ds-cta {
  display: flex; flex-direction: column; gap: 0.3rem; text-align: left;
  padding: 0.95rem 1.05rem;
  border-radius: 12px;
  border: 1px solid var(--white-12);
  background: rgba(8, 10, 14, 0.56);
  backdrop-filter: blur(14px); -webkit-backdrop-filter: blur(14px);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.06);
  cursor: pointer;
  transition: transform 0.22s var(--ease-out), border-color 0.22s var(--ease-out), box-shadow 0.22s var(--ease-out), background 0.22s var(--ease-out);
}
.ds-cta:hover {
  transform: translateY(-2px);
  border-color: rgba(255, 154, 60, 0.38);
  background: rgba(14, 18, 26, 0.72);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.10), 0 14px 36px rgba(0, 0, 0, 0.42);
}
.ds-cta:focus-visible { outline: 2px solid var(--color-accent); outline-offset: 2px; }
.ds-cta-title { font-size: var(--font-base); font-weight: 700; color: var(--color-text-primary); letter-spacing: 0.03em; }
.ds-cta-desc { font-size: var(--font-xs); line-height: 1.55; color: var(--white-50); white-space: pre-line; }

/* ═══ 全屏粒子冰山层（纯装饰：不可点击，不拦截事件） ═══ */
.ds-berg-wrap {
  position: absolute; inset: 0; z-index: 1;
  width: 100%; height: 100%;
  opacity: 0; transition: opacity 0.8s ease;
  pointer-events: none;
}
.ds-berg-space {
  width: 46%; max-width: min(520px, 44vw);
  aspect-ratio: 1 / 1;
  pointer-events: none;
}

/* ═══ 桌面分栏 ═══ */
@media (min-width: 860px) {
  .ds-hero-inner {
    flex-direction: row; align-items: flex-end; justify-content: space-between;
    gap: clamp(2rem, 5vw, 5rem);
  }
  .ds-hero-left { width: 52%; max-width: 640px; justify-content: flex-end; }
}


/* ═══ 移动端（≤ 859px）：去粒子，液态背景独自承担氛围 ═══ */
@media (max-width: 859px) {
  /* 粒子冰山与右栏占位在竖屏下不适用，直接隐藏（v-if 已跳过挂载，此处双保险） */
  .ds-berg-wrap,
  .ds-berg-space { display: none; }

  /* 光标圆环仅桌面 */
  .ds-ring { display: none; }

  /* 顶部控件：固定右上，简化定位（桌面版对齐内容左缘的 calc 在窄屏会溢出） */
  .ds-top-left {
    position: fixed;
    top: max(0.75rem, env(safe-area-inset-top));
    right: 1rem;
    left: auto;
    z-index: 10;
  }

  /* Hero：全屏居中，内容不会被裁切（min-height 而非 height） */
  .ds-hero { min-height: 100dvh; }
  .ds-hero-inner {
    flex-direction: column;
    align-items: center;
    justify-content: center;
    min-height: 100dvh;
    padding: 4.5rem 1.25rem max(2.5rem, env(safe-area-inset-bottom));
    gap: 1.5rem;
  }
  .ds-hero-left {
    width: 100%;
    max-width: 400px;
    align-items: center;
    text-align: center;
    gap: 1.25rem;
  }

  /* 历史上的今天：居中，长标题不溢出 */
  .ds-today { justify-content: center; max-width: 100%; }

  /* 标题居中 */
  .ds-title-block { align-items: center; text-align: center; }

  /* 卡片区：主卡全宽横排 + 副卡双列，触摸友好 */
  .ds-cards {
    grid-template-columns: 1fr 1fr;
    grid-template-rows: auto auto;
    gap: 0.6rem;
  }
  .ds-card--main {
    grid-row: 1;
    grid-column: 1 / -1;
    flex-direction: row;
    align-items: center;
    justify-content: space-between;
    min-height: 56px;
    padding: 0.85rem 1rem;
  }
  .ds-card--main .ds-cta-title { font-size: 1.1rem; }
  .ds-card--main .ds-cta-desc { font-size: var(--font-xs); }
  .ds-card--main .ds-cta-arrow { align-self: center; }

  /* 副卡：竖向堆叠，加大触控区 */
  .ds-cta:not(.ds-card--main) {
    min-height: 52px;
    padding: 0.75rem 0.85rem;
  }
  /* 触摸反馈：移动端没有 hover，用 active 缩放代替 */
  .ds-cta:active {
    transform: scale(0.97);
    background: var(--white-12);
  }

  /* 文字入口：居中排列 */
  .ds-hero-left > nav {
    justify-content: center;
    gap: 0.85rem;
  }

  /* 彩蛋行：居中，与 nav 一致 */
  .ds-wip { justify-content: center; }
}

/* ═══ 彩蛋：制作中的冰山图（低调，不醒目） ═══ */
.ds-wip {
  display: flex; align-items: center; gap: 0.5rem; flex-wrap: wrap;
  font-size: var(--font-tiny);
  color: var(--white-22);
  opacity: 0.5;
  user-select: none;
  transition: opacity 0.3s ease, color 0.3s ease;
}
.ds-wip:hover { opacity: 1; color: var(--white-45); }
.ds-wip-label {
  font-size: 0.72em;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  border: 1px solid currentColor;
  border-radius: 999px;
  padding: 0.06rem 0.5rem;
}
.ds-wip-item {
  position: relative;
  cursor: default;
  transition: text-shadow 0.3s ease;
}
.ds-wip:hover .ds-wip-item { text-shadow: 0 0 8px rgba(255, 179, 111, 0.35); }
.ds-wip-sep { opacity: 0.5; }

@media (prefers-reduced-motion: reduce) {
  .ds-bg, .ds-berg-wrap { transition: none; opacity: 1; }
  .ds-ring { display: none; }
}
</style>
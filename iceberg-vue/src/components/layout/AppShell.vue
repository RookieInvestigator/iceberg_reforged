<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue'
import { useResizeObserver } from '@vueuse/core'
import router from '../../router'
import BulletinBanner from './BulletinBanner.vue'
import BulletinModal from '../modals/BulletinModal.vue'
import OfflineIndicator from '../ui/OfflineIndicator.vue'
import {
  dismissBulletinBanner,
  loadBulletins,
  pendingBulletin,
  readBulletinState,
  shouldShowBanner,
} from '../../lib/bulletins'
import { translate as t } from '../../lib/useI18n'
import '../../lib/motion'

// 首帧加载页（#app-shield）生命周期。
// 视觉样式全部内联在 index.html（首帧无 JS 也能渲染），这里只负责「何时显示/隐藏」：
//   - 路由 path 变化：beforeEach 露出遮罩，afterEach 设置 2500ms 兜底；
//   - App.vue 的 transition after-enter 派发 `route-ready` 后淡出（新页面已进入）；
//   - 页面挂载后的 `vue-ready` 事件作为首帧二次确认（幂等，重复触发无害）。
const SHIELD_FALLBACK_DELAY = 4800
const SHIELD_FADE_OUT_DELAY = 160
// 路由切换不立刻盖遮罩，而是等这么久还没就绪才盖。
// 站内一跳（分类胶囊 → 另一个分类）实测 465ms 内就 after-enter 了：没有这道延迟的话，
// 遮罩会在 beforeEach 就开始淡入，等它亮到 84% 时新页面已经画好 —— 于是「内容已就绪 →
// 又盖上一层黑 → 再淡出」，就是用户看到的黑屏。延迟到 600ms 后，快跳转根本不显示遮罩，
// 只有真的慢（懒加载 chunk / 大组件首帧）才盖，且遮罩本身改成瞬显、只淡出。
const SHIELD_SHOW_DELAY = 600

let shieldShowTimer = 0
let shieldHideTimer = 0
let shieldHidden = false
let shieldHoldActive = false
let windowFullyLoaded = typeof document !== 'undefined' && document.readyState === 'complete'
let routeEntered = false
let vueReadySeen = false

// ── 公告 ──────────────────────────────────────────────────────
// 两条可见路径，判定与状态全在 lib/bulletins.ts：
//   ① 顶部条幅（BulletinBanner，全站）：显示最新一条，只有用户手动关闭才让位 ——
//      「已读」不隐藏条幅；
//   ② 最新一条既未读也未被关闭时，进站自动弹一次公告板（每份公告只弹一次）。
// 「已读」指针由 BulletinModal 打开时前移（自动弹窗与手动打开同一条路径，不会漏记）。
/** 沉浸式全屏页面（3D 冰山）：公告条与自动弹窗会压在画面上，按路由 meta 关掉 */
const immersive = computed(() => router.currentRoute.value.meta.immersive === true)
/** 开发工具页：不弹公告、不显示条幅（截图/读数时不被遮挡） */
const devTool = computed(() => router.currentRoute.value.meta.devTool === true)

const bulletins = loadBulletins()
const bulletinState = readBulletinState()
const bannerBulletin = ref(shouldShowBanner(bulletins, bulletinState) ? bulletins[0] : null)
const showBulletin = ref(false)

// 公告条已是 fixed 浮层，不占文档流；--bulletin-offset 仅用于让 sticky 命令栏/顶部控件避让浮层。
// 不写死 58px：移动端断点、env(safe-area-inset-top) 都会改变高度，实测最稳。
const bannerEl = ref<HTMLElement | null>(null)

function syncBulletinOffset() {
  const root = document.documentElement
  // 公告条内部为 fixed，父容器高度为 0，须量实际浮层元素
  const el = bannerEl.value?.firstElementChild as HTMLElement | null
  const h = el?.offsetHeight || 0
  if (h > 0) root.style.setProperty('--bulletin-offset', `${h}px`)
  else root.style.removeProperty('--bulletin-offset')
}

function onBulletinDismiss() {
  const id = bannerBulletin.value?.id
  if (id) dismissBulletinBanner(id)
  bannerBulletin.value = null
  void nextTick(syncBulletinOffset)
}

// 自动弹窗时机：等首帧加载页真正让位之后再弹 —— 遮罩 z-index 高于弹窗，提前弹会被盖住，
// 用户只会看到遮罩消失后凭空出现一个弹窗。故由 hideShield 成功后触发，只触发一次。
const BULLETIN_AUTO_DELAY = 350
let bulletinPopupScheduled = false
let bulletinTimer = 0

function scheduleBulletinPopup() {
  if (bulletinPopupScheduled) return
  bulletinPopupScheduled = true
  // 定向深链（?item= / #hash）自身会打开词条弹窗，不要再叠一层公告
  if (immersive.value || devTool.value) return
  if (/[?&]item=/.test(window.location.search) || !!window.location.hash) return
  if (!pendingBulletin(bulletins, bulletinState)) return
  bulletinTimer = window.setTimeout(() => {
    if (!showBulletin.value) showBulletin.value = true
  }, BULLETIN_AUTO_DELAY)
}

function getShield(): HTMLElement | null {
  return document.getElementById('app-shield')
}

function setShieldStatus(text: string) {
  const el = document.getElementById('app-shield-status')
  if (el && text) el.textContent = text
}

function commitHide() {
  if (shieldHidden) return
  shieldHidden = true
  shieldHoldActive = false
  const el = getShield()
  el?.classList.add('hidden')
  el?.classList.remove('is-nav-active')
  scheduleBulletinPopup()
}

/** 只排「收起」，不动尚未到点的「盖上」——留给 afterEach 的兜底用 */
function armShieldHide(delay: number) {
  window.clearTimeout(shieldHideTimer)
  shieldHideTimer = window.setTimeout(commitHide, delay)
}

/** 页面已就绪：还没盖上去就取消掉（快跳转一帧都不闪），已经盖上去就淡出 */
function hideShield(delay = 0) {
  window.clearTimeout(shieldShowTimer)
  armShieldHide(delay)
}

function maybeReleaseShield(force = false) {
  if (shieldHoldActive && !force) return
  if (!force && !windowFullyLoaded && !vueReadySeen) return
  if (!vueReadySeen && !routeEntered) return
  // 页面已就绪时，即使遮罩当前仍是隐藏状态，也必须取消 beforeEach 排下的「延迟显示」定时器；
  // 否则快跳转会先正常显示新页面，600ms 后遮罩又被盖上来（闪一下加载页）
  if (shieldHidden) {
    window.clearTimeout(shieldShowTimer)
    return
  }
  hideShield(SHIELD_FADE_OUT_DELAY)
}

function showShield(immediate = false) {
  // 取消上一次尚未触发的淡出定时器：快速连续切换路由时以最新一次渲染完成为准
  window.clearTimeout(shieldHideTimer)
  window.clearTimeout(shieldShowTimer)
  const apply = () => {
    shieldHidden = false
    const el = getShield()
    el?.classList.remove('hidden')
    el?.classList.add('is-nav-active')
  }
  if (immediate) {
    apply()
    return
  }
  if (!shieldHidden) return
  // 延迟显示：慢加载才有遮罩，快跳转连一帧都不闪
  shieldShowTimer = window.setTimeout(() => {
    if (!shieldHidden) return
    apply()
  }, SHIELD_SHOW_DELAY)
}

function onVueReady() {
  vueReadySeen = true
  shieldHoldActive = false
  maybeReleaseShield()
}

// 路由切换时由 App.vue 的 transition after-enter 派发，确保新页面已经进入后再隐藏遮罩
function onRouteReady() {
  routeEntered = true
  if (shieldHoldActive) return
  maybeReleaseShield()
}

function onShieldHold(e: Event) {
  const detail = (e as CustomEvent).detail as { label?: string } | undefined
  shieldHoldActive = true
  if (detail?.label) setShieldStatus(detail.label)
  showShield(true)
  // 兜底保护：即便某些异步资源异常，也绝不永久卡在加载页
  armShieldHide(SHIELD_FALLBACK_DELAY)
}

function onShieldStatus(e: Event) {
  const detail = (e as CustomEvent).detail as { label?: string } | undefined
  if (detail?.label) setShieldStatus(detail.label)
}

function onWindowLoad() {
  windowFullyLoaded = true
  maybeReleaseShield()
}

function onPageshow(event: PageTransitionEvent) {
  // bfcache 恢复：页面已有完整快照，直接淡出遮罩
  if (event.persisted) {
    windowFullyLoaded = true
    shieldHoldActive = false
    hideShield(SHIELD_FADE_OUT_DELAY)
  }
}

// 只记录 path：query/hash 变化（如 ?item= / #id 打开词条）不触发加载页
let lastPath = ''
router.beforeEach((to) => {
  if (lastPath && to.path !== lastPath) {
    routeEntered = false
    vueReadySeen = false
    shieldHoldActive = false
    setShieldStatus(t('v4BootLoadingArchive'))
    showShield(false)
  }
  lastPath = to.path
  return true
})

router.afterEach(() => {
  // 路由确认后不立即隐藏：等 App.vue 的 transition after-enter 派发 route-ready；
  // 这里先排兜底，避免异常情况下遮罩永久显示。
  armShieldHide(SHIELD_FALLBACK_DELAY)
})

onMounted(() => {
  window.scrollTo(0, 0)
  if ('scrollRestoration' in window.history) window.history.scrollRestoration = 'manual'
  windowFullyLoaded = document.readyState === 'complete'
  const shield = getShield()
  if (shield && !shield.classList.contains('hidden')) {
    shield.classList.add('is-nav-active')
    if (vueReadySeen || routeEntered) maybeReleaseShield(true)
    else armShieldHide(SHIELD_FALLBACK_DELAY)
  } else {
    shieldHidden = true
    scheduleBulletinPopup()
  }
  if (!windowFullyLoaded) {
    window.addEventListener('load', onWindowLoad, { once: true })
  }
  document.addEventListener('vue-ready', onVueReady)
  document.addEventListener('route-ready', onRouteReady)
  document.addEventListener('shield-hold', onShieldHold)
  document.addEventListener('shield-status', onShieldStatus)
  window.addEventListener('pageshow', onPageshow)

  syncBulletinOffset()
  useResizeObserver(() => bannerEl.value?.firstElementChild as HTMLElement | null, syncBulletinOffset)
})

onUnmounted(() => {
  window.removeEventListener('load', onWindowLoad)
  document.removeEventListener('vue-ready', onVueReady)
  document.removeEventListener('route-ready', onRouteReady)
  document.removeEventListener('shield-hold', onShieldHold)
  document.removeEventListener('shield-status', onShieldStatus)
  window.removeEventListener('pageshow', onPageshow)
  window.clearTimeout(shieldShowTimer)
  window.clearTimeout(shieldHideTimer)
  window.clearTimeout(bulletinTimer)
  document.documentElement.style.removeProperty('--bulletin-offset')
})
</script>

<template>
  <!-- 顶部公告浮层：全站可见（含所有路由），不占文档流，关闭状态按公告 id 记忆。
       外层 div 只为量浮层高度（--bulletin-offset），组件根元素不接受模板 ref -->
  <div v-if="bannerBulletin && !immersive && !devTool" ref="bannerEl" class="bulletin-slot">
    <BulletinBanner
      :bulletin="bannerBulletin"
      @open="showBulletin = true"
      @dismiss="onBulletinDismiss"
    />
  </div>
  <slot />

  <!-- 公告板：页脚 / 条幅 / 进站自动弹窗共用同一实例入口 -->
  <BulletinModal v-if="showBulletin" :bulletins="bulletins" @close="showBulletin = false" />
  <OfflineIndicator />
</template>

<style>
/* 加载页布局/视觉由 index.html 内联样式负责，这里只保留淡出过渡（避免双份样式漂移）。
   淡入不做过渡：遮罩只在「真的慢」时由 AppShell 显式盖上，盖的时候必须立刻到位 ——
   带过渡就会出现「页面已画好、遮罩才亮到一半」的中间态（那正是黑屏的观感）。
   过渡写在 .hidden 上，所以只有「盖 → 收」这条边有动画，「收 → 盖」是瞬显。 */
.app-shield { transition: none; }
.app-shield.hidden {
  opacity: 0;
  pointer-events: none;
  visibility: hidden;
  transition: opacity 0.45s cubic-bezier(0.22, 1, 0.36, 1), visibility 0s linear 0.45s;
}
</style>

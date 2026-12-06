import { createApp } from 'vue'
import App from './App.vue'
import router from './router'
import { reportError } from './lib/report'
// 侧效应导入：动效偏好单例在此初始化，把 `data-motion` 落到 <html> 上供全局 CSS 使用。
// 必须在任何页面挂载前执行，否则未接入该模块的路由拿不到站点级减弱动效开关。
import './lib/motion'
import MirrorText from './components/ui/MirrorText.vue'
import './styles/global.css'

const app = createApp(App)

// F08：全局错误边界 —— 组件渲染/生命周期异常统一上报（记录版本/路由/信息，不采集正文）
app.config.errorHandler = (err, _instance, info) => {
  reportError('vue', err, { info })
}
// 路由级异常（懒加载 chunk 失败、导航错误等）
router.onError((err) => reportError('router', err))

// 词条标题的统一渲染入口：镜像字（「廻戮戈」）等显示规则都只在 MirrorText 里改，
// 各页面直接 <MirrorText :text="…" />，不再各自 import。
app.component('MirrorText', MirrorText)

app.use(router)
app.mount('#app')

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    const base = import.meta.env.BASE_URL || '/'
    const normBase = base.endsWith('/') ? base : `${base}/`
    void navigator.serviceWorker.register(`${normBase}sw.js`, { scope: normBase }).catch(() => {})
  })
}

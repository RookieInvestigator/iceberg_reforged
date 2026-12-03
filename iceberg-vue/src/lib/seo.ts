import meta from '../data/meta.json'
import { categoryFromSlug } from './iceberg/categorySlug'
import { canonicalUrl } from './site'

export const SITE_NAME = '中文兔子洞冰山图'

const TOTAL_ENTRIES = Number((meta as { total?: number }).total) || 1488
const TIER_COUNT = Array.isArray((meta as { tierOrder?: unknown[] }).tierOrder)
  ? (meta as { tierOrder: unknown[] }).tierOrder.length
  : 9
const CATEGORY_COUNT = Object.keys((meta as { categoryColors?: Record<string, string> }).categoryColors || {}).length || 15

export const SITE_DEFAULT_DESC = `社区共建的中文兔子洞冰山图，按 ${TIER_COUNT} 个深渊层级、${CATEGORY_COUNT} 大分类收录 ${TOTAL_ENTRIES} 条中文互联网怪谈、都市传说、未解之谜与冷知识档案，支持词条星图、3D 冰山与古籍线装模式。`

export interface SeoMetaPayload {
  title: string
  description: string
  canonicalPath?: string
  noindex?: boolean
}

/** 折叠空白并将描述限制在 150 字以内，适配搜索引擎摘要窗口（~155 字符） */
export function clampSeoDesc(text: string): string {
  const normalized = (text || '').replace(/\s+/g, ' ').trim()
  if (!normalized) return SITE_DEFAULT_DESC
  return normalized.length > 150 ? normalized.slice(0, 149) + '…' : normalized
}

/** 清理不参与规范化 URL 的会话查询串（如 ?trail=）与 hash 片段 */
export function cleanCanonicalPath(fullPath: string): string {
  const withoutHash = fullPath.split('#')[0] || '/'
  const cleaned = withoutHash
    .replace(/([?&])trail=[^&]*&?/, '$1')
    .replace(/[?&]$/, '')
  return cleaned || '/'
}

export function resolveRouteSeo(path: string, params?: Record<string, unknown>): SeoMetaPayload {
  const normPath = path.length > 1 ? path.replace(/\/+$/, '') : path

  if (normPath === '/') {
    return {
      title: `${SITE_NAME} · 中文互联网怪谈与未解之谜档案`,
      description: SITE_DEFAULT_DESC,
      canonicalPath: '/',
    }
  }
  if (normPath === '/legacy') {
    return {
      title: `${SITE_NAME}（经典版）`,
      description: `中文兔子洞冰山图经典浏览界面，收录 ${TOTAL_ENTRIES} 条中文怪谈、都市传说、未解之谜与亚文化冷知识词条。`,
      canonicalPath: '/legacy/',
    }
  }
  if (normPath === '/home') {
    return {
      title: `首页 · ${SITE_NAME}`,
      description: `中文兔子洞冰山图站点导航：快速进入 ${TOTAL_ENTRIES} 条词条主图、古籍线装书、词条星图、3D 冰山与历史上的今天档案库。`,
      canonicalPath: '/home/',
    }
  }
  if (normPath === '/handbook') {
    return {
      title: `手册 · ${SITE_NAME}`,
      description: `中文兔子洞冰山图站点手册，完整解释 ${CATEGORY_COUNT} 个分类、标签划定标准与冰山图相关概念、人物和作品索引。`,
      canonicalPath: '/handbook/',
    }
  }
  if (normPath === '/features') {
    return {
      title: `专题 · ${SITE_NAME}`,
      description: '中文兔子洞冰山图编辑精选专题，围绕主题串联散落各层的相关词条，深入梳理中文互联网怪谈与隐秘脉络。',
      canonicalPath: '/features/',
    }
  }
  if (normPath.startsWith('/features/')) {
    const slug = String(params?.slug || normPath.slice('/features/'.length))
    return {
      title: `专题：${slug} · ${SITE_NAME}`,
      description: `中文兔子洞冰山图专题文章，按主题深度串联并梳理相关中文怪谈、都市传说与历史档案词条。`,
      canonicalPath: `/features/${slug}/`,
    }
  }
  if (normPath.startsWith('/category/')) {
    const slug = String(params?.slug || normPath.slice('/category/'.length))
    const categoryName = categoryFromSlug(slug)
    if (!categoryName) {
      return {
        title: `页面不存在 · ${SITE_NAME}`,
        description: '你访问的分类或页面不存在，请返回中文兔子洞冰山图首页继续浏览。',
        canonicalPath: path,
        noindex: true,
      }
    }
    return {
      title: `${categoryName} · ${SITE_NAME}`,
      description: `浏览中文兔子洞冰山图「${categoryName}」分类下的全部词条标题、深度层级、标签与档案正文，支持跳转主图深入阅读。`,
      canonicalPath: `/category/${slug}/`,
    }
  }
  if (normPath === '/on-this-day') {
    return {
      title: `历史上的今天 · ${SITE_NAME}`,
      description: '按日历回溯发生在不同年份同一天的怪奇事件、都市传说与互联网旧闻档案，支持全年月历与跨年事件检索。',
      canonicalPath: '/on-this-day/',
    }
  }
  if (normPath === '/ancient-book') {
    return {
      title: `古籍线装书 · ${SITE_NAME}`,
      description: `以传统竖排右起、双栏宣纸线装书版式沉浸式阅读 ${TOTAL_ENTRIES} 条中文兔子洞冰山图词条，支持按分类或层级分卷翻页。`,
      canonicalPath: '/ancient-book/',
    }
  }
  if (normPath === '/stars') {
    return {
      title: `词条星图 · ${SITE_NAME}`,
      description: `将 ${TOTAL_ENTRIES} 条中文兔子洞词条依据地名、时间、核心名词与发布平台连结成可自由拖拽缩放的交互星图，直观发现关联脉络。`,
      canonicalPath: '/stars/',
    }
  }
  if (normPath === '/3d') {
    return {
      title: `3D 冰山 · ${SITE_NAME}`,
      description: `基于 WebGL 三维水下空间构建的 3D 冰山视图，自由潜航并探索分布在 9 个水深层级中的 ${TOTAL_ENTRIES} 条词条。`,
      canonicalPath: '/3d/',
    }
  }
  if (
    normPath === '/appendix-edit'
    || normPath === '/appendix-tables'
    || normPath === '/dev-data'
    || normPath === '/feedback-review'
    || normPath === '/dive'
  ) {
    return {
      title: `内部工具 · ${SITE_NAME}`,
      description: '中文兔子洞冰山图本地维护与实验视图。',
      canonicalPath: `${normPath}/`,
      noindex: true,
    }
  }

  return {
    title: `页面不存在 · ${SITE_NAME}`,
    description: '你试图访问的页面不存在，可返回中文兔子洞冰山图主图或分类目录继续探索。',
    canonicalPath: path,
    noindex: true,
  }
}

function upsertMeta(attr: 'name' | 'property', key: string, content: string): void {
  if (typeof document === 'undefined') return
  let el = document.head.querySelector<HTMLMetaElement>(`meta[${attr}="${key}"]`)
  if (!el) {
    el = document.createElement('meta')
    el.setAttribute(attr, key)
    document.head.appendChild(el)
  }
  el.setAttribute('content', content)
}

function upsertCanonical(href: string): void {
  if (typeof document === 'undefined') return
  let el = document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]')
  if (!el) {
    el = document.createElement('link')
    el.rel = 'canonical'
    document.head.appendChild(el)
  }
  el.href = href
}

export function applySeoMeta(payload: SeoMetaPayload): void {
  if (typeof document === 'undefined') return
  const desc = clampSeoDesc(payload.description)
  document.title = payload.title

  upsertMeta('name', 'description', desc)
  upsertMeta('property', 'og:title', payload.title)
  upsertMeta('property', 'og:description', desc)
  upsertMeta('name', 'twitter:title', payload.title)
  upsertMeta('name', 'twitter:description', desc)

  if (payload.canonicalPath) {
    const url = canonicalUrl(cleanCanonicalPath(payload.canonicalPath))
    upsertCanonical(url)
    upsertMeta('property', 'og:url', url)
  }

  const robotsEl = document.head.querySelector<HTMLMetaElement>('meta[name="robots"]')
  if (payload.noindex) {
    if (robotsEl) {
      if (!robotsEl.dataset.origContent) {
        robotsEl.dataset.origContent = robotsEl.getAttribute('content') || ''
      }
      robotsEl.setAttribute('content', 'noindex, follow')
    } else {
      const created = document.createElement('meta')
      created.name = 'robots'
      created.content = 'noindex, follow'
      created.dataset.spaNoindex = '1'
      document.head.appendChild(created)
    }
  } else if (robotsEl) {
    if (robotsEl.dataset.spaNoindex === '1') {
      robotsEl.remove()
    } else if (robotsEl.dataset.origContent) {
      robotsEl.setAttribute('content', robotsEl.dataset.origContent)
      delete robotsEl.dataset.origContent
    }
  }
}

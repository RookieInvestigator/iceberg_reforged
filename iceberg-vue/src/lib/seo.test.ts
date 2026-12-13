import { describe, expect, it, beforeEach } from 'vitest'
import { applySeoMeta, clampSeoDesc, cleanCanonicalPath, resolveRouteSeo, SITE_NAME } from './seo'
import { SITE_ORIGIN } from './site'

describe('seo helpers', () => {
  beforeEach(() => {
    document.head.innerHTML = ''
    document.title = ''
  })

  it('clampSeoDesc 折叠空白并控制在 150 字以内', () => {
    const raw = '  第一行  \n\n  第二行  '
    expect(clampSeoDesc(raw)).toBe('第一行 第二行')

    const long = '字'.repeat(180)
    const clamped = clampSeoDesc(long)
    expect(clamped.length).toBe(150)
    expect(clamped.endsWith('…')).toBe(true)
  })

  it('cleanCanonicalPath 剥离 hash 与 trail 会话参数', () => {
    expect(cleanCanonicalPath('/#1234abcd')).toBe('/')
    expect(cleanCanonicalPath('/?trail=abc')).toBe('/')
    expect(cleanCanonicalPath('/stars?trail=123#abcdef12')).toBe('/stars')
    expect(cleanCanonicalPath('/category/folklore/?foo=1&trail=x')).toBe('/category/folklore/?foo=1')
  })

  it('resolveRouteSeo 为主要公开路由生成差异化标题与描述', () => {
    const home = resolveRouteSeo('/')
    const homeNav = resolveRouteSeo('/home')
    const stars = resolveRouteSeo('/stars')
    const view3d = resolveRouteSeo('/3d')
    const cat = resolveRouteSeo('/category/urban-legend/', { slug: 'urban-legend' })
    const badCat = resolveRouteSeo('/category/not-exists/', { slug: 'not-exists' })
    const missing = resolveRouteSeo('/no-such-page')

    expect(home.title).toContain(SITE_NAME)
    // /home 是导航中心，保留页面但 canonical 归一到主图，避免双首页分散权重
    expect(homeNav.canonicalPath).toBe('/')
    expect(stars.title).toContain('词条星图')
    expect(stars.canonicalPath).toBe('/stars/')
    expect(view3d.title).toContain('3D 冰山')
    expect(view3d.canonicalPath).toBe('/3d/')
    expect(view3d.noindex).toBeUndefined()
    expect(cat.title).toContain('都市传说')
    expect(cat.noindex).toBeUndefined()
    expect(badCat.noindex).toBe(true)
    expect(missing.noindex).toBe(true)
  })

  it('applySeoMeta 同步 title / OG / Twitter / canonical 且不重复插入标签', () => {
    applySeoMeta({
      title: `词条星图 · ${SITE_NAME}`,
      description: '测试星图页面摘要说明。',
      canonicalPath: '/stars#deadbeef',
    })
    applySeoMeta({
      title: `手册 · ${SITE_NAME}`,
      description: '测试手册页面摘要说明。',
      canonicalPath: '/handbook',
    })

    expect(document.title).toBe(`手册 · ${SITE_NAME}`)
    expect(document.head.querySelectorAll('meta[name="description"]')).toHaveLength(1)
    expect(document.head.querySelector('meta[name="description"]')?.getAttribute('content')).toBe('测试手册页面摘要说明。')
    expect(document.head.querySelectorAll('meta[property="og:title"]')).toHaveLength(1)
    expect(document.head.querySelector('meta[property="og:title"]')?.getAttribute('content')).toBe(`手册 · ${SITE_NAME}`)
    expect(document.head.querySelector('meta[name="twitter:description"]')?.getAttribute('content')).toBe('测试手册页面摘要说明。')
    expect(document.head.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe(`${SITE_ORIGIN}/handbook/`)
    expect(document.head.querySelector('meta[property="og:url"]')?.getAttribute('content')).toBe(`${SITE_ORIGIN}/handbook/`)
  })

  it('applySeoMeta 正确切换 noindex 而不破坏原有 index, follow 标签', () => {
    const prodRobots = document.createElement('meta')
    prodRobots.name = 'robots'
    prodRobots.content = 'index, follow'
    document.head.appendChild(prodRobots)

    applySeoMeta({
      title: '404',
      description: '不存在',
      canonicalPath: '/nope',
      noindex: true,
    })
    expect(prodRobots.getAttribute('content')).toBe('noindex, follow')

    applySeoMeta({
      title: SITE_NAME,
      description: '恢复首页',
      canonicalPath: '/',
      noindex: false,
    })
    expect(prodRobots.getAttribute('content')).toBe('index, follow')
  })
})

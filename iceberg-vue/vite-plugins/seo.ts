import fs from 'node:fs'
import path from 'node:path'
import type { Plugin } from 'vite'

export interface SeoPluginOptions {
  siteOrigin: string
  dataHash: string
  metaTotal: number
  metaGeneratedAt: number
  /** 分类名 → URL slug（与 categorySlug.ts 同源，供 rss.xml 的分类聚合 item 用） */
  categorySlugs: Array<{ name: string; slug: string }>
  cfAnalyticsToken: string
}

export function createSeoPlugins(_rootDir: string, opts: SeoPluginOptions): Plugin[] {
  const origin = opts.siteOrigin.replace(/\/+$/, '')

  return [
    {
      name: 'iceberg-seo-tokens',
      transformIndexHtml(html) {
        return html
          .replace(/__SITE_ORIGIN__/g, origin)
          .replace(/__TOTAL_ENTRIES__/g, String(opts.metaTotal))
      },
    },
    {
      name: 'cf-web-analytics',
      apply: 'build',
      transformIndexHtml() {
        if (!opts.cfAnalyticsToken) return []
        return [
          {
            tag: 'script',
            attrs: {
              defer: true,
              src: 'https://static.cloudflareinsights.com/beacon.min.js',
              'data-cf-beacon': JSON.stringify({ token: opts.cfAnalyticsToken }),
            },
            injectTo: 'body',
          },
        ]
      },
      /**
       * public/ 下的静态文件（_headers / robots.txt / sitemap.xml）由 Vite 在 writeBundle
       * 阶段从 publicDir 直接复制到 dist，不进 generateBundle 的 bundle 对象 —— 必须在这里
       * 改写磁盘文件。否则占位符原样落盘：sitemap 的 <loc> 全是 __SITE_ORIGIN__，
       * Google 拿到一堆无效 URL，直接导致零收录；robots.txt 的 Sitemap 指令同理失效。
       */
      closeBundle() {
        const dist = path.resolve(_rootDir, 'dist')
        if (!fs.existsSync(dist)) return

        for (const name of ['_headers', 'robots.txt', 'sitemap.xml']) {
          const file = path.resolve(dist, name)
          if (!fs.existsSync(file)) continue
          const raw = fs.readFileSync(file, 'utf-8')
          fs.writeFileSync(
            file,
            raw.replace(/__SITE_ORIGIN__/g, origin).replace(/__TOTAL_ENTRIES__/g, String(opts.metaTotal)),
            'utf-8',
          )
        }

        // version.json：页脚「数据已更新」提示靠它按内容指纹比对，不能缺（缺了提示静默失效）
        fs.writeFileSync(
          path.join(dist, 'version.json'),
          JSON.stringify({ generatedAt: opts.metaGeneratedAt, dataHash: opts.dataHash, total: opts.metaTotal }) + '\n',
          'utf-8',
        )

        // rss.xml：index.html 声明了 alternate 链接，构建产物必须真的存在，否则线上 404。
        // 频道 + 15 个分类聚合页，与 sitemap 的主力可索引页面一致。
        const escXml = (s: string) => s
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;')
          .replace(/'/g, '&apos;')
        const pubDate = new Date((opts.metaGeneratedAt || Math.floor(Date.now() / 1000)) * 1000).toUTCString()
        const rssItems: Array<{ title: string; link: string; desc: string }> = [
          {
            title: '中文兔子洞冰山图 · 全站主图',
            link: `${origin}/`,
            desc: `收录 ${opts.metaTotal} 条中文互联网怪谈、都市传说、未解之谜与亚文化冷知识档案。`,
          },
          {
            title: '词条星图 · 语义实体关联星图',
            link: `${origin}/stars/`,
            desc: `按地名、时间、核心名词与平台串联 ${opts.metaTotal} 条词条的可交互星图。`,
          },
          {
            title: '历史上的今天 · 怪奇事件档案',
            link: `${origin}/on-this-day/`,
            desc: '按日历回溯发生在不同年份同一天的怪奇事件与互联网旧闻。',
          },
          {
            title: '古籍线装书模式',
            link: `${origin}/ancient-book/`,
            desc: '以传统竖排右起、双栏宣纸版式沉浸阅读中文兔子洞冰山图。',
          },
          {
            title: '站点手册 · 分类与标签标准',
            link: `${origin}/handbook/`,
            desc: '完整解释冰山图分类、标签划定标准及衍生概念人物索引。',
          },
          ...opts.categorySlugs.map(({ name, slug }) => ({
            title: `分类：${name}`,
            link: `${origin}/category/${slug}/`,
            desc: `中文兔子洞冰山图「${name}」分类聚合页，收录完整词条标题与档案正文。`,
          })),
        ]
        const rssXml = [
          '<?xml version="1.0" encoding="UTF-8"?>',
          '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">',
          '  <channel>',
          '    <title>中文兔子洞冰山图</title>',
          `    <link>${origin}/</link>`,
          `    <atom:link href="${origin}/rss.xml" rel="self" type="application/rss+xml" />`,
          '    <description>社区共建的中文兔子洞冰山图怪谈、都市传说与冷知识档案。</description>',
          '    <language>zh-CN</language>',
          `    <lastBuildDate>${pubDate}</lastBuildDate>`,
          ...rssItems.map((it) => [
            '    <item>',
            `      <title>${escXml(it.title)}</title>`,
            `      <link>${escXml(it.link)}</link>`,
            `      <guid isPermaLink="true">${escXml(it.link)}</guid>`,
            `      <pubDate>${pubDate}</pubDate>`,
            `      <description>${escXml(it.desc)}</description>`,
            '    </item>',
          ].join('\n')),
          '  </channel>',
          '</rss>',
          '',
        ].join('\n')
        fs.writeFileSync(path.join(dist, 'rss.xml'), rssXml, 'utf-8')
      },
    },
  ]
}

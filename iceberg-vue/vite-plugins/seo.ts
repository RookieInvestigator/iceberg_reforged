import fs from 'node:fs'
import path from 'node:path'
import type { Plugin } from 'vite'

export interface SeoPluginOptions {
  siteOrigin: string
  dataHash: string
  metaTotal: number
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
      generateBundle(_options, bundle) {
        for (const asset of Object.values(bundle)) {
          if (asset.type !== 'asset') continue
          if (asset.fileName === 'sitemap.xml' || asset.fileName === 'robots.txt') {
            const raw = typeof asset.source === 'string'
              ? asset.source
              : Buffer.from(asset.source).toString('utf-8')
            asset.source = raw
              .replace(/__SITE_ORIGIN__/g, origin)
              .replace(/__TOTAL_ENTRIES__/g, String(opts.metaTotal))
          }
        }
      },
      /**
       * public/_headers 由 Vite 在 writeBundle 阶段从 publicDir 直接复制，
       * 不在 generateBundle 的 bundle 对象里 —— 必须在 closeBundle 里改写磁盘文件。
       * 否则 CSP 的 connect-src 留着 __SITE_ORIGIN__，跨域取 version.json 被拦。
       */
      closeBundle() {
        const file = path.resolve(_rootDir, 'dist/_headers')
        if (!fs.existsSync(file)) return
        const raw = fs.readFileSync(file, 'utf-8')
        fs.writeFileSync(file, raw.replace(/__SITE_ORIGIN__/g, origin), 'utf-8')
      },
    },
  ]
}

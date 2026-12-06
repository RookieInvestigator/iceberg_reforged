import fs from 'node:fs'
import path from 'node:path'
import type { Plugin } from 'vite'

export function createPreloadPlugins(rootDir: string, base: string): Plugin[] {
  const normBase = base.endsWith('/') ? base : `${base}/`
  const weights = [400, 500, 700, 900]
  const fontDir = path.join(rootDir, 'public', 'fonts')

  return [
    {
      name: 'iceberg-preload',
      transformIndexHtml() {
        const tags: Array<{
          tag: string
          attrs: Record<string, string | boolean>
          injectTo: 'head'
        }> = [
          {
            tag: 'link',
            attrs: {
              rel: 'preload',
              as: 'fetch',
              crossorigin: 'anonymous',
              href: `${normBase}data/wall-index.json`,
            },
            injectTo: 'head',
          },
        ]

        for (const w of weights) {
          const file = `noto-sans-sc-${w}.woff2`
          if (fs.existsSync(path.join(fontDir, file))) {
            tags.push({
              tag: 'link',
              attrs: {
                rel: 'preload',
                as: 'font',
                type: 'font/woff2',
                crossorigin: 'anonymous',
                href: `${normBase}fonts/${file}`,
              },
              injectTo: 'head',
            })
          }
        }
        return tags
      },
    },
  ]
}

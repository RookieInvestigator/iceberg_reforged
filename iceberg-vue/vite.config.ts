import { defineConfig } from 'vitest/config'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'
import compression from 'vite-plugin-compression'
import { vitePrerenderPlugin } from 'vite-prerender-plugin'
import { VitePWA } from 'vite-plugin-pwa'
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import siteConfig from './site.config.json'
import { categorySlug } from './src/lib/iceberg/categorySlug'
import { createDataCompilerPlugin } from './vite-plugins/dataCompiler'
import { createDevWorkbenchPlugins } from './vite-plugins/devWorkbench'
import { createPreloadPlugins } from './vite-plugins/preload'
import { createSeoPlugins } from './vite-plugins/seo'
import { createUnshieldPlugin } from './vite-plugins/unshield'

const SITE_ORIGIN = String(siteConfig.origin).replace(/\/+$/, '')

const DATA_HASH = (() => {
  const raw = JSON.parse(fs.readFileSync(path.resolve(__dirname, 'src/data/iceberg.json'), 'utf-8'))
  return createHash('sha256').update(JSON.stringify(raw.tiers ?? {})).digest('hex')
})()

const META = JSON.parse(fs.readFileSync(path.resolve(__dirname, 'src/data/meta.json'), 'utf-8')) as {
  generatedAt: number
  total: number
  categoryColors?: Record<string, string>
}
const META_TOTAL = Number(META.total) || 0

const CF_ANALYTICS_TOKEN = 'ab9b42c938f9456988f0d5bb4a4bd191'
const BASE = process.env.GITHUB_ACTIONS ? '/iceberg_reforged/' : '/'

const dataCompiler = createDataCompilerPlugin(__dirname, BASE)

export default defineConfig({
  plugins: [
    vue(),
    tailwindcss(),
    dataCompiler.plugin,
    ...createDevWorkbenchPlugins(__dirname, { onAppendixSaved: dataCompiler.invalidate }),
    compression(),
    ...createPreloadPlugins(__dirname, BASE),
    ...createSeoPlugins(__dirname, {
      siteOrigin: SITE_ORIGIN,
      dataHash: DATA_HASH,
      metaTotal: META_TOTAL,
      metaGeneratedAt: Number(META.generatedAt) || 0,
      categorySlugs: Object.keys(META.categoryColors || {}).map((name) => ({ name, slug: categorySlug(name) })),
      cfAnalyticsToken: CF_ANALYTICS_TOKEN,
    }),
    vitePrerenderPlugin({
      renderTarget: '#app',
      prerenderScript: path.resolve(__dirname, 'src/prerender.ts'),
      additionalPrerenderRoutes: ['/home', '/handbook', '/features', '/on-this-day', '/ancient-book', '/stars', '/3d'],
    }),
    // 必须在预渲染写盘之后、VitePWA 生成 precache 清单之前执行
    createUnshieldPlugin(__dirname),
    ...(!process.env.VITEST
      ? [
          VitePWA({
            registerType: 'autoUpdate',
            injectRegister: null,
            base: BASE,
            includeAssets: ['robots.txt'],
            manifest: {
              name: '中文兔子洞冰山图',
              short_name: '冰山图',
              description: '社区共建的中文兔子洞冰山图，收录中文互联网怪谈、都市传说、未解之谜与冷知识档案。',
              theme_color: '#050505',
              background_color: '#050505',
              display: 'standalone',
              start_url: BASE,
              scope: BASE,
              lang: 'zh-CN',
              icons: [
                { src: 'assets/pwa-192x192.png', sizes: '192x192', type: 'image/png' },
                { src: 'assets/pwa-512x512.png', sizes: '512x512', type: 'image/png' },
                {
                  src: 'assets/pwa-maskable-512x512.png',
                  sizes: '512x512',
                  type: 'image/png',
                  purpose: 'maskable',
                },
              ],
            },
            workbox: {
              globPatterns: ['**/*.{js,css,html,ico,png,svg}'],
              globIgnores: ['**/prerender-*.js'],
              cleanupOutdatedCaches: true,
              clientsClaim: true,
              skipWaiting: true,
              navigateFallback: null,
              runtimeCaching: [
                {
                  urlPattern: ({ url }) => url.pathname.includes('/fonts/'),
                  handler: 'CacheFirst',
                  options: {
                    cacheName: 'iceberg-fonts',
                    expiration: { maxEntries: 30, maxAgeSeconds: 60 * 60 * 24 * 90 },
                  },
                },
                {
                  urlPattern: ({ url }) => url.pathname.includes('/data/'),
                  // 数据分片与页面代码强耦合：优先走网络，离线才回退缓存。
                  // 缓存名带数据哈希，词条数据一变就换新桶，不会读到上一版本的旧分片。
                  handler: 'NetworkFirst',
                  options: {
                    cacheName: `iceberg-data-${DATA_HASH}`,
                    networkTimeoutSeconds: 4,
                    expiration: { maxEntries: 32, maxAgeSeconds: 60 * 60 * 24 },
                  },
                },
              ],
            },
            devOptions: { enabled: false },
          }),
        ]
      : []),
  ],
  base: BASE,
  server: {
    host: '0.0.0.0',
    port: 3000,
    allowedHosts: true,
  },
  define: { __DATA_HASH__: JSON.stringify(DATA_HASH) },
  resolve: {
    alias: { '@': path.resolve(__dirname, 'src') },
  },
  esbuild: {
    drop: ['debugger'],
    pure: ['console.log', 'console.info', 'console.debug'],
  },
  test: {
    environment: 'happy-dom',
    include: ['src/**/*.test.ts'],
    setupFiles: ['src/test-setup.ts'],
  },
  build: {
    modulePreload: { polyfill: false },
    rollupOptions: {
      output: {
        manualChunks(id: string) {
          if (!id.includes('node_modules')) return
          if (id.includes('/three/examples/jsm/')) return 'three-examples'
          if (id.includes('/three/')) return 'three'
          if (id.includes('vue-router')) return 'vue'
          if (id.includes('/vue/') || id.includes('/@vue/')) return 'vue'
        },
      },
    },
  },
})
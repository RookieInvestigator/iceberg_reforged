import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * manifest.webmanifest 双份守卫。
 *
 * 背景：`vite-plugin-pwa` 配了 `devOptions.enabled: false`（dev 不注册 SW），
 * 于是 dev 服务不生成 manifest，请求 `/manifest.webmanifest` 会被 SPA fallback
 * 回落成 index.html —— 浏览器把 HTML 当 JSON 解析，控制台报
 * "Manifest: Line: 1, column: 1, Syntax error"。
 *
 * 修法：在 public/ 放一份静态 manifest 供 dev 用；生产构建时 PWA 插件生成的
 * 同名文件会覆盖它。两份内容必须一致，否则开发/dev 与线上表现分叉，故加此守卫。
 */
const PROJECT = path.resolve(process.cwd())
const read = (rel: string) => readFileSync(path.join(PROJECT, rel), 'utf-8')

describe('manifest.webmanifest', () => {
  it('public 静态版是合法 JSON', () => {
    const json = JSON.parse(read('public/manifest.webmanifest'))
    expect(json.name).toBeTruthy()
    expect(json.start_url).toBe('/')
    expect(json.scope).toBe('/')
    expect(json.icons?.length).toBeGreaterThan(0)
  })

  it('public 静态版与 vite.config.ts 里的 PWA manifest 关键字段一致', () => {
    const json = JSON.parse(read('public/manifest.webmanifest'))
    const config = read('vite.config.ts')
    for (const key of ['name', 'short_name', 'description', 'start_url', 'display', 'background_color', 'theme_color', 'lang', 'scope'] as const) {
      const v = json[key]
      if (typeof v !== 'string') continue
      // 配置里用 BASE 变量（本地构建 = '/'），与静态版一致；跳过 BASE 相关键的严格字面匹配
      if (key === 'start_url' || key === 'scope') continue
      expect(config, `vite.config.ts 缺少 manifest.${key} = ${v}`).toContain(`${key}: '${v}'`)
    }
  })
})

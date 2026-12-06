import fs from 'node:fs'
import path from 'node:path'
import type { Plugin } from 'vite'

/**
 * SEO / LCP：给所有已预渲染出 `#app` 静态正文的 HTML 移除首帧加载遮罩。
 *
 * 预渲染产出的静态壳（首页全量词条标题 + 分类内链、分类聚合页正文等）本来就在 HTML 里，
 * 但 `#app-shield` 遮罩默认盖在上面 —— 无 JS / JS 未就绪 / 慢网时首帧看不到正文。
 * 构建收尾时直接给遮罩加 `hidden` 类，爬虫与所有浏览器首帧即见完整正文；
 * 客户端接管后 AppShell 会按自身状态机继续管理遮罩（挂载时已识别 `hidden` 并同步 `shieldHidden`）。
 *
 * 必须在预渲染写盘之后、且在 VitePWA 生成 precache 清单之前执行，
 * 否则 SW 会按旧 HTML 的内容哈希去预缓存，导致安装阶段 404。
 */
export function createUnshieldPlugin(rootDir: string): Plugin {
  return {
    name: 'prerender-unshield',
    apply: 'build',
    closeBundle() {
      if (process.env.VITEST) return
      try {
        const dist = path.resolve(rootDir, 'dist')
        if (!fs.existsSync(dist)) return
        const walk = (dir: string) => {
          for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const p = path.join(dir, entry.name)
            if (entry.isDirectory()) {
              walk(p)
            } else if (entry.name.endsWith('.html')) {
              const html = fs.readFileSync(p, 'utf-8')
              if (
                html.includes('<div id="app-shield" class="app-shield"')
                && html.includes('<div id="app">')
                && !/<div id="app">\s*<\/div>/.test(html)
              ) {
                fs.writeFileSync(
                  p,
                  html.replace(
                    '<div id="app-shield" class="app-shield"',
                    '<div id="app-shield" class="app-shield hidden"',
                  ),
                )
              }
            }
          }
        }
        walk(dist)
      } catch (e) {
        console.warn('[prerender-unshield] skipped:', e)
      }
    },
  }
}

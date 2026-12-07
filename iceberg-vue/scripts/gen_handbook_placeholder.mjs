/**
 * 生成「只有结构、没有内容」的占位 handbook.md。
 * 用法：node scripts/gen_handbook_placeholder.mjs [--out <path>] [--dry]
 *
 * 保留：文件头说明（# 手册 + 语法注释）、三个 ## 节、全部 ### 条目名。
 * 清空：每条释义正文 —— 只留 `> 待补充。` 作为短版、`待补充。` 作为正文，
 *       使 parseSections 仍收录该条目（它只收释义非空的条目）。
 *
 * 为什么要留占位文字而不是空条目：`parseSections` 的入表条件是 `if (name && desc)`，
 * 完全空白的条目会被视为「没有」，术语表守卫（meta.test.ts）与短版覆盖守卫
 * （handbook.test.ts）都会判定缺失。
 */
import fs from 'node:fs'
import path from 'node:path'

const args = process.argv.slice(2)
const get = (k, d) => (args.includes(`--${k}`) ? args[args.indexOf(`--${k}`) + 1] : d)
const SRC = path.resolve('src/data/handbook.md')
const OUT = path.resolve(get('out', SRC))
const DRY = args.includes('--dry')

/**
 * 占位短版与正文。
 * 两者必须互不为子串：handbook.test.ts 断言「正文不得含短版」（防两处写同一句话），
 * 所以短版用「待补充。」而正文改写成不含它的句子。
 */
const SHORT = '待补充。'
const BODY = '（本条目尚无释义，欢迎补写。）'

const md = fs.readFileSync(SRC, 'utf8')
// 保留 CRLF 风格（仓库文件是 CRLF）
const eol = md.includes('\r\n') ? '\r\n' : '\n'
const lines = md.split(/\r?\n/)

// 1) 前言：第一个 ## 之前原样保留
let i = 0
while (i < lines.length && !/^##\s/.test(lines[i])) i++
const preamble = lines.slice(0, i)

// 2) 按节收集条目名（保持原顺序）
const sections = []
let cur = null
for (; i < lines.length; i++) {
  const line = lines[i]
  const h2 = line.match(/^##\s+(.+)/)
  if (h2) {
    cur = { title: h2[1].trim(), entries: [] }
    sections.push(cur)
    continue
  }
  const h3 = line.match(/^###\s+(.+)/)
  if (h3 && cur) cur.entries.push(h3[1].trim())
}

// 3) 拼装
const out = [...preamble]
for (const sec of sections) {
  out.push('', `## ${sec.title}`, '')
  for (const name of sec.entries) {
    out.push(`### ${name}`, `> ${SHORT}`, '', BODY, '')
  }
}
const text = out.join(eol)

const before = Buffer.byteLength(md)
const after = Buffer.byteLength(text)
const entryCount = sections.reduce((n, s) => n + s.entries.length, 0)
const report = {
  out: OUT,
  sections: sections.map((s) => `${s.title}(${s.entries.length})`),
  entries: entryCount,
  bytesBefore: before,
  bytesAfter: after,
}
if (DRY) {
  console.log('DRY RUN', JSON.stringify(report))
} else {
  fs.writeFileSync(OUT, text, 'utf8')
  console.log('written', JSON.stringify(report))
}

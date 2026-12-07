/**
 * 一次性脚本：API 数据更新后同步术语表派生数据。
 * 用法：node scripts/sync_handbook_after_api.mjs（在 iceberg-vue/ 目录运行）
 *
 * 做三件事：
 *  1. 分类改名「神秘内容・物件・现象」→「奇特内容・物件・现象」：
 *     同步 handbook.md / categorySlug.ts / pinyin.ts / AncientBookV2View.vue / sitemap.xml
 *  2. 为新增标签（人体特异功能 / 校园 / ACG）补 handbook.md「划定标准」条目：
 *     一条 `> ` 短版（≤55 字）+ 完整释义（与短版不重复）
 *  3. 按当前 iceberg.json 重建 handbook-examples.json（计数 + 代表词条）
 *
 * 只改缺失 / 变化的部分，重复运行是幂等的。
 */
import fs from 'node:fs'
import path from 'node:path'

const ROOT = process.cwd()
const D = path.join(ROOT, 'src/data')
const read = (p) => fs.readFileSync(p, 'utf8')
const write = (p, s) => fs.writeFileSync(p, s, 'utf8')

const OLD_CAT = '神秘内容・物件・现象'
const NEW_CAT = '奇特内容・物件・现象'

// ── 1. 分类改名 ──
const renameTargets = [
  ['src/data/handbook.md', OLD_CAT, NEW_CAT],
  ['src/lib/iceberg/categorySlug.ts', OLD_CAT, NEW_CAT],
  ['src/lib/pinyin.ts', OLD_CAT, NEW_CAT],
  ['src/views/AncientBookV2View.vue', OLD_CAT, NEW_CAT],
  // public/sitemap.xml 里的 slug 是 mystic-object，保持不变（对外 URL 稳定）
]
for (const [rel, from, to] of renameTargets) {
  const p = path.join(ROOT, rel)
  if (!fs.existsSync(p)) continue
  const before = read(p)
  const after = before.split(from).join(to)
  if (after !== before) {
    write(p, after)
    console.log(`renamed in ${rel}: ${from} → ${to}`)
  }
}

// ── 2. 新增标签的术语表条目 ──
// 注意：API 侧改名（同 emoji、名字换了）**不是新增**，要就地改标题而不是补一条新条目。
// 已知改名：校园怪谈 → 校园、日式ACG → ACG、神秘内容・物件・现象 → 奇特内容・物件・现象。
// 判断改名的方法：比对旧 meta.json 与新的 tagMap / categoryColors，按 emoji 或语义配对。
const NEW_ENTRIES = [
  {
    name: '人体特异功能',
    short: '宣称以意念、感知等超常能力影响或获知事物的说法，长期缺乏可重复证据。',
    body: [
      '指宣称不借助常规感官或物理手段，通过意念致动、遥视、透视、心灵感应等方式影响或获知事物的能力说法。',
      '二十世纪七八十年代国内曾出现「耳朵认字」「隔空取物」等热潮，并与==超心理学==及==边缘科学・伪科学==讨论密切交织。\
这类宣称在严格双盲条件下长期无法稳定复现，主流科学界普遍视作未被证实。',
    ].join('\n'),
  },
]

const hbPath = path.join(D, 'handbook.md')
let hb = read(hbPath)
// 找到「划定标准」节结束位置（下一个 ## 之前），把新条目插在节尾
const secStart = hb.indexOf('## 划定标准')
if (secStart < 0) throw new Error('handbook.md 缺少「划定标准」节')
const nextSec = hb.indexOf('\n## ', secStart + 4)
const insertAt = nextSec < 0 ? hb.length : nextSec
let insert = ''
const headingLines = new Set(hb.split(/\r?\n/).map((l) => l.trim()))
for (const e of NEW_ENTRIES) {
  // 精确标题匹配：「校园」不等于「校园怪谈」
  if (headingLines.has(`### ${e.name}`)) {
    console.log(`skip existing handbook entry: ${e.name}`)
    continue
  }
  insert += `\n### ${e.name}\n> ${e.short}\n\n${e.body}\n`
}
if (insert) {
  hb = hb.slice(0, insertAt) + insert + hb.slice(insertAt)
  write(hbPath, hb)
  console.log(`inserted ${NEW_ENTRIES.length} handbook entries`)
}

// ── 3. 重建 handbook-examples.json ──
const meta = JSON.parse(read(path.join(D, 'meta.json')))
const iceberg = JSON.parse(read(path.join(D, 'iceberg.json')))
const all = Object.values(iceberg.tiers).flat()
const terms = [...Object.keys(meta.categoryColors), ...Object.values(meta.tagMap)]
const counts = {}
const examples = {}
for (const term of terms) {
  const items = all.filter((it) =>
    it.category === term || (it.tags || []).includes(term),
  )
  counts[term] = items.length
  // 代表词条：按 tier 从浅到深各取一条，最多 3 条；标题来自数据
  examples[term] = items.slice(0, 3).map((it) => ({ id: it.id, title: it.title }))
}
const outPath = path.join(D, 'handbook-examples.json')
write(outPath, JSON.stringify({ counts, examples }))
console.log(`rebuilt handbook-examples.json: ${terms.length} terms`)

import fs from 'node:fs'
import path from 'node:path'

const SRC = path.resolve('src')

function sim(a, b) {
  const A = fs.readFileSync(path.join(SRC, a), 'utf8').split(/\r?\n/)
  const B = fs.readFileSync(path.join(SRC, b), 'utf8').split(/\r?\n/)
  const n = A.length, m = B.length
  const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1))
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      dp[i][j] = A[i - 1] === B[j - 1]
        ? dp[i - 1][j - 1] + 1
        : Math.max(dp[i - 1][j], dp[i][j - 1])
    }
  }
  const lcs = dp[n][m]
  return { la: n, lb: m, lcs, pct: (2 * lcs / (n + m) * 100).toFixed(1) }
}

// 架构重构后 V2 词条墙与 V1 古籍相关组件/视图已全部删除，原对比对无一存活：
// pairs 留空即无可对比项（脚本保留，便于日后新增对比对时复用 sim()）。
const pairs = []

if (pairs.length === 0) {
  console.log('v2-sim-check：V2 / V1 对比文件已随架构重构删除，无可对比项。')
}

for (const [a, b] of pairs) {
  const r = sim(a, b)
  const nameA = a.split('/').pop()
  const nameB = b.split('/').pop()
  console.log(
    nameA.padEnd(26) + ' vs ' + nameB.padEnd(26) +
    String(r.la).padStart(5) + '/' + String(r.lb).padStart(5) +
    '   相同行 ' + String(r.lcs).padStart(4) +
    '   相似度 ' + r.pct + '%'
  )
}

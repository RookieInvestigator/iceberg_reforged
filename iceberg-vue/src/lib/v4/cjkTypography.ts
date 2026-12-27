// V4 专属中文正文精细排版工具（对照 W3C clreq《中文排版需求》与《中文文案排版指北》）：
// 1. 单遍状态机控制中西文 / 独立数字与汉字 0.15em 光学微距（杜绝双倍空隙与跨标签失效）
// 2. 日期/序数连接词（如 2007年10月3日、12时30分、第3章）与数字-字母型号（如 3D、4K、10GB）严格保持紧凑不断裂
// 3. 连续全角标点挤压（在不支持 text-spacing-trim 的 Safari/Firefox 中平滑降级接管，零双重挤压）

export interface CjkRun {
  kind: 'text' | 'nobreak' | 'gap' | 'puncTight'
  text: string
  side?: 'right' | 'left'
}

const CJK_IDEO_RE = /[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff\u3005-\u3007]/
const ASCII_ALNUM_RE = /[A-Za-z0-9]/
const DIGIT_RE = /\d/

// 日期/时间/序数后紧接阿拉伯数字时必须紧凑（如 2007年10月3日、12时30分、第3章），绝不插空隙
const COMPACT_BEFORE_DIGIT = new Set(['年', '月', '日', '号', '时', '点', '分', '秒', '第'])

// 需要紧跟在前面中文后面的开括号（左侧留白较多，与前一全角标点相邻时压缩左侧）
const OPEN_PUNC = new Set(['「', '『', '（', '《', '〈', '【', '〖', '〔', '［', '｛', '“', '‘'])
// 右侧留白较多的全角标点（与后一全角标点相邻时压缩右侧）
const RIGHT_TRIM_PUNC = new Set(['」', '』', '）', '》', '〉', '】', '〗', '〕', '］', '｝', '”', '’', '，', '。', '、', '：', '；'])

// 不可拆分片段：省略号+闭引、破折号、带符号数字与常见中文/计量单位
const NOBREAK_TOKEN_RE = /(?:…+[」』）"”’]?|——+[」』）"”’]?|—|[+±-]?\d+(?:\.\d+)?(?:[%‰℃℉°]|[kMGT]?[BHz]|[km]m|k?[gm]|[A-Za-z]+|[年月日号时点分秒岁代倍次章条篇级层维万亿])?)/g

export function isCjkOrAlnumBoundary(leftCh: string, rightCh: string): boolean {
  if (!leftCh || !rightCh) return false
  // 2007年10月3日 / 第3章 等组合内部不加空格
  if (COMPACT_BEFORE_DIGIT.has(leftCh) && DIGIT_RE.test(rightCh)) return false
  if (CJK_IDEO_RE.test(leftCh) && ASCII_ALNUM_RE.test(rightCh)) return true
  if (ASCII_ALNUM_RE.test(leftCh) && CJK_IDEO_RE.test(rightCh)) return true
  return false
}

function pushPlainChunk(out: CjkRun[], chunk: string, initialPrev: string): string {
  let buf = ''
  let prevChar = initialPrev

  const flush = () => {
    if (buf) {
      out.push({ kind: 'text', text: buf })
      buf = ''
    }
  }

  for (let i = 0; i < chunk.length; i++) {
    const ch = chunk[i]
    const next = i + 1 < chunk.length ? chunk[i + 1] : ''

    if (prevChar && isCjkOrAlnumBoundary(prevChar, ch)) {
      flush()
      out.push({ kind: 'gap', text: '' })
    }

    // 连续全角标点挤压标记（由 @supports not (text-spacing-trim: space-first) 激活，Chrome 原生支持时不双压）
    if (RIGHT_TRIM_PUNC.has(ch) && (RIGHT_TRIM_PUNC.has(next) || OPEN_PUNC.has(next))) {
      flush()
      out.push({ kind: 'puncTight', text: ch, side: 'right' })
      prevChar = ch
      continue
    }
    if (OPEN_PUNC.has(ch) && (RIGHT_TRIM_PUNC.has(prevChar) || OPEN_PUNC.has(prevChar))) {
      flush()
      out.push({ kind: 'puncTight', text: ch, side: 'left' })
      prevChar = ch
      continue
    }

    buf += ch
    prevChar = ch
  }
  flush()
  return prevChar
}

export function layoutCjkInlineRuns(text: string): CjkRun[] {
  if (!text) return []
  const runs: CjkRun[] = []
  let last = 0
  let prevChar = ''
  NOBREAK_TOKEN_RE.lastIndex = 0
  let m: RegExpExecArray | null

  while ((m = NOBREAK_TOKEN_RE.exec(text)) !== null) {
    if (m.index > last) {
      prevChar = pushPlainChunk(runs, text.slice(last, m.index), prevChar)
    }

    const token = m[0]
    if (prevChar && isCjkOrAlnumBoundary(prevChar, token[0])) {
      runs.push({ kind: 'gap', text: '' })
    }
    runs.push({ kind: 'nobreak', text: token })
    prevChar = token[token.length - 1]
    last = m.index + token.length
  }

  if (last < text.length) {
    pushPlainChunk(runs, text.slice(last), prevChar)
  }
  return runs
}

/** 获取片段首/尾有效字符，用于跨越加粗/高亮/链接边界补全中西间距 */
export function segEdgeChars(text: string): { first: string; last: string } {
  if (!text) return { first: '', last: '' }
  return { first: text[0], last: text[text.length - 1] }
}

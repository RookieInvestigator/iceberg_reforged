/**
 * 镜像字：词条「廻戮戈」的三个字按印版反字的样子显示（整串里只翻这三个字）。
 *
 * 逐字翻转、字序不变 —— 一个字一个字横向镜像，读起来仍是原来那个名字；
 * 整串一起 scaleX(-1) 会把字序也倒过来（变成「戈戮廻」），不是要的效果。
 */
export const MIRROR_PHRASE = '廻戮戈'

export interface MirrorSegment {
  text: string
  /** 该段是否逐字镜像 */
  mirror: boolean
}

/** 把任意文本切成「普通段」与「需要镜像的字」两类，供渲染层逐段输出 */
export function splitMirror(text: string): MirrorSegment[] {
  if (!text || !text.includes(MIRROR_PHRASE)) return text ? [{ text, mirror: false }] : []
  const out: MirrorSegment[] = []
  let i = 0
  while (i < text.length) {
    if (text.startsWith(MIRROR_PHRASE, i)) {
      out.push({ text: MIRROR_PHRASE, mirror: true })
      i += MIRROR_PHRASE.length
    } else {
      const next = text.indexOf(MIRROR_PHRASE, i)
      const end = next === -1 ? text.length : next
      out.push({ text: text.slice(i, end), mirror: false })
      i = end
    }
  }
  return out
}

/** 古籍模式按「字」排版，判断某一个字是否属于镜像串 */
export function isMirrorCharAt(text: string, index: number): boolean {
  return text.startsWith(MIRROR_PHRASE, index) ||
    (index > 0 && index < text.length - 1 && text.slice(Math.max(0, index - 1), index + 2) === MIRROR_PHRASE)
}

export type PunctSqueezeKind = 'open' | 'close' | 'mid'

export interface RenderToken {
  text: string
  mirror: boolean
  squeeze?: PunctSqueezeKind
}

const OPEN_PUNCT = new Set('《〈「『（【“‘')
const CLOSE_PUNCT = new Set('》〉」』）】”’、，。：；！？')
const MID_PUNCT = new Set('・·')

export function punctSqueezeKind(ch: string): PunctSqueezeKind | undefined {
  if (OPEN_PUNCT.has(ch)) return 'open'
  if (CLOSE_PUNCT.has(ch)) return 'close'
  if (MID_PUNCT.has(ch)) return 'mid'
  return undefined
}

/** 结合标点挤压拆分文本，兼顾「廻戮戈」逐字镜像 */
export function splitRenderTokens(text: string, squeeze = false): RenderToken[] {
  const segs = splitMirror(text)
  if (!squeeze) return segs
  const out: RenderToken[] = []
  for (const seg of segs) {
    if (seg.mirror) {
      out.push(seg)
      continue
    }
    let buf = ''
    for (const ch of seg.text) {
      const kind = punctSqueezeKind(ch)
      if (kind) {
        if (buf) {
          out.push({ text: buf, mirror: false })
          buf = ''
        }
        out.push({ text: ch, mirror: false, squeeze: kind })
      } else {
        buf += ch
      }
    }
    if (buf) out.push({ text: buf, mirror: false })
  }
  return out
}

/** 估算启用标点挤压后的视觉等宽字符数（用于全宽单行字号自适应） */
export function titleOpticalCols(text: string): number {
  let cols = 0
  for (const ch of text) {
    const kind = punctSqueezeKind(ch)
    if (kind === 'mid') cols += 0.56
    else if (kind) cols += 0.62
    else if (ch.charCodeAt(0) < 0x80) cols += 0.58
    else cols += 1
  }
  return Math.max(1, cols)
}

export interface FocalTitleLayout {
  fontSize: number
  maxWidth: number
  lines: number
  cols: number
}

/**
 * 综合字号上限、行数与视口比例求解聚焦大标题排布：
 * - 在单行舒适字号阈值以上时优先单行全宽铺满；
 * - 长标题放开至 2–4 平衡宽行，择优匹配「尽可能大的字号 × 尽可能高的展宽覆盖率」，
 *   同时按行数限制总垂直占比以适配上方 2/3 舞台与宽矮屏比例。
 */
export function computeFocalTitleLayout(text: string, viewportW: number, viewportH: number): FocalTitleLayout {
  const vw = Math.max(320, viewportW || 1440)
  const vh = Math.max(360, viewportH || 900)
  const cols = titleOpticalCols(text)
  const pad = Math.min(88, Math.max(32, vw * 0.052))
  const maxBoxW = vw - pad
  const isNarrow = vw <= 760
  const minFloor = isNarrow ? 26 : 48

  const maxByLines = [
    0,
    Math.min(vw * 0.16, vh * 0.23, 240),
    Math.min(vw * 0.145, vh * 0.2, 196),
    Math.min(vw * 0.128, vh * 0.146, 160),
    Math.min(vw * 0.108, vh * 0.112, 132),
  ]
  const singleLineComfort = isNarrow ? Math.min(vw * 0.11, vh * 0.12) : Math.min(vw * 0.072, vh * 0.124)

  let best: FocalTitleLayout | null = null
  let bestScore = -1

  for (const lines of [1, 2, 3, 4] as const) {
    const targetW = lines === 1 ? maxBoxW * 0.94 : maxBoxW * 0.89
    const colsPerLine = cols / lines
    const fFit = targetW / (colsPerLine * 0.96)
    const fontSize = Math.max(minFloor, Math.min(maxByLines[lines], fFit))
    const actualCols = Math.min(colsPerLine, targetW / (fontSize * 0.96))
    const lineW = actualCols * 0.96 * fontSize
    const fill = Math.min(1, lineW / targetW)
    const maxWidth =
      lines === 1 ? Math.round(maxBoxW) : Math.round(Math.min(maxBoxW, Math.max(lineW * 1.14, targetW)))

    const candidate: FocalTitleLayout = {
      fontSize: Math.round(fontSize * 10) / 10,
      maxWidth,
      lines,
      cols: Number(cols.toFixed(2)),
    }

    if (lines === 1 && fontSize >= singleLineComfort) {
      return candidate
    }

    const feasiblePenalty = fFit < minFloor ? 0.55 : 1
    const linePenalty = lines === 1 ? 1 : lines === 2 ? 0.98 : lines === 3 ? 0.94 : 0.89
    const score = fontSize * Math.pow(fill, 0.82) * linePenalty * feasiblePenalty
    if (score > bestScore) {
      bestScore = score
      best = candidate
    }
  }

  return best!
}


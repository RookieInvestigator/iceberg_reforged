import { isMirrorCharAt } from '../iceberg/mirror'
import { buildCategoryShapeMap, DRIFT_SLOTS, hashSeed } from '../v3/wall'
import { sortTier, type V3Sort } from '../v3/entryView'
import { splitGraphemes } from './sdfCore'
import { DEFAULT_V4_TUNING, type V4Tuning } from './tuning'
import type { V4Dataset, V4Item, V4TierBand } from './keys'

const DRIFT_X = [-3, 2, -1, 3, -2, 1, 0, 2, -3, 1, -1, 3]
const DRIFT_Y = [-4, 1, 3, -2, 0, -3, 2, 4, -1, 2, -4, 1]

export interface V4LayoutParams {
  viewportW: number
  fontSizePx: number
  density: 'airy' | 'compact'
  align: 'center' | 'left'
  scatter: boolean
  scatterSalt: number
  sort: V3Sort
  floatOn: boolean
  colorblind: boolean
  showEntryTags: boolean
  filterMode: 'hide' | 'dim'
  matchedMask: Uint32Array | null
  idToIdx: Map<string, number>
  tuning?: Partial<V4Tuning>
}

export interface V4TierHeaderLayout {
  name: string
  tierIndex: number
  y: number
  height: number
  isEmpty: boolean
  emptyY: number
}

export interface V4ItemBox {
  item: V4Item
  /** 在 ds.items 中的原始整型索引（对应 GPU 状态纹理 texel X） */
  itemIdx: number
  x: number
  y: number
  w: number
  h: number
  cx: number
  cy: number
  dx: number
  dy: number
  padX: number
  padY: number
  fontSize: number
  lineHeight: number
  lines: string[][]
  lineWidths: number[]
  mirrorFlags: boolean[][]
  titleW: number
  marksW: number
  tagsW: number
  catShapes: number[]
  catColors: string[]
  isMulti: boolean
  gradRow: number
  driftSlot: number
  phase: number
}

export interface V4SoaLayout {
  worldW: number
  worldH: number
  boxes: V4ItemBox[]
  /** 扁平 SoA 包围盒，供空间行桶命中与导出零对象遍历 */
  boxX0: Float32Array
  boxY0: Float32Array
  boxX1: Float32Array
  boxY1: Float32Array
  itemIdxToBoxIdx: Int32Array
  tierBands: V4TierBand[]
  headers: V4TierHeaderLayout[]
  /** Y 轴桶索引：每 BUCKET_H px 一桶，存放落入该桶的 boxIdx 数组 */
  bucketSize: number
  buckets: number[][]
  /** 有序渲染顺序（所有层级展开后的 item.id） */
  navOrder: string[]
  allZeroEmpty: boolean
  /** 与 WebGL 上传同步的排版参数 */
  emojiScale: number
  emojiLead: number
  emojiGap: number
  letterGap: number
}

const BUCKET_H = 128

function hexToRgbNorm(hex: string): [number, number, number] {
  const s = (hex || '#e9eee9').trim()
  if (s.startsWith('#')) {
    const clean = s.length === 4
      ? `${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`
      : s.slice(1, 7)
    const n = parseInt(clean, 16)
    if (Number.isFinite(n)) {
      return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]
    }
  }
  return [0.91, 0.93, 0.91]
}

export function parseColorRgb(hex: string): [number, number, number] {
  return hexToRgbNorm(hex)
}

function isBitOn(mask: Uint32Array | null, idx: number): boolean {
  if (!mask) return true
  return ((mask[idx >>> 5] >>> (idx & 31)) & 1) === 1
}

export interface MeasureAdvanceFn {
  (ch: string, fontSizePx: number): number
}

const PUNC_OPEN = new Set(['「', '『', '（', '《', '〈', '【', '〖', '〔', '［', '｛', '“', '‘'])
const PUNC_CLOSE = new Set(['」', '』', '）', '》', '〉', '】', '〗', '〕', '］', '｝', '”', '’'])
const PUNC_STOP = new Set(['，', '。', '、', '：', '；'])
const PUNC_EXCL = new Set(['！', '？'])
const PUNC_MID = new Set(['·', '・'])

export interface PuncAdjust {
  /** 向左移动的 em 比例（用于削减开括号左侧空白） */
  shiftLeftEm: number
  /** 右侧裁掉的 em 比例（用于削减闭括号/句逗右侧空白） */
  trimRightEm: number
}

function isAnyCjkPunc(ch: string): boolean {
  return PUNC_OPEN.has(ch) || PUNC_CLOSE.has(ch) || PUNC_STOP.has(ch) || PUNC_EXCL.has(ch)
}

/**
 * 仿 OpenType palt/chws 的全角中文标点挤压：
 * - 开括号（如「《（）削减左侧多余空白（连续标点或行首更紧）；
 * - 闭括号/句逗（如」》），。、：；）削减右侧多余空白；
 * - 布局测量与 WebGL 字形绘制共用此纯函数，确保碰撞盒与渐变进度 100% 同步。
 */
export function computePuncAdjust(prevCh: string, ch: string, nextCh: string): PuncAdjust {
  if (PUNC_OPEN.has(ch)) {
    const tightLeft = !prevCh || isAnyCjkPunc(prevCh)
    return { shiftLeftEm: tightLeft ? 0.36 : 0.24, trimRightEm: 0 }
  }
  if (PUNC_CLOSE.has(ch) || PUNC_STOP.has(ch)) {
    const tightRight = !nextCh || isAnyCjkPunc(nextCh)
    return { shiftLeftEm: 0, trimRightEm: tightRight ? 0.36 : 0.24 }
  }
  if (PUNC_EXCL.has(ch)) {
    const tightRight = nextCh ? isAnyCjkPunc(nextCh) : false
    return { shiftLeftEm: 0, trimRightEm: tightRight ? 0.20 : 0.08 }
  }
  if (PUNC_MID.has(ch)) {
    return { shiftLeftEm: 0.06, trimRightEm: 0.06 }
  }
  return { shiftLeftEm: 0, trimRightEm: 0 }
}

/**
 * 纯 JS 零 DOM 布局计算器：
 * - 1:1 复刻 V3 的云式居中/左对齐流式排版、宽松/紧凑间距、移动端尺寸与层级标题间距；
 * - 一次计算得到全部精确坐标、行桶命中表（O(1)）与层级区间表（二分查找）。
 */
export function computeV4Layout(
  ds: V4Dataset,
  params: V4LayoutParams,
  measureAdvance: MeasureAdvanceFn,
  gradRowOf: Map<string, number>,
): V4SoaLayout {
  const isMobile = params.viewportW <= 640
  const maxWidth = 1400
  const worldW = Math.max(320, Math.min(params.viewportW, maxWidth))
  const padSide = isMobile ? 8 : 24
  const contentW = Math.max(200, worldW - padSide * 2)
  const contentLeft = (worldW - contentW) / 2

  const t = params.tuning
  const emojiScale = t?.emojiScale ?? DEFAULT_V4_TUNING.emojiScale
  const emojiLead = t?.emojiLead ?? DEFAULT_V4_TUNING.emojiLead
  const emojiGap = t?.emojiGap ?? DEFAULT_V4_TUNING.emojiGap
  const letterGap = t?.letterGap ?? DEFAULT_V4_TUNING.letterGap
  const lineHRatio = t?.lineH ?? DEFAULT_V4_TUNING.lineH
  const gapXScale = t?.gapXScale ?? DEFAULT_V4_TUNING.gapXScale
  const gapYScale = t?.gapYScale ?? DEFAULT_V4_TUNING.gapYScale
  const padXScale = t?.padXScale ?? DEFAULT_V4_TUNING.padXScale
  const padYScale = t?.padYScale ?? DEFAULT_V4_TUNING.padYScale
  const driftScale = t?.driftScale ?? DEFAULT_V4_TUNING.driftScale

  const compact = params.density === 'compact'
  const baseFont = isMobile
    ? 16.8
    : compact
      ? params.fontSizePx * 1.02
      : params.fontSizePx * 1.15
  const gapX = (isMobile ? 6 : compact ? 12 : params.align === 'left' ? 17.6 : 20) * gapXScale
  const gapY = (isMobile ? 10 : compact ? 8 : params.align === 'left' ? 14 : 16) * gapYScale
  const entryPadX = (isMobile ? 10.4 : Math.round(baseFont * 0.7)) * padXScale
  const entryPadY = (isMobile ? 4 : Math.round(baseFont * 0.28)) * padYScale
  const lineHeight = baseFont * lineHRatio
  const tierPadTop = isMobile ? 16 : compact ? 29 : 48
  const tierPadBottom = isMobile ? 16 : compact ? 29 : 48
  const tierTitleH = isMobile ? 34 : 46
  const emptyH = 56

  const catShape = buildCategoryShapeMap(ds.categoryColors)

  // 组装层级序列（散落模式使用稳定哈希盐，不随懒加载跳动）
  const sections: Array<{ name: string; tierIndex: number; isScatter: boolean; items: V4Item[] }> = []
  if (params.scatter) {
    const salt = params.scatterSalt >>> 0
    const flat = ds.tierOrder.flatMap((name) => ds.tiers[name] || [])
    const ordered = [...flat].sort((a, b) => hashSeed(`${salt}:${a.id}`) - hashSeed(`${salt}:${b.id}`))
    sections.push({ name: '__scatter__', tierIndex: -1, isScatter: true, items: ordered })
  } else {
    for (let ti = 0; ti < ds.tierOrder.length; ti++) {
      const name = ds.tierOrder[ti]
      sections.push({
        name,
        tierIndex: ti,
        isScatter: false,
        items: sortTier(ds.tiers[name] || [], params.sort),
      })
    }
  }

  const hideMode = params.filterMode !== 'dim' && params.matchedMask !== null
  const boxes: V4ItemBox[] = []
  const headers: V4TierHeaderLayout[] = []
  const tierBands: V4TierBand[] = []
  const navOrder: string[] = []
  const itemIdxToBoxIdx = new Int32Array(ds.items.length)
  itemIdxToBoxIdx.fill(-1)

  let y = 8
  let totalVisible = 0

  for (let si = 0; si < sections.length; si++) {
    const sec = sections[si]
    const tierTop = y
    const source = sec.items
    const visibleItems: V4Item[] = []

    for (let i = 0; i < source.length; i++) {
      const it = source[i]
      navOrder.push(it.id)
      const origIdx = params.idToIdx.get(it.id) ?? -1
      if (hideMode && origIdx >= 0 && !isBitOn(params.matchedMask, origIdx)) continue
      visibleItems.push(it)
    }

    totalVisible += visibleItems.length

    if (hideMode && visibleItems.length === 0 && source.length > 0) {
      // 单层无匹配仍保留标题与占位文案（与 V3 语义完全一致）
      if (!sec.isScatter) {
        y += tierPadTop
        headers.push({
          name: sec.name,
          tierIndex: sec.tierIndex,
          y,
          height: tierTitleH,
          isEmpty: true,
          emptyY: y + tierTitleH + 14,
        })
        y += tierTitleH + emptyH + tierPadBottom
      }
      tierBands.push({
        name: sec.name,
        tierIndex: sec.tierIndex,
        top: tierTop,
        bottom: y,
        count: 0,
      })
      continue
    }

    y += sec.isScatter ? Math.round(tierPadTop * 0.4) : tierPadTop
    if (!sec.isScatter) {
      headers.push({
        name: sec.name,
        tierIndex: sec.tierIndex,
        y,
        height: tierTitleH,
        isEmpty: false,
        emptyY: 0,
      })
      y += tierTitleH
    }

    // 测量每个词条的字符折行
    const measured: V4ItemBox[] = []
    for (let i = 0; i < visibleItems.length; i++) {
      const it = visibleItems[i]
      const origIdx = params.idToIdx.get(it.id) ?? -1
      const chars = splitGraphemes(it.title)
      const isMulti = Boolean(it.gradStops && it.categories && it.categories.length > 1)
      const cats = it.categories && it.categories.length > 0 ? it.categories : [it.category]
      const catShapes = params.colorblind ? cats.map((c) => catShape.get(c) ?? 0) : []
      const catColors = params.colorblind
        ? cats.map((c) => ds.categoryColors[c] || it.categoryColor || ds.defaultColor)
        : []

      const markSize = Math.max(7, baseFont * 0.5)
      const markGap = baseFont * 0.22
      const marksW = params.colorblind && catShapes.length > 0
        ? catShapes.length * markSize + (catShapes.length - 1) * markGap + baseFont * 0.36
        : 0

      const mobileEmojiFactor = isMobile ? Math.max(0.5, emojiScale * 0.923) : emojiScale
      const tagSize = baseFont * mobileEmojiFactor
      const tagLead = baseFont * emojiLead
      const tagGap = baseFont * emojiGap
      const tagsCount = params.showEntryTags ? (it.emojis?.length || 0) : 0
      const tagsW = tagsCount > 0 ? tagLead + tagsCount * tagSize + (tagsCount - 1) * tagGap : 0

      const maxTextW = Math.max(48, contentW - entryPadX * 2 - marksW - tagsW)
      const lines: string[][] = []
      const mirrorFlags: boolean[][] = []
      const lineWidths: number[] = []
      let curLine: string[] = []
      let curMir: boolean[] = []
      let curW = 0
      let maxLineW = 0

      for (let ci = 0; ci < chars.length; ci++) {
        const ch = chars[ci]
        const prevCh = curLine.length > 0 ? curLine[curLine.length - 1] : ''
        const nextCh = ci + 1 < chars.length ? chars[ci + 1] : ''
        const pk = computePuncAdjust(prevCh, ch, nextCh)
        const rawAdv = measureAdvance(ch, baseFont) + baseFont * letterGap
        const adv = Math.max(baseFont * 0.22, rawAdv - (pk.shiftLeftEm + pk.trimRightEm) * baseFont)
        if (curW + adv > maxTextW && curLine.length > 0) {
          const lastCh = curLine[curLine.length - 1]
          const lastPrev = curLine.length > 1 ? curLine[curLine.length - 2] : ''
          const oldEnd = computePuncAdjust(lastPrev, lastCh, ch)
          const newEnd = computePuncAdjust(lastPrev, lastCh, '')
          const endDelta = (newEnd.trimRightEm - oldEnd.trimRightEm) * baseFont
          curW = Math.max(baseFont * 0.22, curW - endDelta)
          lines.push(curLine)
          mirrorFlags.push(curMir)
          lineWidths.push(curW)
          if (curW > maxLineW) maxLineW = curW
          curLine = []
          curMir = []
          curW = 0
          // 新行行首重新计算开括号挤压
          const firstPk = computePuncAdjust('', ch, nextCh)
          const firstAdv = Math.max(baseFont * 0.22, rawAdv - (firstPk.shiftLeftEm + firstPk.trimRightEm) * baseFont)
          curLine.push(ch)
          curMir.push(isMirrorCharAt(it.title, ci))
          curW += firstAdv
          continue
        }
        curLine.push(ch)
        curMir.push(isMirrorCharAt(it.title, ci))
        curW += adv
      }
      if (curLine.length > 0) {
        lines.push(curLine)
        mirrorFlags.push(curMir)
        lineWidths.push(curW)
        if (curW > maxLineW) maxLineW = curW
      }

      const seed = hashSeed(it.id)
      const slot = seed % DRIFT_SLOTS
      const applyDrift = params.floatOn && params.align !== 'left'
      const w = Math.min(contentW, marksW + maxLineW + tagsW + entryPadX * 2)
      const contentH = lines.length * lineHeight
      const h = Math.max(isMobile ? 40 : 0, contentH + entryPadY * 2)
      const actualPadY = (h - contentH) * 0.5

      measured.push({
        item: it,
        itemIdx: origIdx,
        x: 0,
        y: 0,
        w,
        h,
        cx: 0,
        cy: 0,
        dx: applyDrift ? DRIFT_X[slot] * driftScale : 0,
        dy: applyDrift ? DRIFT_Y[slot] * driftScale : 0,
        padX: entryPadX,
        padY: actualPadY,
        fontSize: baseFont,
        lineHeight,
        lines,
        lineWidths,
        mirrorFlags,
        titleW: maxLineW,
        marksW,
        tagsW,
        catShapes,
        catColors,
        isMulti,
        gradRow: isMulti && it.gradStops ? (gradRowOf.get(it.gradStops) ?? 0) : 0,
        driftSlot: slot,
        phase: (seed % 6283) / 1000,
      })
    }

    // Flex-wrap 流式排布（居中 / 左对齐）
    let row: V4ItemBox[] = []
    let rowW = 0
    let rowH = 0
    const flushRow = () => {
      if (row.length === 0) return
      let rx = params.align === 'left'
        ? contentLeft
        : contentLeft + Math.max(0, (contentW - rowW) / 2)
      for (let i = 0; i < row.length; i++) {
        const b = row[i]
        b.x = rx
        b.y = y + (rowH - b.h) / 2
        b.cx = b.x + b.w / 2
        b.cy = b.y + b.h / 2
        const boxIdx = boxes.length
        boxes.push(b)
        if (b.itemIdx >= 0) itemIdxToBoxIdx[b.itemIdx] = boxIdx
        rx += b.w + gapX
      }
      y += rowH + gapY
      row = []
      rowW = 0
      rowH = 0
    }

    for (let i = 0; i < measured.length; i++) {
      const b = measured[i]
      const addW = row.length > 0 ? gapX + b.w : b.w
      if (row.length > 0 && rowW + addW > contentW) flushRow()
      rowW += row.length > 0 ? gapX + b.w : b.w
      if (b.h > rowH) rowH = b.h
      row.push(b)
    }
    flushRow()

    y += tierPadBottom
    tierBands.push({
      name: sec.name,
      tierIndex: sec.tierIndex,
      top: tierTop,
      bottom: y,
      count: visibleItems.length,
    })
  }

  const allZeroEmpty = hideMode && totalVisible === 0
  if (allZeroEmpty) {
    headers.length = 0
    tierBands.length = 0
    boxes.length = 0
    y = 0
  }

  const n = boxes.length
  const boxX0 = new Float32Array(n)
  const boxY0 = new Float32Array(n)
  const boxX1 = new Float32Array(n)
  const boxY1 = new Float32Array(n)
  const numBuckets = Math.max(1, Math.ceil((y + 64) / BUCKET_H))
  const buckets: number[][] = Array.from({ length: numBuckets }, () => [])

  for (let i = 0; i < n; i++) {
    const b = boxes[i]
    const x0 = b.x + b.dx
    const y0 = b.y + b.dy
    const x1 = x0 + b.w
    const y1 = y0 + b.h
    boxX0[i] = x0
    boxY0[i] = y0
    boxX1[i] = x1
    boxY1[i] = y1
    const b0 = Math.max(0, Math.floor(y0 / BUCKET_H))
    const b1 = Math.min(numBuckets - 1, Math.floor(y1 / BUCKET_H))
    for (let bi = b0; bi <= b1; bi++) buckets[bi].push(i)
  }

  return {
    worldW,
    worldH: Math.max(y, 0),
    boxes,
    boxX0,
    boxY0,
    boxX1,
    boxY1,
    itemIdxToBoxIdx,
    tierBands,
    headers,
    bucketSize: BUCKET_H,
    buckets,
    navOrder,
    allZeroEmpty,
    emojiScale,
    emojiLead,
    emojiGap,
    letterGap,
  }
}

/** O(1) 空间行桶指针命中检测（与着色器圆角胶囊几何一致，避免四角空域误触发） */
export function hitTestV4(layout: V4SoaLayout | null, x: number, y: number): number {
  if (!layout || layout.boxes.length === 0) return -1
  const bi = Math.floor(y / layout.bucketSize)
  if (bi < 0 || bi >= layout.buckets.length) return -1
  const list = layout.buckets[bi]
  for (let i = list.length - 1; i >= 0; i--) {
    const idx = list[i]
    const x0 = layout.boxX0[idx]
    const x1 = layout.boxX1[idx]
    const y0 = layout.boxY0[idx]
    const y1 = layout.boxY1[idx]
    if (x < x0 || x > x1 || y < y0 || y > y1) continue
    const hw = (x1 - x0) * 0.5
    const hh = (y1 - y0) * 0.5
    const r = Math.min(hw, hh)
    const qx = Math.abs(x - (x0 + hw)) - (hw - r)
    const qy = Math.abs(y - (y0 + hh)) - (hh - r)
    if (qx <= 0 || qy <= 0 || qx * qx + qy * qy <= r * r) {
      return idx
    }
  }
  return -1
}

/** 二分查找指定文档 Y 坐标所属层级名（零 Observer 开销） */
export function findTierAtY(bands: readonly V4TierBand[], docY: number): string {
  if (bands.length === 0) return ''
  let lo = 0
  let hi = bands.length - 1
  let ans = 0
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1
    if (bands[mid].top <= docY) {
      ans = mid
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  return bands[ans]?.name || ''
}

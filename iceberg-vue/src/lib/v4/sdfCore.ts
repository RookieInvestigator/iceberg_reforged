/**
 * TinySDF 风格精确欧氏距离场（Felzenszwalb-Huttenlocher 1D EDT）核心实现。
 * 纯函数、零 DOM 依赖（仅需外部提供 Canvas 2D 上下文），可在主线程与 Web Worker 共用。
 */

export const SDF_FONT_SIZE = 40
export const SDF_BUFFER = 12
export const SDF_RADIUS = 16
export const SDF_CUTOFF = 0.25
export const SDF_CELL = SDF_FONT_SIZE + SDF_BUFFER * 2 // 64px（高清笔画 + 完整 12px 阴影余量）
export const SDF_COLS = 48 // 48 * 64 = 3072px (< 4096 MAX_TEXTURE_SIZE)
export const SDF_BASELINE = SDF_BUFFER + Math.round(SDF_FONT_SIZE * 0.86)

const INF = 1e20

function edt1d(
  grid: Float64Array,
  offset: number,
  stride: number,
  length: number,
  f: Float64Array,
  v: Int32Array,
  z: Float64Array,
) {
  v[0] = 0
  z[0] = -INF
  z[1] = INF
  f[0] = grid[offset]

  for (let q = 1, k = 0, s = 0; q < length; q++) {
    f[q] = grid[offset + q * stride]
    const q2 = q * q
    do {
      const r = v[k]
      s = (f[q] - f[r] + q2 - r * r) / (q - r) / 2
    } while (s <= z[k] && --k > -1)

    k++
    v[k] = q
    z[k] = s
    z[k + 1] = INF
  }

  for (let q = 0, k = 0; q < length; q++) {
    while (z[k + 1] < q) k++
    const r = v[k]
    const qr = q - r
    grid[offset + q * stride] = f[r] + qr * qr
  }
}

function edt2d(
  data: Float64Array,
  x0: number,
  y0: number,
  width: number,
  height: number,
  gridSize: number,
  f: Float64Array,
  v: Int32Array,
  z: Float64Array,
) {
  for (let x = x0; x < x0 + width; x++) {
    edt1d(data, y0 * gridSize + x, gridSize, height, f, v, z)
  }
  for (let y = y0; y < y0 + height; y++) {
    edt1d(data, y * gridSize + x0, 1, width, f, v, z)
  }
}

export interface SdfWorkspace {
  gridOuter: Float64Array
  gridInner: Float64Array
  f: Float64Array
  v: Int32Array
  z: Float64Array
  out: Uint8Array
}

export function createSdfWorkspace(): SdfWorkspace {
  const area = SDF_CELL * SDF_CELL
  return {
    gridOuter: new Float64Array(area),
    gridInner: new Float64Array(area),
    f: new Float64Array(SDF_CELL),
    v: new Int32Array(SDF_CELL),
    z: new Float64Array(SDF_CELL + 1),
    out: new Uint8Array(area),
  }
}

/**
 * 从单字形 RGBA ImageData 计算单通道 8-bit SDF：
 * > 128（或 > 192 按 cutoff=0.25）为字形内部，< 为外部，0.75 (191) 为边缘。
 */
export function computeGlyphSdf(
  alphaSource: Uint8ClampedArray,
  ws: SdfWorkspace,
): Uint8Array {
  const size = SDF_CELL
  const area = size * size
  const { gridOuter, gridInner, f, v, z, out } = ws

  gridOuter.fill(INF)
  gridInner.fill(0)

  let hasInk = false
  for (let y = 0; y < size; y++) {
    const rowOff = y * size
    for (let x = 0; x < size; x++) {
      const a = alphaSource[(rowOff + x) * 4 + 3] / 255
      if (a <= 0) continue
      hasInk = true
      const i = rowOff + x
      if (a >= 1) {
        gridOuter[i] = 0
        gridInner[i] = INF
      } else {
        const d = 0.5 - a
        gridOuter[i] = d > 0 ? d * d : 0
        gridInner[i] = d < 0 ? d * d : 0
      }
    }
  }

  if (!hasInk) {
    out.fill(0)
    return out
  }

  edt2d(gridOuter, 0, 0, size, size, size, f, v, z)
  edt2d(gridInner, 0, 0, size, size, size, f, v, z)

  for (let i = 0; i < area; i++) {
    const d = Math.sqrt(gridOuter[i]) - Math.sqrt(gridInner[i])
    const val = Math.round(255 - 255 * (d / SDF_RADIUS + SDF_CUTOFF))
    out[i] = val < 0 ? 0 : val > 255 ? 255 : val
  }
  return out
}

export function hashCharset(chars: readonly string[]): string {
  let h = 2166136261
  for (let i = 0; i < chars.length; i++) {
    const s = chars[i]
    for (let j = 0; j < s.length; j++) {
      h ^= s.charCodeAt(j)
      h = Math.imul(h, 16777619)
    }
    h ^= 124 // '|'
    h = Math.imul(h, 16777619)
  }
  return (h >>> 0).toString(16).padStart(8, '0')
}

export function splitGraphemes(text: string): string[] {
  if (!text) return []
  const seg = (Intl as unknown as { Segmenter?: new (loc: string, opt: { granularity: string }) => { segment: (s: string) => Iterable<{ segment: string }> } }).Segmenter
  if (typeof seg === 'function') {
    const out: string[] = []
    for (const part of new seg('zh', { granularity: 'grapheme' }).segment(text)) {
      out.push(part.segment)
    }
    return out
  }
  return Array.from(text)
}

export interface RasterizeGlyphCtx {
  canvas: OffscreenCanvas | HTMLCanvasElement
  ctx: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D
}

export function rasterizeSingleGlyphSdf(
  rc: RasterizeGlyphCtx,
  ch: string,
  font: string,
  ws: SdfWorkspace,
): { sdf: Uint8Array; advanceRatio: number } {
  const { ctx } = rc
  ctx.clearRect(0, 0, SDF_CELL, SDF_CELL)
  ctx.font = font
  ctx.textBaseline = 'alphabetic'
  ctx.textAlign = 'left'
  ctx.fillStyle = '#000'
  const metrics = ctx.measureText(ch)
  const adv = Math.max(metrics.width, SDF_FONT_SIZE * 0.25)
  ctx.fillText(ch, SDF_BUFFER, SDF_BASELINE)
  const img = ctx.getImageData(0, 0, SDF_CELL, SDF_CELL)
  const sdf = computeGlyphSdf(img.data, ws)
  return {
    sdf,
    advanceRatio: adv / SDF_FONT_SIZE,
  }
}

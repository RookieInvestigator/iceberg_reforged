import {
  SDF_CELL,
  SDF_COLS,
  SDF_FONT_SIZE,
  createSdfWorkspace,
  hashCharset,
  rasterizeSingleGlyphSdf,
  type RasterizeGlyphCtx,
} from './sdfCore'

const IDB_NAME = 'iceberg-v4-sdf-cache'
const IDB_STORE = 'atlas'
const ATLAS_VERSION = 'v4.3'

export interface SdfAtlasData {
  key: string
  cols: number
  rows: number
  cellSize: number
  width: number
  height: number
  chars: string[]
  charToCell: Map<string, number>
  advances: Float32Array
  /** 单通道 R8 数据：width * height */
  data: Uint8Array
  cached: boolean
}

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null)
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, 1)
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(IDB_STORE)) {
          req.result.createObjectStore(IDB_STORE)
        }
      }
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => resolve(null)
    } catch {
      resolve(null)
    }
  })
}

async function idbGet<T>(db: IDBDatabase | null, key: string): Promise<T | null> {
  if (!db) return null
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly')
      const req = tx.objectStore(IDB_STORE).get(key)
      req.onsuccess = () => resolve((req.result as T) ?? null)
      req.onerror = () => resolve(null)
    } catch {
      resolve(null)
    }
  })
}

async function idbPut(db: IDBDatabase | null, key: string, val: unknown): Promise<void> {
  if (!db) return
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite')
      tx.objectStore(IDB_STORE).put(val, key)
      tx.oncomplete = () => resolve()
      tx.onerror = () => resolve()
      tx.onabort = () => resolve()
    } catch {
      resolve()
    }
  })
}

function blitCell(
  atlasData: Uint8Array,
  atlasWidth: number,
  cellIdx: number,
  cellPixels: Uint8Array,
) {
  const col = cellIdx % SDF_COLS
  const row = Math.floor(cellIdx / SDF_COLS)
  const dstX = col * SDF_CELL
  const dstY = row * SDF_CELL
  for (let y = 0; y < SDF_CELL; y++) {
    const srcOff = y * SDF_CELL
    const dstOff = (dstY + y) * atlasWidth + dstX
    atlasData.set(cellPixels.subarray(srcOff, srcOff + SDF_CELL), dstOff)
  }
}

export interface ProgressiveAtlasHandle {
  atlas: SdfAtlasData
  /** 注册每次新字形块就绪回调，供 WebGL2 执行 texSubImage2D 增量上传 */
  onPatch: (cb: (cellIndices: number[], cellPixels: Uint8Array, advances: Float32Array) => void) => void
  onStage: (cb: (stage: 'partial' | 'ready', progress: number) => void) => void
  cancel: () => void
  done: Promise<void>
}

export function createProgressiveSdfAtlas(
  stage0Chars: string[],
  fullChars: string[],
  fontFamily: string,
  fontWeight = 700,
): ProgressiveAtlasHandle {
  const font = `${fontWeight} ${SDF_FONT_SIZE}px ${fontFamily}`
  const uniqueFull: string[] = []
  const seen = new Set<string>()

  // 保证首屏阶段字符始终排在最前，图集坐标稳定
  for (const ch of stage0Chars) {
    if (!seen.has(ch)) {
      seen.add(ch)
      uniqueFull.push(ch)
    }
  }
  const stage0Count = uniqueFull.length
  for (const ch of fullChars) {
    if (!seen.has(ch)) {
      seen.add(ch)
      uniqueFull.push(ch)
    }
  }

  const total = Math.max(1, uniqueFull.length)
  const rows = Math.max(1, Math.ceil(total / SDF_COLS))
  const width = SDF_COLS * SDF_CELL
  const height = rows * SDF_CELL
  const key = `${ATLAS_VERSION}|${fontWeight}|${fontFamily}|${total}|${hashCharset(uniqueFull)}`

  const charToCell = new Map<string, number>()
  for (let i = 0; i < uniqueFull.length; i++) charToCell.set(uniqueFull[i], i)

  const atlas: SdfAtlasData = {
    key,
    cols: SDF_COLS,
    rows,
    cellSize: SDF_CELL,
    width,
    height,
    chars: uniqueFull,
    charToCell,
    advances: new Float32Array(total),
    data: new Uint8Array(width * height),
    cached: false,
  }
  atlas.advances.fill(1.0)

  const patchListeners: Array<(indices: number[], pixels: Uint8Array, advances: Float32Array) => void> = []
  const stageListeners: Array<(stage: 'partial' | 'ready', progress: number) => void> = []
  let cancelled = false
  let activeWorker: Worker | null = null

  function emitPatch(indices: number[], pixels: Uint8Array, advances: Float32Array) {
    for (const fn of patchListeners) fn(indices, pixels, advances)
  }

  function emitStage(stage: 'partial' | 'ready', progress: number) {
    for (const fn of stageListeners) fn(stage, progress)
  }

  function rasterizeSyncRange(start: number, end: number) {
    const canvas = document.createElement('canvas')
    canvas.width = SDF_CELL
    canvas.height = SDF_CELL
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) return
    const rc: RasterizeGlyphCtx = { canvas, ctx }
    const ws = createSdfWorkspace()
    const count = end - start
    const indices: number[] = new Array(count)
    const batchPixels = new Uint8Array(count * SDF_CELL * SDF_CELL)
    const batchAdv = new Float32Array(count)

    for (let i = 0; i < count; i++) {
      const idx = start + i
      indices[i] = idx
      const res = rasterizeSingleGlyphSdf(rc, uniqueFull[idx], font, ws)
      blitCell(atlas.data, width, idx, res.sdf)
      atlas.advances[idx] = res.advanceRatio
      batchPixels.set(res.sdf, i * SDF_CELL * SDF_CELL)
      batchAdv[i] = res.advanceRatio
    }
    emitPatch(indices, batchPixels, batchAdv)
  }

  function runWorkerBatch(chars: string[], baseOffset: number, reportStage: boolean, chunkSize = 160): Promise<boolean> {
    if (chars.length === 0 || typeof Worker === 'undefined') return Promise.resolve(false)
    return new Promise((resolve) => {
      let worker: Worker
      try {
        worker = new Worker(new URL('./sdfWorker.ts', import.meta.url), { type: 'module' })
      } catch {
        resolve(false)
        return
      }
      activeWorker = worker
      const reqId = Math.floor(Math.random() * 1e9)
      const cellArea = SDF_CELL * SDF_CELL

      worker.onmessage = (e) => {
        if (cancelled || e.data?.reqId !== reqId) return
        if (e.data.type === 'chunk') {
          const { start, count, pixels, advances } = e.data as {
            start: number
            count: number
            pixels: Uint8Array
            advances: Float32Array
          }
          const indices: number[] = new Array(count)
          for (let i = 0; i < count; i++) {
            const idx = baseOffset + start + i
            indices[i] = idx
            const slice = pixels.subarray(i * cellArea, (i + 1) * cellArea)
            blitCell(atlas.data, width, idx, slice)
            atlas.advances[idx] = advances[i]
          }
          emitPatch(indices, pixels, advances)
          if (reportStage) {
            const pct = (baseOffset + start + count) / total
            emitStage('partial', Math.min(0.99, pct))
          }
        } else if (e.data.type === 'done') {
          worker.terminate()
          if (activeWorker === worker) activeWorker = null
          resolve(true)
        } else {
          worker.terminate()
          if (activeWorker === worker) activeWorker = null
          resolve(false)
        }
      }

      worker.onerror = () => {
        worker.terminate()
        if (activeWorker === worker) activeWorker = null
        resolve(false)
      }

      worker.postMessage({ type: 'build', reqId, chars, font, chunkSize })
    })
  }

  const done = (async () => {
    const db = await openDb()
    if (cancelled) return

    // 先查 IndexedDB 全量缓存
    const hit = await idbGet<{
      advances: Float32Array
      data: Uint8Array
      width: number
      height: number
    }>(db, key)
    if (cancelled) return

    if (hit && hit.data && hit.width === width && hit.height === height && hit.advances?.length === total) {
      atlas.data.set(hit.data)
      atlas.advances.set(hit.advances)
      atlas.cached = true
      emitStage('ready', 1)
      return
    }

    // 阶段 0：优先烘焙首屏第一层级 + 常用标点 / 星标
    const s0Slice = uniqueFull.slice(0, stage0Count)
    const s0Ok = await runWorkerBatch(s0Slice, 0, true, 80)
    if (!s0Ok && !cancelled) {
      rasterizeSyncRange(0, stage0Count)
    }
    if (cancelled) return
    emitStage('partial', stage0Count / total)

    // 阶段 1：后台增量补全剩余汉字（完成后持久化至 IndexedDB）
    if (stage0Count < uniqueFull.length) {
      const s1Slice = uniqueFull.slice(stage0Count)
      const s1Ok = await runWorkerBatch(s1Slice, stage0Count, true)
      if (!s1Ok && !cancelled) {
        for (let i = stage0Count; i < uniqueFull.length; i += 64) {
          if (cancelled) return
          rasterizeSyncRange(i, Math.min(uniqueFull.length, i + 64))
          emitStage('partial', Math.min(0.99, (i + 64) / total))
          await new Promise((r) => setTimeout(r, 0))
        }
      }
    }
    if (cancelled) return

    emitStage('ready', 1)
    void idbPut(db, key, {
      width,
      height,
      advances: atlas.advances,
      data: atlas.data,
    })
  })()

  return {
    atlas,
    onPatch(cb) { patchListeners.push(cb) },
    onStage(cb) { stageListeners.push(cb) },
    cancel() {
      cancelled = true
      if (activeWorker) {
        activeWorker.terminate()
        activeWorker = null
      }
    },
    done,
  }
}

export interface IconAtlas {
  canvas: HTMLCanvasElement
  cols: number
  rows: number
  cellSize: number
  emojiToCell: Map<string, number>
  /** 色盲 15 种几何图标的起始 cell 索引 */
  shapeStartCell: number
  starCell: number
}

function drawColorblindShape(ctx: CanvasRenderingContext2D, shapeIdx: number, x: number, y: number, s: number) {
  const pad = s * 0.14
  const ix = x + pad
  const iy = y + pad
  const w = s - pad * 2
  const h = s - pad * 2
  const cx = x + s / 2
  const cy = y + s / 2
  const r = w / 2

  ctx.save()
  ctx.fillStyle = '#ffffff'
  ctx.strokeStyle = '#ffffff'
  ctx.lineWidth = Math.max(2, s * 0.14)
  ctx.beginPath()

  const poly = (pts: Array<[number, number]>) => {
    ctx.moveTo(ix + pts[0][0] * w, iy + pts[0][1] * h)
    for (let i = 1; i < pts.length; i++) ctx.lineTo(ix + pts[i][0] * w, iy + pts[i][1] * h)
    ctx.closePath()
    ctx.fill()
  }

  switch (shapeIdx % 16) {
    case 0: // solid circle
      ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.fill(); break
    case 1: // hollow circle
      ctx.arc(cx, cy, r - ctx.lineWidth * 0.5, 0, Math.PI * 2); ctx.stroke(); break
    case 2: // solid square
      ctx.fillRect(ix, iy, w, h); break
    case 3: // hollow square
      ctx.strokeRect(ix + ctx.lineWidth * 0.5, iy + ctx.lineWidth * 0.5, w - ctx.lineWidth, h - ctx.lineWidth); break
    case 4: // diamond
      poly([[0.5, 0], [1, 0.5], [0.5, 1], [0, 0.5]]); break
    case 5: // triangle up
      poly([[0.5, 0.06], [0.98, 0.92], [0.02, 0.92]]); break
    case 6: // triangle down
      poly([[0.02, 0.08], [0.98, 0.08], [0.5, 0.94]]); break
    case 7: // hexagon
      poly([[0.25, 0.05], [0.75, 0.05], [1, 0.5], [0.75, 0.95], [0.25, 0.95], [0, 0.5]]); break
    case 8: // plus
      poly([[0.34, 0], [0.66, 0], [0.66, 0.34], [1, 0.34], [1, 0.66], [0.66, 0.66], [0.66, 1], [0.34, 1], [0.34, 0.66], [0, 0.66], [0, 0.34], [0.34, 0.34]]); break
    case 9: // 4-point star
      poly([[0.5, 0], [0.65, 0.35], [1, 0.5], [0.65, 0.65], [0.5, 1], [0.35, 0.65], [0, 0.5], [0.35, 0.35]]); break
    case 10: // horizontal bar
      ctx.fillRect(ix, iy + h * 0.28, w, h * 0.44); break
    case 11: // vertical bar
      ctx.fillRect(ix + w * 0.28, iy, w * 0.44, h); break
    case 12: // parallelogram
      poly([[0.26, 0], [1, 0], [0.74, 1], [0, 1]]); break
    case 13: // pentagon
      poly([[0.5, 0], [1, 0.38], [0.82, 1], [0.18, 1], [0, 0.38]]); break
    case 14: // chevron/ribbon
      poly([[0, 0.05], [1, 0.05], [0.58, 0.5], [1, 0.95], [0, 0.95], [0.42, 0.5]]); break
    case 15: // diagonal X (distinct from plus in case 8 and star in case 9)
      poly([[0, 0], [0.25, 0], [0.5, 0.32], [0.75, 0], [1, 0], [0.68, 0.5], [1, 1], [0.75, 1], [0.5, 0.68], [0.25, 1], [0, 1], [0.32, 0.5]]); break
  }
  ctx.restore()
}

export function buildIconAtlas(emojis: string[]): IconAtlas {
  const uniqueEmojis = Array.from(new Set(emojis.filter(Boolean)))
  const cellSize = 96
  const cols = 16
  const shapeCount = 16
  const total = uniqueEmojis.length + shapeCount + 1 // +1 for fav star
  const rows = Math.max(1, Math.ceil(total / cols))
  const canvas = document.createElement('canvas')
  canvas.width = cols * cellSize
  canvas.height = rows * cellSize
  const ctx = canvas.getContext('2d')!
  ctx.clearRect(0, 0, canvas.width, canvas.height)

  const emojiToCell = new Map<string, number>()
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.font = `${Math.round(cellSize * 0.72)}px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif`
  for (let i = 0; i < uniqueEmojis.length; i++) {
    const e = uniqueEmojis[i]
    emojiToCell.set(e, i)
    const cx = (i % cols) * cellSize + cellSize / 2
    const cy = Math.floor(i / cols) * cellSize + cellSize / 2
    const m = ctx.measureText(e)
    const ox = Number.isFinite(m.actualBoundingBoxLeft) && Number.isFinite(m.actualBoundingBoxRight)
      ? (m.actualBoundingBoxLeft - m.actualBoundingBoxRight) * 0.5
      : 0
    const oy = Number.isFinite(m.actualBoundingBoxAscent) && Number.isFinite(m.actualBoundingBoxDescent)
      ? (m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) * 0.5
      : 0
    const dx = Math.abs(ox) < cellSize * 0.2 ? ox : 0
    const dy = Math.abs(oy) < cellSize * 0.2 ? oy : 0
    ctx.fillText(e, cx + dx, cy + dy)
  }

  const shapeStartCell = uniqueEmojis.length
  for (let s = 0; s < shapeCount; s++) {
    const idx = shapeStartCell + s
    drawColorblindShape(ctx, s, (idx % cols) * cellSize, Math.floor(idx / cols) * cellSize, cellSize)
  }

  const starCell = shapeStartCell + shapeCount
  const sx = (starCell % cols) * cellSize + cellSize / 2
  const sy = Math.floor(starCell / cols) * cellSize + cellSize / 2
  ctx.fillStyle = '#ffffff'
  ctx.font = `700 ${Math.round(cellSize * 0.8)}px sans-serif`
  ctx.fillText('★', sx, sy)

  return { canvas, cols, rows, cellSize, emojiToCell, shapeStartCell, starCell }
}

export interface GradientLut {
  canvas: HTMLCanvasElement
  width: number
  height: number
  rowOf: Map<string, number>
}

export interface GradientLutOptions {
  mode?: 'oklab' | 'band' | 'vibrant'
  soft?: number
  vibrancy?: number
}

function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
}

function linearToSrgb(c: number): number {
  const clamped = Math.max(0, Math.min(1, c))
  return clamped <= 0.0031308
    ? clamped * 12.92
    : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055
}

/** sRGB [0..1] -> OKLab (L, a, b) */
function rgbToOklab(r: number, g: number, b: number): [number, number, number] {
  const lr = srgbToLinear(r)
  const lg = srgbToLinear(g)
  const lb = srgbToLinear(b)
  const l = 0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb
  const m = 0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb
  const s = 0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb
  const l_ = Math.cbrt(Math.max(0, l))
  const m_ = Math.cbrt(Math.max(0, m))
  const s_ = Math.cbrt(Math.max(0, s))
  return [
    0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_,
    1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_,
    0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_,
  ]
}

/** OKLab (L, a, b) -> sRGB [0..255] */
function oklabToRgb8(L: number, a: number, b: number): [number, number, number] {
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b
  const s_ = L - 0.0894841775 * a - 1.2914855480 * b
  const l = l_ * l_ * l_
  const m = m_ * m_ * m_
  const s = s_ * s_ * s_
  const lr = +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s
  const lg = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s
  const lb = -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s
  return [
    Math.round(linearToSrgb(lr) * 255),
    Math.round(linearToSrgb(lg) * 255),
    Math.round(linearToSrgb(lb) * 255),
  ]
}

function smoothstep01(t: number): number {
  const x = Math.max(0, Math.min(1, t))
  return x * x * (3 - 2 * x)
}

/**
 * 借助 1×1 Canvas 解析任意 CSS 色标（OKLCH / RGB / HSL / Hex），
 * 再在感知均匀的 OKLab 空间生成 256×(K+1) 渐变查找表，彻底消除 sRGB 插值的灰暗中段。
 */
export function buildGradientLut(
  gradStopsList: string[],
  opts?: GradientLutOptions,
): GradientLut {
  const mode = opts?.mode ?? 'oklab'
  const soft = Math.max(0.05, Math.min(1.0, opts?.soft ?? 0.55))
  const vibrancy = Math.max(0, Math.min(0.3, opts?.vibrancy ?? 0.08))

  const unique = Array.from(new Set(gradStopsList.filter(Boolean)))
  const width = 256
  const height = Math.max(2, unique.length + 1)
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')!
  const img = ctx.createImageData(width, height)
  const data = img.data

  // 第 0 行保留纯白默认值
  for (let x = 0; x < width; x++) {
    const o = x * 4
    data[o] = 255
    data[o + 1] = 255
    data[o + 2] = 255
    data[o + 3] = 255
  }

  // 1×1 颜色解析器（兼容浏览器原生 oklch / hsl / rgb / hex）
  const probe = document.createElement('canvas')
  probe.width = 1
  probe.height = 1
  const pctx = probe.getContext('2d', { willReadFrequently: true })!
  const colorCache = new Map<string, [number, number, number]>()
  const parseOklab = (color: string): [number, number, number] => {
    const hit = colorCache.get(color)
    if (hit) return hit
    pctx.clearRect(0, 0, 1, 1)
    pctx.fillStyle = '#e9eee9'
    try {
      pctx.fillStyle = color
    } catch {
      // 保留默认浅色
    }
    pctx.fillRect(0, 0, 1, 1)
    const px = pctx.getImageData(0, 0, 1, 1).data
    const lab = rgbToOklab(px[0] / 255, px[1] / 255, px[2] / 255)
    colorCache.set(color, lab)
    return lab
  }

  const rowOf = new Map<string, number>()
  const stopRe = /(oklch\([^)]+\)|rgba?\([^)]+\)|hsla?\([^)]+\)|#[0-9a-fA-F]{3,8})(?:\s+([0-9.]+)%)?/g

  for (let i = 0; i < unique.length; i++) {
    const raw = unique[i]
    const row = i + 1
    rowOf.set(raw, row)

    const rawStops: Array<{ lab: [number, number, number]; pos: number | null }> = []
    let m: RegExpExecArray | null
    stopRe.lastIndex = 0
    while ((m = stopRe.exec(raw)) !== null) {
      rawStops.push({
        lab: parseOklab(m[1]),
        pos: m[2] !== undefined ? Math.max(0, Math.min(1, Number(m[2]) / 100)) : null,
      })
    }

    if (rawStops.length === 0) {
      const [r, g, b] = [233, 238, 233]
      for (let x = 0; x < width; x++) {
        const o = (row * width + x) * 4
        data[o] = r; data[o + 1] = g; data[o + 2] = b; data[o + 3] = 255
      }
      continue
    }

    // 去重相邻相同色标（V3 部分渐变用双色标造硬边，我们用更干净的色带/柔和过渡重构）
    const dedup: Array<{ lab: [number, number, number]; pos: number }> = []
    for (let s = 0; s < rawStops.length; s++) {
      const lab = rawStops[s].lab
      const pos = rawStops[s].pos !== null
        ? rawStops[s].pos!
        : (rawStops.length === 1 ? 0 : s / (rawStops.length - 1))
      const prev = dedup[dedup.length - 1]
      if (
        prev
        && Math.abs(prev.lab[0] - lab[0]) < 0.008
        && Math.abs(prev.lab[1] - lab[1]) < 0.008
        && Math.abs(prev.lab[2] - lab[2]) < 0.008
      ) {
        continue
      }
      dedup.push({ lab, pos })
    }

    const n = dedup.length
    const stops = n === 1
      ? [dedup[0], dedup[0]]
      : dedup.map((st, idx) => ({ lab: st.lab, pos: idx / (n - 1) }))

    for (let x = 0; x < width; x++) {
      const t = x / (width - 1)
      let L: number
      let a: number
      let b: number

      if (n === 1) {
        ;[L, a, b] = stops[0].lab
      } else if (mode === 'band') {
        // 等宽色带 + 可控柔化接缝，短词条也能一眼看清 2~3 种分类色
        const seg = t * n
        const idx = Math.min(n - 1, Math.floor(seg))
        const frac = seg - idx
        const halfW = Math.max(0.03, soft * 0.42)
        if (idx < n - 1 && frac > 1 - halfW) {
          const blend = smoothstep01((frac - (1 - halfW)) / (halfW * 2))
          const s0 = stops[idx].lab
          const s1 = stops[idx + 1].lab
          L = s0[0] + (s1[0] - s0[0]) * blend
          a = s0[1] + (s1[1] - s0[1]) * blend
          b = s0[2] + (s1[2] - s0[2]) * blend
        } else if (idx > 0 && frac < halfW) {
          const blend = smoothstep01((frac + halfW) / (halfW * 2))
          const s0 = stops[idx - 1].lab
          const s1 = stops[idx].lab
          L = s0[0] + (s1[0] - s0[0]) * blend
          a = s0[1] + (s1[1] - s0[1]) * blend
          b = s0[2] + (s1[2] - s0[2]) * blend
        } else {
          ;[L, a, b] = stops[idx].lab
        }
      } else {
        // OKLab / Vibrant：端点适度留驻纯色区，中段按感知均匀插值
        const edge = Math.max(0.0, (1.0 - soft) * 0.24)
        const stretched = edge >= 0.49 ? t : Math.max(0, Math.min(1, (t - edge) / (1 - edge * 2)))
        const seg = stretched * (n - 1)
        const idx = Math.min(n - 2, Math.floor(seg))
        const localT = seg - idx
        const eased = mode === 'vibrant'
          ? localT
          : localT + (smoothstep01(localT) - localT) * (1 - soft * 0.55)
        const s0 = stops[idx].lab
        const s1 = stops[idx + 1].lab
        L = s0[0] + (s1[0] - s0[0]) * eased
        a = s0[1] + (s1[1] - s0[1]) * eased
        b = s0[2] + (s1[2] - s0[2]) * eased

        // 中段微弱提亮与增彩（补偿补色过渡时人类视觉对低纯度的敏感度）
        const mid = Math.sin(eased * Math.PI)
        const boost = mode === 'vibrant' ? vibrancy * 1.45 : vibrancy * 0.75
        if (boost > 0.001) {
          const chroma = Math.hypot(a, b)
          const targetLift = 1 + boost * mid * (chroma > 0.02 ? 1.25 : 0.2)
          a *= targetLift
          b *= targetLift
          L = Math.min(0.96, L + boost * 0.22 * mid)
        }
      }

      const [r, g, b8] = oklabToRgb8(L, a, b)
      const o = (row * width + x) * 4
      data[o] = r
      data[o + 1] = g
      data[o + 2] = b8
      data[o + 3] = 255
    }
  }

  ctx.putImageData(img, 0, 0)
  return { canvas, width, height, rowOf }
}

import {
  SDF_CELL,
  createSdfWorkspace,
  rasterizeSingleGlyphSdf,
  type RasterizeGlyphCtx,
} from './sdfCore'

interface BuildBatchMessage {
  type: 'build'
  reqId: number
  chars: string[]
  font: string
  chunkSize?: number
}

self.onmessage = (e: MessageEvent<BuildBatchMessage>) => {
  const msg = e.data
  if (!msg || msg.type !== 'build') return

  const { reqId, chars, font } = msg
  const chunkSize = Math.max(16, msg.chunkSize ?? 192)
  if (typeof OffscreenCanvas === 'undefined') {
    self.postMessage({ type: 'unsupported', reqId })
    return
  }

  try {
    const canvas = new OffscreenCanvas(SDF_CELL, SDF_CELL)
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) {
      self.postMessage({ type: 'unsupported', reqId })
      return
    }
    const rc: RasterizeGlyphCtx = { canvas, ctx }
    const ws = createSdfWorkspace()
    const cellArea = SDF_CELL * SDF_CELL

    for (let start = 0; start < chars.length; start += chunkSize) {
      const end = Math.min(chars.length, start + chunkSize)
      const count = end - start
      const pixels = new Uint8Array(count * cellArea)
      const advances = new Float32Array(count)
      const batchChars = chars.slice(start, end)

      for (let i = 0; i < count; i++) {
        const res = rasterizeSingleGlyphSdf(rc, batchChars[i], font, ws)
        pixels.set(res.sdf, i * cellArea)
        advances[i] = res.advanceRatio
      }

      ;(self as unknown as Worker).postMessage(
        {
          type: 'chunk',
          reqId,
          start,
          count,
          chars: batchChars,
          pixels,
          advances,
          progress: end / Math.max(1, chars.length),
        },
        [pixels.buffer, advances.buffer],
      )
    }

    self.postMessage({ type: 'done', reqId })
  } catch (err) {
    self.postMessage({
      type: 'error',
      reqId,
      message: err instanceof Error ? err.message : String(err),
    })
  }
}

import type { V4SoaLayout } from './soaLayout'
import type { V4RenderFlags } from './webglEngine'
import type { V4PerfStats } from './keys'

/**
 * Canvas 2D 分块兜底渲染器（仅当 WebGL2 不可用或上下文丢失时启用）：
 * - 按视口过扫描直接裁剪渲染可见词条；
 * - 1:1 复刻描边、斜向投影、多分类渐变、镜像字、色盲几何标、NEW 胶囊、收藏星标、悬停反色。
 */
export class V4Canvas2DFallback {
  private canvas: HTMLCanvasElement
  private ctx: CanvasRenderingContext2D
  private layout: V4SoaLayout | null = null
  private flags: V4RenderFlags = {
    detailModal: false,
    colorblind: false,
    showRead: true,
    showFav: true,
    showTags: true,
    showNew: true,
    floatOn: true,
    ultra: false,
    reducedMotion: false,
  }
  private readFn: (idx: number) => boolean = () => false
  private favFn: (idx: number) => boolean = () => false
  private newFn: (idx: number) => boolean = () => false
  private dimFn: (idx: number) => boolean = () => false
  private hoverIdx = -1
  private vw = 1280
  private vh = 720
  private ch = 1024
  private dpr = 1
  private renderClarity = 1.0
  private overscan = 160
  private camTop = -1
  private scrollTopGetter: () => number = () => 0
  private rafId = 0
  private dirty = true
  private paused = false
  private destroyed = false
  private onStats?: (stats: Partial<V4PerfStats>) => void

  constructor(canvas: HTMLCanvasElement, onStats?: (stats: Partial<V4PerfStats>) => void) {
    this.canvas = canvas
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Canvas 2D unavailable')
    this.ctx = ctx
    this.onStats = onStats
  }

  setScrollTopGetter(fn: () => number) { this.scrollTopGetter = fn }

  /** 由 scroll 事件同步调用，确保画布位移与原生滚动同一帧提交 */
  syncScroll(scrollTop: number) {
    if (this.destroyed || this.paused) return
    const worldH = this.layout?.worldH ?? 0
    const nextCam = Math.max(0, Math.min(Math.max(0, worldH - this.ch), scrollTop - this.overscan))
    if (nextCam !== this.camTop) {
      this.camTop = nextCam
      this.canvas.style.transform = `translate3d(0, ${nextCam}px, 0)`
      this.markDirty()
    }
  }

  setStateFns(
    readFn: (i: number) => boolean,
    favFn: (i: number) => boolean,
    newFn: (i: number) => boolean,
    dimFn: (i: number) => boolean,
  ) {
    this.readFn = readFn
    this.favFn = favFn
    this.newFn = newFn
    this.dimFn = dimFn
    this.markDirty()
  }

  setLayout(layout: V4SoaLayout) {
    this.layout = layout
    this.resize(this.vw, this.vh)
    this.markDirty()
  }

  setFlags(next: Partial<V4RenderFlags>) {
    Object.assign(this.flags, next)
    this.resize(this.vw, this.vh)
    this.markDirty()
  }

  setHoverItem(idx: number) {
    if (this.hoverIdx === idx) return
    this.hoverIdx = idx
    this.markDirty()
  }

  setRenderClarity(clarity: number) {
    const clamped = Math.max(0.65, Math.min(2.0, clarity || 1))
    if (Math.abs(clamped - this.renderClarity) < 0.005) return
    this.renderClarity = clamped
    this.resize(this.vw, this.vh)
    this.markDirty()
  }

  resize(vw: number, vh: number) {
    this.vw = Math.max(1, Math.round(vw))
    this.vh = Math.max(1, Math.round(vh))
    const rawDpr = window.devicePixelRatio || 1
    const scale = this.flags.ultra
      ? Math.min(1, this.renderClarity)
      : (rawDpr < 1.5 && this.renderClarity >= 0.99 ? Math.max(this.renderClarity, 1.15) : this.renderClarity)
    this.dpr = Math.min(rawDpr * scale, this.flags.ultra ? 1.25 : 2.5)
    this.overscan = Math.round(this.vh * 0.22)
    const worldH = this.layout?.worldH ?? this.vh
    this.ch = Math.max(1, Math.min(this.vh + this.overscan * 2, Math.max(worldH, this.vh)))
    this.canvas.width = Math.round(this.vw * this.dpr)
    this.canvas.height = Math.round(this.ch * this.dpr)
    this.canvas.style.width = `${this.vw}px`
    this.canvas.style.height = `${this.ch}px`
    this.camTop = -1
    this.markDirty()
  }

  markDirty() {
    this.dirty = true
    if (!this.destroyed && !this.paused && !this.rafId) {
      this.rafId = requestAnimationFrame(this.tick)
    }
  }

  setPaused(p: boolean) {
    this.paused = p
    if (!p) this.markDirty()
    else if (this.rafId) {
      cancelAnimationFrame(this.rafId)
      this.rafId = 0
    }
  }

  private tick = () => {
    this.rafId = 0
    if (this.destroyed || this.paused) return
    const worldH = this.layout?.worldH ?? 0
    const nextCam = Math.max(0, Math.min(Math.max(0, worldH - this.ch), this.scrollTopGetter() - this.overscan))
    if (nextCam !== this.camTop) {
      this.camTop = nextCam
      this.canvas.style.transform = `translate3d(0, ${nextCam}px, 0)`
      this.dirty = true
    }
    if (this.dirty) {
      this.dirty = false
      const drawn = this.paint()
      this.onStats?.({ backend: 'canvas2d', visibleGlyphs: drawn, fps: 60, renderScale: Number(this.renderClarity.toFixed(2)) })
    }
  }

  private paint(): number {
    const ctx = this.ctx
    const layout = this.layout
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0)
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    ctx.clearRect(0, 0, this.vw, this.ch)
    if (!layout) return 0

    const minY = this.camTop - 40
    const maxY = this.camTop + this.ch + 40
    let count = 0

    for (let i = 0; i < layout.boxes.length; i++) {
      const b = layout.boxes[i]
      const dy = this.flags.floatOn && !this.flags.ultra ? b.dy : 0
      const dx = this.flags.floatOn && !this.flags.ultra ? b.dx : 0
      const by = b.y + dy
      if (by + b.h < minY || by > maxY) continue
      const bx = b.x + dx
      const screenY = by - this.camTop

      const isRead = this.flags.showRead && this.readFn(b.itemIdx)
      const isFav = this.flags.showFav && this.favFn(b.itemIdx)
      const isNew = this.flags.showNew && this.newFn(b.itemIdx)
      const isDim = this.dimFn(b.itemIdx)
      const isHover = b.itemIdx === this.hoverIdx
      const tipHover = isHover && !this.flags.detailModal

      ctx.save()
      ctx.globalAlpha = isDim ? 0.15 : (isRead && !isHover ? 0.35 : (isHover && this.flags.detailModal ? 0.8 : 1))

      if (tipHover || isNew) {
        const r = Math.min(b.h / 2, 999)
        ctx.beginPath()
        ctx.roundRect(bx, screenY, b.w, b.h, r)
        if (tipHover) {
          ctx.fillStyle = this.flags.colorblind ? '#eef1f6' : (b.item.categoryColor || '#e9eee9')
        } else {
          ctx.fillStyle = 'rgba(255,255,255,0.80)'
        }
        ctx.fill()
      }

      if (isFav) {
        ctx.font = `700 ${Math.round(b.fontSize * 0.58)}px sans-serif`
        ctx.fillStyle = '#ffd700'
        ctx.fillText('★', bx + b.padX * 0.25, screenY + b.padY * 0.15 + b.fontSize * 0.5)
      }

      ctx.font = `700 ${b.fontSize}px "Noto Sans SC", system-ui, sans-serif`
      ctx.textBaseline = 'alphabetic'
      const textX = bx + b.padX + b.marksW
      const dark = tipHover || (this.flags.colorblind && isNew)
      ctx.fillStyle = dark ? '#0a0c10' : (this.flags.colorblind ? '#eef1f6' : (b.item.categoryColor || '#e9eee9'))

      for (let li = 0; li < b.lines.length; li++) {
        const line = b.lines[li].join('')
        const baseY = screenY + b.padY + li * b.lineHeight + (b.lineHeight - b.fontSize) * 0.5 + b.fontSize * 0.86
        if (!dark) {
          ctx.lineWidth = 3
          ctx.strokeStyle = 'rgba(0,0,0,0.6)'
          ctx.lineJoin = 'round'
          ctx.strokeText(line, textX, baseY)
        }
        ctx.fillText(line, textX, baseY)
        count += b.lines[li].length
      }

      ctx.restore()
    }
    return count
  }

  destroy() {
    this.destroyed = true
    if (this.rafId) cancelAnimationFrame(this.rafId)
    this.rafId = 0
  }
}

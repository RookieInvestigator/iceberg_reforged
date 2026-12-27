<script setup lang="ts">
import { computed, inject, ref } from 'vue'
import { V4_CTX_KEY } from '../../lib/v4/keys'
import { applyStandardMode, applyUltraMode, showPerfHud, v4RenderPreset } from '../../lib/v4/store'
import { showV4Tuner } from '../../lib/v4/tuning'

interface CompareResult {
  itemCount: number
  v3DomNodes: number
  v4DomNodes: number
  v3LayoutMs: number
  v4FrameMs: number
  v3FilterMs: number
  v4FilterMs: number
}

const injectedCtx = inject(V4_CTX_KEY)
if (!injectedCtx) throw new Error('[V4PerfHud] 缺少 V4_CTX_KEY')
const ctx = injectedCtx

const visible = showPerfHud
const preset = v4RenderPreset
const expanded = ref(true)
const benchRunning = ref(false)
const compare = ref<CompareResult | null>(null)

const perf = computed(() => ctx.perfStats.value)

const estV3Nodes = computed(() => {
  const items = ctx.dataset.value.items
  let nodes = ctx.dataset.value.tierOrder.length * 2 + 2
  for (let i = 0; i < items.length; i++) {
    const it = items[i]
    const isMulti = Boolean(it.gradStops && it.categories && it.categories.length > 1)
    nodes += isMulti ? 4 : 2
    nodes += it.emojis?.length || 0
  }
  return nodes
})

const actualV4RenderNodes = computed(() => {
  // 统计 V4 实际参与视觉绘制的 DOM 节点（排除 sr-only 无障碍纯文本目录）
  if (typeof document === 'undefined') return 12
  const stage = document.getElementById('v4-strata')
  if (!stage) return 12
  const total = stage.querySelectorAll('*').length
  const sr = stage.querySelector('.v4-sr-only')
  const srCount = sr ? sr.querySelectorAll('*').length + 1 : 0
  return Math.max(1, total - srCount)
})

const tone = computed<'good' | 'warn' | 'bad'>(() => {
  const ms = perf.value.frameMs
  if (ms !== undefined) {
    if (ms <= 6) return 'good'
    if (ms <= 16) return 'warn'
    return 'bad'
  }
  if (perf.value.fps >= 50) return 'good'
  if (perf.value.fps >= 32) return 'warn'
  return 'bad'
})

const headlineVal = computed(() => {
  if (perf.value.frameMs !== undefined) return `${perf.value.frameMs.toFixed(1)}ms`
  return perf.value.onDemand ? '待机' : `${perf.value.fps}`
})

const headlineUnit = computed(() => {
  if (perf.value.frameMs !== undefined) return perf.value.onDemand ? '按需/帧' : 'FPS'
  return perf.value.onDemand ? 'ZERO IDLE' : 'FPS'
})

const cullRatio = computed(() => {
  const total = perf.value.totalGlyphs
  const vis = perf.value.visibleGlyphs
  if (total <= 0) return 0
  return Math.max(0, Math.min(100, Math.round((1 - vis / total) * 100)))
})

const atlasLabel = computed(() => {
  const st = perf.value.atlasStage
  const pct = Math.round((perf.value.atlasProgress || 0) * 100)
  if (st === 'ready') return '已就绪'
  if (st === 'partial') return `增量 ${pct}%`
  if (st === 'fallback') return '降级绘制'
  return `烘焙 ${pct}%`
})

const domRatio = computed(() => {
  const v3 = compare.value?.v3DomNodes ?? estV3Nodes.value
  const v4 = compare.value?.v4DomNodes ?? actualV4RenderNodes.value
  if (v4 <= 0 || v3 <= 0) return 1
  return Math.max(1, Math.round(v3 / v4))
})

function barPct(val: number, other: number): string {
  const max = Math.max(val, other, 0.01)
  return `${Math.max(4, Math.round((val / max) * 100))}%`
}

function speedup(slow: number, fast: number): string {
  if (fast <= 0 || slow <= 0) return '—'
  const r = slow / fast
  if (r < 1.1) return '持平'
  return `实验版快 ${r >= 10 ? Math.round(r) : r.toFixed(1)}×`
}

function runV3Comparison() {
  if (benchRunning.value || typeof document === 'undefined') return
  const items = ctx.dataset.value.items
  if (!items.length) return
  benchRunning.value = true

  requestAnimationFrame(() => {
    const host = document.createElement('div')
    const vw = Math.min(1400, window.innerWidth)
    host.style.cssText = `position:fixed;left:-99999px;top:0;width:${vw}px;visibility:hidden;pointer-events:none;display:flex;flex-wrap:wrap;gap:0.875rem 1rem;`

    const t0 = performance.now()
    const frag = document.createDocumentFragment()
    const btns: HTMLButtonElement[] = []
    for (let i = 0; i < items.length; i++) {
      const it = items[i]
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.style.cssText = 'position:relative;display:inline-flex;align-items:center;padding:0.3rem 0.8rem;border:0;border-radius:999px;font-weight:700;line-height:1.4;-webkit-text-stroke:2px rgba(0,0,0,0.6);paint-order:stroke fill;text-shadow:4px 3px 4px rgba(0,0,0,0.6);'
      const isMulti = Boolean(it.gradStops && it.categories && it.categories.length > 1)
      if (isMulti) {
        const wrap = document.createElement('span')
        wrap.style.cssText = 'display:inline-grid;'
        const s1 = document.createElement('span')
        s1.textContent = it.title
        const s2 = document.createElement('span')
        s2.textContent = it.title
        wrap.appendChild(s1)
        wrap.appendChild(s2)
        btn.appendChild(wrap)
      } else {
        const s = document.createElement('span')
        s.textContent = it.title
        btn.appendChild(s)
      }
      if (it.emojis?.length) {
        for (let e = 0; e < it.emojis.length; e++) {
          const em = document.createElement('span')
          em.textContent = it.emojis[e]
          btn.appendChild(em)
        }
      }
      btns.push(btn)
      frag.appendChild(btn)
    }
    host.appendChild(frag)
    document.body.appendChild(host)
    // 强制同步布局计算真实 V3 DOM 构建 + reflow 耗时
    void host.offsetHeight
    const v3LayoutMs = performance.now() - t0
    const v3DomNodes = host.querySelectorAll('*').length

    // 测一次 V3 等价全量筛选 DOM 切换 + reflow
    const f0 = performance.now()
    for (let i = 0; i < btns.length; i++) {
      btns[i].style.opacity = i % 3 === 0 ? '1' : '0.15'
    }
    void host.offsetHeight
    const v3FilterMs = performance.now() - f0

    host.remove()

    compare.value = {
      itemCount: items.length,
      v3DomNodes,
      v4DomNodes: actualV4RenderNodes.value,
      v3LayoutMs: Number(v3LayoutMs.toFixed(2)),
      v4FrameMs: Number(Math.max(0.05, perf.value.frameMs ?? 0.5).toFixed(2)),
      v3FilterMs: Number(v3FilterMs.toFixed(2)),
      v4FilterMs: Number(Math.max(0.01, perf.value.filterMs).toFixed(2)),
    }
    benchRunning.value = false
  })
}

function switchPreset(next: 'standard' | 'ultra') {
  if (next === 'ultra') applyUltraMode()
  else applyStandardMode()
}

function hideHud() {
  showPerfHud.set(false)
}

function toggleTuner() {
  showV4Tuner.set(!showV4Tuner.get())
}
</script>

<template>
  <aside
    v-if="visible"
    class="v4-phud"
    :class="[`is-${tone}`, { 'is-expanded': expanded }]"
    aria-label="实验版与正式版性能对比指示"
  >
    <div class="v4-phud-head">
      <button
        type="button"
        class="v4-phud-summary"
        :aria-expanded="expanded"
        title="点击展开或收起正式版 vs 实验版对比"
        @click="expanded = !expanded"
      >
        <span class="v4-phud-dot" aria-hidden="true" />
        <span class="v4-phud-fps">{{ headlineVal }}</span>
        <span class="v4-phud-unit">{{ headlineUnit }}</span>
        <span class="v4-phud-sep" aria-hidden="true">·</span>
        <span class="v4-phud-backend">{{ perf.backend === 'webgl2' ? 'WebGL2' : 'C2D' }}</span>
        <span class="v4-phud-chev" aria-hidden="true">{{ expanded ? '▾' : '▴' }}</span>
      </button>
      <button
        type="button"
        class="v4-phud-close"
        title="隐藏性能指示（可在设置中重新开启）"
        aria-label="隐藏性能指示"
        @click="hideHud"
      >×</button>
    </div>

    <div v-if="expanded" class="v4-phud-body">
      <!-- DOM 节点实时对比（永远真实） -->
      <div class="v4-cmp-block">
        <div class="v4-cmp-head">
          <span>绘制 DOM 节点</span>
          <span class="v4-cmp-badge">少 {{ domRatio }}×</span>
        </div>
        <div class="v4-cmp-row">
          <span class="v4-cmp-tag is-v3">正式版</span>
          <div class="v4-cmp-track"><div class="v4-cmp-bar is-v3" style="width: 100%" /></div>
          <span class="v4-cmp-val">{{ compare?.v3DomNodes ?? estV3Nodes }}</span>
        </div>
        <div class="v4-cmp-row">
          <span class="v4-cmp-tag is-v4">实验版</span>
          <div class="v4-cmp-track">
            <div class="v4-cmp-bar is-v4" :style="{ width: barPct(compare?.v4DomNodes ?? actualV4RenderNodes, compare?.v3DomNodes ?? estV3Nodes) }" />
          </div>
          <span class="v4-cmp-val">{{ compare?.v4DomNodes ?? actualV4RenderNodes }}</span>
        </div>
      </div>

      <!-- 实测耗时对比（点击按钮本机实跑） -->
      <div v-if="compare" class="v4-cmp-block">
        <div class="v4-cmp-head">
          <span>渲染 / 重排耗时</span>
          <span class="v4-cmp-badge">{{ speedup(compare.v3LayoutMs, compare.v4FrameMs) }}</span>
        </div>
        <div class="v4-cmp-row">
          <span class="v4-cmp-tag is-v3">正式版</span>
          <div class="v4-cmp-track"><div class="v4-cmp-bar is-v3" :style="{ width: barPct(compare.v3LayoutMs, compare.v4FrameMs) }" /></div>
          <span class="v4-cmp-val">{{ compare.v3LayoutMs.toFixed(1) }}ms</span>
        </div>
        <div class="v4-cmp-row">
          <span class="v4-cmp-tag is-v4">实验版</span>
          <div class="v4-cmp-track"><div class="v4-cmp-bar is-v4" :style="{ width: barPct(compare.v4FrameMs, compare.v3LayoutMs) }" /></div>
          <span class="v4-cmp-val">{{ compare.v4FrameMs.toFixed(2) }}ms</span>
        </div>
      </div>

      <div v-if="compare" class="v4-cmp-block">
        <div class="v4-cmp-head">
          <span>全量筛选耗时</span>
          <span class="v4-cmp-badge">{{ speedup(compare.v3FilterMs, compare.v4FilterMs) }}</span>
        </div>
        <div class="v4-cmp-row">
          <span class="v4-cmp-tag is-v3">正式版</span>
          <div class="v4-cmp-track"><div class="v4-cmp-bar is-v3" :style="{ width: barPct(compare.v3FilterMs, compare.v4FilterMs) }" /></div>
          <span class="v4-cmp-val">{{ compare.v3FilterMs.toFixed(1) }}ms</span>
        </div>
        <div class="v4-cmp-row">
          <span class="v4-cmp-tag is-v4">实验版</span>
          <div class="v4-cmp-track"><div class="v4-cmp-bar is-v4" :style="{ width: barPct(compare.v4FilterMs, compare.v3FilterMs) }" /></div>
          <span class="v4-cmp-val">{{ compare.v4FilterMs.toFixed(2) }}ms</span>
        </div>
      </div>

      <button
        type="button"
        class="v4-bench-btn"
        :disabled="benchRunning || !ctx.dataset.value.items.length"
        @click="runV3Comparison"
      >
        {{ benchRunning ? '实测中…' : (compare ? '重新实测正式版 vs 实验版' : '本机实测正式版 vs 实验版') }}
      </button>

      <dl class="v4-phud-grid">
        <div class="v4-phud-cell">
          <dt>可见字形</dt>
          <dd>{{ perf.visibleGlyphs }} / {{ perf.totalGlyphs }}</dd>
        </div>
        <div class="v4-phud-cell">
          <dt>视口剔除</dt>
          <dd>{{ cullRatio }}%</dd>
        </div>
        <div class="v4-phud-cell">
          <dt>绘制调用</dt>
          <dd>{{ perf.drawCalls !== undefined ? perf.drawCalls + ' 次' : '—' }}</dd>
        </div>
        <div class="v4-phud-cell">
          <dt>字形图集</dt>
          <dd>{{ atlasLabel }}</dd>
        </div>
      </dl>

      <div class="v4-phud-presets" role="group" aria-label="渲染预设快速切换">
        <button
          type="button"
          class="v4-phud-pbtn is-half"
          :class="{ 'is-on': preset === 'standard' }"
          @click="switchPreset('standard')"
        >标准 1:1</button>
        <button
          type="button"
          class="v4-phud-pbtn is-half"
          :class="{ 'is-on': preset === 'ultra' }"
          @click="switchPreset('ultra')"
        >极致性能</button>
        <button
          type="button"
          class="v4-phud-pbtn is-third"
          :class="{ 'is-on': showV4Tuner }"
          @click="toggleTuner"
        >调参</button>
        <button
          type="button"
          class="v4-phud-pbtn is-third"
          title="导出当前视口高清 PNG"
          @click="ctx.captureSnapshot()"
        >截图</button>
        <button
          type="button"
          class="v4-phud-pbtn is-third"
          @click="ctx.switchToV3()"
        >切正式版</button>
      </div>
    </div>
  </aside>
</template>

<style scoped>
.v4-phud {
  position: fixed;
  left: 16px;
  bottom: 16px;
  z-index: 10002;
  min-width: 176px;
  max-width: 268px;
  background: rgba(8, 12, 18, 0.92);
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: 8px;
  color: rgba(235, 242, 248, 0.92);
  font-family: ui-sans-serif, system-ui, -apple-system, 'PingFang SC', 'Microsoft YaHei', sans-serif;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.48);
  padding-bottom: env(safe-area-inset-bottom, 0px);
  user-select: none;
}

.v4-phud.is-expanded {
  width: 256px;
}

.v4-phud-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  padding: 6px 8px 6px 10px;
}

.v4-phud-summary {
  flex: 1;
  min-width: 0;
  appearance: none;
  border: none;
  background: transparent;
  color: inherit;
  display: flex;
  align-items: baseline;
  gap: 5px;
  padding: 0;
  cursor: pointer;
  font-family: inherit;
}

.v4-phud-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex: none;
  align-self: center;
  background: #4ade80;
}
.v4-phud.is-warn .v4-phud-dot { background: #fbbf24; }
.v4-phud.is-bad .v4-phud-dot { background: #f87171; }

.v4-phud-fps {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 13px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  line-height: 1;
}
.v4-phud.is-good .v4-phud-fps { color: #86efac; }
.v4-phud.is-warn .v4-phud-fps { color: #fde68a; }
.v4-phud.is-bad .v4-phud-fps { color: #fca5a5; }

.v4-phud-unit {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 10px;
  color: rgba(208, 220, 232, 0.65);
}

.v4-phud-sep {
  color: rgba(255, 255, 255, 0.24);
  font-size: 10px;
}

.v4-phud-backend {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 10px;
  color: rgba(190, 214, 235, 0.85);
}

.v4-phud-chev {
  margin-left: auto;
  font-size: 10px;
  color: rgba(255, 255, 255, 0.45);
}

.v4-phud-close {
  appearance: none;
  border: none;
  background: transparent;
  color: rgba(255, 255, 255, 0.42);
  font-size: 14px;
  line-height: 1;
  width: 18px;
  height: 18px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 4px;
  cursor: pointer;
  padding: 0;
}
.v4-phud-close:hover {
  color: rgba(255, 255, 255, 0.9);
  background: rgba(255, 255, 255, 0.08);
}

.v4-phud-body {
  padding: 8px 10px 10px;
  border-top: 1px solid rgba(255, 255, 255, 0.08);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.v4-cmp-block {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.v4-cmp-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 10px;
  color: rgba(212, 224, 236, 0.78);
}

.v4-cmp-badge {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 10px;
  color: #86efac;
  font-weight: 600;
}

.v4-cmp-row {
  display: grid;
  grid-template-columns: 34px 1fr 48px;
  align-items: center;
  gap: 6px;
}

.v4-cmp-tag {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 10px;
  font-weight: 600;
}
.v4-cmp-tag.is-v3 { color: rgba(251, 191, 36, 0.9); }
.v4-cmp-tag.is-v4 { color: rgba(74, 222, 128, 0.95); }

.v4-cmp-track {
  height: 5px;
  border-radius: 99px;
  background: rgba(255, 255, 255, 0.08);
  overflow: hidden;
}

.v4-cmp-bar {
  height: 100%;
  border-radius: 99px;
  transition: width 0.25s ease;
}
.v4-cmp-bar.is-v3 { background: rgba(251, 191, 36, 0.75); }
.v4-cmp-bar.is-v4 { background: rgba(74, 222, 128, 0.9); }

.v4-cmp-val {
  text-align: right;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 10px;
  font-variant-numeric: tabular-nums;
  color: rgba(235, 242, 248, 0.9);
}

.v4-bench-btn {
  appearance: none;
  border: 1px solid rgba(125, 211, 252, 0.35);
  background: rgba(56, 189, 248, 0.12);
  color: rgba(224, 242, 254, 0.95);
  font-size: 11px;
  font-family: inherit;
  padding: 5px 8px;
  border-radius: 4px;
  cursor: pointer;
  transition: background-color 0.15s, border-color 0.15s;
}
.v4-bench-btn:hover:not(:disabled) {
  background: rgba(56, 189, 248, 0.22);
  border-color: rgba(125, 211, 252, 0.62);
}
.v4-bench-btn:disabled {
  opacity: 0.5;
  cursor: wait;
}

.v4-phud-grid {
  margin: 0;
  padding-top: 6px;
  border-top: 1px solid rgba(255, 255, 255, 0.08);
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 4px 10px;
}
.v4-phud-cell {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  font-size: 10px;
  gap: 4px;
}
.v4-phud-cell dt { color: rgba(208, 220, 232, 0.55); }
.v4-phud-cell dd {
  margin: 0;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-variant-numeric: tabular-nums;
  color: rgba(235, 242, 248, 0.92);
}

.v4-phud-presets {
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  gap: 4px;
}
.v4-phud-pbtn {
  appearance: none;
  border: 1px solid rgba(255, 255, 255, 0.12);
  background: rgba(255, 255, 255, 0.04);
  color: rgba(212, 224, 236, 0.8);
  font-size: 10px;
  font-family: inherit;
  padding: 4px 4px;
  border-radius: 4px;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 0.15s, border-color 0.15s, color 0.15s;
}
.v4-phud-pbtn.is-half { grid-column: span 3; }
.v4-phud-pbtn.is-third { grid-column: span 2; }
.v4-phud-pbtn:hover {
  background: rgba(255, 255, 255, 0.1);
  color: #fff;
}
.v4-phud-pbtn.is-on {
  background: rgba(56, 189, 248, 0.18);
  border-color: rgba(125, 211, 252, 0.55);
  color: #fff;
}

@media (max-width: 640px) {
  .v4-phud {
    left: 12px;
    bottom: 12px;
  }
  .v4-phud.is-expanded {
    width: min(244px, calc(100vw - 84px));
  }
}
</style>

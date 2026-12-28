<script setup lang="ts">
import { ref } from 'vue'
import { SlidersHorizontal, X, Copy, RotateCcw } from '@lucide/vue'
import {
  asciiTuning,
  resetAsciiTuning,
  type AsciiTuning,
} from '../../lib/v4/asciiTuning'

interface FieldDef {
  key: keyof AsciiTuning
  label: string
  min: number
  max: number
  step: number
  digits?: number
}

const GROUPS: Array<{ title: string; fields: FieldDef[] }> = [
  {
    title: '构图',
    fields: [
      { key: 'centerX', label: '桌面向右偏移 X', min: 0, max: 1, step: 0.01, digits: 2 },
      { key: 'centerY', label: '桌面垂直位置 Y', min: 0, max: 1, step: 0.01, digits: 2 },
      { key: 'fit', label: '桌面图形缩放', min: 0.4, max: 1.6, step: 0.01, digits: 2 },
      { key: 'mobileCenterX', label: '窄屏 X', min: 0, max: 1, step: 0.01, digits: 2 },
      { key: 'mobileCenterY', label: '窄屏 Y', min: 0, max: 1, step: 0.01, digits: 2 },
      { key: 'mobileFit', label: '窄屏缩放', min: 0.4, max: 1.6, step: 0.01, digits: 2 },
    ],
  },
  {
    title: '字符块',
    fields: [
      { key: 'cellHeight', label: '桌面子块高度 px', min: 8, max: 40, step: 1, digits: 0 },
      { key: 'mobileCellHeight', label: '窄屏子块高度 px', min: 6, max: 30, step: 1, digits: 0 },
      { key: 'glyphOverscan', label: '字块放大（无缝度）', min: 1, max: 1.5, step: 0.01, digits: 2 },
      { key: 'densityFactor', label: '内部填充密度（1=实心块）', min: 0.3, max: 1.5, step: 0.02, digits: 2 },
      { key: 'glyphVariety', label: '内部字形变化', min: 0, max: 1.5, step: 0.02, digits: 2 },
      { key: 'edgeDither', label: '边缘字形抖动', min: 0, max: 2.5, step: 0.05, digits: 2 },
      { key: 'alphaBase', label: '基础透明度', min: 0, max: 1, step: 0.01, digits: 2 },
      { key: 'alphaRange', label: '密度透明增量', min: 0, max: 1, step: 0.01, digits: 2 },
      { key: 'colorSaturation', label: '色彩饱和度', min: 0.3, max: 2.2, step: 0.02, digits: 2 },
      { key: 'colorBrightness', label: '色彩亮度', min: 0.4, max: 2, step: 0.02, digits: 2 },
    ],
  },
  {
    title: '轮廓与采样',
    fields: [
      { key: 'alphaThreshold', label: '轮廓透明阈值', min: 0.02, max: 0.5, step: 0.01, digits: 2 },
    ],
  },
  {
    title: '粒子力学',
    fields: [
      { key: 'springDiv', label: '弹簧刚度分母（越小越快）', min: 6, max: 60, step: 1, digits: 0 },
      { key: 'mouseForce', label: '鼠标斥力强度', min: 0, max: 1000, step: 10, digits: 0 },
      { key: 'mouseCutoff', label: '鼠标作用半径 px', min: 40, max: 600, step: 10, digits: 0 },
      { key: 'maxSpeed', label: '粒子最大速度', min: 0.5, max: 12, step: 0.5, digits: 1 },
    ],
  },
  {
    title: '图案运动',
    fields: [
      { key: 'rotateMs', label: '图形轮换间隔 ms', min: 3000, max: 120000, step: 1000, digits: 0 },
      { key: 'bergFloatAmp', label: '冰山浮动幅度 px', min: 0, max: 120, step: 1, digits: 0 },
      { key: 'bergFloatSpeed', label: '冰山浮动速度', min: 0, max: 3, step: 0.05, digits: 2 },
      { key: 'sealSpinSpeed', label: '圆章旋转速度 rad/s', min: 0, max: 1.5, step: 0.01, digits: 2 },
      { key: 'fishSwimAmp', label: '鱼群循环跨度倍率', min: 0.5, max: 2, step: 0.05, digits: 2 },
      { key: 'fishSwimSpeed', label: '鱼群左游速度 px/s', min: 0, max: 300, step: 2, digits: 0 },
    ],
  },
]

const open = ref(false)
const copied = ref(false)

function displayValue(f: FieldDef): string {
  const v = asciiTuning[f.key]
  return f.digits === 0 ? String(Math.round(v)) : v.toFixed(f.digits ?? 2)
}

async function copyJson() {
  try {
    await navigator.clipboard.writeText(JSON.stringify(asciiTuning, null, 2))
    copied.value = true
    window.setTimeout(() => { copied.value = false }, 1400)
  } catch {
    // 忽略剪贴板失败
  }
}
</script>

<template>
  <button
    type="button"
    class="at-toggle"
    :class="{ on: open }"
    aria-label="ASCII 参数调节台"
    @click="open = !open"
  >
    <SlidersHorizontal :size="14" :stroke-width="2" aria-hidden="true" />
    <span>ASCII 调节</span>
  </button>

  <aside v-if="open" class="at-panel no-scrollbar" aria-label="ASCII 参数调节台">
    <header class="at-head">
      <strong>ASCII 参数调节台</strong>
      <button type="button" class="at-x" aria-label="关闭" @click="open = false">
        <X :size="15" :stroke-width="2" />
      </button>
    </header>

    <section v-for="g in GROUPS" :key="g.title" class="at-group">
      <h4>{{ g.title }}</h4>
      <label v-for="f in g.fields" :key="f.key" class="at-row">
        <span class="at-label">{{ f.label }}</span>
        <span class="at-val">{{ displayValue(f) }}</span>
        <input
          v-model.number="asciiTuning[f.key]"
          class="at-range"
          type="range"
          :min="f.min"
          :max="f.max"
          :step="f.step"
        >
      </label>
    </section>

    <footer class="at-foot">
      <button type="button" class="at-btn" @click="resetAsciiTuning">
        <RotateCcw :size="12" :stroke-width="2" aria-hidden="true" /> 重置
      </button>
      <button type="button" class="at-btn" @click="copyJson">
        <Copy :size="12" :stroke-width="2" aria-hidden="true" /> {{ copied ? '已复制' : '复制 JSON' }}
      </button>
    </footer>
  </aside>
</template>

<style scoped>
.at-toggle {
  position: fixed;
  right: 16px;
  bottom: 16px;
  z-index: 9000;
  display: inline-flex;
  align-items: center;
  gap: 0.4rem;
  padding: 0.45rem 0.75rem;
  border-radius: 999px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(8, 10, 14, 0.72);
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
  color: rgba(255, 255, 255, 0.72);
  font-size: var(--font-tiny);
  cursor: pointer;
  transition: color 0.2s, border-color 0.2s, background 0.2s;
}
.at-toggle:hover,
.at-toggle.on {
  color: #fff;
  border-color: rgba(255, 154, 60, 0.45);
  background: rgba(18, 14, 10, 0.82);
}
.at-panel {
  position: fixed;
  right: 16px;
  bottom: 60px;
  z-index: 9000;
  width: min(340px, calc(100vw - 24px));
  max-height: min(76vh, 720px);
  overflow-y: auto;
  padding: 0.75rem 0.85rem 0.85rem;
  border-radius: 14px;
  border: 1px solid rgba(255, 255, 255, 0.13);
  background: rgba(6, 9, 15, 0.88);
  backdrop-filter: blur(18px);
  -webkit-backdrop-filter: blur(18px);
  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.55);
  color: rgba(255, 255, 255, 0.82);
}
.at-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 0.55rem;
  font-size: var(--font-sm);
}
.at-x {
  display: inline-grid;
  place-items: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--white-55);
  cursor: pointer;
}
.at-x:hover { background: var(--white-08); color: #fff; }
.at-group { margin-top: 0.65rem; }
.at-group h4 {
  margin: 0 0 0.32rem;
  font-size: var(--font-micro);
  letter-spacing: 0.18em;
  color: rgba(255, 255, 255, 0.36);
  text-transform: uppercase;
}
.at-row {
  display: grid;
  grid-template-columns: 1fr auto;
  align-items: center;
  column-gap: 0.5rem;
  row-gap: 0.12rem;
  padding: 0.18rem 0;
  font-size: var(--font-micro);
}
.at-label { color: rgba(255, 255, 255, 0.68); }
.at-val {
  font-family: var(--font-mono, ui-monospace, monospace);
  font-variant-numeric: tabular-nums;
  color: var(--color-accent-soft);
}
.at-range {
  grid-column: 1 / -1;
  width: 100%;
  height: 14px;
  accent-color: var(--color-accent, #ff6a06);
  cursor: pointer;
}
.at-foot {
  display: flex;
  gap: 0.5rem;
  margin-top: 0.8rem;
  padding-top: 0.6rem;
  border-top: 1px solid rgba(255, 255, 255, 0.09);
}
.at-btn {
  flex: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.32rem;
  padding: 0.38rem 0.5rem;
  border-radius: 8px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  background: rgba(255, 255, 255, 0.04);
  color: rgba(255, 255, 255, 0.75);
  font-size: var(--font-micro);
  cursor: pointer;
}
.at-btn:hover { background: rgba(255, 255, 255, 0.09); color: #fff; }
</style>

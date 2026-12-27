<script setup lang="ts">
import { computed, inject, onBeforeUnmount, ref } from 'vue'
import { V4_CTX_KEY } from '../../lib/v4/keys'
import {
  CLARITY_PRESETS,
  DEFAULT_V4_TUNING,
  applyClarityPreset,
  getTuningDiff,
  matchClarityPreset,
  patchTuning,
  resetTuning,
  resetTuningKey,
  showV4Tuner,
  v4TunerTab,
  v4Tuning,
  type V4GradMode,
  type V4TunerTab,
  type V4Tuning,
} from '../../lib/v4/tuning'

type TabId = V4TunerTab

interface NumField {
  key: Exclude<keyof V4Tuning, 'gradMode'>
  label: string
  min: number
  max: number
  step: number
  unit?: string
}

const TABS: Array<{ id: TabId; label: string }> = [
  { id: 'stroke', label: '描边' },
  { id: 'shadow', label: '阴影' },
  { id: 'clarity', label: '清晰' },
  { id: 'grad', label: '渐变' },
  { id: 'layout', label: '排版' },
  { id: 'motion', label: '动效' },
]

const FIELDS: Record<Exclude<TabId, 'grad' | 'clarity'>, NumField[]> = {
  stroke: [
    { key: 'strokeW', label: '普通描边粗细', min: 0, max: 2.5, step: 0.02, unit: 'px' },
    { key: 'strokeA', label: '普通描边不透明', min: 0, max: 1, step: 0.02 },
    { key: 'newStrokeW', label: '白底基础描边', min: 0, max: 2.5, step: 0.02, unit: 'px' },
    { key: 'newStrokeA', label: '白底基础不透明', min: 0, max: 1, step: 0.02 },
    { key: 'newLumBoost', label: '浅色字额外增强', min: 0, max: 0.45, step: 0.01 },
    { key: 'newBgA', label: 'NEW 白底不透明', min: 0.2, max: 1, step: 0.01 },
  ],
  shadow: [
    { key: 'shadowX', label: '文字阴影 X', min: -6, max: 8, step: 0.1, unit: 'px' },
    { key: 'shadowY', label: '文字阴影 Y', min: -6, max: 8, step: 0.1, unit: 'px' },
    { key: 'shadowBlur', label: '文字阴影扩散', min: 0, max: 12, step: 0.1, unit: 'px' },
    { key: 'shadowA', label: '文字阴影浓度', min: 0, max: 1, step: 0.02 },
    { key: 'emojiShadowX', label: 'Emoji 阴影 X', min: -0.08, max: 0.12, step: 0.002 },
    { key: 'emojiShadowY', label: 'Emoji 阴影 Y', min: -0.08, max: 0.12, step: 0.002 },
    { key: 'emojiShadowA', label: 'Emoji 阴影浓度', min: 0, max: 1, step: 0.02 },
  ],
  layout: [
    { key: 'emojiScale', label: 'Emoji 尺寸', min: 0.5, max: 1.05, step: 0.01, unit: 'em' },
    { key: 'emojiLead', label: 'Emoji 前距', min: 0, max: 0.7, step: 0.01, unit: 'em' },
    { key: 'emojiGap', label: 'Emoji 间距', min: 0, max: 0.4, step: 0.01, unit: 'em' },
    { key: 'letterGap', label: '字间距微调', min: -0.04, max: 0.12, step: 0.005, unit: 'em' },
    { key: 'lineH', label: '行高倍率', min: 1.05, max: 1.85, step: 0.01 },
    { key: 'gapXScale', label: '横向词距', min: 0.5, max: 1.8, step: 0.02, unit: '×' },
    { key: 'gapYScale', label: '纵向行距', min: 0.5, max: 1.8, step: 0.02, unit: '×' },
    { key: 'padXScale', label: '胶囊左右内距', min: 0.5, max: 1.8, step: 0.02, unit: '×' },
    { key: 'padYScale', label: '胶囊上下内距', min: 0.5, max: 1.8, step: 0.02, unit: '×' },
    { key: 'driftScale', label: '错落漂浮幅度', min: 0, max: 2.0, step: 0.05, unit: '×' },
  ],
  motion: [
    { key: 'hoverSpeed', label: '悬浮过渡速度', min: 4, max: 32, step: 0.5 },
    { key: 'hoverScale', label: '悬浮微缩倍率', min: 1.0, max: 1.08, step: 0.002, unit: '×' },
    { key: 'filterSpeed', label: '筛选过渡速度', min: 4, max: 32, step: 0.5 },
  ],
}

const CLARITY_FIELDS: NumField[] = [
  { key: 'fontSharpness', label: '边缘锐利度', min: 0.5, max: 2.2, step: 0.05 },
  { key: 'fontWeightBias', label: '笔画饱满微调', min: -0.06, max: 0.06, step: 0.005 },
  { key: 'renderClarity', label: '画布清晰倍率', min: 0.75, max: 2.0, step: 0.05, unit: '×' },
]

const GRAD_FIELDS: NumField[] = [
  { key: 'gradSoft', label: '过渡柔和度', min: 0.05, max: 1.0, step: 0.01 },
  { key: 'gradVibrancy', label: '中段鲜亮补偿', min: 0, max: 0.3, step: 0.01 },
]

const GRAD_MODES: Array<{ id: V4GradMode; label: string; desc: string }> = [
  { id: 'oklab', label: 'OKLab 柔和', desc: '感知均匀渐变' },
  { id: 'band', label: '色带柔边', desc: '短词条更分明' },
  { id: 'vibrant', label: '鲜亮过渡', desc: '黑底更通透' },
]

const ctx = inject(V4_CTX_KEY, null)
const open = showV4Tuner
const cfg = v4Tuning
const activeTab = v4TunerTab

const activeClarityPreset = computed(() => matchClarityPreset(cfg.value))
const diffObj = computed(() => getTuningDiff(cfg.value))
const diffCount = computed(() => Object.keys(diffObj.value).length)

function isDirty(key: keyof V4Tuning): boolean {
  const cur = cfg.value[key]
  const def = DEFAULT_V4_TUNING[key]
  if (typeof cur === 'number' && typeof def === 'number') {
    return Math.abs(cur - def) > 1e-4
  }
  return cur !== def
}

function formatNum(v: number, step: number): string {
  const dec = step < 0.01 ? 3 : step < 0.1 ? 2 : 1
  return v.toFixed(dec)
}

function onSliderInput(key: Exclude<keyof V4Tuning, 'gradMode'>, e: Event) {
  const n = Number((e.target as HTMLInputElement).value)
  if (Number.isFinite(n)) patchTuning({ [key]: n })
}

function onNumChange(field: NumField, e: Event) {
  const n = Number((e.target as HTMLInputElement).value)
  if (!Number.isFinite(n)) return
  const clamped = Math.max(field.min - (field.max - field.min) * 0.25, Math.min(field.max + (field.max - field.min) * 0.25, n))
  patchTuning({ [field.key]: clamped })
}

function setGradMode(m: V4GradMode) {
  patchTuning({ gradMode: m })
}

function setOpen(v: boolean) {
  showV4Tuner.set(v)
}

async function copyJson(onlyDiff: boolean) {
  const payload = onlyDiff ? diffObj.value : cfg.value
  const text = JSON.stringify(payload, null, 2)
  try {
    await navigator.clipboard.writeText(text)
    ctx?.toast(onlyDiff ? `已复制 ${diffCount.value} 项改动 JSON` : '已复制全部参数 JSON')
  } catch {
    ctx?.toast('复制失败，请检查剪贴板权限')
  }
}

// ── 桌面端可拖拽浮动位置 ──
const dragX = ref(0)
const dragY = ref(0)
let dragging = false
let startX = 0
let startY = 0
let originX = 0
let originY = 0

function onHeaderPointerDown(e: PointerEvent) {
  if (window.innerWidth <= 640) return
  if ((e.target as HTMLElement)?.closest('button')) return
  dragging = true
  startX = e.clientX
  startY = e.clientY
  originX = dragX.value
  originY = dragY.value
  window.addEventListener('pointermove', onDragMove)
  window.addEventListener('pointerup', onDragEnd)
}

function onDragMove(e: PointerEvent) {
  if (!dragging) return
  const dx = e.clientX - startX
  const dy = e.clientY - startY
  const maxL = Math.max(0, window.innerWidth - 310)
  const maxT = Math.max(0, window.innerHeight - 160)
  dragX.value = Math.min(20, Math.max(-maxL, originX + dx))
  dragY.value = Math.min(20, Math.max(-maxT, originY + dy))
}

function onDragEnd() {
  dragging = false
  window.removeEventListener('pointermove', onDragMove)
  window.removeEventListener('pointerup', onDragEnd)
}

onBeforeUnmount(() => {
  onDragEnd()
})
</script>

<template>
  <div v-if="!open" class="v4-tuner-dock">
    <button
      type="button"
      class="v4-tuner-pill"
      title="打开实验版实时调参工作台"
      @click="setOpen(true)"
    >
      <span>调参</span>
      <span v-if="diffCount > 0" class="v4-tuner-badge">{{ diffCount }}</span>
    </button>
  </div>

  <aside
    v-else
    class="v4-tuner"
    :style="{ transform: `translate3d(${dragX}px, ${dragY}px, 0)` }"
    aria-label="实验版实时调参工作台"
  >
    <header class="v4-tuner-head" @pointerdown="onHeaderPointerDown">
      <div class="v4-tuner-title">
        <span>实验版实时调参</span>
        <span v-if="diffCount > 0" class="v4-tuner-badge">{{ diffCount }}</span>
      </div>
      <div class="v4-tuner-hbtns">
        <button
          v-if="dragX !== 0 || dragY !== 0"
          type="button"
          class="v4-tuner-iconbtn"
          title="复位窗口位置"
          @click="dragX = 0; dragY = 0"
        >⌖</button>
        <button
          type="button"
          class="v4-tuner-iconbtn"
          title="收起调参台"
          aria-label="收起调参台"
          @click="setOpen(false)"
        >×</button>
      </div>
    </header>

    <div class="v4-tuner-tabs" role="tablist">
      <button
        v-for="tab in TABS"
        :key="tab.id"
        type="button"
        role="tab"
        class="v4-tuner-tab"
        :class="{ 'is-on': activeTab === tab.id }"
        :aria-selected="activeTab === tab.id"
        @click="activeTab = tab.id"
      >{{ tab.label }}</button>
    </div>

    <div class="v4-tuner-body no-scrollbar">
      <template v-if="activeTab === 'grad'">
        <div class="v4-tuner-modes">
          <button
            v-for="gm in GRAD_MODES"
            :key="gm.id"
            type="button"
            class="v4-tuner-mode"
            :class="{ 'is-on': cfg.gradMode === gm.id }"
            @click="setGradMode(gm.id)"
          >
            <span class="v4-tuner-mode-l">{{ gm.label }}</span>
            <span class="v4-tuner-mode-d">{{ gm.desc }}</span>
          </button>
        </div>

        <div v-for="f in GRAD_FIELDS" :key="f.key" class="v4-tuner-row">
          <div class="v4-tuner-rhead">
            <span class="v4-tuner-rlabel">
              {{ f.label }}
              <button
                v-if="isDirty(f.key)"
                type="button"
                class="v4-tuner-resetdot"
                title="恢复此项默认值"
                @click="resetTuningKey(f.key)"
              >↺</button>
            </span>
            <input
              type="number"
              class="v4-tuner-num"
              :value="formatNum(cfg[f.key], f.step)"
              :step="f.step"
              @change="onNumChange(f, $event)"
            />
          </div>
          <input
            type="range"
            class="v4-tuner-range"
            :min="f.min"
            :max="f.max"
            :step="f.step"
            :value="cfg[f.key]"
            @input="onSliderInput(f.key, $event)"
          />
        </div>

        <div class="v4-tuner-preview">
          <span class="v4-tuner-prev-l">示例预览（双 / 三类别）</span>
          <div
            class="v4-tuner-swatch"
            :style="{
              background: cfg.gradMode === 'band'
                ? `linear-gradient(90deg, #ff7b54 0%, #ff7b54 ${Math.round(33 - cfg.gradSoft * 12)}%, #5ce1e6 ${Math.round(33 + cfg.gradSoft * 12)}%, #5ce1e6 ${Math.round(67 - cfg.gradSoft * 12)}%, #b388ff ${Math.round(67 + cfg.gradSoft * 12)}%, #b388ff 100%)`
                : 'linear-gradient(90deg in oklab, #ff7b54, #5ce1e6, #b388ff)',
            }"
          />
        </div>
      </template>

      <template v-else-if="activeTab === 'clarity'">
        <div class="v4-tuner-clarity-presets" role="group" aria-label="字体清晰度预设">
          <button
            v-for="cp in CLARITY_PRESETS"
            :key="cp.id"
            type="button"
            class="v4-tuner-mode"
            :class="{ 'is-on': activeClarityPreset === cp.id }"
            @click="applyClarityPreset(cp.id)"
          >
            <span class="v4-tuner-mode-l">{{ cp.label }}</span>
          </button>
        </div>

        <div v-for="f in CLARITY_FIELDS" :key="f.key" class="v4-tuner-row">
          <div class="v4-tuner-rhead">
            <span class="v4-tuner-rlabel">
              {{ f.label }}
              <span v-if="f.unit" class="v4-tuner-unit">({{ f.unit }})</span>
              <button
                v-if="isDirty(f.key)"
                type="button"
                class="v4-tuner-resetdot"
                title="恢复此项默认值"
                @click="resetTuningKey(f.key)"
              >↺</button>
            </span>
            <input
              type="number"
              class="v4-tuner-num"
              :value="formatNum(cfg[f.key], f.step)"
              :step="f.step"
              @change="onNumChange(f, $event)"
            />
          </div>
          <input
            type="range"
            class="v4-tuner-range"
            :min="f.min"
            :max="f.max"
            :step="f.step"
            :value="cfg[f.key]"
            @input="onSliderInput(f.key, $event)"
          />
        </div>

        <p class="v4-tuner-tip">
          调高「边缘锐利度」可收紧字体边缘羽化；低分屏或外接显示器可提高「画布清晰倍率」至 1.25×~1.5× 获得超采锐利观感（极致性能模式下倍率上限 1.0×）。
        </p>
      </template>

      <template v-else>
        <div v-for="f in FIELDS[activeTab]" :key="f.key" class="v4-tuner-row">
          <div class="v4-tuner-rhead">
            <span class="v4-tuner-rlabel">
              {{ f.label }}
              <span v-if="f.unit" class="v4-tuner-unit">({{ f.unit }})</span>
              <button
                v-if="isDirty(f.key)"
                type="button"
                class="v4-tuner-resetdot"
                title="恢复此项默认值"
                @click="resetTuningKey(f.key)"
              >↺</button>
            </span>
            <input
              type="number"
              class="v4-tuner-num"
              :value="formatNum(cfg[f.key], f.step)"
              :step="f.step"
              @change="onNumChange(f, $event)"
            />
          </div>
          <input
            type="range"
            class="v4-tuner-range"
            :min="f.min"
            :max="f.max"
            :step="f.step"
            :value="cfg[f.key]"
            @input="onSliderInput(f.key, $event)"
          />
        </div>
      </template>
    </div>

    <footer class="v4-tuner-foot">
      <button
        type="button"
        class="v4-tuner-btn is-primary"
        :disabled="diffCount === 0"
        @click="copyJson(true)"
      >复制改动 ({{ diffCount }})</button>
      <button type="button" class="v4-tuner-btn" @click="copyJson(false)">全部</button>
      <button type="button" class="v4-tuner-btn" @click="resetTuning(); ctx?.toast('已恢复默认数值')">重置</button>
    </footer>
  </aside>
</template>

<style scoped>
.v4-tuner-dock {
  position: fixed;
  right: 82px;
  bottom: 24px;
  z-index: 10003;
  padding-bottom: env(safe-area-inset-bottom, 0px);
}
.v4-tuner-pill {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 7px 12px;
  border-radius: 8px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: rgba(8, 12, 18, 0.92);
  color: rgba(235, 242, 248, 0.92);
  font-size: 12px;
  font-family: inherit;
  letter-spacing: 0.06em;
  cursor: pointer;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.48);
  transition: border-color 140ms ease, background-color 140ms ease, color 140ms ease;
}
.v4-tuner-pill:hover {
  border-color: rgba(125, 211, 252, 0.5);
  background: rgba(14, 22, 34, 0.96);
  color: #fff;
}

.v4-tuner {
  position: fixed;
  right: 82px;
  bottom: 24px;
  z-index: 10004;
  width: 292px;
  max-height: min(74vh, 540px);
  display: flex;
  flex-direction: column;
  background: rgba(8, 12, 18, 0.95);
  border: 1px solid rgba(255, 255, 255, 0.16);
  border-radius: 10px;
  color: rgba(235, 242, 248, 0.92);
  box-shadow: 0 14px 40px rgba(0, 0, 0, 0.62);
  contain: layout style;
  user-select: none;
  padding-bottom: env(safe-area-inset-bottom, 0px);
}

.v4-tuner-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 9px 10px 8px 12px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
  cursor: move;
}
.v4-tuner-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.06em;
}
.v4-tuner-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 17px;
  height: 17px;
  padding: 0 4px;
  border-radius: 99px;
  background: rgba(56, 189, 248, 0.22);
  border: 1px solid rgba(125, 211, 252, 0.45);
  color: #bae6fd;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 10px;
  font-variant-numeric: tabular-nums;
}
.v4-tuner-hbtns {
  display: inline-flex;
  gap: 2px;
}
.v4-tuner-iconbtn {
  appearance: none;
  border: 0;
  background: transparent;
  color: rgba(255, 255, 255, 0.48);
  width: 22px;
  height: 22px;
  border-radius: 4px;
  font-size: 14px;
  line-height: 1;
  cursor: pointer;
}
.v4-tuner-iconbtn:hover {
  color: #fff;
  background: rgba(255, 255, 255, 0.1);
}

.v4-tuner-tabs {
  display: grid;
  grid-template-columns: repeat(6, 1fr);
  gap: 2px;
  padding: 6px 8px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
}
.v4-tuner-tab {
  appearance: none;
  border: 1px solid transparent;
  background: transparent;
  color: rgba(212, 224, 236, 0.6);
  font-size: 11px;
  font-family: inherit;
  padding: 5px 0;
  border-radius: 5px;
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease, border-color 120ms ease;
}
.v4-tuner-tab:hover { color: #fff; background: rgba(255, 255, 255, 0.06); }
.v4-tuner-tab.is-on {
  color: #fff;
  background: rgba(56, 189, 248, 0.18);
  border-color: rgba(125, 211, 252, 0.45);
}

.v4-tuner-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 11px;
}

.v4-tuner-row {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.v4-tuner-rhead {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.v4-tuner-rlabel {
  font-size: 11px;
  color: rgba(226, 236, 246, 0.85);
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.v4-tuner-unit {
  font-size: 10px;
  color: rgba(200, 214, 228, 0.45);
}
.v4-tuner-resetdot {
  appearance: none;
  border: 0;
  background: rgba(56, 189, 248, 0.16);
  color: #7dd3fc;
  width: 16px;
  height: 16px;
  border-radius: 4px;
  font-size: 10px;
  line-height: 1;
  padding: 0;
  cursor: pointer;
}
.v4-tuner-resetdot:hover {
  background: rgba(56, 189, 248, 0.3);
  color: #fff;
}
.v4-tuner-num {
  width: 58px;
  padding: 2px 5px;
  border-radius: 4px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(0, 0, 0, 0.45);
  color: #e2e8f0;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  text-align: right;
  outline: none;
}
.v4-tuner-num:focus {
  border-color: rgba(125, 211, 252, 0.65);
}
.v4-tuner-range {
  width: 100%;
  height: 4px;
  accent-color: #38bdf8;
  cursor: pointer;
}

.v4-tuner-modes {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 5px;
}
.v4-tuner-clarity-presets {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 5px;
}
.v4-tuner-tip {
  margin: 2px 0 0;
  padding-top: 8px;
  border-top: 1px solid rgba(255, 255, 255, 0.08);
  font-size: 10px;
  line-height: 1.55;
  color: rgba(208, 220, 232, 0.58);
}
.v4-tuner-mode {
  appearance: none;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  padding: 7px 4px;
  border-radius: 6px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  background: rgba(255, 255, 255, 0.03);
  color: rgba(212, 224, 236, 0.78);
  font-family: inherit;
  cursor: pointer;
}
.v4-tuner-mode.is-on {
  border-color: rgba(125, 211, 252, 0.6);
  background: rgba(56, 189, 248, 0.16);
  color: #fff;
}
.v4-tuner-mode-l { font-size: 11px; font-weight: 600; }
.v4-tuner-mode-d { font-size: 9px; opacity: 0.6; }

.v4-tuner-preview {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding-top: 6px;
  border-top: 1px solid rgba(255, 255, 255, 0.08);
}
.v4-tuner-prev-l {
  font-size: 10px;
  color: rgba(208, 220, 232, 0.6);
}
.v4-tuner-swatch {
  height: 16px;
  border-radius: 99px;
  border: 1px solid rgba(255, 255, 255, 0.14);
}

.v4-tuner-foot {
  display: grid;
  grid-template-columns: 1fr auto auto;
  gap: 5px;
  padding: 8px 10px;
  border-top: 1px solid rgba(255, 255, 255, 0.08);
}
.v4-tuner-btn {
  appearance: none;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(255, 255, 255, 0.05);
  color: rgba(226, 236, 246, 0.88);
  font-size: 11px;
  font-family: inherit;
  padding: 5px 10px;
  border-radius: 5px;
  cursor: pointer;
  transition: background-color 120ms ease, border-color 120ms ease;
}
.v4-tuner-btn:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.12);
  border-color: rgba(255, 255, 255, 0.28);
}
.v4-tuner-btn.is-primary {
  background: rgba(56, 189, 248, 0.18);
  border-color: rgba(125, 211, 252, 0.45);
  color: #e0f2fe;
}
.v4-tuner-btn.is-primary:hover:not(:disabled) {
  background: rgba(56, 189, 248, 0.3);
}
.v4-tuner-btn:disabled {
  opacity: 0.42;
  cursor: default;
}

@media (max-width: 640px) {
  .v4-tuner-dock {
    right: 74px;
    bottom: 16px;
  }
  .v4-tuner {
    left: 10px;
    right: 10px;
    bottom: 10px;
    width: auto;
    max-height: 52vh;
    transform: none !important;
  }
  .v4-tuner-head {
    cursor: default;
  }
}
</style>

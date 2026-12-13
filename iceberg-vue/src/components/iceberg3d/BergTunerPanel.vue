<script setup lang="ts">
/**
 * 3D 冰山 · 极简光学与形态参数仪。
 *
 * 融合极简水境仪器美学：半透明雾化底幕、发丝分割线、等宽数值对齐与精细滑轨，
 * 覆盖形态、材质、极地光影、水雾天幕、镜头摄影与碎裂动力学 49 项实时参数；
 * 拖拽滑块时面板自动轻雾退隐，让视线无遮挡聚焦三维冰山本体变化。
 */
import { computed, onBeforeUnmount, ref } from 'vue'
import { RotateCcw, X } from '@lucide/vue'
import {
  BERG_PARAM_GROUPS,
  BERG_PARAM_SPECS,
  BERG_PRESETS,
  DEFAULT_BERG_PARAMS,
  countModifiedParams,
  isParamModified,
  type BergParamGroup,
  type BergParamKey,
  type BergParamSpec,
  type BergPreset,
  type BergTuningParams,
} from '../../lib/iceberg3d/tuning'
import { useI18n } from '../../lib/useI18n'

const props = defineProps<{
  open: boolean
  params: BergTuningParams
}>()

const emit = defineEmits<{
  close: []
  update: [partial: Partial<BergTuningParams>]
  reset: []
}>()

const { t } = useI18n()

const activeGroup = ref<BergParamGroup>('morphology')
const activeDragKey = ref<BergParamKey | null>(null)

const visibleSpecs = computed(() =>
  BERG_PARAM_SPECS.filter((s) => s.group === activeGroup.value),
)

const modifiedCount = computed(() => countModifiedParams(props.params))

const activePresetId = computed(() => {
  for (const preset of BERG_PRESETS) {
    let matches = true
    for (const spec of BERG_PARAM_SPECS) {
      const a = props.params[spec.key]
      const b = preset.params[spec.key]
      if (spec.type === 'color') {
        if (String(a).toUpperCase() !== String(b).toUpperCase()) {
          matches = false
          break
        }
      } else if (Math.abs(Number(a) - Number(b)) > spec.step * 0.25) {
        matches = false
        break
      }
    }
    if (matches) return preset.id
  }
  return ''
})

function endDrag() {
  activeDragKey.value = null
  window.removeEventListener('pointerup', endDrag)
  window.removeEventListener('pointercancel', endDrag)
  window.removeEventListener('touchend', endDrag)
  window.removeEventListener('blur', endDrag)
}

function startDrag(key: BergParamKey) {
  activeDragKey.value = key
  window.addEventListener('pointerup', endDrag, { once: true })
  window.addEventListener('pointercancel', endDrag, { once: true })
  window.addEventListener('touchend', endDrag, { once: true })
  window.addEventListener('blur', endDrag, { once: true })
}

onBeforeUnmount(endDrag)

function formatValue(spec: BergParamSpec): string {
  const val = props.params[spec.key]
  if (spec.type === 'color') return String(val).toUpperCase()
  const num = Number(val)
  const fixed = num.toFixed(spec.decimals)
  return spec.unit ? `${fixed}${spec.unit}` : fixed
}

function sliderPercent(spec: BergParamSpec): string {
  if (spec.type !== 'number') return '0%'
  const val = Number(props.params[spec.key])
  const pct = ((val - spec.min) / Math.max(1e-6, spec.max - spec.min)) * 100
  return `${Math.max(0, Math.min(100, pct)).toFixed(2)}%`
}

function onNumberInput(key: BergParamKey, e: Event) {
  const raw = Number((e.target as HTMLInputElement).value)
  if (Number.isFinite(raw)) {
    emit('update', { [key]: raw } as Partial<BergTuningParams>)
  }
}

function onColorInput(key: BergParamKey, e: Event) {
  const raw = (e.target as HTMLInputElement).value
  if (raw) {
    emit('update', { [key]: raw.toUpperCase() } as Partial<BergTuningParams>)
  }
}

function resetSingle(key: BergParamKey) {
  if (!isParamModified(props.params, key)) return
  emit('update', { [key]: DEFAULT_BERG_PARAMS[key] } as Partial<BergTuningParams>)
}

function applyPreset(preset: BergPreset) {
  emit('update', { ...preset.params })
}
</script>

<template>
  <Transition name="berg-tuner">
    <aside
      v-if="open"
      class="berg-tuner"
      :class="{ 'is-adjusting': activeDragKey !== null }"
      role="region"
      :aria-label="t('berg3dTuner')"
      @pointerdown.stop
      @pointermove.stop
      @wheel.stop
      @touchstart.stop
      @touchmove.stop
    >
      <header class="tuner-head">
        <div class="tuner-title-wrap">
          <h2 class="tuner-title">{{ t('berg3dTuner') }}</h2>
          <span v-if="modifiedCount > 0" class="tuner-mod-count">
            {{ modifiedCount }}/{{ BERG_PARAM_SPECS.length }}
          </span>
        </div>
        <div class="tuner-head-actions">
          <button
            type="button"
            class="tuner-reset-btn"
            :class="{ 'is-active': modifiedCount > 0 }"
            :disabled="modifiedCount === 0"
            :title="t('berg3dTunerReset')"
            @click="emit('reset')"
          >
            <RotateCcw :size="12" :stroke-width="1.8" aria-hidden="true" />
            <span>{{ t('berg3dTunerReset') }}</span>
          </button>
          <button
            type="button"
            class="tuner-close-btn"
            :title="t('close')"
            :aria-label="t('close')"
            @click="emit('close')"
          >
            <X :size="14" :stroke-width="1.8" aria-hidden="true" />
          </button>
        </div>
      </header>

      <div class="tuner-presets" role="group" :aria-label="t('berg3dTuner')">
        <button
          v-for="preset in BERG_PRESETS"
          :key="preset.id"
          type="button"
          class="tuner-preset-btn"
          :class="{ 'is-on': activePresetId === preset.id }"
          @click="applyPreset(preset)"
        >
          {{ t(preset.labelKey) }}
        </button>
      </div>

      <nav class="tuner-tabs" role="tablist" :aria-label="t('berg3dTuner')">
        <button
          v-for="grp in BERG_PARAM_GROUPS"
          :key="grp.id"
          type="button"
          role="tab"
          :aria-selected="activeGroup === grp.id"
          class="tuner-tab"
          :class="{ 'is-on': activeGroup === grp.id }"
          @click="activeGroup = grp.id"
        >
          {{ t(grp.labelKey) }}
        </button>
      </nav>

      <div class="tuner-list no-scrollbar" role="tabpanel">
        <div
          v-for="spec in visibleSpecs"
          :key="spec.key"
          class="tuner-row"
          :class="{
            'is-modified': isParamModified(params, spec.key),
            'is-active-row': activeDragKey === spec.key,
          }"
        >
          <div class="tuner-row-top">
            <label :for="`berg-param-${spec.key}`" class="tuner-label">
              {{ t(spec.labelKey) }}
            </label>
            <button
              type="button"
              class="tuner-val"
              :class="{ 'is-modified': isParamModified(params, spec.key) }"
              :title="isParamModified(params, spec.key) ? t('berg3dTunerReset') : undefined"
              @dblclick="resetSingle(spec.key)"
            >
              {{ formatValue(spec) }}
            </button>
          </div>

          <div v-if="spec.type === 'number'" class="tuner-slider-wrap">
            <input
              :id="`berg-param-${spec.key}`"
              type="range"
              class="tuner-slider"
              :min="spec.min"
              :max="spec.max"
              :step="spec.step"
              :value="Number(params[spec.key])"
              :style="{ '--pct': sliderPercent(spec) }"
              @pointerdown="startDrag(spec.key)"
              @touchstart.passive="startDrag(spec.key)"
              @input="onNumberInput(spec.key, $event)"
            />
          </div>

          <div v-else class="tuner-color-wrap">
            <span class="tuner-swatch" :style="{ backgroundColor: String(params[spec.key]) }">
              <input
                :id="`berg-param-${spec.key}`"
                type="color"
                class="tuner-color-input"
                :value="String(params[spec.key])"
                :aria-label="t(spec.labelKey)"
                @input="onColorInput(spec.key, $event)"
              />
            </span>
            <span class="tuner-color-bar" :style="{ background: `linear-gradient(90deg, ${String(params[spec.key])}, transparent)` }" />
          </div>
        </div>
      </div>
    </aside>
  </Transition>
</template>

<style scoped>
.berg-tuner {
  position: absolute;
  top: calc(3.85rem + env(safe-area-inset-top, 0px));
  right: calc(1.4rem + env(safe-area-inset-right, 0px));
  z-index: 26;
  display: flex;
  flex-direction: column;
  width: min(21.25rem, calc(100vw - 2.8rem));
  max-height: calc(100vh - 5.4rem);
  padding: 1rem 1.1rem 1.05rem;
  border: 1px solid rgba(255, 255, 255, 0.085);
  border-radius: 10px;
  background: rgba(5, 11, 20, 0.56);
  backdrop-filter: blur(26px) saturate(1.16);
  -webkit-backdrop-filter: blur(26px) saturate(1.16);
  color: rgba(244, 248, 252, 0.92);
  font-family: var(--font-sans);
  user-select: none;
  transition: background-color 0.24s ease, border-color 0.24s ease;
}

.berg-tuner.is-adjusting {
  background: rgba(5, 11, 20, 0.22);
  border-color: rgba(255, 255, 255, 0.05);
}

.tuner-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  padding-bottom: 0.72rem;
  border-bottom: 1px solid rgba(255, 255, 255, 0.065);
  transition: opacity 0.2s ease;
}

.berg-tuner.is-adjusting .tuner-head,
.berg-tuner.is-adjusting .tuner-presets,
.berg-tuner.is-adjusting .tuner-tabs {
  opacity: 0.28;
}

.tuner-title-wrap {
  display: flex;
  align-items: baseline;
  gap: 0.5rem;
  min-width: 0;
}

.tuner-title {
  margin: 0;
  font-size: 0.84rem;
  font-weight: 600;
  letter-spacing: -0.02em;
  color: rgba(248, 251, 255, 0.94);
  white-space: nowrap;
}

.tuner-mod-count {
  font-family: var(--berg-font-mono);
  font-size: 0.68rem;
  font-variant-numeric: tabular-nums;
  color: var(--berg-accent-bright, #ff9a3c);
  opacity: 0.88;
}

.tuner-head-actions {
  display: flex;
  align-items: center;
  gap: 0.35rem;
  flex: none;
}

.tuner-reset-btn {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
  height: 1.75rem;
  padding: 0 0.45rem;
  border: none;
  background: transparent;
  color: rgba(237, 242, 247, 0.3);
  font-size: 0.72rem;
  letter-spacing: 0.01em;
  white-space: nowrap;
  cursor: default;
  transition: color 0.18s ease;
}

.tuner-reset-btn.is-active {
  color: rgba(244, 248, 252, 0.74);
  cursor: pointer;
}

.tuner-reset-btn.is-active:hover {
  color: #ffffff;
}

.tuner-close-btn {
  display: grid;
  place-items: center;
  width: 1.75rem;
  height: 1.75rem;
  margin-right: -0.3rem;
  border: none;
  background: transparent;
  color: rgba(237, 242, 247, 0.52);
  cursor: pointer;
  transition: color 0.18s ease;
}

.tuner-close-btn:hover {
  color: #ffffff;
}

.tuner-presets {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 0.15rem;
  padding: 0.62rem 0 0.58rem;
  border-bottom: 1px solid rgba(255, 255, 255, 0.065);
  transition: opacity 0.2s ease;
}

.tuner-preset-btn {
  position: relative;
  padding: 0.34rem 0.1rem;
  border: none;
  background: transparent;
  color: rgba(237, 242, 247, 0.48);
  font-size: 0.715rem;
  font-weight: 500;
  letter-spacing: 0.02em;
  text-align: center;
  white-space: nowrap;
  cursor: pointer;
  transition: color 0.18s ease;
}

.tuner-preset-btn:hover {
  color: rgba(248, 251, 255, 0.88);
}

.tuner-preset-btn.is-on {
  color: #ffffff;
}

.tuner-preset-btn.is-on::after {
  content: '';
  position: absolute;
  left: 26%;
  right: 26%;
  bottom: 0;
  height: 1px;
  background: rgba(248, 251, 255, 0.78);
}

.tuner-tabs {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.15rem;
  padding: 0.55rem 0 0;
  border-bottom: 1px solid rgba(255, 255, 255, 0.065);
  transition: opacity 0.2s ease;
}

.tuner-tab {
  position: relative;
  padding: 0.35rem 0.18rem 0.55rem;
  border: none;
  background: transparent;
  color: rgba(237, 242, 247, 0.46);
  font-size: 0.715rem;
  font-weight: 500;
  letter-spacing: 0.015em;
  white-space: nowrap;
  flex-shrink: 0;
  cursor: pointer;
  transition: color 0.18s ease;
}

.tuner-tab:hover {
  color: rgba(248, 251, 255, 0.85);
}

.tuner-tab.is-on {
  color: #ffffff;
}

.tuner-tab.is-on::after {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  bottom: -1px;
  height: 1.5px;
  background: var(--berg-accent-bright, #ff9a3c);
}

.tuner-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  display: flex;
  flex-direction: column;
  gap: 0.82rem;
  padding: 0.88rem 0.1rem 0.15rem;
}

.tuner-row {
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
  transition: opacity 0.18s ease;
}

.berg-tuner.is-adjusting .tuner-row:not(.is-active-row) {
  opacity: 0.2;
}

.tuner-row-top {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.6rem;
}

.tuner-label {
  font-size: 0.74rem;
  color: rgba(237, 242, 247, 0.74);
  letter-spacing: 0.01em;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: pointer;
  transition: color 0.16s ease;
}

.tuner-row:hover .tuner-label,
.tuner-row.is-active-row .tuner-label {
  color: rgba(248, 251, 255, 0.96);
}

.tuner-val {
  padding: 0;
  border: none;
  background: transparent;
  font-family: var(--berg-font-mono);
  font-size: 0.71rem;
  font-variant-numeric: tabular-nums;
  color: rgba(237, 242, 247, 0.56);
  white-space: nowrap;
  cursor: default;
  transition: color 0.16s ease;
}

.tuner-val.is-modified {
  color: var(--berg-accent-bright, #ff9a3c);
  cursor: pointer;
}

.tuner-slider-wrap {
  display: flex;
  align-items: center;
  height: 1.25rem;
}

.tuner-slider {
  -webkit-appearance: none;
  appearance: none;
  width: 100%;
  height: 1.5px;
  margin: 0;
  border-radius: 1px;
  background: linear-gradient(
    90deg,
    rgba(244, 248, 252, 0.78) 0%,
    rgba(244, 248, 252, 0.78) var(--pct, 50%),
    rgba(255, 255, 255, 0.14) var(--pct, 50%),
    rgba(255, 255, 255, 0.14) 100%
  );
  outline: none;
  cursor: ew-resize;
  transition: background 0.16s ease;
}

.tuner-row:hover .tuner-slider,
.tuner-slider:focus-visible,
.tuner-row.is-active-row .tuner-slider {
  background: linear-gradient(
    90deg,
    var(--berg-accent-bright, #ff9a3c) 0%,
    var(--berg-accent-bright, #ff9a3c) var(--pct, 50%),
    rgba(255, 255, 255, 0.2) var(--pct, 50%),
    rgba(255, 255, 255, 0.2) 100%
  );
}

.tuner-slider::-webkit-slider-thumb {
  -webkit-appearance: none;
  appearance: none;
  width: 8px;
  height: 8px;
  border-radius: 1px;
  background: #f8fbff;
  border: 1px solid rgba(5, 11, 20, 0.6);
  transform: rotate(45deg);
  transition: transform 0.16s cubic-bezier(0.16, 1, 0.3, 1), background-color 0.16s ease;
}

.tuner-slider:hover::-webkit-slider-thumb,
.tuner-slider:active::-webkit-slider-thumb {
  transform: rotate(45deg) scale(1.25);
  background: #ffffff;
}

.tuner-slider::-moz-range-thumb {
  width: 8px;
  height: 8px;
  border-radius: 1px;
  background: #f8fbff;
  border: 1px solid rgba(5, 11, 20, 0.6);
  transform: rotate(45deg);
  transition: transform 0.16s cubic-bezier(0.16, 1, 0.3, 1), background-color 0.16s ease;
}

.tuner-color-wrap {
  display: flex;
  align-items: center;
  gap: 0.65rem;
  height: 1.25rem;
}

.tuner-swatch {
  position: relative;
  width: 14px;
  height: 14px;
  border-radius: 2px;
  border: 1px solid rgba(255, 255, 255, 0.24);
  overflow: hidden;
  flex: none;
  cursor: pointer;
  transition: transform 0.16s ease, border-color 0.16s ease;
}

.tuner-swatch:hover {
  transform: scale(1.1);
  border-color: rgba(255, 255, 255, 0.65);
}

.tuner-color-input {
  position: absolute;
  inset: -6px;
  width: 28px;
  height: 28px;
  opacity: 0;
  cursor: pointer;
}

.tuner-color-bar {
  flex: 1;
  height: 1.5px;
  opacity: 0.55;
}

.berg-tuner-enter-active,
.berg-tuner-leave-active {
  transition:
    opacity 0.28s cubic-bezier(0.16, 1, 0.3, 1),
    transform 0.34s cubic-bezier(0.16, 1, 0.3, 1);
}

.berg-tuner-enter-from,
.berg-tuner-leave-to {
  opacity: 0;
  transform: translateX(14px);
}

@media (max-width: 760px) {
  .berg-tuner {
    top: auto;
    left: calc(0.75rem + env(safe-area-inset-left, 0px));
    right: calc(0.75rem + env(safe-area-inset-right, 0px));
    bottom: calc(0.75rem + env(safe-area-inset-bottom, 0px));
    width: auto;
    max-height: 44vh;
    padding: 0.85rem 0.95rem 0.9rem;
  }

  .berg-tuner-enter-from,
  .berg-tuner-leave-to {
    transform: translateY(16px);
  }
}
</style>

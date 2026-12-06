<script setup lang="ts">
/**
 * 右上动作簇：声呐（仅潜航，有接触目标时才可用）+ 随机词条 + 键盘快捷键提示。
 *
 * 声呐命中用琥珀（唯一强调色），其余保持冰青 / 深渊蓝黑。
 */
import { Radar, Shuffle } from '@lucide/vue'
import type { DiveHud, Iceberg3DMode } from '../../lib/iceberg3d/engine'
import { useI18n } from '../../lib/useI18n'
import './berg-hud.css'

defineProps<{
  mode: Iceberg3DMode
  hud: DiveHud
  /** 画布容器当前是否持有键盘焦点（决定提示是「快捷键」还是「点击画面启用」） */
  canvasFocused: boolean
  /** 触屏不显示键盘提示 */
  showKeys: boolean
}>()

const emit = defineEmits<{ (e: 'sonar'): void; (e: 'random'): void }>()

const { t } = useI18n()
</script>

<template>
  <div class="berg-actions">
    <div class="berg-actions-row">
      <button
        v-if="mode === 'dive'"
        type="button"
        class="berg-btn"
        :class="{ 'is-accent': !!hud.sonarTitle }"
        :disabled="!hud.sonarTitle"
        @click="emit('sonar')"
      >
        <Radar :size="14" :stroke-width="1.9" aria-hidden="true" />
        <span class="berg-actions-sonar">{{ hud.sonarTitle || t('diveNoSonar') }}</span>
        <span v-if="hud.sonarDistM !== null" class="berg-unit">{{ hud.sonarDistM }}m</span>
      </button>

      <button
        type="button"
        class="berg-btn"
        :aria-label="t('randomEntry')"
        :title="t('randomEntry')"
        @click="emit('random')"
      >
        <Shuffle :size="14" :stroke-width="1.9" aria-hidden="true" />
        <span class="berg-actions-text">{{ t('randomEntry') }}</span>
      </button>
    </div>

    <p v-if="mode === 'dive' && showKeys" class="berg-actions-hint berg-label">
      {{ canvasFocused ? t('diveHint') : t('diveFocusHint') }}
    </p>
  </div>
</template>

<style scoped>
.berg-actions {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: var(--berg-space-2);
  min-width: 0;
}

.berg-actions-row {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--berg-space-2);
  min-width: 0;
}

.berg-actions-sonar {
  max-width: calc(var(--berg-readout) * 9);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.berg-actions-hint {
  margin: 0;
  max-width: calc(var(--berg-readout) * 15);
  text-align: right;
  white-space: normal;
}

@media (max-width: 768px) {
  .berg-actions-text {
    display: none;
  }

  .berg-actions-sonar {
    max-width: calc(var(--berg-readout) * 5);
  }
}
</style>

<script setup lang="ts">
/**
 * 右上 · 动作与提示：声呐触发（仅潜航，有接触目标时才可用）+ 随机词条 + 极小的快捷键提示。
 *
 * 全部是纯文字：没有底板、没有边框。声呐锁定的目标名用唯一强调色（当前 / 锁定）。
 */
import { computed } from 'vue'
import type { DiveHud, Iceberg3DMode } from '../../lib/iceberg3d/engine'
import { useI18n } from '../../lib/useI18n'
import './berg-hud.css'

const props = defineProps<{
  mode: Iceberg3DMode
  hud: DiveHud
  /** 画布容器当前是否持有键盘焦点（决定提示是「快捷键」还是「点击画面启用」） */
  canvasFocused: boolean
  /** 触屏不显示键盘提示 */
  showKeys: boolean
  /** 触屏巡航提示（只出现一次，5s 后自动收起） */
  touchHint: boolean
}>()

const emit = defineEmits<{ (e: 'sonar'): void; (e: 'random'): void }>()

const { t } = useI18n()

const hint = computed(() => {
  if (props.mode === 'dive') {
    if (!props.showKeys) return ''
    return props.canvasFocused ? t('diveHint') : t('diveFocusHint')
  }
  return props.touchHint ? t('touch3dHint') : ''
})
</script>

<template>
  <div class="berg-actions">
    <div class="berg-actions-row">
      <button
        v-if="mode === 'dive'"
        type="button"
        class="berg-text-btn"
        :class="{ 'is-target': !!hud.sonarTitle }"
        :disabled="!hud.sonarTitle"
        @click="emit('sonar')"
      >
        <span>{{ t('hudSonar') }}</span>
        <span class="berg-actions-target">{{ hud.sonarTitle || t('diveNoSonar') }}</span>
        <span v-if="hud.sonarDistM !== null" class="berg-num berg-actions-dist">{{ hud.sonarDistM }}m</span>
      </button>

      <button type="button" class="berg-text-btn" @click="emit('random')">{{ t('randomEntry') }}</button>
    </div>

    <p v-if="hint" class="berg-hint berg-actions-hint">{{ hint }}</p>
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
  align-items: baseline;
  justify-content: flex-end;
  gap: var(--berg-space-4);
  min-width: 0;
}

.berg-actions-target {
  max-width: calc(var(--berg-fs-readout) * 9);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 声呐锁定目标：唯一强调色 */
.berg-actions-target,
.berg-actions-dist {
  color: var(--berg-ink-dim);
  transition: color var(--berg-dur-fast) var(--berg-ease);
}

.berg-text-btn.is-target .berg-actions-target,
.berg-text-btn.is-target .berg-actions-dist {
  color: var(--berg-accent);
}

.berg-actions-dist {
  font-size: var(--berg-fs-label);
}

.berg-actions-hint {
  max-width: calc(var(--berg-fs-readout) * 16);
  text-align: right;
  white-space: normal;
}

@media (max-width: 768px) {
  .berg-actions-target {
    max-width: calc(var(--berg-fs-readout) * 5);
  }
}
</style>

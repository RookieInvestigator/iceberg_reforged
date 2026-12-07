<script setup lang="ts">
/**
 * 专题 —— 暂时关闭期间的维护页。
 *
 * 原 FeaturesView 本来就只是「开发中」占位，这里统一成与 3D 相同的维护页语言。
 * 恢复：把 router/index.ts 里 /features 的 component 换回 FeaturesView.vue。
 */
import { useI18n } from '../lib/useI18n'
import MaintenanceNotice from '../components/layout/MaintenanceNotice.vue'

const { t } = useI18n()
</script>

<template>
  <MaintenanceNotice :title="t('navFeatures')" :message="t('maintenanceFeatures')" />
</template>

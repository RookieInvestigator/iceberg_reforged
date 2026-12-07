<script setup lang="ts">
/**
 * 3D 冰山 —— 暂时关闭期间的维护页。
 *
 * 为什么用独立视图而不是在 Iceberg3DView 里加开关：3D 页面会拉 three.js
 * （约 126KB gzip）与 WebGL 场景，加开关也还是会进入那个 chunk。
 * 独立视图让路由直接指过来，关闭期间**完全不加载 3D 代码**。
 *
 * 恢复：把 router/index.ts 里 /3d 的 component 换回 Iceberg3DView.vue 即可
 * （原视图与引擎代码一行没动）。
 */
import { useI18n } from '../lib/useI18n'
import MaintenanceNotice from '../components/layout/MaintenanceNotice.vue'

const { t } = useI18n()
</script>

<template>
  <MaintenanceNotice :title="t('homeCta2Title')" :message="t('maintenance3d')" />
</template>

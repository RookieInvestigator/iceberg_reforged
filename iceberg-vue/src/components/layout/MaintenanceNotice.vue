<script setup lang="ts">
/**
 * MaintenanceNotice —— 「暂时维护中」占位页（3D 冰山 / 专题共用）。
 *
 * 只做展示，不含任何业务逻辑：路由仍指向原视图时，由那个视图用一个开关决定
 * 是否改为渲染本组件（见 views/Iceberg3DView.vue、views/FeaturesView.vue 的 MAINtenance 常量）。
 * 这样「恢复」= 把一个布尔改成 false，不需要改路由表，老书签也不会 404。
 *
 * 视觉沿用站点静态内容页的既有语言：FlowBackground 流体背景 + 居中玻璃卡片，
 * 颜色 / 字号 / 圆角全部走站点令牌。
 */
import { useI18n } from '../../lib/useI18n'
import FlowBackground from './FlowBackground.vue'

defineProps<{
  /** 标题（如「3D 冰山」） */
  title: string
  /** 一句话说明 */
  message: string
}>()

const { t } = useI18n()
</script>

<template>
  <div class="relative min-h-screen bg-surface">
    <FlowBackground />

    <div class="relative z-10 flex min-h-screen items-center justify-center px-4 py-16">
      <div
        class="w-full max-w-[560px] rounded-lg border border-white-08 bg-black-45 px-6 py-14 text-center backdrop-blur-md sm:px-10"
      >
        <span
          class="inline-flex items-center gap-2 rounded-full border border-accent-30 bg-accent-10 px-3 py-1 text-xs font-bold uppercase tracking-[0.12em] text-accent-soft"
        >
          <span class="h-1.5 w-1.5 rounded-full bg-accent-soft" aria-hidden="true"></span>
          {{ t('maintenanceBadge') }}
        </span>

        <h1 class="m-0 mt-5 text-2xl font-bold tracking-[0.06em] text-text-primary">{{ title }}</h1>
        <p class="m-0 mt-3 text-sm leading-[1.8] text-white-45">{{ message }}</p>

        <div class="mt-8 flex flex-wrap items-center justify-center gap-3">
          <router-link
            to="/"
            class="inline-flex items-center gap-1.5 rounded-sm border border-white-12 px-5 py-2 text-xs text-white-80 no-underline transition-colors duration-200 hover:border-white-25 hover:bg-white-05 hover:text-white-95"
          >{{ t('maintenanceBackHome') }}</router-link>
          <router-link
            to="/handbook"
            class="inline-flex items-center gap-1.5 rounded-sm px-3 py-2 text-xs text-white-38 no-underline transition-colors duration-200 hover:text-white-85"
          >{{ t('handbookTitle') }}</router-link>
        </div>
      </div>
    </div>
  </div>
</template>

import { describe, expect, it, vi, afterEach } from 'vitest'
import { mount } from '@vue/test-utils'
import { createRouter, createWebHistory } from 'vue-router'
import EntryMarks from './EntryMarks.vue'

const router = createRouter({
  history: createWebHistory(),
  routes: [{ path: '/:pathMatch(.*)*', component: { render: () => null } }],
})

afterEach(() => {
  vi.useRealTimers()
})

describe('EntryMarks 历史上的今天图标', () => {
  it('关联了历史上的今天事件时渲染图标，非当日不触发高亮', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 11, 3)) // 12-03
    const w = mount(EntryMarks, {
      props: { itemId: '20706cdb' }, // 12-01 空中怪车
      global: { plugins: [router] },
    })
    const otd = w.find('a.mark.otd')
    expect(otd.exists()).toBe(true)
    expect(otd.classes()).not.toContain('is-today')
    expect(otd.attributes('aria-label')).toBe('1994年12月1日')
  })

  it('在每年对应当日自动切换为 is-today 橙色高亮，tooltip 仍只显示年月日', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 11, 1)) // 12-01
    const w = mount(EntryMarks, {
      props: { itemId: '20706cdb' },
      global: { plugins: [router] },
    })
    const otd = w.find('a.mark.otd')
    expect(otd.exists()).toBe(true)
    expect(otd.classes()).toContain('is-today')
    expect(otd.attributes('aria-label')).toBe('1994年12月1日')
  })

  it('未关联且无其他副表标记时不渲染分组', () => {
    const w = mount(EntryMarks, {
      props: { itemId: 'nonexistent-id-0000' },
      global: { plugins: [router] },
    })
    expect(w.find('.marks').exists()).toBe(false)
  })
})

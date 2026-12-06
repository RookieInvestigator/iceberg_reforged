import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { createRouter, createWebHistory } from 'vue-router'
import EntryBody from './EntryBody.vue'
import type { EntryView } from '../../lib/iceberg/entryView'

const router = createRouter({
  history: createWebHistory(),
  routes: [{ path: '/:pathMatch(.*)*', component: { render: () => null } }],
})

function makeItem(overrides: Partial<EntryView> = {}): EntryView {
  return {
    id: 'test0001',
    title: 'X来自未来',
    tier: '层级 1',
    desc: '',
    category: '预言・谶纬',
    categoryColor: '#ff6a06',
    categories: ['预言・谶纬'],
    tags: ['伪纪实', '已阐明'],
    link: '',
    ...overrides,
  }
}

describe('EntryBody', () => {
  it('分类与 tag 胶囊仅通过 TipBubble 承载简洁释义，不直接内联铺出手册正文', () => {
    document.body.innerHTML = ''
    const w = mount(EntryBody, {
      props: { item: makeItem({ desc: '词条正文内容。' }) },
      global: { plugins: [router] },
    })

    const chips = w.findAll('a.meta-chip')
    expect(chips.length).toBeGreaterThanOrEqual(3)
    expect(chips[0]!.text()).toBe('预言・谶纬')
    expect(chips[1]!.text()).toBe('#伪纪实')
    expect(chips[2]!.text()).toBe('#已阐明')

    const bubbles = Array.from(document.body.querySelectorAll('.tip-bubble'))
    expect(bubbles.length).toBeGreaterThanOrEqual(3)
    for (const b of bubbles) {
      const text = b.textContent || ''
      expect(text.length).toBeGreaterThan(0)
      expect(text.length).toBeLessThanOrEqual(60)
      expect(text).not.toContain('==')
    }
    w.unmount()
  })

  it('分片水合中与真正无描述显示不同提示文案', async () => {
    const w = mount(EntryBody, {
      props: { item: makeItem({ desc: '' }), hydrating: true },
      global: { plugins: [router] },
    })

    expect(w.find('.v2entry-loading').exists()).toBe(true)
    expect(w.find('.v2entry-empty').exists()).toBe(false)

    await w.setProps({ hydrating: false })
    expect(w.find('.v2entry-loading').exists()).toBe(false)
    expect(w.find('.v2entry-empty').exists()).toBe(true)
  })

  it('关联词条与猜你想看以紧凑文本链接展示且支持跳转，无磁贴按钮', async () => {
    const w = mount(EntryBody, {
      props: {
        item: makeItem({
          desc: '正文内容。',
          related: [
            { id: 'rel1', title: '推背图' },
            { id: 'rel2', title: '烧饼歌' },
          ],
          recommended: [{ id: 'rec1', title: 'KFK' }],
        }),
      },
      global: { plugins: [router] },
    })

    expect(w.find('.v2entry-rel-btn').exists()).toBe(false)
    const links = w.findAll('.v2entry-rel-link')
    expect(links).toHaveLength(3)
    expect(links.map((el) => el.text())).toEqual(['推背图', '烧饼歌', 'KFK'])
    expect(w.findAll('.v2entry-rel-sep')).toHaveLength(1)

    await links[0]!.trigger('click')
    expect(w.emitted('navigate')?.[0]).toEqual([{ id: 'rel1', from: 'test0001' }])
  })
})

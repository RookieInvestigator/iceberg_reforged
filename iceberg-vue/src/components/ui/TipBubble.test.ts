import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import TipBubble from './TipBubble.vue'

function mockRect(el: Element, rect: { left: number; right: number; top: number; bottom: number }) {
  Object.defineProperty(el, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({
      left: rect.left,
      right: rect.right,
      top: rect.top,
      bottom: rect.bottom,
      width: rect.right - rect.left,
      height: rect.bottom - rect.top,
    }),
  })
}

describe('TipBubble', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    document.body.innerHTML = ''
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('无文案时不渲染气泡节点', () => {
    const w = mount(TipBubble, {
      props: { text: '' },
      slots: { default: '<span class="chip">标签</span>' },
    })
    expect(document.body.querySelector('.tip-bubble')).toBeNull()
    w.unmount()
  })

  it('hover 展开前同步定位至 body 视口内并透传 surface-light，移出时延后清理避免闪烁', async () => {
    const host = document.createElement('div')
    host.className = 'v3-dlg-body surface-light'
    document.body.appendChild(host)

    const w = mount(TipBubble, {
      attachTo: host,
      props: { text: '分类说明文案' },
      slots: { default: '<a href="#" class="chip">预言</a>' },
    })

    const anchor = w.find('.tip-anchor').element as HTMLElement
    const tip = document.body.querySelector('.tip-bubble') as HTMLElement
    expect(tip).toBeTruthy()
    mockRect(anchor, { left: 10, right: 60, top: 20, bottom: 44 })
    mockRect(tip, { left: 0, right: 200, top: 0, bottom: 36 })

    await w.find('.tip-anchor').trigger('mouseenter')
    expect(w.find('.tip-anchor').classes()).toContain('open')
    expect(tip.classList.contains('tip-bubble--open')).toBe(true)
    expect(tip.classList.contains('tip-bubble--below')).toBe(true)
    expect(tip.classList.contains('surface-light')).toBe(true)
    expect(tip.style.left).toBe('8px')
    expect(tip.style.top).toBe('50px')

    await w.find('.tip-anchor').trigger('mouseleave')
    expect(w.find('.tip-anchor').classes()).not.toContain('open')
    expect(tip.classList.contains('tip-bubble--open')).toBe(false)
    expect(tip.style.left).toBe('8px')

    vi.advanceTimersByTime(180)
    expect(tip.style.left).toBe('')
    expect(tip.style.top).toBe('')
    w.unmount()
  })
})

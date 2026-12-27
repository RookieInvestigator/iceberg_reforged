import { describe, it, expect } from 'vitest'
import { nextTick } from 'vue'
import { mount } from '@vue/test-utils'
import BaseModal from './BaseModal.vue'

// P1-7：对话框语义 + 焦点管理（打开移焦 / Tab 循环 / 关闭还原）
// 注意：BaseModal 内容 Teleport 到 body，断言需从 document.body 查询
function panelEl(): HTMLElement | null {
  return document.body.querySelector('.modal-panel')
}

describe('BaseModal', () => {
  it('渲染 dialog 语义并用标题建立 labelledby 关联', () => {
    const wrapper = mount(BaseModal, { props: { title: '测试标题' }, attachTo: document.body })
    const panel = panelEl()
    expect(panel).toBeTruthy()
    expect(panel!.getAttribute('role')).toBe('dialog')
    expect(panel!.getAttribute('aria-modal')).toBe('true')
    const labelledby = panel!.getAttribute('aria-labelledby')
    expect(labelledby).toBeTruthy()
    expect(document.getElementById(labelledby!)?.textContent).toBe('测试标题')
    wrapper.unmount()
  })

  it('打开时焦点移入面板内第一个可聚焦元素，卸载后还原到触发元素', async () => {
    const trigger = document.createElement('button')
    trigger.className = 'open-trigger'
    document.body.appendChild(trigger)
    trigger.focus()
    const wrapper = mount(BaseModal, {
      props: { title: '测试' },
      slots: { default: '<button class="first-ctl">确定</button><button class="second-ctl">取消</button>' },
      attachTo: document.body,
    })
    await nextTick()
    // DOM 顺序上头部关闭按钮是面板内第一个可聚焦元素
    expect(document.activeElement?.className).toContain('modal-close')
    wrapper.unmount()
    expect(document.activeElement).toBe(trigger)
    trigger.remove()
  })

  it('Tab / Shift+Tab 在面板内循环不逃逸', async () => {
    const wrapper = mount(BaseModal, {
      props: { title: '测试' },
      slots: { default: '<button class="first-ctl">确定</button><button class="second-ctl">取消</button>' },
      attachTo: document.body,
    })
    await nextTick()
    const first = document.body.querySelector('.modal-close') as HTMLElement
    const last = document.body.querySelector('.second-ctl') as HTMLElement
    last.focus()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
    expect(document.activeElement).toBe(first)
    first.focus()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true }))
    expect(document.activeElement).toBe(last)
    wrapper.unmount()
  })

  it('Escape 先播关闭过渡再抛 close（关闭也有动画，不是硬消失）', async () => {
    const wrapper = mount(BaseModal, { props: { title: '测试' }, attachTo: document.body })
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await nextTick()
    // 立即 emit 会让父组件的 v-if 同步销毁整个组件，Transition 来不及播 leave
    expect(wrapper.emitted('close')).toBeUndefined()
    // happy-dom 与 test-utils 都不真播 CSS 过渡 / after-leave —— 走 220ms 兜底
    await new Promise((r) => setTimeout(r, 320))
    expect(wrapper.emitted('close')).toHaveLength(1)
    wrapper.unmount()
  })

  it('弹窗内按住拖选文字移到遮罩外松开不关闭，直接点遮罩才关闭', async () => {
    const wrapper = mount(BaseModal, {
      props: { title: '测试' },
      slots: { default: '<p class="body-copy">可复制的词条正文内容</p>' },
      attachTo: document.body,
    })
    const overlay = document.body.querySelector('.modal-overlay') as HTMLElement
    const copy = document.body.querySelector('.body-copy') as HTMLElement

    // 模拟在弹窗内部按下开始划选文字，拖到弹窗外遮罩上松开触发 click(target=overlay)
    copy.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    overlay.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await nextTick()
    expect(document.body.querySelector('.modal-overlay')).toBeTruthy()
    await new Promise((r) => setTimeout(r, 260))
    expect(wrapper.emitted('close')).toBeUndefined()

    // 直接点击遮罩背景时应正常触发关闭
    overlay.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    overlay.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await nextTick()
    await new Promise((r) => setTimeout(r, 260))
    expect(wrapper.emitted('close')).toHaveLength(1)
    wrapper.unmount()
  })
})

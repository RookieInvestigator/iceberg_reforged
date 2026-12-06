import { beforeEach, describe, expect, it } from 'vitest'
import { clearFixedTip, clearTipFit, fitTipIntoView, placeFixedTip } from './fitTip'

function mockRect(
  el: HTMLElement,
  rect: { left: number; right: number; top?: number; bottom?: number; height?: number },
) {
  const top = rect.top ?? 0
  const bottom = rect.bottom ?? 0
  const height = rect.height ?? bottom - top
  Object.defineProperty(el, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({ left: rect.left, right: rect.right, top, bottom, width: rect.right - rect.left, height }),
  })
}

describe('fitTipIntoView', () => {
  let host: HTMLElement
  let link: HTMLElement
  let tip: HTMLElement
  beforeEach(() => {
    document.body.innerHTML = ''
    host = document.createElement('div')
    host.className = 'modal-body'
    link = document.createElement('a')
    link.className = 'meta-chip'
    tip = document.createElement('span')
    tip.className = 'meta-tip'
    link.appendChild(tip)
    host.appendChild(link)
    document.body.appendChild(host)
    mockRect(host, { left: 100, right: 600 })
  })

  it('左溢出右移', () => {
    mockRect(tip, { left: 40, right: 300 })
    fitTipIntoView(link)
    expect(tip.style.marginLeft).toBe('68px')
  })

  it('右溢出左移', () => {
    mockRect(tip, { left: 400, right: 660 })
    fitTipIntoView(link)
    expect(tip.style.marginLeft).toBe('-68px')
  })

  it('界内不动', () => {
    mockRect(tip, { left: 200, right: 400 })
    fitTipIntoView(link)
    expect(tip.style.marginLeft).toBe('')
  })

  it('无 tip / 无 link 不抛错', () => {
    expect(() => fitTipIntoView(document.createElement('div'))).not.toThrow()
    expect(() => fitTipIntoView(null)).not.toThrow()
  })

  it('clearTipFit 清除位移与下翻类', () => {
    mockRect(tip, { left: 40, right: 300 })
    tip.classList.add('tip-bubble--below')
    fitTipIntoView(link)
    expect(tip.style.marginLeft).not.toBe('')
    clearTipFit(link)
    expect(tip.style.marginLeft).toBe('')
    expect(tip.classList.contains('tip-bubble--below')).toBe(false)
  })

  it('支持 .v3-dlg-body 容器并在顶部空间不足时向下翻转', () => {
    host.className = 'v3-dlg-body'
    mockRect(host, { left: 100, right: 600, top: 100, bottom: 600 })
    mockRect(link, { left: 120, right: 200, top: 118, bottom: 140 })
    mockRect(tip, { left: 50, right: 310, top: 20, bottom: 112, height: 92 })
    fitTipIntoView(link)
    expect(tip.classList.contains('tip-bubble--below')).toBe(true)
    expect(tip.style.marginLeft).toBe('58px')
  })
})

describe('placeFixedTip', () => {
  it('顶部空间充足时置于上方并居中，顶部不足时翻到下方且不越过视口左右边距', () => {
    const anchor = document.createElement('span')
    const tip = document.createElement('span')
    document.body.append(anchor, tip)

    mockRect(anchor, { left: 200, right: 280, top: 150, bottom: 174 })
    mockRect(tip, { left: 0, right: 220, top: 0, bottom: 40 })
    expect(placeFixedTip(anchor, tip)).toBe(false)
    expect(tip.classList.contains('tip-bubble--below')).toBe(false)
    expect(tip.style.left).toBe('130px')
    expect(tip.style.top).toBe('104px')

    mockRect(anchor, { left: 10, right: 60, top: 18, bottom: 40 })
    expect(placeFixedTip(anchor, tip)).toBe(true)
    expect(tip.classList.contains('tip-bubble--below')).toBe(true)
    expect(tip.style.left).toBe('8px')
    expect(tip.style.top).toBe('46px')

    clearFixedTip(tip)
    expect(tip.style.left).toBe('')
    expect(tip.style.top).toBe('')
    expect(tip.classList.contains('tip-bubble--below')).toBe(false)
  })
})

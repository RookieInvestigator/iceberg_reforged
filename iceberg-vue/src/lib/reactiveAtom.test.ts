import { describe, expect, it, vi } from 'vitest'
import { computed as vueComputed, nextTick, watch, watchEffect } from 'vue'
import { atom, computed } from './reactiveAtom'

describe('reactiveAtom / atom', () => {
  it('get() / set() / .value 读写一致', () => {
    const a = atom(1)
    expect(a.get()).toBe(1)
    expect(a.value).toBe(1)

    a.set(2)
    expect(a.get()).toBe(2)
    expect(a.value).toBe(2)

    a.value = 3
    expect(a.get()).toBe(3)
    expect(a.value).toBe(3)
  })

  it('listen 返回取消函数，回调收到 (next, prev)，取消后不再触发', () => {
    const a = atom('a')
    const fn = vi.fn()
    const off = a.listen(fn)
    expect(fn).not.toHaveBeenCalled()

    a.set('b')
    expect(fn).toHaveBeenCalledTimes(1)
    expect(fn).toHaveBeenLastCalledWith('b', 'a')

    a.set('c')
    expect(fn).toHaveBeenCalledTimes(2)
    expect(fn).toHaveBeenLastCalledWith('c', 'b')

    off()
    a.set('d')
    expect(fn).toHaveBeenCalledTimes(2)
    expect(a.get()).toBe('d')
  })

  it('subscribe 立即回调一次当前值（prev 为 undefined），之后随 set 触发', () => {
    const a = atom(0)
    const fn = vi.fn()
    const off = a.subscribe(fn)
    expect(fn).toHaveBeenCalledTimes(1)
    expect(fn).toHaveBeenLastCalledWith(0)

    a.set(1)
    expect(fn).toHaveBeenCalledTimes(2)
    expect(fn).toHaveBeenLastCalledWith(1, 0)

    off()
    a.set(2)
    expect(fn).toHaveBeenCalledTimes(2)
    expect(a.get()).toBe(2)
  })

  it('set 相同值不触发 listen（Object.is 判等，直接返回）', () => {
    const a = atom(1)
    const fn = vi.fn()
    a.listen(fn)
    a.set(1)
    expect(fn).not.toHaveBeenCalled()

    const n = atom(NaN)
    const nf = vi.fn()
    n.listen(nf)
    n.set(NaN)
    expect(nf).not.toHaveBeenCalled()

    const o = atom({ v: 1 })
    const of = vi.fn()
    o.listen(of)
    o.set({ v: 1 })
    expect(of).toHaveBeenCalledTimes(1)
  })

  it('set 视为不同的值（+0 / -0）照常触发', () => {
    const a = atom(0)
    const fn = vi.fn()
    a.listen(fn)
    a.set(-0)
    expect(fn).toHaveBeenCalledTimes(1)
    expect(fn).toHaveBeenLastCalledWith(-0, 0)
  })

  it('直接写 .value 不通知 listen（通知只走 set()）', () => {
    const a = atom(1)
    const fn = vi.fn()
    a.listen(fn)
    a.value = 2
    expect(a.get()).toBe(2)
    expect(fn).not.toHaveBeenCalled()
  })
})

describe('reactiveAtom / Vue 响应式', () => {
  it('computed 派生值随 atom 变化', async () => {
    const a = atom(1)
    const double = vueComputed(() => a.value * 2)
    expect(double.value).toBe(2)

    a.set(2)
    await nextTick()
    expect(double.value).toBe(4)
  })

  it('watch 收到新值与旧值', async () => {
    const a = atom('x')
    const fn = vi.fn()
    const stop = watch(a, fn)
    a.set('y')
    await nextTick()
    expect(fn).toHaveBeenCalledTimes(1)
    expect(fn.mock.calls[0][0]).toBe('y')
    expect(fn.mock.calls[0][1]).toBe('x')
    stop()
  })

  it('flush: sync 的 watch 在 set 时同步触发', () => {
    const a = atom(1)
    const fn = vi.fn()
    const stop = watch(a, fn, { flush: 'sync' })
    a.set(2)
    expect(fn).toHaveBeenCalledTimes(1)
    expect(fn.mock.calls[0][0]).toBe(2)
    stop()
  })

  it('watchEffect 依赖变化时重跑', async () => {
    const a = atom(1)
    const seen: number[] = []
    const stop = watchEffect(() => {
      seen.push(a.value)
    })
    expect(seen).toEqual([1])

    a.set(2)
    await nextTick()
    expect(seen).toEqual([1, 2])
    stop()
  })
})

describe('reactiveAtom / computed', () => {
  it('派生值随源 atom 变化，get() 与 .value 一致', () => {
    const a = atom(2)
    const c = computed(a, (v) => v * 10)
    expect(c.get()).toBe(20)
    expect(c.value).toBe(20)

    a.set(3)
    expect(c.get()).toBe(30)
    expect(c.value).toBe(30)
  })

  it('listen 只在源变化后同步触发；subscribe 先立即回调一次', () => {
    const a = atom(1)
    const c = computed(a, (v) => v + 1)

    const l = vi.fn()
    const offL = c.listen(l)
    expect(l).not.toHaveBeenCalled()
    a.set(5)
    expect(l).toHaveBeenCalledTimes(1)
    expect(l).toHaveBeenLastCalledWith(6, 2)
    offL()

    const s = vi.fn()
    const offS = c.subscribe(s)
    expect(s).toHaveBeenCalledTimes(1)
    expect(s).toHaveBeenLastCalledWith(6)
    a.set(7)
    expect(s).toHaveBeenCalledTimes(2)
    expect(s).toHaveBeenLastCalledWith(8, 6)

    offS()
    a.set(9)
    expect(s).toHaveBeenCalledTimes(2)
    expect(c.get()).toBe(10)
  })
})

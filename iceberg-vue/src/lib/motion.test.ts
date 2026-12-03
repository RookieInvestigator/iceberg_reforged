import { describe, expect, it, beforeEach } from 'vitest'
import { reducedMotion as siteReducedMotionAtom } from './settingsStore'
// 模块级导入：motion.ts 的侧效应（订阅站点开关 + 写 data-motion）在此安装一次
import { prefersReducedMotion, reducedMotion } from './motion'

/**
 * 动效偏好的单一来源：`data-motion` 只由 lib/motion.ts 写入，
 * 取值 = 系统偏好 ∪ 站点开关。这里验证站点开关这一侧
 * （系统侧由 vueuse 订阅，测试环境恒为 no-preference）。
 */
describe('motion · 站点级减弱动效开关', () => {
  beforeEach(() => {
    siteReducedMotionAtom.set(false)
  })

  it('开关打开后 <html> 上是 reduce，关闭后回到 auto', () => {
    expect(prefersReducedMotion()).toBe(false)
    expect(reducedMotion.value).toBe(false)

    siteReducedMotionAtom.set(true)
    expect(prefersReducedMotion()).toBe(true)
    expect(reducedMotion.value).toBe(true)
    expect(document.documentElement.getAttribute('data-motion')).toBe('reduce')

    siteReducedMotionAtom.set(false)
    expect(prefersReducedMotion()).toBe(false)
    expect(document.documentElement.getAttribute('data-motion')).toBe('auto')
  })

  it('快照读取与响应式读取始终一致（命令式代码与模板口径统一）', () => {
    siteReducedMotionAtom.set(true)
    expect(prefersReducedMotion()).toBe(reducedMotion.value)
    siteReducedMotionAtom.set(false)
    expect(prefersReducedMotion()).toBe(reducedMotion.value)
  })
})

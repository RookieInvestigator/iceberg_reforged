import { describe, expect, it } from 'vitest'
import { SONAR_RANGE, pickSonarTarget, sonarDistanceMeters, type SonarNode } from './sonar'

const node = (id: string, x: number, y: number, z: number): SonarNode => ({ id, title: `T-${id}`, x, y, z })

describe('sonar（声呐目标选取）', () => {
  const nodes: SonarNode[] = [
    node('far', 300, -100, 0),
    node('near', 100, -100, 0),
    node('mid', 150, -90, 20),
    node('surface', 40, 10, 0),
  ]

  it('量程内取最近的一个', () => {
    const hit = pickSonarTarget(nodes, 0, -100, 0)
    expect(hit?.node.id).toBe('near')
    expect(hit?.distance).toBeCloseTo(100, 6)
  })

  it('量程外返回 null（界面据此禁用声呐按钮）', () => {
    expect(pickSonarTarget(nodes, -2000, -100, 0)).toBeNull()
    expect(pickSonarTarget([], 0, 0, 0)).toBeNull()
  })

  it('距离恰好等于量程边界时仍可锁定', () => {
    const hit = pickSonarTarget([node('edge', SONAR_RANGE, 0, 0)], 0, 0, 0)
    expect(hit?.node.id).toBe('edge')
    expect(pickSonarTarget([node('out', SONAR_RANGE + 1, 0, 0)], 0, 0, 0)).toBeNull()
  })

  it('自定义量程生效', () => {
    expect(pickSonarTarget(nodes, 0, -100, 0, 120)?.node.id).toBe('near')
    expect(pickSonarTarget(nodes, 0, -100, 0, 90)).toBeNull()
  })

  it('调用方按介质过滤后只在水下节点里选（dive 的实际用法）', () => {
    const underwater = nodes.filter((n) => n.y < 0)
    const hit = pickSonarTarget(underwater, 40, 0, 0)
    // 最近的原始节点是水面之上的 surface，过滤后落到水下节点
    expect(hit?.node.id).toBe('near')
  })

  it('表显距离换算：1 单位 = 2 米，最小 1 米', () => {
    expect(sonarDistanceMeters(0)).toBe(1)
    expect(sonarDistanceMeters(0.2)).toBe(1)
    expect(sonarDistanceMeters(50)).toBe(100)
  })
})

/**
 * 声呐目标选取（纯逻辑）：dive 模式下「靠近 / 声呐锁定」的唯一判定入口。
 *
 * 只认距离最近的、且在声呐量程内的水下节点；量程外一律返回 null
 * （界面层据此禁用声呐按钮）。不依赖 three / DOM，可直接单测。
 */

export interface SonarNode {
  id: string
  title: string
  x: number
  y: number
  z: number
}

export interface SonarContact {
  node: SonarNode
  distance: number
}

/** 声呐量程（世界单位） */
export const SONAR_RANGE = 130

/**
 * 在量程内选取最近的节点。
 * @param nodes 候选节点（调用方负责按介质过滤，例如只要水下的）
 */
export function pickSonarTarget(
  nodes: readonly SonarNode[],
  x: number,
  y: number,
  z: number,
  range = SONAR_RANGE,
): SonarContact | null {
  let best: SonarNode | null = null
  let bestDist = Infinity
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i]
    const dx = n.x - x
    const dy = n.y - y
    const dz = n.z - z
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz)
    if (d <= range && d < bestDist) {
      bestDist = d
      best = n
    }
  }
  return best ? { node: best, distance: bestDist } : null
}

/** 表显距离（米）：世界单位 → 米，与 HUD 的深度刻度同一比例（1 单位 = 2 米） */
export function sonarDistanceMeters(distance: number): number {
  return Math.max(1, Math.round(distance * 2))
}

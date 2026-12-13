export interface StageShardCandidate {
  id: string
  x: number
  y: number
  isFocal: boolean
}

export type StageDirection = 'left' | 'right' | 'up' | 'down' | 'next' | 'prev'

const DIR_VECTORS: Record<'left' | 'right' | 'up' | 'down', readonly [number, number]> = {
  left: [-1, 0],
  right: [1, 0],
  up: [0, -1],
  down: [0, 1],
}

/**
 * 第二幕（碎裂舞台）碎片键盘导航选择：
 * - 'left' / 'right' / 'up' / 'down'：基于屏幕投影坐标沿方向锥选择最邻近的目标碎片；
 * - 'next' / 'prev'：以中心碎片为起点，按顺时针方位顺序循环切换舞台全部可见碎片。
 */
export function pickNextStageShard(
  shards: readonly StageShardCandidate[],
  currentId: string | null,
  dir: StageDirection,
): string | null {
  if (!shards.length) return null
  const focal = shards.find((s) => s.isFocal) ?? shards[0]

  if (dir === 'next' || dir === 'prev') {
    const neighbors = shards
      .filter((s) => s.id !== focal.id)
      .slice()
      .sort(
        (a, b) =>
          Math.atan2(a.y - focal.y, a.x - focal.x) - Math.atan2(b.y - focal.y, b.x - focal.x),
      )
    const ring = [focal, ...neighbors]
    const idx = currentId ? ring.findIndex((s) => s.id === currentId) : 0
    const safeIdx = idx >= 0 ? idx : 0
    const delta = dir === 'next' ? 1 : -1
    const nextIdx = (safeIdx + delta + ring.length) % ring.length
    return ring[nextIdx].id
  }

  const origin = (currentId ? shards.find((s) => s.id === currentId) : undefined) ?? focal
  const [dx, dy] = DIR_VECTORS[dir]

  let bestId: string | null = null
  let bestScore = Infinity

  for (let i = 0; i < shards.length; i++) {
    const candidate = shards[i]
    if (candidate.id === origin.id) continue
    const vx = candidate.x - origin.x
    const vy = candidate.y - origin.y
    const dist = Math.hypot(vx, vy)
    if (dist < 1e-3) continue

    const along = (vx * dx + vy * dy) / dist
    if (along <= 0.22) continue

    const perp = Math.abs(vx * -dy + vy * dx)
    const score = dist * (1 + (1 - along) * 1.45) + perp * 0.45
    if (score < bestScore) {
      bestScore = score
      bestId = candidate.id
    }
  }

  return bestId
}

export function isEditableKeyboardTarget(target: EventTarget | null): boolean {
  if (!target || typeof (target as HTMLElement).tagName !== 'string') return false
  const el = target as HTMLElement
  const tag = el.tagName.toUpperCase()
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
  return Boolean(el.isContentEditable)
}

export function isInteractiveElement(target: EventTarget | null): boolean {
  if (!target || typeof (target as HTMLElement).closest !== 'function') return false
  const el = target as HTMLElement
  return Boolean(
    el.closest('a[href], button, summary, [role="button"], [role="link"], input, textarea, select, [contenteditable="true"]'),
  )
}

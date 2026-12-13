import * as THREE from 'three'
import type { BergNode } from './bergGraph'

/**
 * 词条拾取（屏幕空间）。
 * 支持通过 `isVisible` 过滤非活跃层级标点，避免隐藏节点被误悬停或误点击。
 */

export interface PickOptions {
  radiusPx: number
  occluders?: readonly THREE.Object3D[]
  raycaster?: THREE.Raycaster
  isVisible?: (index: number) => boolean
}

export interface PickHit {
  index: number
  distancePx: number
  depth: number
}

const worldPos = new THREE.Vector3()
const projected = new THREE.Vector3()
const viewPos = new THREE.Vector3()
const fallbackRaycaster = new THREE.Raycaster()
const intersections: THREE.Intersection[] = []
const hit: PickHit = { index: -1, distancePx: 0, depth: 0 }

export function pickNode(
  nodes: readonly BergNode[],
  camera: THREE.Camera,
  mouseNdc: THREE.Vector2,
  rect: { width: number; height: number },
  opts: PickOptions,
): number {
  const width = Math.max(1, rect.width)
  const height = Math.max(1, rect.height)
  const sx = (mouseNdc.x * 0.5 + 0.5) * width
  const sy = (-mouseNdc.y * 0.5 + 0.5) * height
  const tieDistance = 1.5

  camera.updateMatrixWorld()

  let occluderDistance = Infinity
  if (opts.occluders && opts.occluders.length > 0) {
    const raycaster = opts.raycaster ?? fallbackRaycaster
    intersections.length = 0
    raycaster.setFromCamera(mouseNdc, camera)
    raycaster.intersectObjects(opts.occluders as THREE.Object3D[], false, intersections)
    for (let i = 0; i < intersections.length; i++) {
      if (intersections[i].distance < occluderDistance) occluderDistance = intersections[i].distance
    }
  }

  let best = -1
  let bestDistance = Infinity
  let bestDepth = Infinity

  for (let i = 0; i < nodes.length; i++) {
    if (opts.isVisible && !opts.isVisible(i)) continue
    const nd = nodes[i]
    worldPos.set(nd.x, nd.y, nd.z)
    viewPos.copy(worldPos).applyMatrix4(camera.matrixWorldInverse)
    if (viewPos.z >= -0.01) continue
    const depth = -viewPos.z

    projected.copy(worldPos).project(camera)
    if (projected.z < -1 || projected.z > 1) continue

    const cx = (projected.x * 0.5 + 0.5) * width
    const cy = (-projected.y * 0.5 + 0.5) * height
    const distance = Math.hypot(sx - cx, sy - cy)
    if (distance > opts.radiusPx + 2.4 + nd.w * 2.2) continue

    if (depth > occluderDistance + 6) continue

    const closer = distance < bestDistance - tieDistance
    const tie = Math.abs(distance - bestDistance) <= tieDistance
    if (closer || (tie && depth < bestDepth)) {
      bestDistance = distance
      bestDepth = depth
      best = i
      hit.index = i
      hit.distancePx = distance
      hit.depth = depth
    }
  }

  return best
}

export function lastPickHit(): Readonly<PickHit> {
  return hit
}

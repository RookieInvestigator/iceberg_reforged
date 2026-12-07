import * as THREE from 'three'
import type { BergNode } from './bergGraph'

/**
 * 词条拾取（屏幕空间）。
 *
 * 节点是 2–5px 的光点，几何射线几乎不可能命中；因此拾取改成「投影到屏幕 + 像素距离阈值」：
 * 命中半径 = 光点半径 + 可点余量。多个候选重叠时取**像素距离最近**的，
 * 仅在几乎等距时按相机深度消歧；被冰体挡住的节点直接忽略
 * （点在冰体上不该穿过去选中背后的词条）。
 *
 * 零分配：所有中间向量都是模块级复用；`PickHit` 复用同一个对象（调用方即用即弃）。
 */

export interface PickOptions {
  /** 命中半径（px，不含光点自身半径） */
  radiusPx: number
  /** 遮挡体（冰体网格）：命中点之前先撞到它们就算被挡住 */
  occluders?: readonly THREE.Object3D[]
  raycaster?: THREE.Raycaster
}

export interface PickHit {
  /** 节点在 nodes 里的序号 */
  index: number
  /** 指针到节点中心的屏幕距离（px） */
  distancePx: number
  /** 相机空间深度 */
  depth: number
}

const worldPos = new THREE.Vector3()
const projected = new THREE.Vector3()
const viewPos = new THREE.Vector3()
const fallbackRaycaster = new THREE.Raycaster()
const intersections: THREE.Intersection[] = []
const hit: PickHit = { index: -1, distancePx: 0, depth: 0 }

/**
 * 拾取最接近指针的词条节点。
 * @param mouseNdc 指针的 NDC 坐标（-1..1）
 * @param rect 画布尺寸（px）
 * @returns 命中的节点序号；未命中返回 -1（返回值而非对象：调用方不需要持有可变对象）
 */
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

  // 遮挡：指针射线先撞到冰体的话，记录它的距离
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
    // 命中半径随光点大小略放宽（枢纽光点更大）
    if (distance > opts.radiusPx + 2.2 + nd.w * 2.2) continue

    // 被冰体挡住：留一点余量，避免贴脸的节点被误判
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

/** 最近一次命中的详情（配合 pickNode 使用；下一次调用会覆盖） */
export function lastPickHit(): Readonly<PickHit> {
  return hit
}

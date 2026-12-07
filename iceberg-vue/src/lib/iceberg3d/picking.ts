import * as THREE from 'three'
import type { IcebergItem } from '../data'

/**
 * 词条拾取（屏幕空间）。
 *
 * 新视觉里节点是 2–4px 的实心圆点，几何射线几乎不可能命中；因此拾取改成
 * 「投影到屏幕 + 像素距离阈值」：命中半径 = 圆点半径 + 可点余量（桌面 ~14px / 触屏 ~24px）。
 * 多个候选重叠时取**像素距离最近**的，仅在几乎等距时按相机深度消歧；
 * 被冰体挡住的节点直接忽略（点在冰体上不该穿过去选中背后的词条）。
 *
 * 零分配：所有中间向量与候选数组都是模块级复用。
 */

export interface NodeLayer {
  items: IcebergItem[]
  /** 节点所在分组（挂在冰体组下，随冰体一起变换） */
  group: THREE.Group
  /** 基准位置（分组局部坐标），3 个一组 */
  positions: Float32Array
  /** 当前磁性吸附位移（分组局部坐标），3 个一组 */
  pulls: Float32Array
  baseScales: number[]
  newFlags: boolean[]
  tierIndex: number
}

export interface PickHit {
  layer: NodeLayer
  /** 层内序号 */
  id: number
  /** 指针到节点中心的屏幕距离（px） */
  distancePx: number
  /** 相机空间深度 */
  depth: number
}

export interface PickOptions {
  /** 命中半径（px，不含圆点自身半径） */
  radiusPx: number
  /** 圆点半径（px） */
  dotPx?: number
  /** 遮挡体（冰体网格）：命中点之前先撞到它们就算被挡住 */
  occluders?: readonly THREE.Object3D[]
  raycaster?: THREE.Raycaster
}

const worldPos = new THREE.Vector3()
const cameraPos = new THREE.Vector3()
const projected = new THREE.Vector3()
const viewPos = new THREE.Vector3()
const fallbackRaycaster = new THREE.Raycaster()
const intersections: THREE.Intersection[] = []

/**
 * 拾取最接近指针的词条节点。
 * @param mouseNdc 指针的 NDC 坐标（-1..1）
 * @param rect 画布尺寸（px）
 */
export function pickNode(
  layers: readonly NodeLayer[],
  camera: THREE.Camera,
  mouseNdc: THREE.Vector2,
  rect: { width: number; height: number },
  opts: PickOptions,
): PickHit | null {
  const width = Math.max(1, rect.width)
  const height = Math.max(1, rect.height)
  const sx = (mouseNdc.x * 0.5 + 0.5) * width
  const sy = (-mouseNdc.y * 0.5 + 0.5) * height
  const hitRadius = opts.radiusPx + (opts.dotPx ?? 2.2)
  const tieDistance = 1.5

  camera.updateMatrixWorld()
  cameraPos.setFromMatrixPosition(camera.matrixWorld)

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

  let best: PickHit | null = null
  let bestDistance = Infinity
  let bestDepth = Infinity

  for (let l = 0; l < layers.length; l++) {
    const layer = layers[l]
    layer.group.updateWorldMatrix(true, false)
    const positions = layer.positions
    const pulls = layer.pulls
    const count = layer.items.length

    for (let i = 0; i < count; i++) {
      const base = i * 3
      worldPos.set(
        positions[base] + pulls[base],
        positions[base + 1] + pulls[base + 1],
        positions[base + 2] + pulls[base + 2],
      )
      worldPos.applyMatrix4(layer.group.matrixWorld)

      viewPos.copy(worldPos).applyMatrix4(camera.matrixWorldInverse)
      if (viewPos.z >= -0.01) continue
      const depth = -viewPos.z

      projected.copy(worldPos).project(camera)
      if (projected.z < -1 || projected.z > 1) continue

      const cx = (projected.x * 0.5 + 0.5) * width
      const cy = (-projected.y * 0.5 + 0.5) * height
      const distance = Math.hypot(sx - cx, sy - cy)
      if (distance > hitRadius) continue

      // 被冰体挡住：留一点余量，避免贴脸的节点被误判
      if (depth > occluderDistance + 6) continue

      const closer = distance < bestDistance - tieDistance
      const tie = Math.abs(distance - bestDistance) <= tieDistance
      if (closer || (tie && depth < bestDepth)) {
        bestDistance = distance
        bestDepth = depth
        best = { layer, id: i, distancePx: distance, depth }
      }
    }
  }

  return best
}

/** 节点世界坐标（可传入 target 复用，避免热路径分配） */
export function getNodeWorldPos(
  layer: NodeLayer,
  id: number,
  target: THREE.Vector3 = new THREE.Vector3(),
): THREE.Vector3 {
  const base = id * 3
  return target
    .set(
      layer.positions[base] + layer.pulls[base],
      layer.positions[base + 1] + layer.pulls[base + 1],
      layer.positions[base + 2] + layer.pulls[base + 2],
    )
    .applyMatrix4(layer.group.matrixWorld)
}

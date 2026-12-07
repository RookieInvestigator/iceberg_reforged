import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { pickNode, type PickOptions } from './picking'
import type { BergNode } from './bergGraph'

const node = (id: string, x: number, y: number, z: number, w = 0): BergNode => ({ id, x, y, z, w })

function makeCamera(): THREE.PerspectiveCamera {
  const camera = new THREE.PerspectiveCamera(38, 1, 1, 2400)
  camera.position.set(0, 0, 300)
  camera.lookAt(0, 0, 0)
  camera.updateMatrixWorld()
  camera.updateProjectionMatrix()
  return camera
}

const RECT = { width: 1000, height: 1000 }
const OPTS: PickOptions = { radiusPx: 12 }

describe('picking（屏幕空间节点拾取）', () => {
  it('指针落在命中半径内时选中最近的节点', () => {
    const camera = makeCamera()
    const nodes = [node('a', 0, 0, 0), node('b', 40, 0, 0)]
    expect(pickNode(nodes, camera, new THREE.Vector2(0.01, 0), RECT, OPTS)).toBe(0)
  })

  it('超出命中半径返回 -1', () => {
    const camera = makeCamera()
    const nodes = [node('a', 0, 0, 0)]
    expect(pickNode(nodes, camera, new THREE.Vector2(0.6, 0.6), RECT, OPTS)).toBe(-1)
    expect(pickNode([], camera, new THREE.Vector2(0, 0), RECT, OPTS)).toBe(-1)
  })

  it('两个节点几乎等距时按深度消歧（取更近的）', () => {
    const camera = makeCamera()
    // 屏幕上几乎重合：远处一个、近处一个
    const nodes = [node('far', 0, 0, -200), node('near', 0, 0, 100)]
    expect(pickNode(nodes, camera, new THREE.Vector2(0, 0), RECT, OPTS)).toBe(1)
  })

  it('关联度高的节点命中半径更大（枢纽更好点）', () => {
    const camera = makeCamera()
    // 两个节点屏幕位置相同（都在视线正前方），深度不同；权重高的在更远处
    const nodes = [node('small', 0, 0, 100, 0), node('hub', 0, 0, 0, 1)]
    // 指针离中心 7px：小节点够不着（命中半径 4 + 2.2 = 6.2px），枢纽够得着（4 + 2.2 + 2.2 = 8.4px）
    const ndc = new THREE.Vector2(0.014, 0)
    expect(pickNode(nodes, camera, ndc, RECT, { radiusPx: 4 })).toBe(1)
    // 换成权重为 0 的同位置节点，就点不到了
    const plain = [node('a', 0, 0, 100, 0), node('b', 0, 0, 0, 0)]
    expect(pickNode(plain, camera, ndc, RECT, { radiusPx: 4 })).toBe(-1)
  })

  it('被冰体挡住的节点不参与拾取（点在冰体上不会穿过去选中背后词条）', () => {
    const camera = makeCamera()
    const nodes = [node('behind', 0, 0, 0)]
    const wall = new THREE.Mesh(new THREE.PlaneGeometry(400, 400), new THREE.MeshBasicMaterial())
    wall.position.set(0, 0, 120)
    wall.updateMatrixWorld()

    expect(pickNode(nodes, camera, new THREE.Vector2(0, 0), RECT, { ...OPTS, occluders: [wall] })).toBe(-1)
    expect(pickNode(nodes, camera, new THREE.Vector2(0, 0), RECT, OPTS)).toBe(0)
  })

  it('相机背后的节点不参与拾取', () => {
    const camera = makeCamera()
    const nodes = [node('behind-camera', 0, 0, 400)]
    expect(pickNode(nodes, camera, new THREE.Vector2(0, 0), RECT, OPTS)).toBe(-1)
  })
})

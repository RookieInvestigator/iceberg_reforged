import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { getNodeWorldPos, pickNode, type NodeLayer } from './picking'

const item = (id: string) => ({ id, title: id }) as never

function makeLayer(points: Array<[number, number, number]>, group = new THREE.Group()): NodeLayer {
  const positions = new Float32Array(points.length * 3)
  points.forEach((p, i) => {
    positions[i * 3] = p[0]
    positions[i * 3 + 1] = p[1]
    positions[i * 3 + 2] = p[2]
  })
  return {
    items: points.map((_, i) => item(`n${i}`)),
    group,
    positions,
    pulls: new Float32Array(points.length * 3),
    baseScales: points.map(() => 1),
    newFlags: points.map(() => false),
    tierIndex: 0,
  }
}

function makeCamera(): THREE.PerspectiveCamera {
  const camera = new THREE.PerspectiveCamera(45, 1, 1, 2600)
  camera.position.set(0, 0, 300)
  camera.lookAt(0, 0, 0)
  camera.updateMatrixWorld()
  camera.updateProjectionMatrix()
  return camera
}

const RECT = { width: 1000, height: 1000 }

describe('picking（屏幕空间节点拾取）', () => {
  it('指针落在命中半径内时选中最近的节点', () => {
    const camera = makeCamera()
    const layer = makeLayer([
      [0, 0, 0],
      [40, 0, 0],
    ])
    const hit = pickNode([layer], camera, new THREE.Vector2(0.01, 0), RECT, { radiusPx: 13 })
    expect(hit).not.toBeNull()
    expect(hit?.id).toBe(0)
    expect(hit?.layer).toBe(layer)
  })

  it('超出命中半径返回 null', () => {
    const camera = makeCamera()
    const layer = makeLayer([[0, 0, 0]])
    expect(pickNode([layer], camera, new THREE.Vector2(0.6, 0.6), RECT, { radiusPx: 13 })).toBeNull()
    expect(pickNode([], camera, new THREE.Vector2(0, 0), RECT, { radiusPx: 13 })).toBeNull()
  })

  it('两个节点几乎等距时按深度消歧（取更近的）', () => {
    const camera = makeCamera()
    // 屏幕上几乎重合：远处一个、近处一个
    const layer = makeLayer([
      [0, 0, -200],
      [0, 0, 100],
    ])
    const hit = pickNode([layer], camera, new THREE.Vector2(0, 0), RECT, { radiusPx: 13 })
    expect(hit?.id).toBe(1)
    expect(hit?.depth).toBeLessThan(220)
  })

  it('磁性吸附位移参与投影（节点被拉向指针后仍可拾取）', () => {
    const camera = makeCamera()
    const layer = makeLayer([[0, 0, 0]])
    layer.pulls[0] = 30
    // 30 单位在深度 300、fov 45 的画面里约等于 NDC x = 0.24
    const pulled = pickNode([layer], camera, new THREE.Vector2(0.24, 0), RECT, { radiusPx: 13 })
    expect(pulled?.id).toBe(0)
    // 原来的位置（没有位移）已经点不到了
    expect(pickNode([layer], camera, new THREE.Vector2(0, 0), RECT, { radiusPx: 13 })).toBeNull()
  })

  it('被冰体挡住的节点不参与拾取（点在冰体上不会穿过去选中背后词条）', () => {
    const camera = makeCamera()
    const layer = makeLayer([[0, 0, 0]])
    const wall = new THREE.Mesh(new THREE.PlaneGeometry(400, 400), new THREE.MeshBasicMaterial())
    wall.position.set(0, 0, 120)
    wall.updateMatrixWorld()

    const blocked = pickNode([layer], camera, new THREE.Vector2(0, 0), RECT, {
      radiusPx: 13,
      occluders: [wall],
    })
    expect(blocked).toBeNull()

    const visible = pickNode([layer], camera, new THREE.Vector2(0, 0), RECT, { radiusPx: 13 })
    expect(visible?.id).toBe(0)
  })

  it('分组变换参与拾取与世界坐标', () => {
    const camera = makeCamera()
    const group = new THREE.Group()
    group.position.set(0, 0, -100)
    group.updateMatrixWorld()
    const layer = makeLayer([[0, 0, 0]], group)

    const world = getNodeWorldPos(layer, 0)
    expect(world.z).toBeCloseTo(-100, 6)

    const hit = pickNode([layer], camera, new THREE.Vector2(0, 0), RECT, { radiusPx: 13 })
    expect(hit?.id).toBe(0)
  })
})

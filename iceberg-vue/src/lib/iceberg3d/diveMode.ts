import * as THREE from 'three'
import type { IcebergData, IcebergItem } from '../data'
import { NEW_MARK_WINDOW_DAYS } from '../filterStore'
import {
  BERG_TIP_Y,
  BERG_TOP_RADIUS,
  DIVE_FLOOR_Y,
  DIVE_TIER_COUNT,
  DIVE_WORLD_RADIUS,
  bergRadiusAt,
  depthMeters,
  nodePosition,
  tierAtY,
} from './diveLayout'
import { createGemMaterial, createIceMaterial } from './materials'
import { fbm, mulberry32, ValueNoise3D } from './prng'

export interface DiveHud {
  depthM: number
  tierIndex: number
  speedKn: number
  sonarTitle: string | null
  sonarDistM: number | null
}

export interface DiveFocus {
  item: IcebergItem
  tierColor: number
}

export interface DiveModeOptions {
  data: IcebergData
  reducedMotion: boolean
  envMap: THREE.Texture | null
  width: number
  height: number
  onFocusChange: (focus: DiveFocus | null) => void
  onHud: (hud: DiveHud) => void
}

interface DiveNodeRecord {
  item: IcebergItem
  tierIndex: number
  pos: THREE.Vector3
  scale: number
  color: number
  brightColor: number
  isNew: boolean
  geoIdx: number
  localIdx: number
}

interface FlightTarget {
  pos: THREE.Vector3
  look: THREE.Vector3
}

function desaturateHex(hex: number): number {
  const r = ((hex >> 16) & 0xff) / 255
  const g = ((hex >> 8) & 0xff) / 255
  const b = (hex & 0xff) / 255
  const dr = Math.round((r * 0.28 + 0.72 * 0.85) * 255)
  const dg = Math.round((g * 0.28 + 0.72 * 0.9) * 255)
  const db = Math.round((b * 0.28 + 0.72 * 0.96) * 255)
  return (dr << 16) | (dg << 8) | db
}

export class DiveModeController {
  readonly scene: THREE.Scene
  readonly camera: THREE.PerspectiveCamera
  readonly input = { thrust: 0, yaw: 0, vertical: 0 }

  private data: IcebergData
  private reducedMotion: boolean
  private onFocusChange: (focus: DiveFocus | null) => void
  private onHud: (hud: DiveHud) => void

  private nodes: DiveNodeRecord[] = []
  private nodeById = new Map<string, DiveNodeRecord>()
  private gemMeshes: THREE.InstancedMesh[] = []
  private trackedGeos: THREE.BufferGeometry[] = []
  private trackedMats: THREE.Material[] = []

  private yawAngle = 0
  private subPos = new THREE.Vector3(0, -18, 220)
  private velocity = new THREE.Vector3()
  private lookDir = new THREE.Vector3()
  private targetLookPos = new THREE.Vector3()
  private currentLookPos = new THREE.Vector3(0, -24, 0)

  private flight: FlightTarget | null = null
  private focusedNode: DiveNodeRecord | null = null
  private hoveredNode: DiveNodeRecord | null = null
  private nearestNode: DiveNodeRecord | null = null

  private raycaster = new THREE.Raycaster()
  private hoverNdc: THREE.Vector2 | null = null
  private scratchColor = new THREE.Color()
  private scratchForward = new THREE.Vector3()
  private marineSnow: THREE.Points | null = null
  private hudElapsed = 0

  constructor(opts: DiveModeOptions) {
    this.data = opts.data
    this.reducedMotion = opts.reducedMotion
    this.onFocusChange = opts.onFocusChange
    this.onHud = opts.onHud

    this.scene = new THREE.Scene()
    this.scene.fog = new THREE.FogExp2(0x020d18, 0.0042)
    if (opts.envMap) {
      this.scene.environment = opts.envMap
    }

    this.camera = new THREE.PerspectiveCamera(
      58,
      Math.max(1, opts.width) / Math.max(1, opts.height),
      0.5,
      900,
    )
    this.camera.position.copy(this.subPos)

    this.scene.add(new THREE.AmbientLight(0x0a2e4d, 1.3))
    const surfaceLight = new THREE.DirectionalLight(0x88c8f2, 1.8)
    surfaceLight.position.set(60, 180, 90)
    this.scene.add(surfaceLight)
    const rimLight = new THREE.DirectionalLight(0xff8e47, 0.65)
    rimLight.position.set(-120, -160, -90)
    this.scene.add(rimLight)

    this.buildUnderwaterBerg()
    this.buildNodes()
    this.buildMarineSnow()
    this.updateCameraInstant()
    this.emitHud()
  }

  private buildUnderwaterBerg(): void {
    const noise = new ValueNoise3D(20260901)
    const height = -BERG_TIP_Y
    const geo = new THREE.ConeGeometry(BERG_TOP_RADIUS, height, 28, 16, false)
    geo.rotateX(Math.PI)
    geo.translate(0, BERG_TIP_Y / 2, 0)

    const pos = geo.attributes.position
    const v = new THREE.Vector3()
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i)
      const n = fbm(noise, v.x * 0.015, v.y * 0.012, v.z * 0.015, 3) * 0.14
      v.x *= 1 + n
      v.z *= 1 + n
      pos.setXYZ(i, v.x, v.y, v.z)
    }
    geo.computeVertexNormals()

    const colors = new Float32Array(pos.count * 3)
    const cTop = new THREE.Color(0x9bc8eb)
    const cMid = new THREE.Color(0x094e87)
    const cTip = new THREE.Color(0x020810)
    const tmp = new THREE.Color()
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i)
      const k = Math.min(1, Math.max(0, 1 - -y / height))
      if (k < 0.5) tmp.copy(cTip).lerp(cMid, k * 2)
      else tmp.copy(cMid).lerp(cTop, (k - 0.5) * 2)
      colors[i * 3] = tmp.r
      colors[i * 3 + 1] = tmp.g
      colors[i * 3 + 2] = tmp.b
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3))

    const iceMat = createIceMaterial()
    const mesh = new THREE.Mesh(geo, iceMat)
    this.trackedGeos.push(geo)
    this.trackedMats.push(iceMat)
    this.scene.add(mesh)

    // Sea surface disc at y=0
    const surfGeo = new THREE.CircleGeometry(DIVE_WORLD_RADIUS, 48)
    surfGeo.rotateX(Math.PI / 2)
    const surfMat = new THREE.MeshBasicMaterial({
      color: 0x0b3659,
      transparent: true,
      opacity: 0.28,
      side: THREE.DoubleSide,
      depthWrite: false,
    })
    const surf = new THREE.Mesh(surfGeo, surfMat)
    this.trackedGeos.push(surfGeo)
    this.trackedMats.push(surfMat)
    this.scene.add(surf)
  }

  private buildNodes(): void {
    const tierOrder = this.data.tierOrder || Object.keys(this.data.tiers)
    const allItems: Array<{ item: IcebergItem; tierIndex: number }> = []
    tierOrder.forEach((tierName, ti) => {
      const tierIdx = Math.min(ti, DIVE_TIER_COUNT - 1)
      for (const item of this.data.tiers[tierName] || []) {
        allItems.push({ item, tierIndex: tierIdx })
      }
    })
    if (allItems.length === 0) return

    const geos = [
      new THREE.OctahedronGeometry(2.1, 0),
      new THREE.DodecahedronGeometry(2.1, 0),
      new THREE.IcosahedronGeometry(2.1, 0),
    ]
    const gemMat = createGemMaterial()
    gemMat.fog = true
    this.trackedGeos.push(...geos)
    this.trackedMats.push(gemMat)

    const catHexMap: Record<string, { muted: number; bright: number }> = {}
    for (const [cat, hexStr] of Object.entries(this.data.categoryColors || {})) {
      const bright = parseInt(hexStr.replace('#', ''), 16) || 0xffffff
      catHexMap[cat] = { muted: desaturateHex(bright), bright }
    }

    const total = allItems.length
    this.gemMeshes = geos.map((g) => {
      const m = new THREE.InstancedMesh(g, gemMat, total)
      this.scene.add(m)
      return m
    })

    const geoCounts = [0, 0, 0]
    const dummy = new THREE.Object3D()
    const rng = mulberry32(20260808)
    const newCutoff = Date.now() / 1000 - NEW_MARK_WINDOW_DAYS * 86400

    allItems.forEach(({ item, tierIndex }, i) => {
      const p = nodePosition(item.id, tierIndex)
      const isNew = (item.modifiedAt || 0) >= newCutoff
      const palette = catHexMap[item.category]
      const color = palette ? (isNew ? palette.bright : palette.muted) : 0xe0efff
      const brightColor = palette?.bright ?? 0xffffff

      const geoIdx = i % 3
      const localIdx = geoCounts[geoIdx]++
      dummy.position.set(p.x, p.y, p.z)
      dummy.rotation.set(rng() * Math.PI, rng() * Math.PI, rng() * Math.PI)
      dummy.scale.setScalar(p.scale)
      dummy.updateMatrix()

      const mesh = this.gemMeshes[geoIdx]!
      mesh.setMatrixAt(localIdx, dummy.matrix)
      this.scratchColor.setHex(color)
      if (isNew) this.scratchColor.addScalar(1)
      mesh.setColorAt(localIdx, this.scratchColor)

      const rec: DiveNodeRecord = {
        item,
        tierIndex,
        pos: new THREE.Vector3(p.x, p.y, p.z),
        scale: p.scale,
        color,
        brightColor,
        isNew,
        geoIdx,
        localIdx,
      }
      this.nodes.push(rec)
      this.nodeById.set(item.id, rec)
    })

    for (let gi = 0; gi < 3; gi++) {
      const mesh = this.gemMeshes[gi]!
      mesh.count = geoCounts[gi]!
      mesh.instanceMatrix.needsUpdate = true
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
      mesh.computeBoundingSphere()
    }
  }

  private buildMarineSnow(): void {
    const count = 420
    const positions = new Float32Array(count * 3)
    const rng = mulberry32(20260919)
    for (let i = 0; i < count; i++) {
      const a = rng() * Math.PI * 2
      const r = 60 + rng() * (DIVE_WORLD_RADIUS - 80)
      positions[i * 3] = Math.cos(a) * r
      positions[i * 3 + 1] = -(rng() * -DIVE_FLOOR_Y)
      positions[i * 3 + 2] = Math.sin(a) * r
    }
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3))
    const mat = new THREE.PointsMaterial({
      color: 0x8dc2eb,
      size: 0.9,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
    })
    this.marineSnow = new THREE.Points(geo, mat)
    this.trackedGeos.push(geo)
    this.trackedMats.push(mat)
    this.scene.add(this.marineSnow)
  }

  private setNodeHighlight(rec: DiveNodeRecord, active: boolean): void {
    const highlighted = active || this.focusedNode === rec
    const mesh = this.gemMeshes[rec.geoIdx]
    if (!mesh) return
    this.scratchColor.setHex(highlighted ? rec.brightColor : rec.color)
    if (highlighted) {
      this.scratchColor.offsetHSL(0, 0.16, 0.05).addScalar(2)
    } else if (rec.isNew) {
      this.scratchColor.addScalar(1)
    }
    mesh.setColorAt(rec.localIdx, this.scratchColor)
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
  }

  private findHitAtNdc(x: number, y: number): DiveNodeRecord | null {
    if (this.gemMeshes.length === 0) return null
    this.raycaster.setFromCamera(new THREE.Vector2(x, y), this.camera)
    let closestDist = Infinity
    let hitRec: DiveNodeRecord | null = null
    const hits: THREE.Intersection[] = []

    for (let gi = 0; gi < this.gemMeshes.length; gi++) {
      hits.length = 0
      const mesh = this.gemMeshes[gi]!
      this.raycaster.intersectObject(mesh, false, hits)
      for (const h of hits) {
        if (h.instanceId === undefined || h.distance >= closestDist) continue
        const rec = this.nodes.find((n) => n.geoIdx === gi && n.localIdx === h.instanceId)
        if (rec) {
          closestDist = h.distance
          hitRec = rec
        }
      }
    }
    return hitRec
  }

  private updateCameraInstant(): void {
    this.scratchForward.set(-Math.sin(this.yawAngle), -0.08, -Math.cos(this.yawAngle)).normalize()
    this.camera.position.copy(this.subPos)
    this.currentLookPos.copy(this.subPos).addScaledVector(this.scratchForward, 40)
    this.camera.lookAt(this.currentLookPos)
  }

  private emitHud(): void {
    let best: DiveNodeRecord | null = null
    let bestDist = Infinity
    for (const n of this.nodes) {
      const d = n.pos.distanceTo(this.subPos)
      if (d < 130 && d < bestDist) {
        bestDist = d
        best = n
      }
    }
    this.nearestNode = best
    this.onHud({
      depthM: depthMeters(this.subPos.y),
      tierIndex: tierAtY(this.subPos.y),
      speedKn: Math.round(this.velocity.length() * 0.6),
      sonarTitle: best ? best.item.title : null,
      sonarDistM: best ? Math.max(1, Math.round(bestDist * 2)) : null,
    })
  }

  update(dt: number): void {
    const stepDt = Math.min(0.1, Math.max(0.001, dt))

    if (this.flight) {
      const lerpFactor = this.reducedMotion ? 1 : 1 - Math.exp(-5.5 * stepDt)
      this.subPos.lerp(this.flight.pos, lerpFactor)
      this.camera.position.copy(this.subPos)
      this.currentLookPos.lerp(this.flight.look, lerpFactor)
      this.camera.lookAt(this.currentLookPos)
      if (this.subPos.distanceTo(this.flight.pos) < 0.25) {
        this.flight = null
      }
    } else {
      const turnRate = 1.55
      this.yawAngle -= this.input.yaw * turnRate * stepDt
      this.scratchForward.set(-Math.sin(this.yawAngle), 0, -Math.cos(this.yawAngle)).normalize()

      const accel = 78
      if (this.input.thrust !== 0) {
        this.velocity.addScaledVector(this.scratchForward, this.input.thrust * accel * stepDt)
      }
      if (this.input.vertical !== 0) {
        this.velocity.y += this.input.vertical * accel * 0.72 * stepDt
      }

      const damping = Math.exp(-3.4 * stepDt)
      this.velocity.multiplyScalar(damping)
      this.subPos.addScaledVector(this.velocity, stepDt)

      // Clamp depth and world bounds + push outside inverted berg cone
      this.subPos.y = Math.min(-4, Math.max(DIVE_FLOOR_Y + 8, this.subPos.y))
      const radial = Math.hypot(this.subPos.x, this.subPos.z)
      const minR = bergRadiusAt(this.subPos.y) + 12
      if (radial < minR && radial > 1e-4) {
        this.subPos.x = (this.subPos.x / radial) * minR
        this.subPos.z = (this.subPos.z / radial) * minR
      } else if (radial > DIVE_WORLD_RADIUS - 20) {
        const cap = DIVE_WORLD_RADIUS - 20
        this.subPos.x = (this.subPos.x / radial) * cap
        this.subPos.z = (this.subPos.z / radial) * cap
      }

      this.camera.position.copy(this.subPos)
      this.lookDir.set(-Math.sin(this.yawAngle), -0.06, -Math.cos(this.yawAngle)).normalize()
      this.targetLookPos.copy(this.subPos).addScaledVector(this.lookDir, 45)
      this.currentLookPos.lerp(this.targetLookPos, 1 - Math.exp(-10 * stepDt))
      this.camera.lookAt(this.currentLookPos)
    }

    if (this.marineSnow && !this.reducedMotion) {
      this.marineSnow.rotation.y += stepDt * 0.015
    }

    if (this.hoverNdc) {
      const hit = this.findHitAtNdc(this.hoverNdc.x, this.hoverNdc.y)
      if (hit !== this.hoveredNode) {
        const prev = this.hoveredNode
        this.hoveredNode = hit
        if (prev) this.setNodeHighlight(prev, false)
        if (hit) this.setNodeHighlight(hit, true)
      }
    }

    this.hudElapsed += stepDt
    if (this.hudElapsed >= 0.12) {
      this.hudElapsed = 0
      this.emitHud()
    }
  }

  resize(width: number, height: number): void {
    this.camera.aspect = Math.max(1, width) / Math.max(1, height)
    this.camera.updateProjectionMatrix()
  }

  setReducedMotion(reduced: boolean): void {
    this.reducedMotion = reduced
  }

  clearInput(): void {
    this.input.thrust = 0
    this.input.yaw = 0
    this.input.vertical = 0
  }

  cancelFlight(): void {
    this.flight = null
  }

  setHoverNdc(x: number | null, y: number | null): void {
    if (x === null || y === null) {
      this.hoverNdc = null
      if (this.hoveredNode) {
        const prev = this.hoveredNode
        this.hoveredNode = null
        this.setNodeHighlight(prev, false)
      }
      return
    }
    if (!this.hoverNdc) this.hoverNdc = new THREE.Vector2(x, y)
    else this.hoverNdc.set(x, y)
  }

  pickAtNdc(x: number, y: number): boolean {
    const hit = this.findHitAtNdc(x, y)
    if (!hit) return false
    return this.focusById(hit.item.id)
  }

  focusById(id: string | null): boolean {
    if (!id) {
      this.flight = null
      const prev = this.focusedNode
      this.focusedNode = null
      if (prev) this.setNodeHighlight(prev, false)
      this.onFocusChange(null)
      return true
    }

    const rec = this.nodeById.get(id)
    if (!rec) return false
    const prev = this.focusedNode
    this.focusedNode = rec
    if (prev && prev !== rec) this.setNodeHighlight(prev, false)
    this.setNodeHighlight(rec, true)

    const outRadial = new THREE.Vector3(rec.pos.x, 0, rec.pos.z)
    if (outRadial.lengthSq() < 1e-4) outRadial.set(0, 0, 1)
    outRadial.normalize()
    const standoffPos = rec.pos.clone().addScaledVector(outRadial, 16).add(new THREE.Vector3(0, 2.5, 0))
    this.yawAngle = Math.atan2(-(rec.pos.x - standoffPos.x), -(rec.pos.z - standoffPos.z))
    this.velocity.set(0, 0, 0)
    this.flight = {
      pos: standoffPos,
      look: rec.pos.clone(),
    }
    this.onFocusChange({ item: rec.item, tierColor: rec.brightColor })
    return true
  }

  openSonar(): boolean {
    if (!this.nearestNode) return false
    return this.focusById(this.nearestNode.item.id)
  }

  dispose(): void {
    this.clearInput()
    this.flight = null
    this.nodeById.clear()
    this.nodes = []
    this.gemMeshes.forEach((m) => m.dispose())
    this.gemMeshes = []
    this.trackedGeos.forEach((g) => g.dispose())
    this.trackedGeos = []
    this.trackedMats.forEach((m) => m.dispose())
    this.trackedMats = []
    this.scene.clear()
  }
}

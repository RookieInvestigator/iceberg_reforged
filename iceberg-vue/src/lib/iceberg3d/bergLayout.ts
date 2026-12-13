/**
 * bergLayout —— 词条在冰山里的三维落位（**构建期**算好，运行时只读坐标）。
 *
 * 为什么在构建期跑力导向：1488 个节点 + 1.3 万条边的仿真在浏览器里要算几秒、
 * 还会把首屏卡住；而且每次打开页面都要重新收敛一遍、结果还不完全一致。
 * 构建期一次算完写进 `data/berg-graph.json`，运行时零仿真、零依赖（`d3-force-3d`
 * 只是 devDependency，不进任何 chunk）。
 *
 * 布局规则（冰山是「约束」，力学只负责「怎么排」）：
 *  - 深度 = 层级：水下 5 层按 tier 带分布（tier 0 在水线之下最浅，tier 7 在海床），
 *    水上 2 层按 tier 高度带分布 —— 层级越深，词条越往下，和 2D 冰山图的语义一致；
 *  - 水平 = 力导向：同分类 / 有语义关联的词条被 link 力拉到一起，
 *    斥力（manyBody）负责不让节点叠在一起，collide 保证最小间距；
 *  - 外形 = 冰体：每个高度上有一个「可用半径」（浅层窄、深层宽），
 *    径向约束把节点收在冰体表面之外、可用半径之内 —— 于是整体轮廓读起来是冰山；
 *  - 冰体本身不是力导向产物（见 bergShape.ts：解析形体），这里只负责词条。
 *
 * 确定性：`d3-force-3d` 的初始坐标若由 `forceSimulation(nodes, 3)` 给出是随机的；
 * 所以这里**自己给初值**（由 id 哈希得到的伪随机球面坐标）并固定 tick 次数，
 * 同一份数据永远得到同一份坐标。
 *
 * 纯函数、不依赖 DOM / three：Node 里跑（vite 插件）与 vitest 里跑的是同一份代码。
 */
import {
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  type SimulationLinkDatum,
  type SimulationNodeDatum,
} from 'd3-force-3d'
import { BERG_SHAPE, bergSurfaceRadiusAt, tierBandY, waterlineRadiusAt, type BergShape } from './bergShape'
import { mulberry32 } from './prng'

/** 布局输入节点（只取落位需要的字段） */
export interface LayoutNodeInput {
  id: string
  /** tier 序号（0-based） */
  tier: number
  /** 关联边的另一端（id），按权重降序 */
  links: Array<{ target: string; weight: number }>
}

/** 落位结果：一行 = 一个节点 */
export interface BergLayoutNode {
  id: string
  x: number
  y: number
  z: number
  /** 节点权重（0..1）：由关联度归一化，渲染时决定星点大小 */
  w: number
}

/** 落位参数（全部有默认值，测试可覆写） */
export interface BergLayoutOptions {
  /** 仿真 tick 次数 */
  ticks?: number
  /** 斥力强度（负数 = 互斥） */
  charge?: number
  /** 斥力的作用半径上限（世界单位）：超出即忽略，显著降低八叉树开销 */
  chargeDistanceMax?: number
  /** 关联边的理想长度 */
  linkDistance?: number
  /** 关联边的拉力 */
  linkStrength?: number
  /** 最小间距（世界单位） */
  collideRadius?: number
  /** collide 的迭代次数 */
  collideIterations?: number
  /** 径向约束强度 */
  radialStrength?: number
  /** 垂直约束强度（把 y 钉在层级带上） */
  verticalStrength?: number
  /** 每个节点最多保留几条关联边参与仿真 */
  maxLinks?: number
  /** 形体参数 */
  shape?: BergShape
}

interface SimNode extends SimulationNodeDatum {
  id: string
  tier: number
  /** 目标高度（层级带中心 + 确定性抖动） */
  targetY: number
  /** 目标半径下限（冰体表面 + 净空）与上限（该高度可用半径） */
  minR: number
  maxR: number
  w: number
}

const DEFAULTS: Required<Omit<BergLayoutOptions, 'shape'>> = {
  ticks: 260,
  charge: -46,
  // 长程斥力没有意义（径向约束已经把节点收在冰体之外的壳层里），截断后八叉树开销减半
  chargeDistanceMax: 180,
  linkDistance: 46,
  linkStrength: 0.22,
  collideRadius: 7.5,
  collideIterations: 1,
  radialStrength: 0.34,
  verticalStrength: 0.62,
  maxLinks: 6,
}

/** id → 32 位种子（与旧实现同算法：跨页面稳定） */
export function idSeed(id: string): number {
  let h = 0
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) & 0xffffffff
  return h >>> 0
}

/**
 * 关联度 → 0..1 的节点权重。
 * 用 sqrt 压缩长尾：度最大的枢纽是 1，孤立点是 0；中间层不至于全挤在 0.1 附近。
 */
export function normalizeWeight(degrees: readonly number[]): Float32Array {
  const max = Math.max(1, ...degrees)
  const out = new Float32Array(degrees.length)
  for (let i = 0; i < degrees.length; i++) out[i] = Math.sqrt(degrees[i] / max)
  return out
}

/**
 * 跑一次三维力导向并返回每个节点的坐标。
 *
 * 关键点：sim 在 `stop()` 之后用 `tick(n)` 同步推进（d3-force-3d 的 alpha 会随 tick
 * 衰减到 alphaMin，n 足够大时结果已收敛），全程不碰定时器 / DOM。
 */
export function computeBergLayout(
  nodes: readonly LayoutNodeInput[],
  options: BergLayoutOptions = {},
): BergLayoutNode[] {
  const opt = { ...DEFAULTS, ...options }
  const shape = options.shape ?? BERG_SHAPE
  const n = nodes.length
  if (n === 0) return []

  const degree = nodes.map((nd) => nd.links.length)
  const weights = normalizeWeight(degree)

  const simNodes: SimNode[] = nodes.map((nd, i) => {
    const rand = mulberry32(idSeed(nd.id))
    const y = tierBandY(nd.tier, shape) + (rand() - 0.5) * shape.bandJitter
    const theta = rand() * Math.PI * 2
    const [minR, maxR] = radialRangeAt(y, shape)
    const r = minR + (maxR - minR) * (0.25 + 0.6 * rand())
    return {
      id: nd.id,
      tier: nd.tier,
      targetY: y,
      minR,
      maxR,
      w: weights[i],
      x: Math.cos(theta) * r,
      y,
      z: Math.sin(theta) * r,
      vx: 0,
      vy: 0,
      vz: 0,
    }
  })

  const index = new Map(simNodes.map((nd, i) => [nd.id, i]))

  // 边去重（无向图：a→b 与 b→a 只留一条），并按节点截断条数
  const links: SimulationLinkDatum<SimNode>[] = []
  const seen = new Set<string>()
  for (let i = 0; i < n; i++) {
    const src = simNodes[i]
    const sorted = [...nodes[i].links].sort((a, b) => b.weight - a.weight).slice(0, opt.maxLinks)
    for (const l of sorted) {
      const j = index.get(l.target)
      if (j === undefined || j === i) continue
      const key = i < j ? `${i}:${j}` : `${j}:${i}`
      if (seen.has(key)) continue
      seen.add(key)
      links.push({ source: src, target: simNodes[j] })
    }
  }

  const sim = forceSimulation<SimNode>(simNodes, 3).stop()
  sim.force(
    'link',
    forceLink<SimNode, SimulationLinkDatum<SimNode>>(links)
      .distance(opt.linkDistance)
      .strength(opt.linkStrength),
  )
  sim.force('charge', forceManyBody<SimNode>().strength(opt.charge).distanceMax(opt.chargeDistanceMax))
  sim.force('collide', forceCollide<SimNode>(opt.collideRadius).iterations(opt.collideIterations))

  // 自定义力：垂直约束 + 径向约束（冰体表面之外、可用半径之内）
  sim.force('berg', (alpha: number) => {
    const ky = opt.verticalStrength * alpha
    const kr = opt.radialStrength * alpha
    for (let i = 0; i < n; i++) {
      const nd = simNodes[i]
      const x = nd.x ?? 0
      const y = nd.y ?? nd.targetY
      const z = nd.z ?? 0
      // 垂直：拉回层级带
      nd.vy = (nd.vy ?? 0) + (nd.targetY - y) * ky
      // 径向：进入冰体 → 向外推；超出可用半径 → 向内收
      const r = Math.hypot(x, z)
      if (r < 1e-6) {
        nd.x = nd.minR
        continue
      }
      let target = r
      if (r < nd.minR) target = nd.minR
      else if (r > nd.maxR) target = nd.maxR
      const k = 1 + ((target - r) / r) * kr
      nd.vx = (nd.vx ?? 0) + x * (k - 1)
      nd.vz = (nd.vz ?? 0) + z * (k - 1)
    }
  })

  sim.tick(opt.ticks)

  // 先做一轮合法壳层落位，再对极近重叠对沿切向轻推分离，最后再执行一次严格表面硬约束
  const clampNode = (nd: SimNode): BergLayoutNode => {
    const x = nd.x ?? 0
    const z = nd.z ?? 0
    const y = clampToTierBand(nd.y ?? nd.targetY, nd.tier, shape)
    const r = Math.hypot(x, z)
    const theta = r < 1e-6 ? 0 : Math.atan2(z, x)
    const minR = bergSurfaceRadiusAt(y, theta, shape) + shape.clearance
    const maxR = minR + (y > shape.waterY ? shape.aboveSpan : shape.belowSpan)
    const clamped = r < 1e-6 ? minR : Math.min(maxR, Math.max(minR, r))
    const k = r < 1e-6 ? 1 : clamped / r
    return {
      id: nd.id,
      x: r < 1e-6 ? minR : x * k,
      y,
      z: z * k,
      w: nd.w,
    }
  }

  let placed = simNodes.map(clampNode)
  const minSep = Math.max(2.4, opt.collideRadius * 0.4)
  for (let pass = 0; pass < 3; pass++) {
    let moved = false
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const dx = placed[j].x - placed[i].x
        const dy = placed[j].y - placed[i].y
        const dz = placed[j].z - placed[i].z
        const dist = Math.hypot(dx, dy, dz)
        if (dist >= minSep) continue
        moved = true
        const push = (minSep - dist) * 0.56
        if (dist < 1e-4) {
          simNodes[j].x = placed[j].x + push
          simNodes[j].y = placed[j].y + 0.5
        } else {
          const ux = (dx / dist) * push
          const uy = (dy / dist) * push
          const uz = (dz / dist) * push
          simNodes[i].x = placed[i].x - ux
          simNodes[i].y = placed[i].y - uy
          simNodes[i].z = placed[i].z - uz
          simNodes[j].x = placed[j].x + ux
          simNodes[j].y = placed[j].y + uy
          simNodes[j].z = placed[j].z + uz
        }
      }
    }
    if (!moved) break
    placed = simNodes.map(clampNode)
  }

  return placed
}

/** 把 y 钳制到该 tier 的带内（水上带不越过水面、水下带不越过海床） */
function clampToTierBand(y: number, tier: number, shape: BergShape): number {
  const center = tierBandY(tier, shape)
  const band = tier < shape.aboveTiers ? shape.aboveBand : shape.belowBand
  const half = band / 2
  let lo = center - half
  let hi = center + half
  // 水上层不越过水面、水下层不越过水面；整体不越出形体范围
  if (tier < shape.aboveTiers) lo = Math.max(lo, shape.waterY + shape.margin)
  else hi = Math.min(hi, shape.waterY - shape.margin)
  lo = Math.max(lo, shape.minY)
  hi = Math.min(hi, shape.maxY)
  if (lo > hi) return (lo + hi) / 2
  return Math.min(hi, Math.max(lo, y))
}

/**
 * 高度 y 处的可用半径区间 [冰体表面 + 净空, 表面 + 净空 + 跨度]。
 * - 水上：表面半径随高度收窄（越往上越窄 → 尖顶），跨度取 aboveSpan；
 * - 水下：表面是龙骨轮廓，跨度取 belowSpan。
 * 下界用包络（宁大勿小），仿真中用它把节点挡在冰体之外；
 * 收尾钳制改用真实表面（见 computeBergLayout 结尾）。
 */
export function radialRangeAt(y: number, shape: BergShape = BERG_SHAPE): [number, number] {
  const surface = surfaceRadiusAt(y, shape)
  const minR = surface + shape.clearance
  const span = y > shape.waterY ? shape.aboveSpan : shape.belowSpan
  return [minR, minR + span]
}

/** 冰体在高度 y 的表面半径（包络：取该高度所有方位的最大值） */
export function surfaceRadiusAt(y: number, shape: BergShape = BERG_SHAPE): number {
  if (y > shape.waterY) {
    // 水上：峰体按高度线性收窄（峰顶半径 0）
    const k = Math.min(1, Math.max(0, (y - shape.waterY) / (shape.peakY - shape.waterY)))
    return waterlineRadiusAt(0, shape) * (1 - k) * (1 - 0.25 * k)
  }
  return shape.keelRadiusAt(y)
}

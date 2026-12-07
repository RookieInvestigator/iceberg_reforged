/**
 * berg-ascii.mjs —— 把 PNG 截图转成 ASCII 灰度图，用来在没有图像输入的环境里"看"构图。
 *
 * 为什么需要：模型不能直接读图，但构图问题（主体太小 / 偏在一角 / 一片漆黑 / UI 压住主体）
 * 用低分辨率灰度图一眼就能看出来。纯 Node（zlib 解 PNG），不装依赖。
 *
 * 用法：
 *   node scripts/berg-ascii.mjs .shots/berg/shot.png
 *   node scripts/berg-ascii.mjs .shots/berg/shot.png --cols 120 --rows 34
 *   node scripts/berg-ascii.mjs .shots/berg/shot.png --stats          # 只打印像素统计
 */
import { readFileSync } from 'node:fs'
import { inflateSync } from 'node:zlib'

const args = process.argv.slice(2)
const file = args.find((a) => !a.startsWith('--'))
if (!file) {
  console.error('用法：node scripts/berg-ascii.mjs <png> [--cols N] [--rows N] [--stats]')
  process.exit(1)
}
const get = (k, d) => (args.includes(`--${k}`) ? Number(args[args.indexOf(`--${k}`) + 1]) : d)
const COLS = get('cols', 110)
const ROWS = get('rows', 32)
const STATS_ONLY = args.includes('--stats')
/** 裁剪区域（像素）：--crop x,y,w,h */
const CROP = args.includes('--crop') ? args[args.indexOf('--crop') + 1].split(',').map(Number) : null

const buf = readFileSync(file)
if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('不是 PNG')

let pos = 8
let width = 0
let height = 0
let bitDepth = 0
let colorType = 0
const idat = []
while (pos < buf.length) {
  const len = buf.readUInt32BE(pos)
  const type = buf.toString('ascii', pos + 4, pos + 8)
  const data = buf.subarray(pos + 8, pos + 8 + len)
  if (type === 'IHDR') {
    width = data.readUInt32BE(0)
    height = data.readUInt32BE(4)
    bitDepth = data[8]
    colorType = data[9]
  } else if (type === 'IDAT') {
    idat.push(data)
  } else if (type === 'IEND') break
  pos += 12 + len
}
if (bitDepth !== 8) throw new Error(`不支持的位深 ${bitDepth}`)
const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colorType]
if (!channels) throw new Error(`不支持的颜色类型 ${colorType}`)

const raw = inflateSync(Buffer.concat(idat))
const stride = width * channels
const px = Buffer.alloc(height * stride)
for (let y = 0; y < height; y++) {
  const filter = raw[y * (stride + 1)]
  const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1))
  const out = px.subarray(y * stride, (y + 1) * stride)
  for (let i = 0; i < stride; i++) {
    const a = i >= channels ? out[i - channels] : 0
    const b = y > 0 ? px[(y - 1) * stride + i] : 0
    const c = i >= channels && y > 0 ? px[(y - 1) * stride + i - channels] : 0
    let v = line[i]
    if (filter === 1) v += a
    else if (filter === 2) v += b
    else if (filter === 3) v += (a + b) >> 1
    else if (filter === 4) {
      const p = a + b - c
      const pa = Math.abs(p - a)
      const pb = Math.abs(p - b)
      const pc = Math.abs(p - c)
      v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c
    }
    out[i] = v & 0xff
  }
}

/** 取 (x, y) 的亮度 0..255 */
function lumaAt(x, y) {
  const o = y * stride + x * channels
  if (channels >= 3) return 0.299 * px[o] + 0.587 * px[o + 1] + 0.114 * px[o + 2]
  return px[o]
}

// ── 像素统计 ──
let sum = 0
let bright = 0
let mid = 0
let dark = 0
let rSum = 0
let gSum = 0
let bSum = 0
const n = width * height
for (let y = 0; y < height; y++) {
  for (let x = 0; x < width; x++) {
    const l = lumaAt(x, y)
    sum += l
    if (l > 140) bright++
    else if (l > 40) mid++
    else dark++
    if (channels >= 3) {
      const o = y * stride + x * channels
      rSum += px[o]
      gSum += px[o + 1]
      bSum += px[o + 2]
    }
  }
}
const mean = sum / n
// 画面重心（亮部质心），用来判断主体是否偏在一角
let cx = 0
let cy = 0
let cw = 0
for (let y = 0; y < height; y += 2) {
  for (let x = 0; x < width; x += 2) {
    const l = lumaAt(x, y)
    if (l > 40) {
      cx += x * l
      cy += y * l
      cw += l
    }
  }
}
console.log(`STAT ${file}  ${width}x${height}`)
console.log(`  mean=${mean.toFixed(1)}  bright(>140)=${((bright / n) * 100).toFixed(2)}%  mid=${((mid / n) * 100).toFixed(2)}%  dark(<40)=${((dark / n) * 100).toFixed(2)}%`)
console.log(`  avgRGB=(${(rSum / n).toFixed(1)}, ${(gSum / n).toFixed(1)}, ${(bSum / n).toFixed(1)})`)
if (cw > 0) {
  console.log(`  brightCentroid=(${(cx / cw / width * 100).toFixed(1)}%, ${(cy / cw / height * 100).toFixed(1)}%)  （50%/50% = 居中）`)
}

if (!STATS_ONLY) {
  // 字符终端的宽高比约 1:2，所以纵向取样要密一倍
  const RAMP = ' .:-=+*#%@'
  const [x0c, y0c, wc, hc] = CROP ?? [0, 0, width, height]
  const x0 = Math.max(0, Math.min(width, x0c))
  const y0 = Math.max(0, Math.min(height, y0c))
  const x1 = Math.max(x0 + 1, Math.min(width, x0c + wc))
  const y1 = Math.max(y0 + 1, Math.min(height, y0c + hc))
  const cw = x1 - x0
  const ch = y1 - y0
  const cellW = cw / COLS
  const cellH = ch / ROWS
  console.log(`ASCII ${COLS}x${ROWS}  区域 [${x0},${y0} → ${x1},${y1}]  (每格 ${cellW.toFixed(1)}x${cellH.toFixed(1)} px)`)
  for (let r = 0; r < ROWS; r++) {
    let line = '  |'
    for (let c = 0; c < COLS; c++) {
      const cx0 = x0 + Math.floor(c * cellW)
      const cy0 = y0 + Math.floor(r * cellH)
      const cx1 = Math.min(x1, x0 + Math.floor((c + 1) * cellW))
      const cy1 = Math.min(y1, y0 + Math.floor((r + 1) * cellH))
      let s = 0
      let m = 0
      for (let y = cy0; y < cy1; y++) {
        for (let x = cx0; x < cx1; x++) {
          const l = lumaAt(x, y)
          // 取最大值：细小的光点不会在降采样里消失
          s += l
          m = Math.max(m, l)
        }
      }
      const avg = s / Math.max(1, (cx1 - cx0) * (cy1 - cy0))
      const v = Math.min(1, (avg * 0.4 + m * 0.6) / 255)
      // 提亮暗部：3D 画面整体很暗，线性映射会一片空白
      const k = Math.min(1, Math.pow(v, 0.55) * 1.15)
      line += RAMP[Math.min(RAMP.length - 1, Math.floor(k * RAMP.length))]
    }
    console.log(line + '|')
  }
}

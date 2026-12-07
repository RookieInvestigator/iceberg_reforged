/**
 * berg-shot.mjs —— WebGL 页面截图探针（CDP，headless Chrome，带硬超时）。
 *
 * 用途：给 Three.js / WebGL 页面拍基线图（默认 `/3d` 冰山 3D 页）。
 * 每一步都有硬超时（连接 / 导航 / 加载 / 等画布 / 执行 JS / 截图），总时长兜底 90s，
 * 任何一步超时都以非零退出码结束并打印清晰错误，绝不挂死。结束时必定杀掉自己起的 Chrome。
 *
 * 用法：
 *   node scripts/berg-shot.mjs                                   # /3d → .shots/berg/shot.png
 *   node scripts/berg-shot.mjs --url /3d --qs mode=dive --out .shots/berg/baseline-dive.png
 *   node scripts/berg-shot.mjs --qs item=87fbcd52 --wait 6000    # 聚焦某个词条
 *   node scripts/berg-shot.mjs --width 390 --height 844 --dpr 2  # 移动端视口
 *   node scripts/berg-shot.mjs --eval "document.querySelector('.x').click()" --settle 1500
 *   node scripts/berg-shot.mjs --frames 3 --gap 800              # 额外连拍 3 张（-1/-2/-3）
 *   node scripts/berg-shot.mjs --headful                         # 有头模式（真实 GPU）
 *
 * 参数（全部可选）：
 *   --url <path>      相对 dev server 根的路径，默认 /3d
 *   --qs <query>      追加的查询串，如 mode=dive / item=87fbcd52（不带 ?）
 *   --out <file>      输出 PNG，默认 .shots/berg/shot.png（相对路径按仓库根解析；目录自动创建）
 *   --width <n>       视口宽，默认 1440
 *   --height <n>      视口高，默认 900
 *   --dpr <n>         设备像素比，默认 1
 *   --wait <ms>       页面加载完成后再等待的毫秒数，默认 4000（WebGL 首帧 + 开场运镜）
 *   --eval <js>       截图前在页面里执行的一段 JS（函数体，可 return / await），之后再等 --settle
 *   --eval-file <f>   同上，但从文件读（推荐：避开 shell 对引号 / 换行的转义）
 *   --settle <ms>     --eval 之后、截图之前的等待，默认 1200
 *   --frames <n>      额外连续截 n 张（每张间隔 --gap），文件名加 -1/-2… 后缀
 *   --gap <ms>        连拍间隔，默认 800
 *   --port <n>        dev server 端口，默认 3000（脚本内部拼 http://127.0.0.1:<port>）
 *   --headful         有头模式（不加 --headless=new）
 *   --ready-timeout <ms>  等 canvas 出现的上限，默认 30000
 *   --total <ms>      总时长兜底，默认 90000
 *   --chrome-flags "<空格分隔>"  覆写 WebGL 相关启动参数（默认见 CHROME_GL_FLAGS）
 *   --chrome <path>   指定 Chrome 可执行文件（等价于环境变量 CHROME_PATH）
 *   --chrome-log <file>  把 Chrome 自身的 stderr 写到该文件（排查启动失败用）
 *
 * 输出：进度日志走 stderr；最后一行 `SHOT_RESULT {...}` 单行 JSON 走 stdout，字段：
 *   ok / out（文件数组）/ consoleErrors（≤20 条）/ pageErrors / webgl2 / renderer /
 *   canvasSize / url / ms
 *
 * 退出码：0 成功；1 失败（超时、导航失败、截图失败、--eval 抛错等）。
 *
 * WebGL 说明：无头 Chrome 默认没有 GPU，需软件渲染。默认参数组合
 * （--enable-unsafe-swiftshader --use-angle=swiftshader --ignore-gpu-blocklist --enable-webgl）
 * 在本机可拿到 WebGL2 上下文；换机器若拿不到，用 --chrome-flags 试别的组合。
 */

import { spawn } from 'node:child_process'
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'

const __dirname = dirname(fileURLToPath(import.meta.url))
/** 仓库根（脚本在 <root>/scripts/ 下） */
const ROOT = resolve(__dirname, '..')

// ───────────────────────── 参数解析 ─────────────────────────
const argv = process.argv.slice(2)
/** 取 `--name value`；没有值或值以 -- 开头时返回默认值 */
function arg(name, fallback) {
  const i = argv.indexOf(`--${name}`)
  if (i < 0) return fallback
  const v = argv[i + 1]
  return v === undefined || v.startsWith('--') ? fallback : v
}
const flag = (name) => argv.includes(`--${name}`)
const num = (name, fallback) => {
  const v = Number(arg(name, fallback))
  return Number.isFinite(v) ? v : fallback
}

const URL_PATH = arg('url', '/3d')
const QS = arg('qs', '')
const OUT = isAbsolute(arg('out', '.shots/berg/shot.png'))
  ? arg('out', '.shots/berg/shot.png')
  : resolve(ROOT, arg('out', '.shots/berg/shot.png'))
const WIDTH = num('width', 1440)
const HEIGHT = num('height', 900)
const DPR = num('dpr', 1)
const WAIT = num('wait', 4000)
const SETTLE = num('settle', 1200)
const EVAL_JS = arg('eval-file', '') ? readFileSync(arg('eval-file', ''), 'utf-8') : arg('eval', '')
const FRAMES = Math.max(0, Math.floor(num('frames', 0)))
const GAP = num('gap', 800)
const PORT = num('port', 3000)
const HEADFUL = flag('headful')
const READY_TIMEOUT = num('ready-timeout', 30000)
const TOTAL_TIMEOUT = num('total', 90000)
const CHROME_FLAGS_OVERRIDE = arg('chrome-flags', '')
/** 可选：把 Chrome 自身 stderr 落盘（排查启动失败） */
const CHROME_LOG = arg('chrome-log', '')

// 分步超时
const T_CONNECT = 15000
const T_NAVIGATE = 20000
const T_LOAD = 30000
const T_EVAL = 15000
const T_SHOT = 30000
const T_CDP = 30000

const BASE = `http://127.0.0.1:${PORT}`
const TARGET_URL = `${BASE}${URL_PATH.startsWith('/') ? URL_PATH : `/${URL_PATH}`}${QS ? `?${QS.replace(/^\?/, '')}` : ''}`

/** 默认 WebGL 软件渲染启动参数（无头模式必需） */
const CHROME_GL_FLAGS = [
  '--enable-unsafe-swiftshader',
  '--use-angle=swiftshader',
  '--ignore-gpu-blocklist',
  '--enable-webgl',
]

/** 探测 Chrome 可执行文件：--chrome > CHROME_PATH > Program Files > Playwright chromium-* */
function findChrome() {
  const explicit = arg('chrome', '') || process.env.CHROME_PATH || ''
  const cands = []
  if (explicit) cands.push(explicit)
  cands.push('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe')
  const pwRoot = join(process.env.LOCALAPPDATA || '', 'ms-playwright')
  try {
    for (const d of readdirSync(pwRoot)) {
      if (/^chromium-/.test(d)) cands.push(join(pwRoot, d, 'chrome-win64', 'chrome.exe'))
    }
  } catch {}
  for (const c of cands) if (c && existsSync(c)) return c
  throw new Error(
    `找不到 Chrome 可执行文件。已尝试：\n  ${cands.filter(Boolean).join('\n  ')}\n用 --chrome <path> 或环境变量 CHROME_PATH 指定。`,
  )
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const log = (m) => console.error(`[berg-shot] ${m}`)

function withTimeout(p, ms, what) {
  let timer
  const timeout = new Promise((_, rej) => {
    timer = setTimeout(() => rej(new Error(`timeout: ${what}（>${ms}ms）`)), ms)
  })
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer))
}

// ───────────────────────── CDP 客户端 ─────────────────────────
class Cdp {
  constructor(ws) {
    this.ws = ws
    this.id = 0
    this.pending = new Map()
    /** 事件监听：method → Set<fn> */
    this.handlers = new Map()
    ws.addEventListener('message', (ev) => {
      const m = JSON.parse(ev.data)
      if (m.id) {
        const p = this.pending.get(m.id)
        if (!p) return
        this.pending.delete(m.id)
        if (m.error) p.rej(new Error(`${p.method}: ${m.error.message || JSON.stringify(m.error)}`))
        else p.res(m.result)
        return
      }
      if (m.method) {
        const hs = this.handlers.get(m.method)
        if (hs) for (const h of hs) { try { h(m.params) } catch {} }
      }
    })
    ws.addEventListener('close', () => {
      for (const p of this.pending.values()) p.rej(new Error(`${p.method}: WebSocket 已关闭`))
      this.pending.clear()
    })
  }
  static async connect(url) {
    const ws = new WebSocket(url)
    await new Promise((res, rej) => {
      ws.addEventListener('open', res, { once: true })
      ws.addEventListener('error', () => rej(new Error('WebSocket 连接失败')), { once: true })
    })
    return new Cdp(ws)
  }
  on(method, fn) {
    if (!this.handlers.has(method)) this.handlers.set(method, new Set())
    this.handlers.get(method).add(fn)
  }
  send(method, params = {}, timeoutMs = T_CDP) {
    const id = ++this.id
    const p = new Promise((res, rej) => {
      this.pending.set(id, { res, rej, method })
      try { this.ws.send(JSON.stringify({ id, method, params })) } catch (e) { this.pending.delete(id); rej(e) }
    })
    return withTimeout(p, timeoutMs, method)
  }
  /** 在页面里求值（awaitPromise + returnByValue）；表达式抛错时抛出 */
  async evaluate(expression, timeoutMs = T_CDP) {
    const r = await this.send(
      'Runtime.evaluate',
      { expression, returnByValue: true, awaitPromise: true, userGesture: true },
      timeoutMs,
    )
    if (r.exceptionDetails) {
      const d = r.exceptionDetails
      const msg = d.exception?.description || d.exception?.value || d.text || 'eval 抛错'
      throw new Error(String(msg))
    }
    return r.result?.value
  }
  close() { try { this.ws.close() } catch {} }
}

/** 页面内探针：WebGL2 能力 + UNMASKED_RENDERER + 画布尺寸 */
const PROBE_JS = `(() => {
  const out = { webgl2: false, pageCanvasWebgl2: false, renderer: '', canvasSize: null };
  const rendererOf = (gl) => {
    try {
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      return String((ext && gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) || gl.getParameter(gl.RENDERER) || '');
    } catch { return ''; }
  };
  const cv = document.querySelector('canvas');
  let gl = null;
  if (cv) { try { gl = cv.getContext('webgl2'); } catch {} }
  if (gl) { out.pageCanvasWebgl2 = true; }
  if (!gl) { try { gl = document.createElement('canvas').getContext('webgl2'); } catch {} }
  if (gl) { out.webgl2 = true; out.renderer = rendererOf(gl); }
  if (cv) out.canvasSize = { w: cv.width, h: cv.height, cssW: cv.clientWidth, cssH: cv.clientHeight };
  return out;
})()`

/** 画布是否已挂载（引擎把 canvas 塞进 .berg-canvas 容器） */
const CANVAS_READY_JS = `(() => {
  const cv = document.querySelector('canvas');
  if (!cv) return false;
  const loading = document.querySelector('.berg-status[role="status"]');
  return !loading;
})()`

/** 等待某个 CDP 事件（带超时） */
function waitEvent(cdp, method, timeoutMs, what) {
  return withTimeout(
    new Promise((res) => {
      const fn = (p) => { cdp.handlers.get(method)?.delete(fn); res(p) }
      cdp.on(method, fn)
    }),
    timeoutMs,
    what,
  )
}

// ───────────────────────── 主流程 ─────────────────────────
const startedAt = Date.now()
const consoleErrors = []
const pageErrors = []
const outs = []
/** --eval 的返回值（写进 SHOT_RESULT.evalResult） */
let evalResult
let chrome = null
let cdp = null

function pushConsole(kind, text) {
  const line = `[${kind}] ${String(text).replace(/\s+/g, ' ').slice(0, 500)}`
  if (consoleErrors.length < 20) consoleErrors.push(line)
  else if (consoleErrors.length === 20) consoleErrors.push('…（已截断，仅保留前 20 条）')
}
function pushPageError(text) {
  const line = String(text).replace(/\s+/g, ' ').slice(0, 500)
  if (pageErrors.length < 20) pageErrors.push(line)
}

function killChrome() {
  if (chrome && chrome.exitCode === null && !chrome.killed) {
    try { chrome.kill() } catch {}
  }
  // Windows 下 chrome.kill() 只杀主进程；再兜一次进程树。
  // 失败（taskkill 不存在 / 被环境禁止）只忽略，绝不能抛成未捕获异常把脚本带崩。
  if (chrome?.pid && process.platform === 'win32') {
    try {
      const tk = spawn('taskkill', ['/PID', String(chrome.pid), '/T', '/F'], { stdio: 'ignore' })
      tk.on('error', () => {})
      tk.unref?.()
    } catch {}
  }
}
process.on('exit', killChrome)
process.on('SIGINT', () => { killChrome(); process.exit(130) })
process.on('SIGTERM', () => { killChrome(); process.exit(143) })

function emitResult(ok, extra = {}) {
  const payload = {
    ok,
    out: outs,
    consoleErrors,
    pageErrors,
    webgl2: false,
    renderer: '',
    canvasSize: null,
    url: TARGET_URL,
    ms: Date.now() - startedAt,
    ...extra,
  }
  console.log('SHOT_RESULT ' + JSON.stringify(payload))
}

async function main() {
  const chromePath = findChrome()
  const glFlags = CHROME_FLAGS_OVERRIDE
    ? CHROME_FLAGS_OVERRIDE.split(/\s+/).filter(Boolean)
    : CHROME_GL_FLAGS

  const dbgPort = 9300 + Math.floor(Math.random() * 600)
  const profileDir = join(tmpdir(), `dsh-berg-shot-${Date.now()}-${Math.floor(Math.random() * 1e4)}`)
  const chromeArgs = [
    ...(HEADFUL ? ['--headful'] : ['--headless=new']),
    `--remote-debugging-port=${dbgPort}`,
    '--remote-allow-origins=*',
    '--no-first-run',
    '--no-default-browser-check',
    '--hide-scrollbars',
    '--mute-audio',
    // 环境常设 HTTP_PROXY，Chrome 会把 localhost 也丢给代理 → 页面加载失败
    '--no-proxy-server',
    '--proxy-bypass-list=<-loopback>',
    `--window-size=${WIDTH},${HEIGHT}`,
    `--user-data-dir=${profileDir}`,
    ...glFlags,
    'about:blank',
  ]
  log(`chrome: ${chromePath}`)
  log(`flags : ${glFlags.join(' ')}`)
  log(`target: ${TARGET_URL}  ${WIDTH}x${HEIGHT} @${DPR}x`)

  let chromeLogFd = null
  if (CHROME_LOG) {
    const p = isAbsolute(CHROME_LOG) ? CHROME_LOG : resolve(ROOT, CHROME_LOG)
    mkdirSync(dirname(p), { recursive: true })
    chromeLogFd = openSync(p, 'w')
    log(`chrome stderr → ${p}`)
  }
  const readChromeLogTail = () => {
    if (!CHROME_LOG) return ''
    const p = isAbsolute(CHROME_LOG) ? CHROME_LOG : resolve(ROOT, CHROME_LOG)
    try {
      return readFileSync(p, 'utf8').split(/\r?\n/).filter(Boolean).slice(-8).join('\n')
    } catch { return '' }
  }

  chrome = spawn(chromePath, chromeArgs, { stdio: ['ignore', 'ignore', chromeLogFd ?? 'ignore'] })
  if (chromeLogFd !== null) { try { closeSync(chromeLogFd) } catch {} }
  chrome.on('error', (e) => { log(`chrome 启动失败：${e.message}`) })
  /** Chrome 提前退出时的错误（供后续步骤转成清晰报错） */
  let chromeExited = null
  chrome.on('exit', (code, signal) => {
    chromeExited = { code, signal, hex: code == null ? null : '0x' + (code >>> 0).toString(16) }
  })
  const chromeExitError = () => {
    const tail = readChromeLogTail()
    return new Error(
      `Chrome 启动后立即退出（code=${chromeExited?.hex ?? chromeExited?.code} signal=${chromeExited?.signal ?? '-'}）。` +
        (tail ? `\nChrome stderr 末尾：\n${tail}` : '') +
        `\n若 stderr 出现「mojo ... platform_channel ... 拒绝访问」或 "named pipe"，说明当前运行环境禁止 Chrome 创建 IPC 命名管道，` +
        `headless Chrome 无法在此环境运行（加 --chrome-log <file> 可看完整日志）。`,
    )
  }
  if (chromeLogFd !== null) { try { closeSync(chromeLogFd) } catch {} }

  // 1) 等 CDP 就绪
  let wsUrl = null
  const connectDeadline = Date.now() + T_CONNECT
  while (!wsUrl && Date.now() < connectDeadline) {
    if (chromeExited) throw chromeExitError()
    try {
      const list = await (await fetch(`http://127.0.0.1:${dbgPort}/json/list`)).json()
      wsUrl = list.find((t) => t.type === 'page')?.webSocketDebuggerUrl ?? null
    } catch {}
    if (!wsUrl) await sleep(200)
  }
  if (!wsUrl) {
    if (chromeExited) throw chromeExitError()
    throw new Error(`timeout: Chrome CDP 未在 ${T_CONNECT}ms 内就绪（端口 ${dbgPort}）`)
  }
  cdp = await withTimeout(Cdp.connect(wsUrl), T_CONNECT, '连接 CDP WebSocket')
  log('CDP 已连接')

  // 2) 收集控制台 error/warning 与未捕获异常
  await cdp.send('Page.enable')
  await cdp.send('Runtime.enable')
  await cdp.send('Log.enable')
  cdp.on('Runtime.consoleAPICalled', (p) => {
    if (p.type !== 'error' && p.type !== 'warning' && p.type !== 'assert') return
    const text = (p.args || []).map((a) => a.value ?? a.description ?? a.unserializableValue ?? '').join(' ')
    pushConsole(p.type, text)
  })
  cdp.on('Log.entryAdded', (p) => {
    const e = p.entry
    if (!e || (e.level !== 'error' && e.level !== 'warning')) return
    pushConsole(`log:${e.level}`, `${e.text}${e.url ? ` (${e.url})` : ''}`)
  })
  cdp.on('Runtime.exceptionThrown', (p) => {
    const d = p.exceptionDetails
    pushPageError(d?.exception?.description || d?.text || 'unknown exception')
  })

  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: WIDTH,
    height: HEIGHT,
    deviceScaleFactor: DPR,
    mobile: WIDTH < 600,
  })

  // 3) 导航 + 等 load
  const loadP = waitEvent(cdp, 'Page.loadEventFired', T_LOAD, '页面 load 事件')
  const nav = await cdp.send('Page.navigate', { url: TARGET_URL }, T_NAVIGATE)
  if (nav.errorText) throw new Error(`导航失败：${nav.errorText}（${TARGET_URL}）`)
  await loadP
  log('页面 load 完成')

  // 4) 等 canvas 挂载（WebGL 首帧）+ --wait
  const readyDeadline = Date.now() + READY_TIMEOUT
  let ready = false
  while (Date.now() < readyDeadline) {
    ready = await cdp.evaluate(CANVAS_READY_JS, 5000).catch(() => false)
    if (ready) break
    await sleep(250)
  }
  if (!ready) log(`⚠ ${READY_TIMEOUT}ms 内未等到 canvas（或加载遮罩仍在），继续按 --wait 等待`)
  else log('canvas 已挂载')
  await sleep(WAIT)
  log(`已等待 ${WAIT}ms`)

  // 5) 可选 --eval（返回值写进 SHOT_RESULT.evalResult，便于把页面内状态带出来）
  if (EVAL_JS) {
    log(`执行 --eval：${EVAL_JS.slice(0, 120)}`)
    try {
      // 包成 JSON 字符串再 eval：命令行传进来的 JS 可能被 shell 剥掉引号 / 换行，
      // 直接拼进函数体会炸（"Unexpected token '.'"）；JSON.parse 能原样还原。
      // 片段里允许写 return —— 拼成 new Function 的函数体（间接 eval 不允许顶层 return）。
      const wrapped = `(async () => { return await new Function(${JSON.stringify(EVAL_JS)})() })()`
      evalResult = await cdp.evaluate(wrapped, T_EVAL)
      if (evalResult !== undefined) log(`--eval 返回：${JSON.stringify(evalResult).slice(0, 400)}`)
    } catch (e) {
      pushPageError(`--eval 失败：${e.message}`)
      log(`--eval 失败：${e.message}`)
      await sleep(SETTLE)
      await shootAll()
      emitResult(false, { error: `--eval 失败：${e.message}` })
      cdp.close(); killChrome()
      process.exit(1)
    }
    await sleep(SETTLE)
  }

  // 6) 截图
  await shootAll()

  // 7) WebGL / 渲染器信息
  const probe = await cdp.evaluate(PROBE_JS, 10000).catch((e) => {
    log(`探测 WebGL 失败：${e.message}`)
    return { webgl2: false, pageCanvasWebgl2: false, renderer: '', canvasSize: null }
  })
  const finalUrl = await cdp.evaluate('location.href', 5000).catch(() => TARGET_URL)
  log(`webgl2=${probe.webgl2} renderer=${probe.renderer || '(空)'}`)

  const ok = outs.length > 0
  emitResult(ok, {
    webgl2: !!probe.webgl2,
    pageCanvasWebgl2: !!probe.pageCanvasWebgl2,
    renderer: probe.renderer || '',
    canvasSize: probe.canvasSize,
    url: finalUrl,
    ...(evalResult !== undefined ? { evalResult } : {}),
  })
  cdp.close()
  killChrome()
  process.exit(ok ? 0 : 1)
}

/** 截 1 + FRAMES 张；第一张用 --out 原名，其余加 -1/-2… */
async function shootAll() {
  mkdirSync(dirname(OUT), { recursive: true })
  const ext = OUT.endsWith('.png') ? '.png' : ''
  const stem = ext ? OUT.slice(0, -ext.length) : OUT
  const files = [OUT, ...Array.from({ length: FRAMES }, (_, i) => `${stem}-${i + 1}${ext || '.png'}`)]
  for (let i = 0; i < files.length; i++) {
    if (i > 0) await sleep(GAP)
    const t0 = Date.now()
    const shot = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }, T_SHOT)
    writeFileSync(files[i], Buffer.from(shot.data, 'base64'))
    outs.push(files[i])
    log(`已保存 ${files[i]}（截图耗时 ${Date.now() - t0}ms）`)
  }
}

// 总时长兜底
const totalTimer = setTimeout(() => {
  log(`总时长超过 ${TOTAL_TIMEOUT}ms，强制退出`)
  try { emitResult(false, { error: `timeout: 总时长超过 ${TOTAL_TIMEOUT}ms` }) } catch {}
  killChrome()
  process.exit(1)
}, TOTAL_TIMEOUT)
totalTimer.unref?.()

main().catch((e) => {
  log(`失败：${e.message}`)
  try { emitResult(false, { error: e.message }) } catch {}
  killChrome()
  process.exit(1)
})

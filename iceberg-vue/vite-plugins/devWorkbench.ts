import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import type { Plugin } from 'vite'
import { APPENDIX_TABLES } from '../src/lib/iceberg/appendix'

const MAX_BODY_BYTES = 4 * 1024 * 1024
const ALLOWED_APPENDIX_FILES = new Set(APPENDIX_TABLES.map((t) => t.file))

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        reject(new Error('Request body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')))
    req.on('error', reject)
  })
}

function sendJson(res: ServerResponse, status: number, payload: unknown) {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.end(JSON.stringify(payload))
}

function hasServiceRoleKey(rootDir: string): boolean {
  if (process.env.SUPABASE_SERVICE_ROLE_KEY) return true
  for (const envFile of [path.join(rootDir, '.env'), path.resolve(rootDir, '../.env')]) {
    if (!fs.existsSync(envFile)) continue
    const text = fs.readFileSync(envFile, 'utf-8')
    if (/^\s*SUPABASE_SERVICE_ROLE_KEY\s*=\s*\S+/m.test(text)) return true
  }
  return false
}

function csvCell(val: unknown): string {
  const s = val == null ? '' : typeof val === 'string' ? val : JSON.stringify(val)
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

/**
 * 找到可用的 Python 解释器。
 * Windows 上 `python3` 常常是 WindowsApps 的占位符（spawnSync 返回 9009、无 stdout/stderr），
 * 真正可用的是 `python` 或 `py`；Linux/macOS 上则相反（只有 python3）。
 * 逐个试 `python3 --version`，取第一个退出码为 0 的；全部失败仍返回 'python3'，
 * 让后续 spawn 的错误照常暴露，而不是静默吞掉。
 */
function resolvePython(): string {
  for (const cmd of ['python3', 'python', 'py']) {
    const probe = spawnSync(cmd, ['--version'], { encoding: 'utf-8' })
    if (probe.status === 0) return cmd
  }
  return 'python3'
}

export function createDevWorkbenchPlugins(
  rootDir: string,
  opts: { onAppendixSaved?: () => void } = {},
): Plugin[] {
  const appendixDir = path.resolve(rootDir, 'src/data/appendix')
  const decisionsFile = path.resolve(rootDir, '../data/feedback/decisions.json')
  const reviewMdFile = path.resolve(rootDir, '../data/feedback/review.md')
  const backfillSqlFile = path.resolve(rootDir, '../data/feedback/backfill.sql')
  const applyScript = path.resolve(rootDir, '../scripts/apply_feedback.py')

  return [
    {
      name: 'iceberg-dev-workbench',
      apply: 'serve',
      configureServer(server) {
        server.middlewares.use(async (req, res, next) => {
          const url = (req.url || '').split('?')[0]

          if (url === '/__appendix-save' && req.method === 'POST') {
            try {
              const body = JSON.parse(await readBody(req)) as { file?: string; content?: string }
              const fileName = String(body.file || '').trim()
              if (!ALLOWED_APPENDIX_FILES.has(fileName)) {
                sendJson(res, 400, { ok: false, error: `Unsupported appendix file: ${fileName}` })
                return
              }
              const target = path.resolve(appendixDir, fileName)
              if (!target.startsWith(appendixDir + path.sep)) {
                sendJson(res, 403, { ok: false, error: 'Invalid path' })
                return
              }
              fs.mkdirSync(appendixDir, { recursive: true })
              fs.writeFileSync(target, String(body.content ?? ''), 'utf-8')
              opts.onAppendixSaved?.()
              sendJson(res, 200, { ok: true })
            } catch (err) {
              sendJson(res, 500, { ok: false, error: (err as Error).message })
            }
            return
          }

          if (url === '/__feedback-decisions') {
            if (req.method === 'GET') {
              try {
                if (!fs.existsSync(decisionsFile)) {
                  sendJson(res, 200, { decisions: {} })
                  return
                }
                const parsed = JSON.parse(fs.readFileSync(decisionsFile, 'utf-8'))
                sendJson(res, 200, { decisions: parsed && typeof parsed === 'object' ? parsed : {} })
              } catch (err) {
                sendJson(res, 500, { ok: false, error: (err as Error).message })
              }
              return
            }
            if (req.method === 'POST') {
              try {
                const body = JSON.parse(await readBody(req)) as { decisions?: unknown }
                if (!body.decisions || typeof body.decisions !== 'object' || Array.isArray(body.decisions)) {
                  sendJson(res, 400, { ok: false, error: 'decisions object is required' })
                  return
                }
                fs.mkdirSync(path.dirname(decisionsFile), { recursive: true })
                fs.writeFileSync(decisionsFile, JSON.stringify(body.decisions, null, 2), 'utf-8')
                sendJson(res, 200, { ok: true })
              } catch (err) {
                sendJson(res, 500, { ok: false, error: (err as Error).message })
              }
              return
            }
          }

          if (url === '/__feedback-apply') {
            const canBackfill = hasServiceRoleKey(rootDir)
            if (req.method === 'GET') {
              sendJson(res, 200, { ready: fs.existsSync(applyScript), canBackfill })
              return
            }
            if (req.method === 'POST') {
              if (!fs.existsSync(applyScript)) {
                sendJson(res, 404, { ok: false, stderr: 'apply_feedback.py not found', canBackfill })
                return
              }
              const tmpCsv = path.join(os.tmpdir(), `iceberg-feedback-${Date.now()}.csv`)
              try {
                const body = JSON.parse(await readBody(req)) as {
                  rows?: Array<Record<string, unknown>>
                  write?: boolean
                }
                const rows = Array.isArray(body.rows) ? body.rows : []
                const headers = ['id', 'item_id', 'changes', 'note', 'user_id', 'status', 'applied', 'created_at']
                const lines = [headers.join(',')]
                for (const row of rows) {
                  lines.push(headers.map((h) => csvCell(row[h])).join(','))
                }
                fs.writeFileSync(tmpCsv, lines.join('\n') + '\n', 'utf-8')
                fs.mkdirSync(path.dirname(decisionsFile), { recursive: true })

                const args = [
                  applyScript,
                  '--csv', tmpCsv,
                  '--decisions', decisionsFile,
                  '--review-md', reviewMdFile,
                  '--emit-sql', backfillSqlFile,
                ]
                if (body.write) args.push('--write')

                const proc = spawnSync(resolvePython(), args, {
                  cwd: path.resolve(rootDir, '..'),
                  encoding: 'utf-8',
                })

                const ok = proc.status === 0
                if (ok && body.write) opts.onAppendixSaved?.()

                const reviewMd = fs.existsSync(reviewMdFile) ? fs.readFileSync(reviewMdFile, 'utf-8') : ''
                const backfillSql = fs.existsSync(backfillSqlFile) ? fs.readFileSync(backfillSqlFile, 'utf-8') : ''
                sendJson(res, ok ? 200 : 500, {
                  ok,
                  stdout: proc.stdout || '',
                  stderr: proc.stderr || '',
                  reviewMd,
                  backfillSql,
                  canBackfill,
                })
              } catch (err) {
                sendJson(res, 500, { ok: false, stderr: (err as Error).message, canBackfill })
              } finally {
                if (fs.existsSync(tmpCsv)) {
                  try { fs.unlinkSync(tmpCsv) } catch {}
                }
              }
              return
            }
          }

          next()
        })
      },
    },
  ]
}

import fs from 'node:fs'
import path from 'node:path'
import type { Plugin } from 'vite'
import { APPENDIX_TABLES, parseAppendix, type AppendixRaw } from '../src/lib/iceberg/appendix'
import { compileIcebergDataset } from '../src/lib/iceberg/compileDataset'

function readAppendixFromDisk(rootDir: string): AppendixRaw {
  const dir = path.resolve(rootDir, 'src/data/appendix')
  const raw: AppendixRaw = {
    overrides: '',
    categories: '',
    references: '',
    reading: '',
    related: '',
    contributors: '',
    extra: '',
    entities: '',
  }
  for (const def of APPENDIX_TABLES) {
    const file = path.join(dir, def.file)
    if (fs.existsSync(file)) {
      raw[def.key] = fs.readFileSync(file, 'utf-8').replace(/^\uFEFF/, '')
    }
  }
  return raw
}

export function createDataCompilerPlugin(rootDir: string, base: string): {
  plugin: Plugin
  invalidate: () => void
} {
  const normBase = base.endsWith('/') ? base : `${base}/`
  const icebergPath = path.resolve(rootDir, 'src/data/iceberg.json')
  const appendixDir = path.resolve(rootDir, 'src/data/appendix')

  let cachedAssets: Map<string, string> | null = null

  function getAssets(): Map<string, string> {
    if (cachedAssets) return cachedAssets
    const rawJson = JSON.parse(fs.readFileSync(icebergPath, 'utf-8'))
    const appendix = parseAppendix(readAppendixFromDisk(rootDir))
    if (appendix.violations.length) {
      console.warn('[dataCompiler] appendix violations:', appendix.violations)
    }
    const compiled = compileIcebergDataset(rawJson, appendix, 'corner')

    const assets = new Map<string, string>()
    assets.set('data/wall-index.json', JSON.stringify(compiled.wallIndex))
    for (const shard of compiled.shards) {
      assets.set(`data/shards/tier-${shard.tierIndex}.json`, JSON.stringify(shard))
    }
    assets.set('data/shards/search-corpus.json', JSON.stringify(compiled.searchCorpus))
    assets.set('data/stars-graph.json', JSON.stringify(compiled.starsGraph))
    assets.set('data/berg-graph.json', JSON.stringify(compiled.bergGraph))

    cachedAssets = assets
    return assets
  }

  function invalidate() {
    cachedAssets = null
  }

  const isDataSourceFile = (file: string) => {
    const resolved = path.resolve(file)
    return resolved === icebergPath || resolved.startsWith(appendixDir + path.sep)
  }

  const plugin: Plugin = {
    name: 'iceberg-data-compiler',
    configureServer(server) {
      const onFileChange = (file: string) => {
        if (isDataSourceFile(file)) invalidate()
      }
      server.watcher.on('change', onFileChange)
      server.watcher.on('add', onFileChange)
      server.watcher.on('unlink', onFileChange)

      server.middlewares.use((req, res, next) => {
        const urlRaw = (req.url || '').split('?')[0]
        let rel = ''
        if (urlRaw.startsWith(normBase)) {
          rel = urlRaw.slice(normBase.length)
        } else if (urlRaw.startsWith('/')) {
          rel = urlRaw.slice(1)
        }
        if (!rel.startsWith('data/')) {
          next()
          return
        }
        try {
          const hit = getAssets().get(rel)
          if (!hit) {
            next()
            return
          }
          res.statusCode = 200
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          res.setHeader('Cache-Control', 'no-cache')
          res.end(hit)
        } catch (err) {
          next(err as Error)
        }
      })
    },
    generateBundle() {
      const assets = getAssets()
      for (const [fileName, source] of assets.entries()) {
        this.emitFile({
          type: 'asset',
          fileName,
          source,
        })
      }
    },
  }

  return { plugin, invalidate }
}

/**
 * The block editor's Vite plugin: the routes under /__hadley/, each handed to the module that answers it. The editor's
 * browser code (browser-files.ts), Lima's reader for the browser, the bundle's files (bundle.ts), a block read and
 * changed (edits.ts), a picture added (upload.ts) or a file taken away (trash.ts), the versions (history-routes.ts),
 * and whether the server runs older code than lies on the disk (lib/code-stamp.ts). Writes go one at a time (write.ts).
 */
import type { Plugin } from 'vite'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { codeChanged } from '../../lib/code-stamp.ts'
import { browserFile } from './browser-files.ts'
import { serveBundleFile } from './bundle.ts'
import { handleDelete, handleGet, handleHeads, handleMerge, handleMove, handlePatch } from './edits.ts'
import { readHistory, writeHistory } from './history-routes.ts'
import { getLang, send } from './http.ts'
import { t, type Lang } from './i18n.ts'
import { handleTrash } from './trash.ts'
import { handleUpload } from './upload.ts'
import { oneAtATime } from './write.ts'

// Lima's own reader, for the browser: the editor shows the front matter's keys where outline() finds them
const limaDir = dirname(fileURLToPath(import.meta.resolve('@limaformat/lima')))
const LIMA_MODULE = /^\/__hadley\/lima\/([a-z0-9-]+\.js)$/

/** The editor's browser code (browser-files.ts). */
async function serveBrowserFile(res: ServerResponse, path: string, lang: Lang): Promise<void> {
  const file = await browserFile(path)
  if (!file) return send(res, 404, { error: `${t(lang, 'assetNotFound')}: ${path}` })
  res.statusCode = 200
  res.setHeader('Content-Type', file.type)
  res.setHeader('Cache-Control', 'no-store')
  res.end(file.body)
}

/** A module of @limaformat/lima's dist, by its plain name only: no path, no other file. */
async function serveLima(res: ServerResponse, filename: string, lang: Lang): Promise<void> {
  try {
    const content = await readFile(join(limaDir, filename), 'utf-8')
    res.statusCode = 200
    res.setHeader('Content-Type', 'application/javascript; charset=utf-8')
    res.setHeader('Cache-Control', 'no-store')
    res.end(content)
  } catch {
    send(res, 404, { error: `${t(lang, 'assetNotFound')}: ${filename}` })
  }
}

type PageRoute = (req: IncomingMessage, res: ServerResponse, lang: Lang) => Promise<void>

const reads = new Map<string, PageRoute>([
  ['/__hadley/heads', handleHeads],
  ['/__hadley/history', readHistory],
  ['/__hadley/history/steps', readHistory],
  ['/__hadley/history/version', readHistory],
])

const writes = new Map<string, PageRoute>([
  ['/__hadley/patch', handlePatch],
  ['/__hadley/delete', handleDelete],
  ['/__hadley/move', handleMove],
  ['/__hadley/merge', handleMerge],
  ['/__hadley/upload', (req, res) => oneAtATime(() => handleUpload(req, res))],
  ['/__hadley/trash', (req, res, lang) => oneAtATime(() => handleTrash(req, res, lang))],
  ['/__hadley/history/restore', writeHistory],
  ['/__hadley/history/name', writeHistory],
  ['/__hadley/history/delete', writeHistory],
  ['/__hadley/history/step', writeHistory],
])

function pageRoute(method: string, path: string): PageRoute | undefined {
  if (method === 'POST') return writes.get(path)
  if (method !== 'GET') return
  if (path.startsWith('/__hadley/block/')) return handleGet
  if (path.startsWith('/__hadley/files/')) return (_req, res, lang) => serveBundleFile(res, path, lang)
  return reads.get(path)
}

// said once in the terminal, whatever the pages ask
let toldStale = false

export function blockEditorPlugin(firstBuild: Promise<void>): Plugin {
  return {
    name: 'hadley-block-editor',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = req.url ?? ''
        if (!url.startsWith('/__hadley/')) return next()

        const method = req.method ?? 'GET'
        const lang = getLang(req)
        const path = url.split('?')[0]!

        let handler: Promise<void>

        if (method === 'GET' && url.startsWith('/__hadley/editor/')) {
          handler = serveBrowserFile(res, path, lang)
        } else if (method === 'GET' && LIMA_MODULE.test(url)) {
          handler = serveLima(res, LIMA_MODULE.exec(url)?.[1] ?? '', lang)
        } else if (method === 'GET' && path === '/__hadley/stale') {
          // hadley's own code changed since the start: the editor asks the author to restart (lib/code-stamp.ts)
          handler = codeChanged().then((stale) => {
            if (stale && !toldStale) {
              toldStale = true
              console.warn("[dev]   hadley's own code changed since the dev server started: restart it (Ctrl+C)")
            }
            send(res, 200, { stale })
          })
        } else {
          const route = pageRoute(method, path)
          if (!route) return send(res, 404, { error: t(lang, 'notFound') })
          handler = firstBuild.then(() => route(req, res, lang))
        }

        handler.catch((err) => {
          if (!res.headersSent) send(res, 500, { error: String(err) })
        })
      })
    },
  }
}

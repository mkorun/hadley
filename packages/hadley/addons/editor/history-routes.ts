/**
 * The routes of the time machine (history.ts), under `/__hadley/history`: the versions of a page, the text of one,
 * going back to one, and naming one. The page is named by its URL path; its file comes from the pages the build
 * registered (pageHeads), never from the browser, and a version only by a hash its log names. Undo and redo step
 * through them as an editor's stacks (history.ts, steps). Reads are a source read for lib/dev-guard.ts, as
 * `/__hadley/block/` is; going back to a version, undo and redo are changes of the page as the editor's, made on the
 * revision the panel showed, by the one write path (write.ts). Deleting takes one version or every unnamed one, never
 * the one the page stands at.
 */
import { readFile } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { siteHistory, undone, NAME_MAX, type Step } from './history.ts'
import { t, type Lang } from './i18n.ts'
import { pageHeads } from './blocks.ts'
import { readBody, send } from './http.ts'
import { missingFile, revisionOf } from './source.ts'
import { answer, oneAtATime, STALE, unknownPage, write } from './write.ts'

const HASH = /^[0-9a-f]{64}$/

/** What a step would take back or bring back, for the button's title. */
const summary = (step: Step | undefined) =>
  step && {
    at: step.change.at,
    by: step.change.by,
    ...(step.change.what ? { what: step.change.what } : {}),
    ...(step.change.agent ? { agent: step.change.agent } : {}),
  }

const fileOf = (path: unknown): string | undefined =>
  typeof path === 'string' && path.startsWith('/') ? pageHeads.get(path)?.filePath : undefined

export async function readHistory(req: IncomingMessage, res: ServerResponse, lang: Lang): Promise<void> {
  const versions = siteHistory()
  const url = new URL(req.url ?? '/', 'http://localhost')
  const path = url.searchParams.get('path') ?? ''
  const file = fileOf(path)
  if (!file) return answer(res, lang, unknownPage(path))
  if (url.pathname.endsWith('/version')) {
    const text = await versions.content(file, url.searchParams.get('hash') ?? '')
    if (text === undefined) return send(res, 404, { error: t(lang, 'versionUnknown') })
    return send(res, 200, { text })
  }
  let revision: string
  try {
    revision = revisionOf(await readFile(file))
  } catch (error) {
    if (!missingFile(error)) throw error
    return answer(res, lang, STALE)
  }
  if (url.pathname.endsWith('/steps')) {
    const { undo, redo } = await versions.steps(file)
    return send(res, 200, {
      revision,
      ...(undo ? { undo: summary(undo) } : {}),
      ...(redo ? { redo: summary(redo) } : {}),
    })
  }
  // the version the page stands at, which undo or redo may have moved from the newest
  const at = await versions.standing(file)
  const listed = await versions.list(file)
  // the versions undo took the page away from: the card shows them as undone
  const away = at === undefined ? [] : [...undone([...listed].reverse(), at)]
  return send(res, 200, { revision, at, undone: away, versions: listed })
}

export async function writeHistory(req: IncomingMessage, res: ServerResponse, lang: Lang): Promise<void> {
  const versions = siteHistory()
  const url = new URL(req.url ?? '/', 'http://localhost')
  let body: Record<string, unknown>
  try {
    const parsed: unknown = JSON.parse(await readBody(req, lang))
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error()
    body = parsed as Record<string, unknown>
  } catch {
    return send(res, 400, { error: t(lang, 'invalidRequestBody') })
  }
  const file = fileOf(body['path'])
  if (!file) return answer(res, lang, STALE)
  // the revision of the file the panel or the buttons showed: a step or a version goes onto that page only
  const revision = body['revision']
  if (url.pathname === '/__hadley/history/step') {
    const way = body['way']
    if ((way !== 'undo' && way !== 'redo') || typeof revision !== 'string' || !HASH.test(revision))
      return send(res, 400, { error: t(lang, 'invalidRequestBody') })
    return answer(res, lang, await write(file, revision, { by: 'step', way }))
  }
  if (url.pathname === '/__hadley/history/delete' && body['unnamed'] === true) {
    return send(res, 200, { removed: await oneAtATime(() => versions.removeUnnamed(file)) })
  }
  const hash = body['hash']
  if (typeof hash !== 'string' || !HASH.test(hash)) return send(res, 400, { error: t(lang, 'invalidRequestBody') })

  if (url.pathname === '/__hadley/history/name') {
    const name = body['name']
    const at = body['at']
    if (typeof name !== 'string' || name.length > NAME_MAX || (at !== undefined && typeof at !== 'number'))
      return send(res, 400, { error: t(lang, 'invalidRequestBody') })
    if (!(await versions.name(file, hash, name, at))) return send(res, 404, { error: t(lang, 'versionUnknown') })
    return send(res, 200, { ok: true })
  }
  if (url.pathname === '/__hadley/history/delete') {
    const at = body['at']
    if (typeof at !== 'number') return send(res, 400, { error: t(lang, 'invalidRequestBody') })
    if (!(await oneAtATime(() => versions.remove(file, at, hash))))
      return send(res, 404, { error: t(lang, 'versionUnknown') })
    return send(res, 200, { ok: true })
  }

  // going back to a version, which the card names by its time (Michael, 2026-11-09)
  if (typeof revision !== 'string' || !HASH.test(revision))
    return send(res, 400, { error: t(lang, 'invalidRequestBody') })
  const from = body['at']
  const change = { by: 'restore' as const, hash, ...(typeof from === 'number' ? { from } : {}) }
  return answer(res, lang, await write(file, revision, change))
}

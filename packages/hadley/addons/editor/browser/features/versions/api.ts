// The routes of the time machine (addons/editor/history-routes.ts), as the versions card asks them: each answer is
// what it holds, or the message to show.
import type { Change } from '../../core/changes.ts'
import { answer, change, post, serverError } from '../../core/request.ts'
import { T, withLang } from '../../core/texts.ts'

export interface Version extends Change {
  hash: string
  name?: string
}

/** `stale`: the page changed since the card showed it (core/request.ts). */
export type Answer<T> = { ok: true; value: T } | { ok: false; error: string; stale?: boolean }

async function asked<T>(request: Promise<Response>, read: (data: Record<string, unknown>) => T): Promise<Answer<T>> {
  let res: Response
  try {
    res = await request
  } catch {
    return { ok: false, error: T.connectionFailedDev }
  }
  const data = await answer(res)
  return res.ok ? { ok: true, value: read(data) } : { ok: false, error: serverError(data) }
}

const query = (path: string, more = ''): string => `?path=${encodeURIComponent(path)}${more}`
const get = (url: string): Promise<Response> => fetch(withLang(url), { cache: 'no-store' })

/** The page's versions, newest first, the revision of its file as it is, and the version it stands at (undo, redo). */
export const listVersions = (
  path: string,
): Promise<Answer<{ revision: string; at: number | undefined; undone: Set<number>; versions: Version[] }>> =>
  asked(get(`/__hadley/history${query(path)}`), (data) => ({
    revision: typeof data['revision'] === 'string' ? data['revision'] : '',
    at: typeof data['at'] === 'number' ? data['at'] : undefined,
    undone: new Set(Array.isArray(data['undone']) ? (data['undone'] as number[]) : []),
    versions: Array.isArray(data['versions']) ? (data['versions'] as Version[]) : [],
  }))

/** The text of a version, or undefined where the log names it no more. */
export async function versionText(path: string, hash: string): Promise<string | undefined> {
  const got = await asked(get(`/__hadley/history/version${query(path, `&hash=${hash}`)}`), (data) => data['text'])
  return got.ok && typeof got.value === 'string' ? got.value : undefined
}

/** Brings `version` back, only onto the page of `revision` (else it is stale); a change of the page as any. */
export async function restoreVersion(path: string, version: Version, revision: string): Promise<Answer<true>> {
  try {
    const restored = await change('/__hadley/history/restore', { path, hash: version.hash, at: version.at, revision })
    return restored.ok ? { ok: true, value: true } : { ok: false, error: restored.error, stale: restored.stale }
  } catch {
    return { ok: false, error: T.connectionFailedDev }
  }
}

/** Keeps `version` under `name`, or takes its name with ''. */
export const keepVersion = (path: string, version: Version, name: string): Promise<Answer<true>> =>
  asked(post('/__hadley/history/name', { path, hash: version.hash, at: version.at, name }), () => true as const)

export const deleteVersion = (path: string, version: Version): Promise<Answer<true>> =>
  asked(post('/__hadley/history/delete', { path, hash: version.hash, at: version.at }), () => true as const)

/** Deletes every unnamed version but the page as it is; how many went. */
export const deleteUnnamed = (path: string): Promise<Answer<number>> =>
  asked(post('/__hadley/history/delete', { path, unnamed: true }), (data) =>
    typeof data['removed'] === 'number' ? data['removed'] : 0,
  )

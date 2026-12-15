// The transport the features share; what an answer means, each feature reads itself, but for one: a change made on
// another revision than the page's file has, or a block the server does not know (any more), is `stale` on every route
// that changes the page (addons/editor/write.ts).
import { T, withLang } from './texts.ts'

/** A POST of `body` as JSON to a /__hadley/* path, in the editor's language; each caller reads its answer itself. */
export const post = (path: string, body: unknown): Promise<Response> =>
  fetch(withLang(path), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

/** A response's JSON as an object, or an empty one where it has none. */
export const answer = async (res: Response): Promise<Record<string, unknown>> => {
  const data: unknown = await res.json().catch(() => ({}))
  return typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : {}
}

/** A message the server sent (`error`), or the unknown error's. */
export const serverError = (data: Record<string, unknown>): string =>
  typeof data['error'] === 'string' ? data['error'] : T.unknownError

/** Whether an answer says that the page shown is the file's no more. */
const isStale = (data: Record<string, unknown>): boolean => data['stale'] === true

/** The answer to a change of the page, in its one form (addons/editor/write.ts). */
export type Written = { ok: true } | { ok: false; status: number; stale: boolean; error: string }

// A successful reply describes the view that sent it. A swap or another field makes that description obsolete.
let view = 0
for (const event of ['hadley:swapping', 'hadley:editor-open', 'hadley:editor-close'])
  document.addEventListener(event, () => ++view)

export async function change(path: string, body: object): Promise<Written> {
  const mine = view
  const page = location.pathname
  const res = await post(path, { path: page, ...body })
  const data = await answer(res)
  if (!res.ok) return { ok: false, status: res.status, stale: isStale(data), error: serverError(data) }
  if (mine === view && page === location.pathname)
    document.dispatchEvent(new CustomEvent('hadley:written', { detail: { unpublishable: data['unpublishable'] } }))
  return { ok: true }
}

/** A block as the server has it: its text, and the revision of its file, which a change of the block names. */
export type Block = { text: string; revision: string } | { stale: true } | { failed: number; error: string }

/** Reads a block; rejects where the server does not answer. */
export async function readBlock(blockId: string): Promise<Block> {
  const res = await fetch(withLang(`/__hadley/block/${blockId}?path=${encodeURIComponent(location.pathname)}`), {
    cache: 'no-store',
  })
  const data = await answer(res)
  if (isStale(data)) return { stale: true }
  const { text, revision } = data
  if (!res.ok || typeof text !== 'string' || typeof revision !== 'string')
    return { failed: res.status, error: serverError(data) }
  return { text, revision }
}

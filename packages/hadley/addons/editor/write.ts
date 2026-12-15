/**
 * The one path every change of the editor to a page's Markdown file takes (docs/dev-server.md, "What is saved"): a
 * block edited, deleted, moved or merged (operations.ts), a version brought back, and undo and redo (history.ts). It
 * reads the file, checks that the change was made on the revision the file has, makes the text after the change, asks
 * the rule (rule.ts) and, for an edit, whether it did what it meant, keeps the page before and after the change as
 * versions, writes the file and answers in one form. Where a version cannot be kept, nothing is written.
 */
import { constants } from 'node:fs'
import { access, readFile, stat } from 'node:fs/promises'
import type { ServerResponse } from 'node:http'
import { notBuilt } from './blocks.ts'
import { send } from './http.ts'
import { siteHistory, type History } from './history.ts'
import { t, type Key, type Lang } from './i18n.ts'
import type { Operation, Refusal } from './operations.ts'
import { judge, claimAddress, type Verdict } from './rule.ts'
import { DirectoryNotWritable, replaceFile } from './replace.ts'
import { missingFile, readSource, revisionOf, sourceOf, written } from './source.ts'

/** What is changed: by an operation of the editor's, to a version of the page, or a step back or forth. */
export type Change =
  | { by: 'editor'; operation: () => Operation | Key }
  // `from`: the time of the version that comes back, for the card to name it
  | { by: 'restore'; hash: string; from?: number }
  | { by: 'step'; way: 'undo' | 'redo' }

/** How a change ended: written, with the file's new revision, or not, with why. */
export type Outcome =
  // `unpublishable`: what still keeps the page from publishing, none where nothing does
  | { ok: true; revision: string; unpublishable: string[] }
  // `said`: what the build or the system said, after the editor's own message
  | { ok: false; status: number; error: Key; said?: string[] }

/** What a change made on another revision than the file's gets, and a block the server does not know (any more). */
export const STALE = { ok: false, status: 409, error: 'stale' } as const

const not = (status: number, error: Key, said?: string[]): Extract<Outcome, { ok: false }> => ({
  ok: false,
  status,
  error,
  ...(said ? { said } : {}),
})
const changed = new Error('stale revision')
class PageWriteError extends Error {
  readonly key: Key
  constructor(key: Key, cause: unknown) {
    super(message(cause), { cause })
    this.key = key
  }
}

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error))

// The editor's writes one after another: each reads its file, checks the revision and writes before the next reads, so
// two changes at once cannot both pass the check and the second write over the first (review 2026-10-29)
let writing: Promise<unknown> = Promise.resolve()
export function oneAtATime<T>(work: () => Promise<T>): Promise<T> {
  const run = writing.then(work)
  writing = run.catch(() => undefined)
  return run
}

/** Read a page for a block, its head or a write. All three report the same source failure. */
export async function readPage(file: string, revision?: string) {
  try {
    const read = await readSource(file, revision)
    if ('raw' in read) return read
    return read.refused === 'stale' ? STALE : not(422, read.refused)
  } catch (error) {
    return missingFile(error) ? STALE : not(500, 'couldNotReadFile', [message(error)])
  }
}

/** Makes `change` to the page of `file`, if it was made on `revision`, the file's as it is; in its turn. */
export const write = (file: string, revision: string, change: Change): Promise<Outcome> =>
  oneAtATime(() => inTurn(file, revision, change))

async function inTurn(file: string, revision: string, change: Change): Promise<Outcome> {
  const versions = siteHistory()
  const source = await readPage(file, revision)
  if (!('raw' in source)) return source
  const before = source.raw

  // the page as it is, a version before anything else: undo and redo count from it, and nothing is lost by a change
  try {
    await versions.record(file, before, 'outside')
  } catch (error) {
    return not(500, 'versionNotKept', [message(error)])
  }

  const made = await after(versions, file, before, change)
  if ('ok' in made) return made
  const { text, keep } = made

  let candidate: Verdict['candidate']
  try {
    const verdict = await judge(file, before, text)
    candidate = verdict.candidate
    if (verdict.refused) return not(422, verdict.refused, candidate.reasons)
  } catch (error) {
    return not(500, 'cannotCheck', [message(error)])
  }
  const unfaithful = made.unfaithful?.()
  if (unfaithful) return not(422, unfaithful.refused)

  // The log and its objects must be recoverable before the page is replaced. A failed replacement rolls the log back.
  try {
    await keep(() => replacePage(file, text, revision))
  } catch (error) {
    if (error === changed) return STALE
    return not(500, error instanceof PageWriteError ? error.key : 'versionNotKept', [message(error)])
  }
  if (candidate.claim) claimAddress(candidate.claim)
  return { ok: true, revision: revisionOf(text), unpublishable: candidate.reasons }
}

/** Preserve the page's mode and check its bytes immediately before replacing it. */
async function replacePage(file: string, text: string, revision: string): Promise<void> {
  try {
    await access(file, constants.W_OK)
    const { mode } = await stat(file)
    await replaceFile(
      file,
      text,
      async () => {
        if (revisionOf(await readFile(file)) !== revision) throw changed
      },
      mode,
    )
  } catch (error) {
    if (error === changed || missingFile(error)) throw changed
    throw new PageWriteError(
      error instanceof DirectoryNotWritable ? 'directoryNotWritable' : 'couldNotWriteFile',
      error,
    )
  }
}

/** The file's text after `change`, how its version is kept, and for an edit whether it did what it meant. */
async function after(
  versions: History,
  file: string,
  before: string,
  change: Change,
): Promise<
  { text: string; keep(install: () => Promise<void>): Promise<unknown>; unfaithful?(): Refusal | undefined } | Outcome
> {
  if (change.by === 'restore') {
    const text = await versions.content(file, change.hash)
    if (text === undefined) return not(404, 'versionUnknown')
    const from = change.from === undefined ? {} : { from: change.from }
    return { text, keep: (install) => versions.record(file, text, 'restore', from, install) }
  }
  if (change.by === 'step') {
    // no version of its own: the page stands at the one the step leads to
    const target = (await versions.steps(file))[change.way]?.target
    const text = target && (await versions.content(file, target.hash))
    if (!target || text === undefined) return not(404, 'versionUnknown')
    return { text, keep: (install) => versions.stand(file, target.at, install) }
  }
  const source = sourceOf(before)
  if ('refused' in source) return not(422, source.refused)
  const operation = change.operation()
  if (typeof operation === 'string') return operation === 'stale' ? STALE : not(400, operation)
  const applied = operation.apply(source.content)
  if (typeof applied !== 'string') return not(422, applied.refused)
  const text = written(source, applied)
  return {
    text,
    keep: (install) => versions.record(file, text, 'editor', { what: operation.what }, install),
    unfaithful: () => operation.unfaithful?.(source.content, applied),
  }
}

export function unknownPage(path: string): Outcome {
  return notBuilt(path) ? not(503, 'pageNotBuilt') : STALE
}

/** The one answer to a change: `ok` and the file's new revision, or the message, with `stale` where it is that. */
export function answer(res: ServerResponse, lang: Lang, outcome: Outcome): void {
  if (!outcome.ok) {
    const error = [t(lang, outcome.error), ...(outcome.said ?? [])].join('\n')
    return send(res, outcome.status, { error, ...(outcome.error === 'stale' ? { stale: true } : {}) })
  }
  const { revision, unpublishable } = outcome
  send(res, 200, { ok: true, revision, ...(unpublishable.length > 0 ? { unpublishable } : {}) })
}

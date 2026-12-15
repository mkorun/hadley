/**
 * What the editor changes in a page's Markdown, as its routes take it: a block read, saved (a new one below it too),
 * deleted, moved and merged, and the head of a page. Each change names its block and the revision of the file it was
 * made on; the change itself is a function of the page's text (operations.ts), which the one write path makes
 * (write.ts).
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { blockIdMap, headText, pageHeads, type BlockMapEntry } from './blocks.ts'
import { getLang, readBody, send } from './http.ts'
import { t, type Key, type Lang } from './i18n.ts'
import { edit, merge, move, remove, type Operation } from './operations.ts'
import { checkPage } from './rule.ts'
import { sourceOf } from './source.ts'
import { answer, readPage, unknownPage, write } from './write.ts'

export async function handleGet(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const lang = getLang(req)
  const blockId = (req.url ?? '').slice('/__hadley/block/'.length).split('?')[0]!
  const entry = blockIdMap.get(blockId)
  if (!entry)
    return answer(res, lang, unknownPage(new URL(req.url!, 'http://localhost').searchParams.get('path') ?? ''))
  const read = await readPage(entry.filePath, entry.revision)
  if (!('raw' in read)) return answer(res, lang, read)
  const source = sourceOf(read.raw)
  if ('refused' in source) return send(res, 422, { error: t(lang, source.refused) })

  const text = source.content.slice(entry.start, entry.end - 1)
  send(res, 200, { text: entry.head ? headText(entry.head, text) : text, revision: entry.revision })
}

/**
 * The head of the page at a URL path: the blocks that edit its title, its subtitle and its front matter, which the
 * editor opens where the theme marks them, and what its badge says. `unpublishable` is what keeps the page's file as it
 * is from being published (rule.ts), as long as something does.
 */
export async function handleHeads(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const path = new URL(req.url ?? '/', 'http://localhost').searchParams.get('path') ?? ''
  const heads = pageHeads.get(path)
  if (!heads) return answer(res, getLang(req), unknownPage(path))
  const read = await readPage(heads.filePath)
  if (!('raw' in read)) return answer(res, getLang(req), read)
  const { reasons } = await checkPage(heads.filePath, read.raw)
  send(res, 200, {
    ...(heads.title ? { title: heads.title } : {}),
    ...(heads.subtitle ? { subtitle: heads.subtitle } : {}),
    ...(heads.frontMatter ? { frontMatter: heads.frontMatter } : {}),
    ...(heads.undescribed ? { undescribed: true } : {}),
    ...(reasons.length > 0 ? { unpublishable: reasons } : {}),
  })
}

/**
 * The body of a request to change a block: JSON, with the block's id and the revision the change was made on. Without
 * them the request is answered, and there is none.
 */
async function asked(
  req: IncomingMessage,
  res: ServerResponse,
  lang: Lang,
): Promise<{ body: Record<string, unknown>; blockId: string; revision: string } | undefined> {
  const refuse = (status: number, error: Key) => void send(res, status, { error: t(lang, error) })
  // Check the Content-Type (spec 5.5)
  const type = req.headers['content-type'] ?? ''
  if (type.split(';')[0]!.trim().toLowerCase() !== 'application/json') return refuse(415, 'contentTypeMustBeJson')
  let parsed: unknown
  try {
    parsed = JSON.parse(await readBody(req, lang))
  } catch {
    return refuse(400, 'invalidJson')
  }
  if (!parsed || typeof parsed !== 'object') return refuse(400, 'invalidRequestBody')
  const body = parsed as Record<string, unknown>
  const { blockId, revision } = body
  if (typeof blockId !== 'string') return refuse(400, 'blockIdMissing')
  if (typeof revision !== 'string') return refuse(400, 'revisionMissing')
  return { body, blockId, revision }
}

async function changeBlock(
  res: ServerResponse,
  lang: Lang,
  { blockId, revision, body }: { blockId: string; revision: string; body: Record<string, unknown> },
  operation: (entry: BlockMapEntry) => Operation | Key,
) {
  const block = blockIdMap.get(blockId)
  if (!block) return answer(res, lang, unknownPage(typeof body.path === 'string' ? body.path : ''))
  answer(
    res,
    lang,
    await write(block.filePath, revision, {
      by: 'editor',
      operation() {
        const current = blockIdMap.get(blockId)
        return current?.revision === revision ? operation(current) : 'stale'
      },
    }),
  )
}

/** The block before or after the block of `blockId` in its file; a page's head is no neighbour. */
function neighbour(blockId: string, entry: BlockMapEntry, direction: 'up' | 'down'): BlockMapEntry | undefined {
  const ofFile = [...blockIdMap.entries()]
    .filter(([, other]) => other.filePath === entry.filePath && other.revision === entry.revision && !other.fixed)
    .sort(([, a], [, b]) => a.start - b.start)
  const index = ofFile.findIndex(([id]) => id === blockId)
  return ofFile[direction === 'up' ? index - 1 : index + 1]?.[1]
}

export async function handlePatch(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const lang = getLang(req)
  const request = await asked(req, res, lang)
  if (!request) return
  const { newText, below } = request.body
  // Check the required fields before reading the map (spec 5.5)
  if (typeof newText !== 'string') return send(res, 400, { error: t(lang, 'newTextMissing') })
  if (below !== undefined && below !== true) return send(res, 400, { error: t(lang, 'invalidRequestBody') })
  await changeBlock(res, lang, request, (entry) =>
    below && entry.fixed ? 'blockFixed' : edit(entry, newText, below === true),
  )
}

export async function handleDelete(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const lang = getLang(req)
  const request = await asked(req, res, lang)
  if (!request) return
  await changeBlock(res, lang, request, (entry) => (entry.fixed ? 'blockFixed' : remove(entry)))
}

export async function handleMove(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const lang = getLang(req)
  const request = await asked(req, res, lang)
  if (!request) return
  const { direction } = request.body
  if (direction !== 'up' && direction !== 'down') return send(res, 400, { error: t(lang, 'directionInvalid') })
  await changeBlock(res, lang, request, (entry) => {
    if (entry.fixed) return 'blockFixed'
    const other = neighbour(request.blockId, entry, direction)
    if (!other) return direction === 'up' ? 'firstBlockCannotMoveUp' : 'lastBlockCannotMoveDown'
    return direction === 'up' ? move(other, entry) : move(entry, other)
  })
}

export async function handleMerge(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const lang = getLang(req)
  const request = await asked(req, res, lang)
  if (!request) return
  const { direction } = request.body
  if (direction !== 'up' && direction !== 'down') return send(res, 400, { error: t(lang, 'directionInvalid') })
  await changeBlock(res, lang, request, (entry) => {
    if (entry.fixed) return 'blockFixed'
    if (!entry.isParagraph) return 'mergeOnlyForTextBlocks'
    const other = neighbour(request.blockId, entry, direction)
    if (!other) return direction === 'up' ? 'firstBlockHasNoPredecessor' : 'lastBlockHasNoSuccessor'
    if (!other.isParagraph) return 'neighborNotTextBlock'
    return direction === 'up' ? merge(other, entry) : merge(entry, other)
  })
}

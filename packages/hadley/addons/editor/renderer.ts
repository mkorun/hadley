import { createHash } from 'node:crypto'
import type { BlockToken, ParsedDocument } from '../../case/index.ts'
import type { BlockMapEntry, PageHeads } from './blocks.ts'
import { seen } from './history.ts'
import { revisionOf } from './source.ts'

export interface PageBlocks {
  blocks: Map<string, BlockMapEntry>
  heads: PageHeads
  id(start: number): string | undefined
}

/**
 * The ids rendered into one page and the source locations they name once its HTML is written. Each id includes
 * the file, its byte revision and the block's source offset, so an unchanged block of the same revision keeps its id.
 */
export function pageBlocks(
  doc: Pick<ParsedDocument, 'blocks' | 'heads' | 'options'>,
  filePath: string,
  rawDoc: string,
  page: { invalidUtf8?: Buffer; title?: string; subtitle?: string; undescribed?: true },
): PageBlocks {
  const blocks = new Map<string, BlockMapEntry>()
  // the page as the build read it is a version, if it changed (history.ts)
  if (!page.invalidUtf8) seen(filePath, rawDoc)
  const revision = revisionOf(page.invalidUtf8 ?? rawDoc)
  const idOf = (start: number, head?: 'title' | 'subtitle' | 'front matter'): string =>
    createHash('sha256')
      .update(JSON.stringify([filePath, revision, start, head]))
      .digest('hex')
      .slice(0, 32)
  const startToId = new Map<number, string>()
  const returnsBefore = carriageReturnsBefore(rawDoc)
  // the build counts in the file as it is, the editor in its text with LF (source.ts, sourceOf): with CRLF, a
  // block moves back by the carriage returns before it, and its end, which falls between \r and \n, goes past the \n
  const inText = (start: number, end: number) => ({
    start: start - returnsBefore(start),
    end: end - returnsBefore(end) + (rawDoc[end - 1] === '\r' ? 1 : 0),
  })

  doc.blocks.forEach((block) => {
    if (block.start === undefined || block.end === undefined) return
    const id = idOf(block.start)
    startToId.set(block.start, id)
    blocks.set(id, {
      filePath,
      ...inText(block.start, block.end),
      revision,
      options: doc.options,
      isParagraph: block.type === 'paragraph',
    })
  })

  const at = (block: BlockToken, head: 'title' | 'subtitle' | 'front matter') => {
    const id = idOf(block.start, head)
    blocks.set(id, {
      filePath,
      ...inText(block.start, block.end),
      revision,
      options: doc.options,
      fixed: true,
      ...(head === 'front matter' ? {} : { head }),
    })
    return id
  }
  const { title, subtitle, frontMatter } = doc.heads
  const frontMatterId = frontMatter ? at(frontMatter, 'front matter') : undefined
  // a title or subtitle the text does not give comes from the front matter
  const titleId = title ? at(title, 'title') : page.title !== undefined ? frontMatterId : undefined
  const subtitleId = subtitle ? at(subtitle, 'subtitle') : page.subtitle !== undefined ? frontMatterId : undefined
  const heads: PageHeads = {
    filePath,
    ...(titleId ? { title: { id: titleId, from: title ? 'text' : 'front matter' } } : {}),
    ...(subtitleId ? { subtitle: { id: subtitleId, from: subtitle ? 'text' : 'front matter' } } : {}),
    ...(frontMatterId ? { frontMatter: { id: frontMatterId } } : {}),
    ...(page.undescribed ? { undescribed: true as const } : {}),
  }

  return { blocks, heads, id: (start: number) => startToId.get(start) }
}

/** How many carriage returns `text` has before an index. */
function carriageReturnsBefore(text: string): (index: number) => number {
  const positions: number[] = []
  for (let i = text.indexOf('\r'); i !== -1; i = text.indexOf('\r', i + 1)) positions.push(i)
  return (index) => {
    let low = 0
    let high = positions.length
    while (low < high) {
      const middle = (low + high) >> 1
      if (positions[middle]! < index) low = middle + 1
      else high = middle
    }
    return low
  }
}

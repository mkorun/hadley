/**
 * The line in a page's file of what a problem is about (lib/problems.ts): a front matter field, or a node of its
 * Markanto, by the parser's annotation of it. None where neither says.
 */
import { inspectCore, splitFrontMatter } from '@limaformat/lima'
import { LineMap } from '@markantolang/parser'
import { fieldOf } from '../case/prepare-document.ts'
import type { Page } from './site.ts'

/**
 * The line of the front matter field `field` in `source`: of its key at the top level, as Lima reads it, quoted or
 * not, and as it is written, under the field's name or another that `aliases` gives it (case/prepare-document.ts).
 * None where the file has no front matter that closes, or Lima does not read it.
 */
export function fieldLine(
  source: string,
  field: string | undefined,
  aliases: Record<string, string>,
): number | undefined {
  if (field === undefined) return undefined
  const split = splitFrontMatter(source)
  if (split.kind !== 'present') return undefined
  const found = inspectCore(split.document).keys.find(
    ({ path }) => path.length === 1 && fieldOf(path[0]!, aliases) === field,
  )
  return found === undefined ? undefined : split.documentStartLine + found.span.start.line - 1
}

/** The line of `source` that the character at `offset` stands on, as Markanto counts lines: CRLF ends one. */
export const lineAt = (source: string, offset: number): number => new LineMap(source).pointAt(offset).line

/** The line in the page's file of `node`, a node of its Markanto, whose parser counts after the front matter. */
export function nodeLine(page: Pick<Page, 'source' | 'doc'>, node: object): number | undefined {
  const start = page.doc.parsed.annotations?.forNode(node)?.range.start
  if (start === undefined) return undefined
  return lineAt(page.source, page.doc.baseOffset) - 1 + start.line
}

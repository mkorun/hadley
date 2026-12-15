/**
 * What the editor changes in a page's Markdown, each a function from the page's text to its text: a block edited (a
 * new one below it too), deleted, moved and merged. They read no file and write none (write.ts does), and count in the
 * text with LF line ends, as the blocks' offsets do (renderer.ts). An edit also says whether it did what it meant and
 * nothing else (docs/dev-server.md, "What is saved").
 */
import { checkOnlyEditedBlockChanged, parseDocument } from '../../case/index.ts'
import { lf } from '../../lib/platform.ts'
import { headLine, type BlockMapEntry } from './blocks.ts'
import type { What } from './history.ts'
import type { Key } from './i18n.ts'

/** Why a change is not made, as a text of the editor's (i18n.ts). */
export interface Refusal {
  refused: Key
}

export interface Operation {
  /** what the version it makes says of it (history.ts) */
  what: What
  /** the page's text after the change, or why there is none */
  apply(content: string): string | Refusal
  /** why the text after the change is not what the change meant, where it is not */
  unfaithful?(before: string, after: string): Refusal | undefined
}

/**
 * A line without the spaces and tabs around it, the whitespace Markanto takes in a line: one of nothing else is blank.
 * `trim()` takes more, U+FEFF among it, which is a character of the text (review 2026-12-14).
 */
const unspaced = (line: string) => line.replace(/^[ \t]+|[ \t]+$/g, '')

/**
 * A block's text with one blank line between its parts, as Markanto writes them, and none at its start or its end:
 * Enter pressed to make room for a paragraph left two blank lines in the file (2026-11-05). Inside a code fence every
 * line stays as it is.
 */
export function blankLinesOnce(text: string): string {
  const lines: string[] = []
  let fence: { mark: string; length: number } | undefined
  for (const line of text.split('\n')) {
    const marker = /^[ \t]*(`{3,}|~{3,})/.exec(line)?.[1]
    if (fence) {
      if (marker && marker[0] === fence.mark && marker.length >= fence.length && unspaced(line) === marker)
        fence = undefined
    } else {
      if (unspaced(line) === '' && (lines.length === 0 || unspaced(lines.at(-1)!) === '')) continue
      if (marker) fence = { mark: marker[0]!, length: marker.length }
    }
    lines.push(line)
  }
  while (!fence && lines.length > 0 && unspaced(lines.at(-1)!) === '') lines.pop()
  return lines.join('\n')
}

/**
 * `block` with `newText` for its text, or, with `below`, `newText` as a new block after it, which leaves the block's
 * own text as it is, byte for byte (review 2026-11-05).
 */
export function edit(block: BlockMapEntry, newText: string, below: boolean): Operation {
  return {
    what: below ? 'new' : 'edit',
    apply(content) {
      // a title or subtitle comes as its text and goes back into its line
      const line = block.head ? headLine(block.head, lf(newText)) : undefined
      if (block.head && line === undefined) return { refused: 'headEmpty' }
      const text = line ?? lf(newText)
      // a lone \r is no line end the file could get back: before a \n it would be one, \r\r\n in a file with CRLF
      if (text.includes('\r')) return { refused: 'loneCarriageReturn' }
      const own = content.slice(block.start, block.end)
      // spaces, tabs and blank lines alone are no block to Markanto: nothing would be inserted
      if (below && blankLinesOnce(text) === '') return { refused: 'nothingInserted' }
      // the front matter is Lima, whose block scalars keep every blank line they hold (review 2026-11-05): only its
      // end is trimmed; Markdown gets one blank line between its parts. A textarea's text can end with \n
      const written = below
        ? `${own.replace(/\n+$/, '')}\n\n${blankLinesOnce(text)}`
        : block.fixed && !block.head
          ? text.replace(/\n+$/, '')
          : blankLinesOnce(text)
      return `${content.slice(0, block.start)}${written}\n${content.slice(block.end)}`
    },
    unfaithful(before, after) {
      // The publish check does not see a construct that silently changes the meaning of NEIGHBOURING content (a fence
      // opened by mistake that swallows the next block): every block outside the edited one must still mean what it
      // meant before, on a page that cannot publish too (checkOnlyEditedBlockChanged then compares through
      // RecoveryDocument/ErrorBlock).
      if (!checkOnlyEditedBlockChanged(before, after, { start: block.start, end: block.end }).ok)
        return { refused: 'editChangedOtherContent' }
      // A subtitle the text gives stays one: neither its own edit (`one__ two __three` would close `__` early) nor a
      // front matter that gives one may turn its line into a paragraph, which could then be deleted (review
      // 2026-11-05). The check above compares Markanto's blocks before the subtitle is taken: it cannot see this. A
      // title that is none any more leaves the page without one, which the publish check says.
      const had = parseDocument(before, block.options).heads.subtitle
      if (had && !parseDocument(after, block.options).heads.subtitle) return { refused: 'headLost' }
      return undefined
    },
  }
}

/** Without `block`, and without a single empty line right after it. */
export function remove(block: BlockMapEntry): Operation {
  return {
    what: 'delete',
    apply(content) {
      const blank = content[block.end] === '\n' ? 1 : 0
      return content.slice(0, block.start) + content.slice(block.end + blank)
    },
  }
}

/** The blocks `upper` and `lower`, which stand one after the other, in each other's place. */
export function move(upper: BlockMapEntry, lower: BlockMapEntry): Operation {
  return {
    what: 'move',
    apply(content) {
      const first = content.slice(upper.start, upper.end)
      const between = content.slice(upper.end, lower.start) // the empty line between the blocks
      // the last block of a file without a final line end gets one, so that what stands between keeps the two apart
      const second = content.slice(lower.start, lower.end)
      const ended = second.endsWith('\n') ? second : `${second}\n`
      return content.slice(0, upper.start) + ended + between + first + content.slice(lower.end)
    },
  }
}

/** The paragraphs `upper` and `lower`, which stand one after the other, as one: a line break where they met. */
export function merge(upper: BlockMapEntry, lower: BlockMapEntry): Operation {
  return {
    what: 'merge',
    apply(content) {
      // without its line end, and without the empty line between them
      const first = content.slice(upper.start, upper.end - 1)
      return `${content.slice(0, upper.start)}${first}\n${content.slice(lower.start)}`
    },
  }
}

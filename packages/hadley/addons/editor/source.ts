/**
 * A page's Markdown file as the editor edits it: its revision, and its text in LF, which is written back with the line
 * ends the file had.
 */
import { isUtf8 } from 'node:buffer'
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { lf } from '../../lib/platform.ts'
import type { Refusal } from './operations.ts'

/**
 * The revision of a file: the SHA-256 hash of its bytes. A block's id comes from it (renderer.ts), and
 * a change is made on one (docs/dev-server.md, "What is saved").
 */
export const revisionOf = (raw: string | Buffer): string => createHash('sha256').update(raw).digest('hex')

export const missingFile = (error: unknown): boolean => (error as NodeJS.ErrnoException)?.code === 'ENOENT'

/** Read bytes before decoding. A revision mismatch takes precedence over any problem in the new text. */
export async function readSource(file: string, revision?: string): Promise<{ raw: string } | Refusal> {
  const bytes = await readFile(file)
  if (revision !== undefined && revisionOf(bytes) !== revision) return { refused: 'stale' }
  if (!isUtf8(bytes)) return { refused: 'invalidUtf8' }
  return { raw: bytes.toString('utf8') }
}

/** A file's text as the editor edits it: with LF line ends. */
export interface Source {
  content: string
  crlf: boolean // the file has CRLF throughout, and gets it back on writing
}

/**
 * The block offsets count one character for a line end (renderer.ts), so the editor edits a file with CRLF line ends
 * in LF and writes it back with CRLF. A file that mixes line ends, or has a carriage return alone, could not be
 * written back as it was: it is refused, by what it has.
 */
export function sourceOf(raw: string): Source | Refusal {
  const content = lf(raw)
  const crlfs = raw.length - content.length
  const lineFeeds = content.split('\n').length - 1
  if (content.includes('\r')) return { refused: 'fileLoneCarriageReturn' }
  if (crlfs > 0 && crlfs !== lineFeeds) return { refused: 'mixedLineEnds' }
  return { content, crlf: crlfs > 0 }
}

/** `text`, edited in LF, with the line ends of the file it came from. */
export const written = (source: Source, text: string): string => (source.crlf ? text.replace(/\n/g, '\r\n') : text)

// case — the front matter of a raw document, shared by parseDocument() and the post-patch integrity check
// (integrity.ts), which both need the exact same md/baseOffset for it. Where the front matter stands is not decided
// here: Lima's splitFrontMatter says (docs/content.md). The title comes from the syntax tree (title.ts).

import { LimaError, parse as limaparse, splitFrontMatter } from '@limaformat/lima'
import { normalizeTransport } from '@markantolang/parser'
import type { CaseOptions, ParseErrorInfo } from './types.ts'

/**
 * How hadley parses content. No text nests this deep, and memory grows with the square of the depth: a list of 450
 * levels took 660 MB, from a page of 200 KB. A page past it is a problem of the page.
 */
export const PARSE_OPTIONS = { errorRecovery: true, resourceBudget: { maxFrames: 128 } } as const

/**
 * The field a key of the front matter names: the key in Unicode's composed form (NFC), or the field `aliases` makes
 * it another name of (metadata.<field>.aliases in config.lima).
 */
export function fieldOf(key: string, aliases: Record<string, string>): string {
  const composed = key.normalize('NFC')
  return Object.hasOwn(aliases, composed) ? aliases[composed]! : composed
}

export interface PreparedDocument {
  /** The text Markanto reads: the file from the line after the closing --- on, or all of it without a front matter
   * that closes. */
  md: string
  metadata: Record<string, any>
  /** Where Markanto counts from in the file, so that block.start and block.end point into it directly (JS string
   * indices): the start of `md`, or the character after the byte order mark Markanto passes over there. */
  baseOffset: number
  /** Why the front matter is not what it says: Lima rejected it (it is then empty), or it gives a field twice; a
   * published page fails on it. */
  frontMatterErrors?: ParseErrorInfo[]
  /** The front matter could not be read at all, so its fields are missing: what follows from that is no fault of its
   * own (lib/front-matter.ts). */
  frontMatterUnread?: true
  /** Where the text between the two lines of --- stands in the file, its last line end included. */
  frontMatterRange?: { start: number; end: number }
}

/** A message of Lima without the line Lima counts, which follows what the message says and stands before its hint:
 * what the message quotes of the front matter stays as it is. */
function withoutLine(message: string, line: number): string {
  const position = ` at line ${line}`
  const at = message.lastIndexOf(position)
  return at === -1 ? message : message.slice(0, at) + message.slice(at + position.length)
}

export function prepareDocument(rawDoc: string, options: CaseOptions): PreparedDocument {
  const split = splitFrontMatter(rawDoc)
  // the text is what follows the front matter; all of the file, where it has none that closes
  const [md, textStart] = split.kind === 'present' ? [split.body, split.bodyStart] : [rawDoc, 0]
  // Markanto passes over one byte order mark at the start of its text and counts after it: hadley takes none away
  // and asks Markanto whether it did, so that the offsets cannot differ from what the parser read
  const baseOffset = textStart + (normalizeTransport(md).report.hadBom ? 1 : 0)
  const frontMatterRange = split.kind === 'present' ? { start: split.documentStart, end: split.documentEnd } : undefined

  /**
   * Read the front matter (Lima)
   */
  let frontMeta: Record<string, any> = {}
  let frontMatterError: ParseErrorInfo | undefined
  if (split.kind === 'malformed') {
    const { line, column } = split.finding
    frontMatterError = { message: 'front matter: it has no closing line of ---', line, column }
  } else if (split.kind === 'present') {
    try {
      // strict (Lima Core §10), as hadley reads every Lima file of a site (lib/site-config.ts)
      frontMeta = limaparse(split.document, {
        strict: true,
        ...(options.partials === undefined ? {} : { partials: options.partials }),
      })
    } catch (e) {
      // Bun gives every error a line of its own, of the JavaScript that threw it
      const lima = e instanceof LimaError ? e : undefined
      const message = e instanceof Error ? e.message : String(e)
      frontMatterError = {
        // Lima counts the line in the front matter; `line` places it in the file, and the problem names it
        message: `front matter: ${lima?.line === undefined ? message : withoutLine(message, lima.line)}`,
        ...(lima?.line === undefined ? {} : { line: split.documentStartLine + lima.line - 1 }),
        // a column only says something on its line, and is the same in the file
        ...(lima?.line === undefined || lima.column === undefined ? {} : { column: lima.column }),
      }
    }
  } else if (rawDoc.startsWith('<!---', baseOffset)) {
    // the form of an HTML comment is gone: the page says so rather than showing its front matter as text
    frontMatterError = {
      message: 'front matter: it stands between two lines of ---, not in <!--- … --->',
      line: 1,
      column: baseOffset + 1,
    }
  }

  // A key counts as it is spelled, in Unicode's composed form (NFC): a ü typed as u and a combining mark is the ü of
  // config.lima. Another name of a field (metadata.<field>.aliases) counts the same way; a field the front matter
  // gives twice, by its name and another, by two others or in two forms of one, keeps the first and is a fault
  const errors: ParseErrorInfo[] = frontMatterError ? [frontMatterError] : []
  const aliases = options.aliases ?? {}
  const givenAs = new Map<string, string>()
  // without a prototype, as Lima makes its maps: a key __proto__ stays a key
  const named: Record<string, any> = Object.create(null)
  for (const key of Object.keys(frontMeta)) {
    const composed = key.normalize('NFC')
    const field = fieldOf(key, aliases)
    const first = givenAs.get(field)
    if (first !== undefined) {
      errors.push({
        message:
          first.normalize('NFC') === composed
            ? `front matter: ${key} is given twice, in two Unicode forms of one name; keep one`
            : `front matter: ${first} and ${key} are both the field ${field}; keep one`,
      })
      continue
    }
    givenAs.set(field, key)
    named[field] = frontMeta[key]
  }
  frontMeta = named

  const metadata: Record<string, any> = { ...frontMeta }

  return {
    md,
    metadata,
    baseOffset,
    ...(errors.length > 0 ? { frontMatterErrors: errors } : {}),
    ...(frontMatterError ? { frontMatterUnread: true as const } : {}),
    ...(frontMatterRange ? { frontMatterRange } : {}),
  }
}

/** The defaults of the metadata schema, once the title is known. */
export function completeMetadata(metadata: Record<string, any>, options: CaseOptions): void {
  if (options.defaults) {
    for (const d of Object.keys(options.defaults)) {
      if (d === 'title' && metadata.title !== undefined) continue
      if (!metadata[d]) {
        metadata[d] = options.defaults[d]
      }
    }
  }
}

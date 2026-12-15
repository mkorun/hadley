/**
 * The blocks of the pages the build registered (renderer.ts), which the editor's routes act on: each block's file and
 * offsets by its id, and each page's head (its title, subtitle and front matter) by its URL path.
 */
import type { CaseOptions } from '../../case/index.ts'

export interface BlockMapEntry {
  filePath: string
  start: number // JS string index in the whole file (front matter and H1 included)
  end: number // exclusive: the position after the closing \n
  // the revision of the file the block was read from (source.ts): its offsets are that text's, and no other's
  revision: string
  // what the build read the page with, the site's partials, aliases and defaults (lib/load-site.ts): a change of the
  // page is read with the same (operations.ts)
  options: CaseOptions
  isParagraph?: boolean
  // a page's title, subtitle or front matter: edited as a block, never moved, merged or deleted
  fixed?: boolean
  // a title or subtitle the text gives is edited as its text alone: `# ` and `__…__` stay the editor's (headText)
  head?: 'title' | 'subtitle'
}

/** The text of a title or subtitle line without its syntax, as the editor shows it. */
export const headText = (head: 'title' | 'subtitle', line: string): string =>
  head === 'title' ? line.replace(/^#[ \t]+/, '') : line.replace(/^__([\s\S]*)__$/, '$1')

/** A title or subtitle, edited as its text, as its line again: one line, never empty. */
export const headLine = (head: 'title' | 'subtitle', text: string): string | undefined => {
  const line = text.replace(/\s+/g, ' ').trim()
  if (!line) return undefined
  return head === 'title' ? `# ${line}` : `__${line}__`
}

// The blocks and heads of the HTML the server has written, including the pages written before a build failed.
export let blockIdMap = new Map<string, BlockMapEntry>()

/** A page's head, by its URL path: the block that edits its title and its subtitle. */
export interface PageHeads {
  filePath: string
  // from: whether the text gives it (its line of Markdown) or the front matter
  title?: { id: string; from: 'text' | 'front matter' }
  subtitle?: { id: string; from: 'text' | 'front matter' }
  // the block that edits the page's front matter, where it has one
  frontMatter?: { id: string }
  // an article or essay without a description: the badge says so (browser/features/front-matter.ts)
  undescribed?: true
}
export let pageHeads = new Map<string, PageHeads>()

// Addresses served before the first complete build, including those whose page has moved since.
let rendered: Set<string> | undefined = new Set()
export const notBuilt = (path: string): boolean => rendered !== undefined && !rendered.has(path)

export function useBlocks(blocks: Map<string, BlockMapEntry>, heads: Map<string, PageHeads>, complete: boolean): void {
  if (complete) rendered = undefined
  else if (rendered) for (const path of heads.keys()) rendered.add(path)
  blockIdMap = blocks
  pageHeads = heads
}

// The block editor, an add-on of the dev server that loads it only for a site whose config.lima turns it on
// (docs/dev-server.md, "Block editor").
import { pageBlocks, type PageBlocks } from './renderer.ts'
import type { BlockEditorHook } from '../../lib/render-content.ts'
import type { Page } from '../../lib/site.ts'
import type { PageCheck } from '../../lib/page-check.ts'
import { blockIdMap, pageHeads, useBlocks, type BlockMapEntry, type PageHeads } from './blocks.ts'
import { usePageCheck } from './rule.ts'
import { oneAtATime } from './write.ts'

export { blockEditorPlugin } from './plugin.ts'
export { isEditorTemp } from './replace.ts'
export { wroteItself } from './upload.ts'
export { startHistory } from './history.ts'

interface EditorHooks {
  blockEditorHook: BlockEditorHook
  pageCheckHook(check: PageCheck): void
  pageWrittenHook(page: Pick<Page, 'file' | 'urlPath'>): void
}

/** A rebuild takes its turn with writes. Its maps describe the HTML files it actually replaced. */
export function buildWithEditor(build: (hooks: EditorHooks) => Promise<unknown>): Promise<void> {
  return oneAtATime(async () => {
    const blocks = new Map<string, BlockMapEntry>()
    const heads = new Map<string, PageHeads>()
    const pending = new Map<string, PageBlocks>()
    const replaced = new Set<string>()
    let next: PageCheck | undefined
    let complete = false
    try {
      await build({
        blockEditorHook(doc, file, source, page) {
          const registered = pageBlocks(doc, file, source, page)
          pending.set(file, registered)
          return registered.id
        },
        pageCheckHook(check) {
          next = check
        },
        pageWrittenHook(page) {
          replaced.add(page.file)
          const former = pageHeads.get(page.urlPath)
          if (former) replaced.add(former.filePath)
          const registered = pending.get(page.file)
          if (!registered) return // pages from another repository have no editor
          for (const [id, block] of registered.blocks) blocks.set(id, block)
          heads.set(page.urlPath, registered.heads)
          pending.delete(page.file)
        },
      })
      if (!next) throw new Error('the build did not supply its page check')
      complete = true
    } finally {
      if (next) usePageCheck(next)
      if (!complete) {
        for (const [path, head] of pageHeads) if (!replaced.has(head.filePath)) heads.set(path, head)
        for (const [id, block] of blockIdMap) if (!replaced.has(block.filePath)) blocks.set(id, block)
      }
      useBlocks(blocks, heads, complete)
    }
  })
}

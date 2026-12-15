// What the tests of the editor's routes share: a request and an answer as the handlers take them, and the answers
// every route gives alike.
import { createHash } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import { blockIdMap } from '../blocks.ts'
import { buildWithEditor } from '../index.ts'
import { pageCheck } from '../../../lib/page-check.ts'
import { renderContent } from '../../../lib/render-content.ts'
import type { Site } from '../../../lib/site.ts'

/** Hand the editor the pages of a loaded test site as the build writes them. */
export async function buildPages(site: Site, templates = ['article']): Promise<void> {
  await buildWithEditor(async ({ blockEditorHook, pageCheckHook, pageWrittenHook }) => {
    renderContent(site, false, blockEditorHook)
    pageCheckHook(pageCheck(site, new Set(templates)))
    for (const language of Object.values(site.content))
      for (const page of Object.values(language.pages)) if (page.outputs.html) pageWrittenHook(page)
  })
}

export const hash = (text: string): string => createHash('sha256').update(text).digest('hex')

/** The one answer to a block or a revision the server does not have (any more), whatever was asked. */
export const STALE = { error: 'The page has changed since it was shown here; nothing was written', stale: true }
/** What a change the rule refuses says before the build's reasons. */
export const WOULD_NOT_PUBLISH =
  'Not saved: the page could be published before this change, and could not after it, because:'

/**
 * A body that names a block and no revision, with the revision the block was registered with: the editor's page sends
 * the one its blocks were read at. A test of another revision names it.
 */
function onItsRevision(body: string | Buffer): string | Buffer {
  if (typeof body !== 'string' || !body.startsWith('{')) return body
  let sent: Record<string, unknown>
  try {
    sent = JSON.parse(body)
  } catch {
    return body
  }
  if (typeof sent.blockId !== 'string' || 'revision' in sent) return body
  return JSON.stringify({ ...sent, revision: blockIdMap.get(sent.blockId)?.revision ?? hash('unknown') })
}

export function mockReq(
  method: string,
  url: string,
  sent: string | Buffer = '',
  headers: Record<string, string> = {},
): IncomingMessage {
  const body = onItsRevision(sent)
  const r = new Readable({ read() {} }) as unknown as IncomingMessage
  ;(r as any).method = method
  ;(r as any).url = url
  ;(r as any).headers = { ...headers }
  process.nextTick(() => {
    ;(r as any).emit('data', typeof body === 'string' ? Buffer.from(body, 'utf-8') : body)
    ;(r as any).emit('end')
  })
  return r
}

export function mockRes(): ServerResponse & { body: string; headersSent: boolean } {
  const res: any = {
    statusCode: 200,
    body: '',
    headersSent: false,
    _headers: {} as Record<string, string>,
    setHeader(k: string, v: string) {
      this._headers[k] = v
    },
    end(s: string) {
      this.body = s
      this.headersSent = true
    },
  }
  return res
}

// Editor changes through the dev server's handlers. A page may regress on neither level: building and publishing.
// Each change names its revision, and both versions must be recoverable.
import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import fs, { chmod, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { build } from '../../../index.ts'
import { quietly } from '../../../lib/tests/helpers.ts'
import loadSite from '../../../lib/load-site.ts'
import { PageInputError } from '../../../lib/front-matter.ts'
import { noTemplate, pageCheck } from '../../../lib/page-check.ts'
import { renderContent } from '../../../lib/render-content.ts'
import { blockIdMap, pageHeads } from '../blocks.ts'
import { handleDelete, handleGet, handleHeads, handleMerge, handleMove, handlePatch } from '../edits.ts'
import { KEEP, siteHistory, startHistory } from '../history.ts'
import { writeHistory } from '../history-routes.ts'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { buildWithEditor } from '../index.ts'
import { usePageCheck } from '../rule.ts'
import { buildPages, hash, mockReq, mockRes, STALE, WOULD_NOT_PUBLISH } from './requests.ts'

const CONFIG = `site:
  origin: https://test.example
  default:
    language: en
    title: Test
`
const HEAD = 'title: A\npublishFrom: 2026-01-02'
const page = (text: string, frontMatter = HEAD) => `---\n${frontMatter}\n---\n${text}`
const UNDEFINED_NOTE = /^footnote reference \[\^gone\] has no definition$/

let root: string
let file: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'hadley-rule-test-'))
  file = join(root, 'content', 'articles', '[a]', 'a.md')
  await mkdir(join(root, 'content', 'articles', '[a]'), { recursive: true })
  await mkdir(join(root, 'content', 'articles', '[b]'), { recursive: true })
  await writeFile(join(root, 'config.lima'), CONFIG)
  await writeFile(join(root, 'content', 'articles', '[b]', 'b.md'), page('Other.\n', 'title: B'))
  startHistory(root)
})

afterEach(async () => {
  // what the history still writes, before its directory goes
  await siteHistory().list(file)
  await rm(root, { recursive: true, force: true })
  blockIdMap.clear()
  pageHeads.clear()
})

/**
 * The site with `content` as its article `a`, loaded, checked and registered as a build hands it to the editor: the
 * blocks of `a` in the order they stand, and its front matter.
 */
async function built(content: string): Promise<{ frontMatter: string; blocks: string[] }> {
  await writeFile(file, content)
  const site = await loadSite(root)
  await buildPages(site)
  // the page as the build read it is a version (history.ts, seen)
  await siteHistory().list(file)
  const blocks = [...blockIdMap.entries()].filter(([, entry]) => entry.filePath === file && !entry.fixed)
  return {
    frontMatter: pageHeads.get('/a/')!.frontMatter!.id,
    blocks: blocks.sort(([, a], [, b]) => a.start - b.start).map(([id]) => id),
  }
}

const rebuild = () => quietly(() => buildWithEditor((hooks) => build(root, 'dev', hooks)))

async function buildThreePages(): Promise<string> {
  await writeFile(file, page('Text.\n'))
  const third = join(root, 'content', 'articles', '[c]', 'c.md')
  await mkdir(dirname(third))
  await writeFile(third, page('Third.\n', 'title: C'))
  const templates = join(root, 'theme', 'templates')
  await mkdir(templates, { recursive: true })
  await writeFile(join(templates, 'article.chase'), '<p>{ meta.title }</p>')
  await rebuild()
  return third
}

interface Answer {
  status: number
  body: { ok?: true; revision?: string; unpublishable?: string[]; error?: string; stale?: true }
  file: string
}

const sent = async (
  run: (req: IncomingMessage, res: ServerResponse) => Promise<unknown>,
  url: string,
  body: unknown,
) => {
  const res = mockRes()
  await run(mockReq('POST', url, JSON.stringify(body), { 'content-type': 'application/json' }), res)
  return { status: res.statusCode, body: JSON.parse(res.body), file: await readFile(file, 'utf8') } as Answer
}
const edit = (blockId: string, newText: string, more: object = {}) =>
  sent(handlePatch, '/__hadley/patch', { blockId, newText, ...more })
const remove = (blockId: string, more: object = {}) => sent(handleDelete, '/__hadley/delete', { blockId, ...more })
const move = (blockId: string, direction: 'up' | 'down', more: object = {}) =>
  sent(handleMove, '/__hadley/move', { blockId, direction, ...more })
const merge = (blockId: string, direction: 'up' | 'down', more: object = {}) =>
  sent(handleMerge, '/__hadley/merge', { blockId, direction, ...more })
const time = (path: string, body: object) =>
  sent((req, res) => writeHistory(req, res, 'en'), `/__hadley/history/${path}`, {
    path: '/a/',
    ...body,
  })
const step = (way: 'undo' | 'redo', revision: string) => time('step', { way, revision })
const restore = (text: string, revision: string) => time('restore', { hash: hash(text), revision })

/** Refused by the rule: nothing written, and the answer says why, with what the build says of the page. */
function refused(answer: Answer, content: string, reason: RegExp | string, builds = true): void {
  assert.deepEqual([answer.status, answer.file], [422, content], JSON.stringify(answer.body))
  const [first, ...reasons] = answer.body.error!.split('\n')
  assert.equal(first, builds ? WOULD_NOT_PUBLISH : 'Not saved: the page would no longer pass the editor’s build check:')
  assert.equal(reasons.length, 1, answer.body.error!)
  if (typeof reason === 'string') assert.equal(reasons[0], reason)
  else assert.match(reasons[0]!, reason)
}

/** Saved: written, with the file's new revision, and what still keeps the page from publishing. */
function saved(answer: Answer, content: string, unpublishable?: RegExp): void {
  assert.deepEqual([answer.status, answer.file], [200, content], JSON.stringify(answer.body))
  assert.equal(answer.body.revision, hash(content))
  if (!unpublishable) return assert.deepEqual(answer.body, { ok: true, revision: hash(content) })
  assert.equal(answer.body.unpublishable?.length, 1, JSON.stringify(answer.body))
  assert.match(answer.body.unpublishable![0]!, unpublishable)
}

describe('a page that can publish is not made one that cannot', () => {
  it('an open paragraph keeps its offset when a subtitle becomes a body block', async () => {
    const content = page('# A\n__Bold__\n\nBody.\n', 'deck: Tagline')
    const { blocks } = await built(content)
    const body = blocks.at(-1)!
    await writeFile(join(root, 'config.lima'), CONFIG + 'metadata:\n  subtitle:\n    aliases: [deck]\n')
    await built(content)
    const res = mockRes()
    await handleGet(mockReq('GET', '/__hadley/block/' + body), res)
    assert.equal(JSON.parse(res.body).text, 'Body.')
    saved(await edit(body, 'Edited.'), content.replace('Body.', 'Edited.'))
  })

  it('by an edit of its front matter that leaves a subtitle with a footnote', async () => {
    // with a subtitle from the front matter, the bold line under the title is a paragraph, which may have a note
    const text = '# A\n__Bold, with a note[^n]__\n\nText.\n\n[^n]: A note.\n'
    const content = page(text, 'publishFrom: 2026-01-02\nsubtitle: S')
    const { frontMatter } = await built(content)
    refused(await edit(frontMatter, 'publishFrom: 2026-01-02'), content, /subtitle/)
    saved(await edit(frontMatter, 'publishFrom: 2026-01-03\nsubtitle: S'), content.replace('01-02', '01-03'))
  })

  it('by an edit of its front matter to a template the theme does not have', async () => {
    const content = page('Text.\n')
    const { frontMatter } = await built(content)
    refused(await edit(frontMatter, `${HEAD}\ntemplate: nowhere`), content, noTemplate('nowhere'), false)
  })

  it("by an edit of its front matter to another page's address", async () => {
    const content = page('Text.\n')
    const { frontMatter } = await built(content)
    const taken = await edit(frontMatter, `${HEAD}\nurlPath: /b/`)
    refused(taken, content, 'b/index.html is written by both page en/b and page en/a', false)
    saved(await edit(frontMatter, `${HEAD}\nurlPath: /elsewhere/`), page('Text.\n', `${HEAD}\nurlPath: /elsewhere/`))
  })

  it('by an edit of its front matter to a status hadley does not know, which no build reads', async () => {
    const content = page('Text.\n')
    const { frontMatter } = await built(content)
    refused(await edit(frontMatter, `${HEAD}\nstatus: nonsense`), content, /^status nonsense is not one of /, false)
  })

  it('by the deletion of a footnote the text refers to', async () => {
    const content = page('Text.[^gone]\n\nMore.\n\n[^gone]: A note.\n')
    const { blocks } = await built(content)
    refused(await remove(blocks[2]!), content, UNDEFINED_NOTE)
    saved(await remove(blocks[1]!), page('Text.[^gone]\n\n[^gone]: A note.\n'))
  })

  it('by a heading moved to the start, where it is a second title', async () => {
    const content = page('Text.\n\n# Heading\n\nMore.\n')
    const { blocks } = await built(content)
    refused(await move(blocks[1]!, 'up'), content, /^the title is given twice/)
    refused(await move(blocks[0]!, 'down'), content, /^the title is given twice/)
    saved(await move(blocks[1]!, 'down'), page('Text.\n\nMore.\n\n# Heading\n'))
  })

  it('by two paragraphs merged into what Markanto does not read', async () => {
    const content = page('Alpha.\n\n===\n\nOmega.\n')
    const { blocks } = await built(content)
    refused(await merge(blocks[0]!, 'down'), content, 'setext heading not permitted')
    refused(await merge(blocks[1]!, 'up'), content, 'setext heading not permitted')
    saved(await merge(blocks[1]!, 'down'), page('Alpha.\n\n===\nOmega.\n'))
  })

  it('by a version brought back, by undo or by redo: none of them is an exception', async () => {
    const broken = page('Text.[^gone]\n')
    const mended = page('Text.\n')
    // a page that could not publish, mended outside the editor
    await built(broken)
    await built(mended)
    refused(await restore(broken, hash(mended)), mended, UNDEFINED_NOTE)
    refused(await step('undo', hash(mended)), mended, UNDEFINED_NOTE)
    // back to it by a change the rule allows, and forth again
    const { blocks } = await built(mended)
    saved(await edit(blocks[0]!, 'Text, edited.'), page('Text, edited.\n'))
    await writeFile(file, broken)
    await siteHistory().record(file, broken, 'outside')
    saved(await step('undo', hash(broken)), page('Text, edited.\n'))
    refused(await step('redo', hash(page('Text, edited.\n'))), page('Text, edited.\n'), UNDEFINED_NOTE)
    // and a version that can publish comes back as before
    saved(await restore(mended, hash(page('Text, edited.\n'))), mended)
  })

  it('whatever its status: a draft, a scheduled and an archived page are checked as published ones', async () => {
    for (const state of ['status: draft', 'status: seed', 'status: archived', 'publishFrom: 2999-01-01']) {
      const frontMatter = state.startsWith('status') ? `${HEAD}\n${state}` : `title: A\n${state}`
      const content = page('Text.\n\nMore.\n', frontMatter)
      const { blocks } = await built(content)
      refused(await edit(blocks[0]!, 'Text.[^gone]'), content, UNDEFINED_NOTE)
      saved(await edit(blocks[0]!, 'Text, edited.'), content.replace('Text.', 'Text, edited.'))
    }
  })
})

describe('a page that cannot publish is edited all the same, and says so until it can', () => {
  it('refuses to break the dev build while repairing a publish fault', async () => {
    const content = page('Text.\n', HEAD + '\nunknown: x')
    const { frontMatter } = await built(content)
    refused(await edit(frontMatter, HEAD + '\ntemplate: nowhere'), content, noTemplate('nowhere'), false)
  })

  it('checks the address saved by the preceding write before a rebuild', async () => {
    const { frontMatter } = await built(page('Text.\n'))
    const other = pageHeads.get('/b/')!.frontMatter!.id
    const front = HEAD + '\nurlPath: /fresh/'
    const moved = await edit(frontMatter, front)
    saved(moved, page('Text.\n', front))
    const result = await edit(other, 'title: B\nurlPath: /fresh/')
    assert.equal(result.status, 422)
    assert.match(result.body.error!, /fresh.*both page en\/a and page en\/b/)
    await assert.rejects(
      buildWithEditor(async () => {
        throw new Error('load failed')
      }),
      /load failed/,
    )
    saved(await step('undo', moved.body.revision!), page('Text.\n'))
  })

  it('gives undo at a freed address to the next page written there, even if the moved page never renders', async () => {
    await buildThreePages()
    const other = pageHeads.get('/b/')!
    const moved = await edit(other.frontMatter!.id, 'title: B\nurlPath: /moved/')
    assert.equal(moved.status, 200)
    const taken = await edit(pageHeads.get('/a/')!.frontMatter!.id, HEAD + '\nurlPath: /b/')
    saved(taken, page('Text.\n', HEAD + '\nurlPath: /b/'))

    // Only the moved page asks for a home that the site does not have.
    await writeFile(join(root, 'theme', 'templates', 'article.chase'), "{#if urlPath === '/moved/'}{ homeUrl }{/if}")
    await assert.rejects(rebuild, /has no page with the home template/)
    const undo = (path: string, revision: string) => time('step', { path, way: 'undo', revision })
    for (const path of ['/b/', '/moved/']) assert.deepEqual((await undo(path, moved.body.revision!)).body, STALE)
    saved(await undo('/b/', taken.body.revision!), page('Text.\n'))
    assert.match(await readFile(other.filePath, 'utf8'), /urlPath: \/moved\//)
  })

  it('keeps the previous page check when two other pages collide during planning', async () => {
    const third = await buildThreePages()
    await writeFile(third, page('Third.\n', 'title: C\nurlPath: /b/'))
    await assert.rejects(rebuild, /b\/index.html is written by both/)
    const res = mockRes()
    await handleHeads(mockReq('GET', '/__hadley/heads?path=/a/'), res)
    assert.equal(res.statusCode, 200)
    const paragraph = [...blockIdMap].find(([, block]) => block.filePath === file && !block.fixed)![0]
    saved(await edit(paragraph, 'Edited.'), page('Edited.\n'))
  })

  it('restoring an occupied address leaves other pages editable after a failed build', async () => {
    const third = await buildThreePages()
    const moved = page('Text.\n', HEAD + '\nurlPath: /x/')
    const a = pageHeads.get('/a/')!.frontMatter!.id
    saved(await edit(a, HEAD + '\nurlPath: /x/'), moved)
    saved(await step('undo', hash(moved)), page('Text.\n'))
    const b = pageHeads.get('/b/')!.frontMatter!.id
    assert.equal((await edit(b, 'title: B\nurlPath: /x/')).status, 200)

    const broken = page('Text.\n', HEAD + '\ntemplate: nowhere')
    await writeFile(file, broken)
    await assert.rejects(rebuild, /the theme has no template nowhere/)
    saved(await restore(moved, hash(broken)), moved, /x\/index.html is written by both/)
    const res = mockRes()
    await handleHeads(mockReq('GET', '/__hadley/heads?path=/c/'), res)
    assert.equal(res.statusCode, 200)
    const paragraph = [...blockIdMap].find(([, block]) => block.filePath === third && !block.fixed)![0]
    assert.equal((await edit(paragraph, 'Edited.')).status, 200)
    assert.equal(await readFile(third, 'utf8'), page('Edited.\n', 'title: C'))
  })

  it('requires a completed build to supply its page check', async () => {
    await assert.rejects(
      buildWithEditor(async () => {}),
      /did not supply its page check/,
    )
  })

  it('a partial rebuild adopts the planned addresses and replaces only the blocks and heads it wrote', async () => {
    const { frontMatter } = await built(page('Text.\n'))
    const previous = pageHeads.get('/b/')!
    const other = previous.filePath
    await writeFile(other, page('Other.\n', 'title: B\nurlPath: /later/'))
    const fresh = join(root, 'content', 'articles', '[c]', 'c.md')
    await mkdir(dirname(fresh))
    await writeFile(fresh, page('New page.\n'))
    await assert.rejects(
      buildWithEditor(async ({ blockEditorHook, pageCheckHook, pageWrittenHook }) => {
        const loaded = await loadSite(root)
        renderContent(loaded, false, blockEditorHook)
        pageCheckHook(pageCheck(loaded, new Set(['article'])))
        pageWrittenHook(loaded.content.en!.pages.c!)
        throw new Error('build failed')
      }),
      /build failed/,
    )
    assert.deepEqual(pageHeads.get('/b/'), previous)
    assert.equal(pageHeads.has('/later/'), false)
    refused(await edit(frontMatter, HEAD + '\nurlPath: /later/'), page('Text.\n'), /later.*both page/, false)
    // The address the build vacated is free, even though its old HTML is still served.
    const front = HEAD + '\nurlPath: /b/'
    saved(await edit(frontMatter, front), page('Text.\n', front))
    const id = pageHeads.get('/c/')!.frontMatter!.id
    const taken = await edit(id, HEAD + '\nurlPath: /b/')
    assert.equal(taken.status, 422)
    assert.match(taken.body.error!, /both page en\/a and page en\/c/)
    assert.equal((await edit(id, HEAD + '\ndescription: New')).status, 200)
    assert.match(await readFile(fresh, 'utf8'), /description: New/)
    await writeFile(other, page('Other.\n', 'title: B'))
    const res = mockRes()
    await handleGet(mockReq('GET', '/__hadley/block/' + previous.frontMatter!.id), res)
    assert.equal(JSON.parse(res.body).text, 'title: B')
  })

  it('adopts the check even when rendering fails on the first page', async () => {
    const content = page('Text.\n')
    const { frontMatter } = await built(content)
    const moved = HEAD + '\nurlPath: /temporary/'
    saved(await edit(frontMatter, moved), page('Text.\n', moved))
    await writeFile(file, content)
    await assert.rejects(
      buildWithEditor(async ({ pageCheckHook }) => {
        pageCheckHook(pageCheck(await loadSite(root), new Set(['article', 'new'])))
        throw new Error('render failed')
      }),
      /render failed/,
    )
    const other = pageHeads.get('/b/')!.frontMatter!.id
    assert.equal((await edit(other, 'title: B\nurlPath: /temporary/')).status, 200)
    const front = HEAD + '\ntemplate: new'
    saved(await edit(frontMatter, front), page('Text.\n', front))
  })

  it('drops the old blocks, the old address and its former owner when a partial build writes their replacements', async () => {
    const { blocks } = await built(page('First.\n\nSecond.\n'))
    const former = pageHeads.get('/b/')!
    const replacement = join(root, 'content', 'articles', '[c]', 'c.md')
    await mkdir(dirname(replacement))
    await rename(former.filePath, replacement)
    await writeFile(replacement, page('Replacement.\n', 'title: C\nurlPath: /b/'))
    await writeFile(file, page('First changed.\n\nSecond.\n', HEAD + '\nurlPath: /moved/'))
    const site = await loadSite(root)
    await assert.rejects(
      buildWithEditor(async ({ blockEditorHook, pageCheckHook, pageWrittenHook }) => {
        renderContent(site, false, blockEditorHook)
        pageCheckHook(pageCheck(site, new Set(['article'])))
        for (const rendered of Object.values(site.content.en!.pages)) pageWrittenHook(rendered)
        throw new Error('later failure')
      }),
      /later failure/,
    )
    for (const id of blocks) assert.equal(blockIdMap.has(id), false)
    assert.equal(pageHeads.has('/a/'), false)
    assert.equal(pageHeads.get('/moved/')?.filePath, file)
    assert.equal(pageHeads.get('/b/')?.filePath, replacement)
    assert.equal(blockIdMap.has(former.frontMatter!.id), false)
    const head = mockRes()
    await handleHeads(mockReq('GET', '/__hadley/heads?path=/b/'), head)
    assert.equal(head.statusCode, 200)
    assert.equal(JSON.parse(head.body).unpublishable, undefined)
  })

  it('moves a block only with a neighbour from its own revision', async () => {
    const { blocks } = await built(page('First.\n\nSecond.\n'))
    const first = blockIdMap.get(blocks[0]!)!
    blockIdMap.set('obsolete', { ...first, start: first.start + 1, revision: hash('old text') })
    saved(await move(blocks[0]!, 'down'), page('Second.\n\nFirst.\n'))
  })

  it('a rebuild observes an in-flight edit in its turn, without recording the old text again', async () => {
    const content = page('One.\n')
    const { blocks } = await built(content)
    const checking = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    usePageCheck(async () => {
      checking.resolve()
      await resume.promise
      return { builds: true, reasons: [] }
    })
    const writing = edit(blocks[0]!, 'Two.')
    await checking.promise
    let atStart: string | undefined
    const rebuilding = buildWithEditor(async ({ blockEditorHook, pageCheckHook, pageWrittenHook }) => {
      atStart = readFileSync(file, 'utf8')
      const site = await loadSite(root)
      renderContent(site, false, blockEditorHook)
      pageCheckHook(pageCheck(site, new Set(['article'])))
      pageWrittenHook(site.content.en!.pages.a!)
    })
    resume.resolve()
    saved(await writing, page('Two.\n'))
    await rebuilding
    assert.equal(atStart, page('Two.\n'))
    assert.deepEqual(
      (await siteHistory().list(file)).map((v) => v.by),
      ['editor', 'outside'],
    )
  })

  it('writes a further list item below the list as typed', async () => {
    const content = page('- First\n')
    const { blocks } = await built(content)
    const result = await edit(blocks[0]!, '- New', { below: true })
    saved(result, page('- First\n\n- New\n'))
    assert.equal((await built(result.file)).blocks.length, 1)
  })

  it('saves an edit of a paragraph under a front matter the build refuses', async () => {
    const content = page('Text.\n\nMore.\n', `${HEAD}\nunknown: 1`)
    const { blocks } = await built(content)
    const edited = content.replace('More.', 'More, edited.')
    saved(await edit(blocks[1]!, 'More, edited.'), edited, /^the front matter field unknown is neither/)
    // every operation, and the front matter itself while it stays refused
    let now = await built(edited)
    saved(await move(now.blocks[0]!, 'down'), page('More, edited.\n\nText.\n', `${HEAD}\nunknown: 1`), /unknown/)
    now = await built(await readFile(file, 'utf8'))
    saved(await merge(now.blocks[0]!, 'down'), page('More, edited.\nText.\n', `${HEAD}\nunknown: 1`), /unknown/)
    now = await built(await readFile(file, 'utf8'))
    saved(
      await edit(now.frontMatter, `${HEAD}\nunknown: 2`),
      page('More, edited.\nText.\n', `${HEAD}\nunknown: 2`),
      /./,
    )
    // mended, it says so no more
    now = await built(await readFile(file, 'utf8'))
    saved(await edit(now.frontMatter, HEAD), page('More, edited.\nText.\n'))
  })

  it('saves the mending of the first of two footnotes the text does not define', async () => {
    const content = page('One.[^gone]\n\nTwo.[^lost]\n')
    const { blocks } = await built(content)
    const half = page('One.\n\nTwo.[^lost]\n')
    saved(await edit(blocks[0]!, 'One.'), half, /^footnote reference \[\^lost\] has no definition$/)
    saved(await edit((await built(half)).blocks[1]!, 'Two.'), page('One.\n\nTwo.\n'))
  })

  it('saves an edit of a draft that could not publish before it', async () => {
    const content = page('Text.[^gone]\n\nMore.\n', `${HEAD}\nstatus: draft`)
    const { blocks } = await built(content)
    saved(await edit(blocks[1]!, 'More, edited.'), content.replace('More.', 'More, edited.'), UNDEFINED_NOTE)
    saved(await remove((await built(await readFile(file, 'utf8'))).blocks[1]!), content.replace('More.\n', ''), /./)
  })

  it('saves the way back to a version that could not publish either, by undo, redo and a version brought back', async () => {
    const one = page('One.[^gone]\n')
    const two = page('Two.[^gone]\n')
    await built(one)
    await built(two)
    saved(await step('undo', hash(two)), one, UNDEFINED_NOTE)
    saved(await step('redo', hash(one)), two, UNDEFINED_NOTE)
    saved(await restore(one, hash(two)), one, UNDEFINED_NOTE)
  })
})

// decision 5 (2026-12-14): a page that was saved and cannot publish said so nowhere
describe('the head of a page', () => {
  const heads = async (path = '/a/') => {
    const res = mockRes()
    await handleHeads(mockReq('GET', `/__hadley/heads?path=${encodeURIComponent(path)}`), res)
    return JSON.parse(res.body) as { frontMatter?: { id: string }; unpublishable?: string[] }
  }

  it('says what keeps the page from publishing, as long as something does', async () => {
    const content = page('One.[^gone]\n\nTwo.[^lost]\n')
    const { blocks, frontMatter } = await built(content)
    const both = ['footnote reference [^gone] has no definition', 'footnote reference [^lost] has no definition']
    assert.deepEqual((await heads()).unpublishable, both)
    assert.deepEqual((await heads()).frontMatter, { id: frontMatter })
    // the answer of a change that leaves it so says the same as the head of the page built from it
    const half = await edit(blocks[0]!, 'One.')
    assert.deepEqual(half.body.unpublishable, both.slice(1))
    await built(half.file)
    assert.deepEqual((await heads()).unpublishable, both.slice(1))
    // of the file as it is: mended outside, the page says so no more, before a build read it
    await writeFile(file, page('One.\n\nTwo.\n'))
    assert.equal('unpublishable' in (await heads()), false)
    await writeFile(file, page('One.\n\nTwo.\n', `${HEAD}\nstatus: nonsense`))
    assert.match((await heads()).unpublishable!.join('\n'), /^status nonsense is not one of /)
    // a path that is no page has no head
    assert.deepEqual(await heads('/nowhere/'), STALE)
  })

  it('is no answer where the check cannot be made', async () => {
    await built(page('Text.\n'))
    usePageCheck(() => Promise.reject(new Error('the check broke')))
    await assert.rejects(heads(), /the check broke/)
  })
})

describe('a change made on another revision than the file has', () => {
  it('checks the revision before refusing a move or merge at the edge of a page', async () => {
    const content = page('One.\n')
    const { blocks } = await built(content)
    const changed = page('New.\n\nOne.\n')
    await writeFile(file, changed)
    for (const result of [await move(blocks[0]!, 'up'), await merge(blocks[0]!, 'up')])
      assert.deepEqual(result, { status: 409, body: STALE, file: changed })
  })

  it('answers a moved page and the old blocks and heads of a renamed file as stale', async () => {
    const content = page('One.\n')
    const { blocks } = await built(content)
    const rebuild = async () => buildPages(await loadSite(root))
    await writeFile(file, page('One.\n', HEAD + '\nurlPath: /moved/'))
    await rebuild()
    assert.deepEqual((await step('undo', hash(content))).body, STALE)
    const id = pageHeads.get('/moved/')!.frontMatter!.id
    const get = async (handler: typeof handleGet, url: string) => {
      const res = mockRes()
      await handler(mockReq('GET', url), res)
      assert.deepEqual([res.statusCode, JSON.parse(res.body)], [409, STALE])
    }
    const renamed = join(dirname(file), 'renamed.md')
    await rename(file, renamed)
    await writeFile(renamed, content)
    for (const afterBuild of [false, true]) {
      if (afterBuild) await rebuild()
      await get(handleGet, '/__hadley/block/' + id)
      await get(handleHeads, '/__hadley/heads?path=/moved/')
      const res = mockRes()
      await handlePatch(
        mockReq(
          'POST',
          '/__hadley/patch',
          JSON.stringify({
            blockId: id,
            revision: hash(page('One.\n', HEAD + '\nurlPath: /moved/')),
            newText: HEAD,
          }),
          { 'content-type': 'application/json' },
        ),
        res,
      )
      assert.deepEqual([res.statusCode, JSON.parse(res.body)], [409, STALE])
    }
    assert.ok(!blockIdMap.has(blocks[0]!))
  })

  it('compares bytes again after the check and keeps an outside change', async () => {
    const content = page('One.\n\nTwo.\n')
    const { blocks } = await built(content)
    const outside = content.replace('Two.', 'Outside.')
    usePageCheck(async () => {
      await writeFile(file, outside)
      return { builds: true, reasons: [] }
    })
    assert.deepEqual(await edit(blocks[0]!, 'Changed.'), { status: 409, body: STALE, file: outside })
    assert.equal((await siteHistory().list(file)).length, 1)
  })

  it('rechecks the bytes after the replacement file has been filled', async (t) => {
    const target = page('Earlier.\n')
    const content = page('Current.\n')
    const outside = page('Outside.\n')
    await built(target)
    await built(content)
    const original = fs.writeFile.bind(fs)
    t.mock.method(fs, 'writeFile', async (...args: Parameters<typeof fs.writeFile>) => {
      await original(...args)
      if (args[1] === target) await original(file, outside)
    })
    assert.deepEqual(await step('undo', hash(content)), { status: 409, body: STALE, file: outside })
    assert.deepEqual(await fs.readdir(dirname(file)), ['a.md'])
  })

  it('distinguishes invalid UTF-8 bytes and never edits their decoded replacement text', async () => {
    const raw = Buffer.concat([Buffer.from(page('Text.\n')), Buffer.from([255])])
    await writeFile(file, raw)
    const site = await loadSite(root)
    await buildPages(site)
    const id = pageHeads.get('/a/')!.frontMatter!.id
    const original = blockIdMap.get(id)!.revision
    assert.equal(original, createHash('sha256').update(raw).digest('hex'))
    assert.equal((await edit(id, HEAD)).status, 422)
    const res = mockRes()
    await handleGet(mockReq('GET', '/__hadley/block/' + id), res)
    assert.deepEqual([res.statusCode, JSON.parse(res.body)], [422, { error: 'The file contains invalid UTF-8' }])
    const changed = Buffer.from(raw)
    changed[changed.length - 1] = 254
    await writeFile(file, changed)
    assert.deepEqual((await edit(id, HEAD, { revision: original })).body, STALE)
    assert.deepEqual(await readFile(file), changed)
    assert.deepEqual(await siteHistory().list(file), [])
  })

  it('gets one answer, whatever the change, and nothing is written', async () => {
    const content = page('One.\n\nTwo.\n')
    const { blocks, frontMatter } = await built(content)
    const elsewhere = hash('another text')
    const answers = {
      edit: await edit(blocks[0]!, 'One, edited.', { revision: elsewhere }),
      'new block': await edit(blocks[0]!, 'New.', { below: true, revision: elsewhere }),
      'front matter': await edit(frontMatter, HEAD, { revision: elsewhere }),
      delete: await remove(blocks[0]!, { revision: elsewhere }),
      move: await move(blocks[0]!, 'down', { revision: elsewhere }),
      merge: await merge(blocks[0]!, 'down', { revision: elsewhere }),
      undo: await step('undo', elsewhere),
      redo: await step('redo', elsewhere),
      restore: await restore(content, elsewhere),
    }
    for (const [change, answer] of Object.entries(answers))
      assert.deepEqual(answer, { status: 409, body: STALE, file: content }, change)

    // the file changed since the page was shown: the same answer to what was made on the revision shown
    const changed = page('One.\n\nTwo, changed outside.\n')
    await writeFile(file, changed)
    const late = {
      edit: await edit(blocks[0]!, 'One, edited.'),
      delete: await remove(blocks[0]!),
      move: await move(blocks[0]!, 'down'),
      merge: await merge(blocks[0]!, 'down'),
      undo: await step('undo', hash(content)),
      restore: await restore(content, hash(content)),
    }
    for (const [change, answer] of Object.entries(late))
      assert.deepEqual(answer, { status: 409, body: STALE, file: changed }, change)

    // and once the page is built anew, to the blocks of the page shown before
    await built(changed)
    assert.deepEqual(await edit(blocks[0]!, 'One, edited.'), { status: 409, body: STALE, file: changed })
  })
})

describe('a publish check that cannot be made', () => {
  const NOT_CHECKED = 'Not saved: whether the page could still be published after this change could not be checked:'
  const unknown = (answer: Answer, content: string, why: RegExp) => {
    assert.deepEqual([answer.status, answer.file], [500, content], JSON.stringify(answer.body))
    const [first, reason] = answer.body.error!.split('\n')
    assert.equal(first, NOT_CHECKED)
    assert.match(reason!, why)
  }

  it('refuses the change as unknown: a failure or a file the build did not read as a page', async () => {
    const content = page('Text.\n')
    const { blocks } = await built(content)
    usePageCheck(() => Promise.reject(new Error('the check broke')))
    unknown(await edit(blocks[0]!, 'Text, edited.'), content, /^the check broke$/)
    // the check of a site that was built without this page
    await rm(file)
    usePageCheck(pageCheck(await loadSite(root), new Set(['article'])))
    await writeFile(file, content)
    unknown(await edit(blocks[0]!, 'Text, edited.'), content, /is no page of the site as it was last built$/)
  })

  it('waits for the page check without imposing a deadline', async (t) => {
    const content = page('Text.\n')
    const { blocks } = await built(content)
    t.mock.timers.enable({ apis: ['setTimeout'] })
    usePageCheck(async () => {
      t.mock.timers.tick(60_000)
      return { builds: true, reasons: [] }
    })
    saved(await edit(blocks[0]!, 'Edited.'), page('Edited.\n'))
  })

  it('checks a healthy candidate without reading an unavailable base', async () => {
    const content = page('Text.\n')
    const { blocks } = await built(content)
    usePageCheck(async (_file, source) => {
      if (source === content) throw new Error('base unavailable')
      return { builds: true, reasons: [] }
    })
    saved(await edit(blocks[0]!, 'Edited.'), page('Edited.\n'))
  })

  it('propagates a reader failure, including a bad configured origin on a page with a link', async () => {
    const content = page('Text.\n', HEAD + '\nunknown: x')
    await writeFile(join(root, 'config.lima'), CONFIG + '  de:\n    origin: invalid\n')
    const { frontMatter } = await built(content)
    unknown(await edit(frontMatter, HEAD + '\nlink: https://other.example/'), content, /valid site.origin/)
    const site = await loadSite(root)
    site.reader = () => async () => {
      throw new Error('reader unavailable')
    }
    usePageCheck(pageCheck(site, new Set(['article'])))
    unknown(await edit(frontMatter, HEAD), content, /reader unavailable/)
    site.reader = () => async () => {
      throw new PageInputError('other.md: unreadable field')
    }
    unknown(await edit(frontMatter, HEAD), content, /other.md: unreadable field/)
  })

  it('never takes a page that could not be checked before the change as one that could not publish', async () => {
    const content = page('Text.\n')
    const { blocks } = await built(content)
    // the page after the change fails; of the page before it, there is no answer
    usePageCheck(async (_file, source) => {
      if (source === content) throw new Error('the check broke')
      return { builds: true, reasons: ['a reason'] }
    })
    unknown(await edit(blocks[0]!, 'Text, edited.'), content, /^the check broke$/)
  })
})

describe('the versions of a change', () => {
  const blockHistory = async () => {
    const pages = join(root, '.hadley', 'history', 'pages')
    await rm(pages, { recursive: true, force: true })
    await writeFile(pages, 'not a folder')
  }
  const NOT_KEPT = /^Could not keep the versions of the page before and after the change; nothing changed\n/

  it('restores a stored version with mixed line ends and undoes it byte for byte', async () => {
    const mixed = page('One.\r\n\r\nTwo.\n')
    const content = page('Current.\n')
    await built(mixed)
    await built(content)
    saved(await restore(mixed, hash(content)), mixed)
    saved(await step('undo', hash(mixed)), content)
  })

  it('repairs a missing current object before an edit so undo can recover it', async () => {
    const content = page('Text.\n')
    const { blocks } = await built(content)
    await rm(join(root, '.hadley', 'history', 'objects', hash(content)))
    const result = await edit(blocks[0]!, 'Changed.')
    saved(result, page('Changed.\n'))
    saved(await step('undo', result.body.revision!), content)
  })

  it('keeps the previous version when an edit from the oldest version prunes the log', async () => {
    const content = page('Oldest.\n')
    const { blocks } = await built(content)
    const versions = siteHistory()
    const oldest = (await versions.list(file))[0]!
    for (let i = 1; i < KEEP; ++i) await versions.record(file, page(`Version ${i}.\n`), 'outside')
    await versions.stand(file, oldest.at)
    const result = await edit(blocks[0]!, 'Edited.')
    saved(result, page('Edited.\n'))
    saved(await step('undo', result.body.revision!), content)
  })

  it('does not install an undo whose object disappeared during the check', async () => {
    const target = page('Earlier.\n')
    const content = page('Current.\n')
    await built(target)
    await built(content)
    usePageCheck(async () => {
      await rm(join(root, '.hadley', 'history', 'objects', hash(target)))
      return { builds: true, reasons: [] }
    })
    const answer = await step('undo', hash(content))
    assert.deepEqual([answer.status, answer.file], [500, content])
    assert.match(answer.body.error!, NOT_KEPT)
  })

  for (const unnamed of [false, true]) {
    it(`deleting ${unnamed ? 'unnamed versions' : 'the target version'} waits for an undo`, async () => {
      const first = page('One.\n')
      const second = page('Two.\n')
      await built(first)
      await built(second)
      const target = (await siteHistory().steps(file)).undo!.target
      const checking = Promise.withResolvers<void>()
      const resume = Promise.withResolvers<void>()
      usePageCheck(async () => {
        checking.resolve()
        await resume.promise
        return { builds: true, reasons: [] }
      })
      const undo = step('undo', hash(second))
      await checking.promise
      const deletion = time('delete', unnamed ? { unnamed } : { at: target.at, hash: target.hash })
      // Deliver the request body while undo is still judging its target.
      await new Promise<void>((resolve) => setImmediate(resolve))
      resume.resolve()
      saved(await undo, first)
      assert.equal((await deletion).status, unnamed ? 200 : 404)
      assert.equal(await siteHistory().content(file, target.hash), first)
    })
  }

  it('a short write during undo leaves the page, its position and its directory intact', async (t) => {
    const target = page('Earlier.'.repeat(1200) + '\n')
    const content = page('Text.\n')
    await built(target)
    await built(content)
    const original = fs.writeFile.bind(fs)
    const short = t.mock.method(fs, 'writeFile', async (...args: Parameters<typeof fs.writeFile>) => {
      const [path, data] = args
      if (data !== target) return original(...args)
      await original(path, target.slice(0, 1024))
      throw new Error('short write')
    })
    const result = await step('undo', hash(content))
    short.mock.restore()
    assert.deepEqual([result.status, result.file], [500, content])
    assert.match(result.body.error!, /short write/)
    assert.deepEqual(await fs.readdir(dirname(file)), ['a.md'])
    saved(await step('undo', hash(content)), target)
  })

  it('a failed log save after undo leaves redo on its previous target', async () => {
    const content = page('Middle.\n')
    const future = page('Future.\n')
    await built(page('First.\n'))
    await built(content)
    await built(future)
    saved(await step('undo', hash(future)), content)
    const { blocks } = await built(content)
    const logs = join(root, '.hadley', 'history', 'pages')
    await rename(logs, logs + '.kept')
    await writeFile(logs, 'blocked')
    assert.equal((await edit(blocks[0]!, 'Refused.')).status, 500)
    await rm(logs)
    await rename(logs + '.kept', logs)
    saved(await step('redo', hash(content)), future)
  })

  it('are kept before the file is written: the page before the change, and the page after it, once each', async () => {
    const content = page('One.\n\nTwo.\n')
    const { blocks } = await built(content)
    const edited = page('One, edited.\n\nTwo.\n')
    saved(await edit(blocks[0]!, 'One, edited.'), edited)
    // the build that follows reads the page the editor wrote: no version of its own
    const now = await built(edited)
    saved(await remove(now.blocks[1]!), page('One, edited.\n\n'))
    const versions = (await siteHistory().list(file)).map(({ by, what, hash: h }) => [by, what, h])
    assert.deepEqual(versions, [
      ['editor', 'delete', hash(page('One, edited.\n\n'))],
      ['editor', 'edit', hash(edited)],
      ['outside', undefined, hash(content)],
    ])
    // a page no version holds, as after a history that was cleared, is one before the editor's change
    const outside = page('One, from outside.\n')
    const again = await built(outside)
    await rm(join(root, '.hadley'), { recursive: true, force: true })
    startHistory(root)
    saved(await edit(again.blocks[0]!, 'One, edited again.'), page('One, edited again.\n'))
    const kept = (await siteHistory().list(file)).map(({ by, hash: h }) => [by, h])
    assert.deepEqual(kept, [
      ['editor', hash(page('One, edited again.\n'))],
      ['outside', hash(outside)],
    ])
  })

  // decision 6 (2026-12-14): the editor wrote the file and then kept its versions, and a failure to keep one was
  // swallowed: a change that no version held, and could not be taken back
  it('nothing is written where the page before the change cannot be kept', async () => {
    const content = page('One.\n\nTwo.\n')
    await built(content)
    // changed outside, and not a version yet
    const outside = page('One.\n\nTwo, from outside.\n')
    await writeFile(file, outside)
    await blockHistory()
    const again = await built(outside)
    for (const answer of [
      await edit(again.blocks[0]!, 'One, edited.'),
      await edit(again.frontMatter, `${HEAD}\ndescription: D`),
      await remove(again.blocks[0]!),
      await move(again.blocks[0]!, 'down'),
      await merge(again.blocks[0]!, 'down'),
      await step('undo', hash(outside)),
      await restore(content, hash(outside)),
    ]) {
      assert.deepEqual([answer.status, answer.file], [500, outside], JSON.stringify(answer.body))
      assert.match(answer.body.error!, NOT_KEPT)
    }
  })

  it('nothing is written where the page after the change cannot be kept', async () => {
    const content = page('One.\n\nTwo.\n')
    const { blocks } = await built(content)
    // the page as it is is a version already: only the one after the change is to be kept
    await blockHistory()
    for (const answer of [
      await edit(blocks[0]!, 'One, edited.'),
      await remove(blocks[0]!),
      await move(blocks[0]!, 'down'),
      await merge(blocks[0]!, 'down'),
    ]) {
      assert.deepEqual([answer.status, answer.file], [500, content], JSON.stringify(answer.body))
      assert.match(answer.body.error!, NOT_KEPT)
    }
    // the page stands where it stood: the next change, once the versions can be kept again, is made on it
    await rm(join(root, '.hadley', 'history', 'pages'))
    saved(await edit(blocks[0]!, 'One, edited.'), page('One, edited.\n\nTwo.\n'))
    const versions = (await siteHistory().list(file)).map(({ by, hash: h }) => [by, h])
    assert.deepEqual(versions.slice(-1), [['outside', hash(content)]])
    assert.deepEqual(versions[0], ['editor', hash(page('One, edited.\n\nTwo.\n'))])
  })

  it('a file that cannot be written leaves the page at the version it stood at', async (t) => {
    // root writes a file whatever its mode says
    if (process.getuid?.() === 0) return t.skip('root writes a file that is read-only')
    const content = page('One.\n')
    const { blocks } = await built(content)
    await chmod(file, 0o444)
    try {
      const answer = await edit(blocks[0]!, 'One, edited.')
      assert.deepEqual([answer.status, answer.file], [500, content], JSON.stringify(answer.body))
      assert.match(answer.body.error!, /^Could not write file\n/)
    } finally {
      await chmod(file, 0o644)
    }
    const versions = siteHistory()
    const [stood] = await versions.list(file)
    assert.equal(await versions.standing(file), stood!.at)
    assert.equal((await versions.steps(file)).redo, undefined)
  })
})

describe('installing a checked page', () => {
  it('refuses an old block id even when the request names the current file revision', async () => {
    const { blocks } = await built(page('Old.\n'))
    const current = page('Current.\n')
    await writeFile(file, current)
    assert.deepEqual(await edit(blocks[0]!, 'Edited.', { revision: hash(current) }), {
      status: 409,
      body: STALE,
      file: current,
    })
  })

  it(
    'keeps the mode of the page, including permissions masked on creation',
    {
      skip: process.platform === 'win32',
    },
    async () => {
      const content = page('Old.\n')
      const { blocks } = await built(content)
      await chmod(file, 0o640)
      const previous = process.umask(0o077)
      try {
        saved(await edit(blocks[0]!, 'New.'), page('New.\n'))
        assert.equal((await fs.stat(file)).mode & 0o777, 0o640)
      } finally {
        process.umask(previous)
      }
    },
  )

  it(
    'names the unwritable directory and preserves the page',
    {
      skip: process.platform === 'win32' || process.getuid?.() === 0,
    },
    async () => {
      const content = page('Old.\n')
      const { blocks } = await built(content)
      await chmod(dirname(file), 0o555)
      try {
        const result = await edit(blocks[0]!, 'New.')
        assert.deepEqual([result.status, result.file], [500, content])
        assert.match(result.body.error!, /^The page directory is not writable/)
      } finally {
        await chmod(dirname(file), 0o755)
      }
    },
  )

  it('a sync failure on the temporary page prevents its rename', async (t) => {
    const content = page('Old.\n')
    const { blocks } = await built(content)
    const open = fs.open.bind(fs)
    t.mock.method(fs, 'open', async (...args: Parameters<typeof fs.open>) => {
      const handle = await open(...args)
      if (dirname(String(args[0])) === dirname(file)) {
        t.mock.method(handle, 'sync', async () => {
          throw new Error('page sync failed')
        })
      }
      return handle
    })
    const answer = await edit(blocks[0]!, 'New.')
    assert.deepEqual([answer.status, answer.file], [500, content])
    assert.match(answer.body.error!, /page sync failed/)
    assert.deepEqual(await fs.readdir(dirname(file)), ['a.md'])
    assert.equal((await siteHistory().list(file)).length, 1)
  })
})

describe("a reader error in the page's own file", () => {
  it('refuses a urlPath on an error page with the reason of the reader', async () => {
    file = join(root, 'content', 'pages', '@errors', '[404]', '404.md')
    await mkdir(dirname(file), { recursive: true })
    const content = page('Missing.\n', 'title: Missing\ntemplate: error')
    await writeFile(file, content)
    await buildPages(await loadSite(root), ['article', 'error'])
    const id = pageHeads.get('/errors/404/')!.frontMatter!.id
    refused(
      await edit(id, 'title: Missing\ntemplate: error\nurlPath: /other/'),
      content,
      /^an error page takes no urlPath/,
      false,
    )
  })

  it('reports the field template on a refused write and keeps a broken publishOnly field editable', async () => {
    await writeFile(
      join(root, 'config.lima'),
      CONFIG + 'metadata:\n  repo:\n    publishOnly: true\n    template: \'<a href="{ value }">Repository</a>\'\n',
    )
    const content = page('Text.\n')
    const { frontMatter } = await built(content)
    const broken = HEAD + '\nrepo: "javascript:void(0)"'
    const reason = /^the field repo: G5001/
    refused(await edit(frontMatter, broken), content, reason, false)
    const { blocks } = await built(page('Text.\n', broken))
    const res = mockRes()
    await handleHeads(mockReq('GET', '/__hadley/heads?path=/a/'), res)
    assert.equal(res.statusCode, 200)
    assert.match(JSON.parse(res.body).unpublishable[0], reason)
    saved(await edit(blocks[0]!, 'Edited.'), page('Edited.\n', broken), reason)
  })
})

describe('recoverable versions through the editor', () => {
  it('refuses undo when taking the target’s name away prunes it during the check', async () => {
    const earlier = page('Earlier.\n')
    const current = page('Current.\n')
    await built(earlier)
    const versions = siteHistory()
    const oldest = (await versions.list(file))[0]!
    await time('name', { hash: oldest.hash, name: 'Kept' })
    for (let i = 1; i < KEEP; ++i) await versions.record(file, page(`Version ${i}.\n`), 'outside')
    await versions.stand(file, oldest.at)
    await built(current)
    usePageCheck(async () => {
      assert.equal((await time('name', { hash: oldest.hash, name: '' })).status, 200)
      return { builds: true, reasons: [] }
    })
    const result = await step('undo', hash(current))
    assert.deepEqual([result.status, result.file], [500, current])
    assert.match(result.body.error!, /version no longer in log/)
  })

  for (const corrupt of ['other bytes', 'invalid UTF-8']) {
    it(`refuses a stored version with ${corrupt}`, async () => {
      const current = page('Current.\n')
      await built(current)
      const dir = join(root, '.hadley', 'history')
      const bytes = corrupt === 'invalid UTF-8' ? Buffer.from([255]) : Buffer.from('different text')
      const digest = corrupt === 'invalid UTF-8' ? createHash('sha256').update(bytes).digest('hex') : hash('old')
      await writeFile(join(dir, 'objects', digest), bytes)
      const logs = join(dir, 'pages')
      const log = join(logs, hash('content/articles/[a]/a.md') + '.jsonl')
      const old = JSON.stringify({ at: 1, by: 'outside', hash: digest })
      await writeFile(log, old + '\n' + (await readFile(log, 'utf8')))
      startHistory(root)
      const result = await time('restore', { hash: digest, revision: hash(current) })
      assert.deepEqual([result.status, result.file], [404, current])
    })
  }

  it('rechecks the disk even for a restore of the current content', async () => {
    const current = page('Current.\n')
    await built(current)
    const outside = page('Outside.\n')
    usePageCheck(async () => {
      await writeFile(file, outside)
      return { builds: true, reasons: [] }
    })
    assert.deepEqual(await restore(current, hash(current)), { status: 409, body: STALE, file: outside })
  })

  it('reports collection failure as a warning after a committed edit', async (t) => {
    const versions = siteHistory()
    for (let i = 1; i < KEEP; ++i) await versions.record(file, page(`Version ${i}.\n`), 'outside')
    const current = page('Current.\n')
    const { blocks } = await built(current)
    await mkdir(join(root, '.hadley', 'history', 'pages', 'unreadable.jsonl'))
    const warn = t.mock.method(console, 'warn', () => {})
    const edited = page('Edited.\n')
    saved(await edit(blocks[0]!, 'Edited.'), edited)
    assert.equal(warn.mock.calls[0]?.arguments[0], 'history: could not collect objects')
    saved(await step('undo', hash(edited)), current)
  })
})

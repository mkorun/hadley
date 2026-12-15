import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { deflateSync, crc32 } from 'node:zlib'
import { Readable } from 'node:stream'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { blockIdMap, pageHeads } from '../blocks.ts'
import { buildPages, hash, mockReq, mockRes, STALE, WOULD_NOT_PUBLISH } from './requests.ts'
import { bundleFileNames, bundleFiles, serveBundleFile } from '../bundle.ts'
import { handleDelete, handleGet, handleMerge, handleMove, handlePatch } from '../edits.ts'
import { siteHistory, startHistory } from '../history.ts'
import { readBody } from '../http.ts'
import { blankLinesOnce } from '../operations.ts'
import { addOnce, handleUpload, pictureName, wroteItself } from '../upload.ts'
import { buildWithEditor } from '../index.ts'
import { oneAtATime } from '../write.ts'
import { parseDocument, type BlockToken } from '../../../case/index.ts'
import loadSite from '../../../lib/load-site.ts'
import { locatedPhoto } from '../../../lib/tests/located-photo.ts'
import sharp from 'sharp'

// ─── Test file ─────────────────────────────────────────────────────────────────

let tmpDir: string
let tmpFile: string

/** A publish check for a file that is a page of no site: what Markanto says of its text. */
const parserSays = async (_file: string, source: string) => ({
  builds: true,
  reasons: (parseDocument(source, {}).parseErrors ?? []).map((error) => error.message),
})

beforeEach(async () => {
  blockIdMap.clear()
  tmpDir = await mkdtemp(join(tmpdir(), 'hadley-editor-test-'))
  tmpFile = join(tmpDir, 'test.md')
  // every change keeps its versions (write.ts), and is written by the rule (rule.ts)
  startHistory(tmpDir)
  await buildWithEditor(async ({ pageCheckHook }) => pageCheckHook(parserSays))
})

afterEach(async () => {
  // what the history still writes, before its directory goes
  await siteHistory().list(tmpFile)
  await rm(tmpDir, { recursive: true, force: true })
  blockIdMap.clear()
})

async function registerDocument(content: string, file = tmpFile) {
  const doc = parseDocument(content, {})
  let ids: string[] = []
  await buildWithEditor(async ({ blockEditorHook, pageCheckHook, pageWrittenHook }) => {
    const page = {
      ...(doc.metadata.title !== undefined ? { title: doc.metadata.title } : {}),
      ...(doc.metadata.subtitle !== undefined ? { subtitle: doc.metadata.subtitle } : {}),
    }
    const id = blockEditorHook(doc, file, content, page)
    ids = doc.blocks.map((block) => id(block.start!)!)
    pageCheckHook(parserSays)
    pageWrittenHook({ file, urlPath: '/a/' })
  })
  return ids
}

function parseBlocks(content: string): BlockToken[] {
  return parseDocument(content, {}).blocks
}

describe('Markanto editor round trip', () => {
  const blockCases = [
    ['Absatz', 'Alt.', 'Neu.'],
    ['Heading', '## Alt', '## Neu'],
    ['Horizontalregel', '---', '***'],
    ['Codeblock', '```js\nconst alt = 1\n```', '```js\nconst neu = 2\n```'],
    ['Liste', '- Alt', '- Neu'],
    ['Zitat', '> Alt', '> Neu'],
    ['Tabelle', '| Alt |\n| --- |\n| Wert |', '| Neu |\n| --- |\n| Wert |'],
    ['Container', '::: loud\nAlt.\n:::', '::: loud\nNeu.\n:::'],
    ['Bild', '<f data-size=native>![Alt](alt.jpg)</f>', '<f data-size=native>![Neu](neu.jpg)</f>'],
    ['Video', '<v>[Alt](alt.mp4)</v>', '<v>[Neu](neu.mp4)</v>'],
    ['Audio', '<au>[Alt](alt.mp3)</au>', '<au>[Neu](neu.mp3)</au>'],
    ['Embed', '<e>[Alt](https://example.com/alt)</e>', '<e>[Neu](https://example.com/neu)</e>'],
    ['Fußnote', '[^x]: Alt.', '[^x]: Neu.'],
    ['Kommentar', '<!-- Alt. -->', '<!-- Neu. -->'],
  ] as const

  for (const [name, original, replacement] of blockCases) {
    it(`GET/PATCH keeps ${name} and its neighbours`, async () => {
      const content = `Davor.\n\n${original}\n\nDanach.\n`
      await writeFile(tmpFile, content, 'utf-8')
      const [, id] = await registerDocument(content)

      const getRes = mockRes()
      await handleGet(mockReq('GET', `/__hadley/block/${id}`), getRes)
      assert.equal(getRes.statusCode, 200)
      assert.equal(JSON.parse(getRes.body).text, original)

      const patchRes = mockRes()
      await handlePatch(
        mockReq('POST', '/__hadley/patch', JSON.stringify({ blockId: id, newText: replacement }), {
          'content-type': 'application/json',
        }),
        patchRes,
      )
      assert.equal(patchRes.statusCode, 200)
      const written = await readFile(tmpFile, 'utf8')
      assert.equal(written, `Davor.\n\n${replacement}\n\nDanach.\n`)
      assert.equal(parseDocument(written, {}).parseErrors, undefined)
    })
  }

  // 2026-11-05: Enter pressed to make room for a paragraph left two blank lines in the file
  it('writes one blank line between the parts of a block and none at its start, but keeps a code fence as it is', async () => {
    const content = 'Davor.\n\nBody.\n\nDanach.\n'
    await writeFile(tmpFile, content, 'utf-8')
    const [, id] = await registerDocument(content)
    const newText = '\n\nBody.\n\n\nA new paragraph.\n\n```\na\n\n\nb\n```\n\n\n'
    const patchRes = mockRes()
    await handlePatch(
      mockReq('POST', '/__hadley/patch', JSON.stringify({ blockId: id, newText }), {
        'content-type': 'application/json',
      }),
      patchRes,
    )
    assert.equal(patchRes.statusCode, 200)
    assert.equal(
      await readFile(tmpFile, 'utf8'),
      'Davor.\n\nBody.\n\nA new paragraph.\n\n```\na\n\n\nb\n```\n\nDanach.\n',
    )
    assert.equal(blankLinesOnce('Eins.\n   \n\nZwei.'), 'Eins.\n   \nZwei.')
    assert.equal(blankLinesOnce('~~~~\nx\n\n\n~~~\n\n\ny\n~~~~'), '~~~~\nx\n\n\n~~~\n\n\ny\n~~~~')
  })

  // review 2026-10-24 (follow-up): with CRLF line ends, an unchanged save wrote mixed line ends
  // review 2026-10-26 (dev server): `includes('application/json')` took text/plain with a parameter, which a page of
  // another site may send without asking the server first
  it('takes a write only as application/json, not a type that merely names it', async () => {
    const content = 'Davor.\n\nBody.\n'
    await writeFile(tmpFile, content, 'utf-8')
    const [, id] = await registerDocument(content)
    for (const type of ['text/plain; x=application/json', 'text/plain;application/json', 'application/jsonx']) {
      const res = mockRes()
      await handlePatch(
        mockReq('POST', '/__hadley/patch', JSON.stringify({ blockId: id, newText: 'Anders.' }), {
          'content-type': type,
        }),
        res,
      )
      assert.equal(res.statusCode, 415)
    }
    assert.equal(await readFile(tmpFile, 'utf8'), content)
  })

  // a file from a Windows editor has CRLF throughout: the editor edits it in LF and writes CRLF back
  const crlf = (text: string) => text.replace(/\n/g, '\r\n')
  const post = async (
    handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>,
    url: string,
    body: unknown,
  ): Promise<number> => {
    const res = mockRes()
    await handler(mockReq('POST', url, JSON.stringify(body), { 'content-type': 'application/json' }), res)
    return res.statusCode
  }

  for (const [name, original, replacement] of blockCases) {
    it(`GET/PATCH keeps ${name} and its neighbours in a file with CRLF`, async () => {
      const content = crlf(`---\ntitle: T\n---\n\nDavor.\n\n${original}\n\nDanach.\n`)
      await writeFile(tmpFile, content, 'utf-8')
      const [, id] = await registerDocument(content)

      const getRes = mockRes()
      await handleGet(mockReq('GET', `/__hadley/block/${id}`), getRes)
      assert.equal(getRes.statusCode, 200)
      assert.equal(JSON.parse(getRes.body).text, original)

      assert.equal(await post(handlePatch, '/__hadley/patch', { blockId: id, newText: replacement }), 200)
      assert.equal(await readFile(tmpFile, 'utf8'), crlf(`---\ntitle: T\n---\n\nDavor.\n\n${replacement}\n\nDanach.\n`))
    })
  }

  it('deletes, moves and merges blocks of a file with CRLF, and keeps its line ends', async () => {
    const start = crlf('Eins.\n\nZwei.\n\nDrei.\n')
    await writeFile(tmpFile, start, 'utf-8')
    let ids = await registerDocument(start)
    assert.equal(await post(handleMove, '/__hadley/move', { blockId: ids[0], direction: 'down' }), 200)
    const moved = await readFile(tmpFile, 'utf8')
    assert.equal(moved, crlf('Zwei.\n\nEins.\n\nDrei.\n'))

    ids = await registerDocument(moved)
    assert.equal(await post(handleMerge, '/__hadley/merge', { blockId: ids[1], direction: 'down' }), 200)
    const merged = await readFile(tmpFile, 'utf8')
    assert.equal(merged, crlf('Zwei.\n\nEins.\nDrei.\n'))

    ids = await registerDocument(merged)
    assert.equal(await post(handleDelete, '/__hadley/delete', { blockId: ids[0] }), 200)
    assert.equal(await readFile(tmpFile, 'utf8'), crlf('Eins.\nDrei.\n'))
  })

  // review 2026-10-29: the last block of a file without a final line end lost the empty line before it on a move
  it('keeps two blocks apart when it moves the last block of a file without a final line end', async () => {
    for (const [content, expected] of [
      ['One.\n\nTwo.', 'Two.\n\nOne.\n'],
      [crlf('One.\n\nTwo.'), crlf('Two.\n\nOne.\n')],
    ]) {
      await writeFile(tmpFile, content!, 'utf-8')
      const [one] = await registerDocument(content!)
      assert.equal(await post(handleMove, '/__hadley/move', { blockId: one, direction: 'down' }), 200)
      const written = await readFile(tmpFile, 'utf8')
      assert.equal(written, expected)
      assert.equal(parseBlocks(written).length, 2)
    }
  })

  // review 2026-10-29: "one\r" passed as "one\r\n" and was written back as \r\r\n
  it('refuses a text with a lone carriage return', async () => {
    for (const content of ['Davor.\n\nBody.\n', crlf('Davor.\n\nBody.\n')]) {
      await writeFile(tmpFile, content, 'utf-8')
      const [, id] = await registerDocument(content)
      for (const newText of ['one\r', 'one\rtwo', '\rone'])
        assert.equal(await post(handlePatch, '/__hadley/patch', { blockId: id, newText }), 422)
      assert.equal(await readFile(tmpFile, 'utf8'), content)
    }
  })

  it('writes the line ends of the file, whichever a client sends', async () => {
    for (const [content, expected] of [
      ['Davor.\n\nBody.\n', 'Davor.\n\nZeile eins\nZeile zwei\n'],
      [crlf('Davor.\n\nBody.\n'), crlf('Davor.\n\nZeile eins\nZeile zwei\n')],
    ]) {
      await writeFile(tmpFile, content!, 'utf-8')
      const [, id] = await registerDocument(content!)
      assert.equal(
        await post(handlePatch, '/__hadley/patch', { blockId: id, newText: 'Zeile eins\r\nZeile zwei' }),
        200,
      )
      assert.equal(await readFile(tmpFile, 'utf8'), expected)
    }
  })

  // review 2026-12-14: a file with lone CRs was told that it mixes LF and CRLF, of which it has neither
  it('refuses a file that mixes line ends, or has a lone CR, instead of saving it with others, and says which', async () => {
    const mixed = /^The file mixes LF and CRLF line ends/
    const lone = /^The file holds a lone carriage return/
    for (const [content, says] of [
      ['Davor.\r\n\r\nBody.\n', mixed],
      ['Davor.\n\nBody.\r\n', mixed],
      ['Davor.\r\rBody.\r', lone],
      ['Davor.\n\nBo\rdy.\n', lone],
    ] as const) {
      await writeFile(tmpFile, content, 'utf-8')
      const [id] = await registerDocument(content)
      const getRes = mockRes()
      await handleGet(mockReq('GET', `/__hadley/block/${id}`), getRes)
      assert.equal(getRes.statusCode, 422)
      assert.match(JSON.parse(getRes.body).error, says, JSON.stringify(content))
      const patchRes = mockRes()
      await handlePatch(
        mockReq('POST', '/__hadley/patch', JSON.stringify({ blockId: id, newText: 'Body.' }), {
          'content-type': 'application/json',
        }),
        patchRes,
      )
      assert.equal(patchRes.statusCode, 422)
      assert.match(JSON.parse(patchRes.body).error, says, JSON.stringify(content))
      assert.equal(await readFile(tmpFile, 'utf8'), content)
    }
  })

  it('GET/PATCH keeps the last block of a file without a final newline whole', async () => {
    const content = 'Davor.\n\nLetztes Zeichen.'
    await writeFile(tmpFile, content, 'utf-8')
    const [, id] = await registerDocument(content)
    const getRes = mockRes()
    await handleGet(mockReq('GET', `/__hadley/block/${id}`), getRes)
    assert.equal(JSON.parse(getRes.body).text, 'Letztes Zeichen.')

    const patchRes = mockRes()
    await handlePatch(
      mockReq('POST', '/__hadley/patch', JSON.stringify({ blockId: id, newText: 'Vollständig.' }), {
        'content-type': 'application/json',
      }),
      patchRes,
    )
    assert.equal(patchRes.statusCode, 200)
    assert.equal(await readFile(tmpFile, 'utf8'), 'Davor.\n\nVollständig.\n')
  })

  it('keeps comment ranges byte for byte: single-line, multi-line, at the start and at EOF', async () => {
    const cases = [
      '<!-- Kommentar -->\n\nDanach.\n',
      'Davor.\n\n<!--\na\nb\n-->\n\nDanach.\n',
      'Davor.\n\n<!-- Kommentar -->',
    ] as const
    for (const content of cases) {
      await writeFile(tmpFile, content, 'utf-8')
      const blocks = parseBlocks(content)
      const commentIndex = blocks.findIndex((block) => (block as { type: string }).type === 'commentBlock')
      const ids = await registerDocument(content)
      const id = ids[commentIndex]!
      const raw = content.slice(blocks[commentIndex]!.start!, blocks[commentIndex]!.end! - 1)

      const getRes = mockRes()
      await handleGet(mockReq('GET', `/__hadley/block/${id}`), getRes)
      assert.equal(JSON.parse(getRes.body).text, raw)

      const patchRes = mockRes()
      await handlePatch(
        mockReq('POST', '/__hadley/patch', JSON.stringify({ blockId: id, newText: raw }), {
          'content-type': 'application/json',
        }),
        patchRes,
      )
      const expected = content.endsWith('\n') ? content : content + '\n'
      assert.equal(await readFile(tmpFile, 'utf8'), expected)
    }
  })

  it('splices a multi-line comment PATCH exactly and leaves both neighbours untouched', async () => {
    const content = 'Davor.\n\n<!--\na\nb\n-->\n\nDanach.\n'
    await writeFile(tmpFile, content, 'utf-8')
    const [, id] = await registerDocument(content)
    const res = mockRes()
    await handlePatch(
      mockReq('POST', '/__hadley/patch', JSON.stringify({ blockId: id, newText: '<!--\nneu\nmehrzeilig\n-->' }), {
        'content-type': 'application/json',
      }),
      res,
    )
    assert.equal(res.statusCode, 200)
    assert.equal(await readFile(tmpFile, 'utf8'), 'Davor.\n\n<!--\nneu\nmehrzeilig\n-->\n\nDanach.\n')
  })

  it('moves a paragraph and a comment in both directions without losing text', async () => {
    let content = 'Eins.\n\n<!-- intern -->\n\nDrei.\n'
    await writeFile(tmpFile, content, 'utf-8')
    let ids = await registerDocument(content)
    let res = mockRes()
    await handleMove(
      mockReq('POST', '/__hadley/move', JSON.stringify({ blockId: ids[0], direction: 'down' }), {
        'content-type': 'application/json',
      }),
      res,
    )
    assert.equal(await readFile(tmpFile, 'utf8'), '<!-- intern -->\n\nEins.\n\nDrei.\n')

    content = await readFile(tmpFile, 'utf8')
    ids = await registerDocument(content)
    res = mockRes()
    await handleMove(
      mockReq('POST', '/__hadley/move', JSON.stringify({ blockId: ids[0], direction: 'down' }), {
        'content-type': 'application/json',
      }),
      res,
    )
    assert.equal(await readFile(tmpFile, 'utf8'), 'Eins.\n\n<!-- intern -->\n\nDrei.\n')
  })

  it('deleting a comment or its paragraph neighbour keeps the other text byte for byte', async () => {
    let content = 'Davor.\n\n<!-- intern -->\n\nDanach.\n'
    await writeFile(tmpFile, content, 'utf-8')
    let ids = await registerDocument(content)
    let res = mockRes()
    await handleDelete(
      mockReq('POST', '/__hadley/delete', JSON.stringify({ blockId: ids[1] }), { 'content-type': 'application/json' }),
      res,
    )
    assert.equal(await readFile(tmpFile, 'utf8'), 'Davor.\n\nDanach.\n')

    content = 'Davor.\n\n<!-- intern -->\n\nDanach.\n'
    await writeFile(tmpFile, content, 'utf-8')
    ids = await registerDocument(content)
    res = mockRes()
    await handleDelete(
      mockReq('POST', '/__hadley/delete', JSON.stringify({ blockId: ids[0] }), { 'content-type': 'application/json' }),
      res,
    )
    assert.equal(await readFile(tmpFile, 'utf8'), '<!-- intern -->\n\nDanach.\n')
  })

  it('refuses to merge a comment, which is not a text block', async () => {
    const content = '<!-- intern -->\n\nAbsatz.\n'
    await writeFile(tmpFile, content, 'utf-8')
    const [id] = await registerDocument(content)
    const res = mockRes()
    await handleMerge(
      mockReq('POST', '/__hadley/merge', JSON.stringify({ blockId: id, direction: 'down' }), {
        'content-type': 'application/json',
      }),
      res,
    )
    assert.equal(res.statusCode, 400)
    assert.equal(await readFile(tmpFile, 'utf8'), content)
  })

  it('swap, merge and delete work with Markanto offsets', async () => {
    let content = 'Eins.\n\nZwei.\n\nDrei.\n'
    await writeFile(tmpFile, content, 'utf-8')
    let ids = await registerDocument(content)
    let res = mockRes()
    await handleMove(
      mockReq('POST', '/__hadley/move', JSON.stringify({ blockId: ids[1], direction: 'up' }), {
        'content-type': 'application/json',
      }),
      res,
    )
    assert.equal(await readFile(tmpFile, 'utf8'), 'Zwei.\n\nEins.\n\nDrei.\n')

    content = await readFile(tmpFile, 'utf8')
    ids = await registerDocument(content)
    res = mockRes()
    await handleMerge(
      mockReq('POST', '/__hadley/merge', JSON.stringify({ blockId: ids[0], direction: 'down' }), {
        'content-type': 'application/json',
      }),
      res,
    )
    assert.equal(await readFile(tmpFile, 'utf8'), 'Zwei.\nEins.\n\nDrei.\n')

    content = await readFile(tmpFile, 'utf8')
    ids = await registerDocument(content)
    res = mockRes()
    await handleDelete(
      mockReq('POST', '/__hadley/delete', JSON.stringify({ blockId: ids[1] }), { 'content-type': 'application/json' }),
      res,
    )
    // Deleting the last block keeps the blank line before it, as the editor's
    // contract says (trim forwards only).
    assert.equal(await readFile(tmpFile, 'utf8'), 'Zwei.\nEins.\n\n')
  })
})

// ─── GET /__hadley/block/:blockId ──────────────────────────────────────────────

describe('GET /__hadley/block/:blockId', () => {
  it('returns the block text', async () => {
    const frontmatter = '---\ntitle: Test\n---\n\n' // length = 21
    const body = 'Erster Absatz.\n\nZweiter Absatz.\n'
    const content = frontmatter + body
    await writeFile(tmpFile, content, 'utf-8')

    const blocks = parseBlocks(content)
    const startToId = new Map<number, string>()
    for (const b of blocks) {
      if (b.start === undefined) continue
      const id = crypto.randomUUID()
      startToId.set(b.start, id)
      blockIdMap.set(id, {
        filePath: tmpFile,
        start: b.start,
        end: b.end!,
        revision: hash(content),
        options: {},
      })
    }
    const [, second] = blocks
    const blockId = startToId.get(second.start!)!

    const req = mockReq('GET', `/__hadley/block/${blockId}`)
    const res = mockRes()
    await handleGet(req, res)

    assert.equal(res.statusCode, 200)
    // with the revision of the file the block was read at, which a change of it names
    assert.deepEqual(JSON.parse(res.body), { text: 'Zweiter Absatz.', revision: hash(content) })
  })

  // review 2026-10-29: opening took the changed file's hash as the baseline and kept the offsets of the old one, so
  // a save wrote over the wrong text
  it('says that a block of a file that changed since the page was rendered is stale, opened or saved', async () => {
    for (const end of ['\n', '\r\n']) {
      const rendered = ['One.', '', 'Two.', '', 'Three.', ''].join(end)
      await writeFile(tmpFile, rendered, 'utf-8')
      const [, two] = await registerDocument(rendered)
      const changed = ['Two.', '', 'Three.', ''].join(end)
      await writeFile(tmpFile, changed, 'utf-8')

      const res = mockRes()
      await handleGet(mockReq('GET', `/__hadley/block/${two}`), res)
      assert.deepEqual([res.statusCode, JSON.parse(res.body)], [409, STALE])
      const patchRes = mockRes()
      await handlePatch(
        mockReq('POST', '/__hadley/patch', JSON.stringify({ blockId: two, newText: 'Changed.' }), {
          'content-type': 'application/json',
        }),
        patchRes,
      )
      assert.deepEqual([patchRes.statusCode, JSON.parse(patchRes.body)], [409, STALE])
      assert.equal(await readFile(tmpFile, 'utf8'), changed)
    }
  })

  // decision 4 (2026-12-14): a block the server does not know was 404 here, and a changed file 409: an id comes from
  // the file's revision, so both are a page that is shown no more
  it('says the same of a block it does not know', async () => {
    const req = mockReq('GET', '/__hadley/block/nicht-vorhanden')
    const res = mockRes()
    await handleGet(req, res)
    assert.deepEqual([res.statusCode, JSON.parse(res.body)], [409, STALE])
  })
})

// ─── POST /__hadley/patch ──────────────────────────────────────────────────────

describe('POST /__hadley/patch', () => {
  it('writes the patched content', async () => {
    const content = 'Erster.\n\nAlter Text.\n\nDritter.\n'
    await writeFile(tmpFile, content, 'utf-8')

    const blocks = parseBlocks(content)
    const second = blocks[1]
    const blockId = crypto.randomUUID()
    blockIdMap.set(blockId, {
      filePath: tmpFile,
      start: second.start!,
      end: second.end!,
      revision: hash(content),
      options: {},
    })

    const body = JSON.stringify({ blockId, newText: 'Neuer Text.' })
    const req = mockReq('POST', '/__hadley/patch', body, { 'content-type': 'application/json' })
    const res = mockRes()
    await handlePatch(req, res)

    assert.equal(res.statusCode, 200)
    const written = await readFile(tmpFile, 'utf8')
    assert.equal(written, 'Erster.\n\nNeuer Text.\n\nDritter.\n')
    // with the file's new revision, which the next change is made on
    assert.deepEqual(JSON.parse(res.body), { ok: true, revision: hash(written) })
  })

  // review 2026-10-29: two writes at once both passed the hash check, and the second wrote over the first
  it('takes two changes at once one after the other: the second meets a changed file', async () => {
    const content = 'Eins.\n\nZwei.\n'
    await writeFile(tmpFile, content, 'utf-8')
    const [one, two] = await registerDocument(content)
    const patch = (blockId: string, newText: string) => {
      const res = mockRes()
      const body = JSON.stringify({ blockId, newText })
      return handlePatch(mockReq('POST', '/__hadley/patch', body, { 'content-type': 'application/json' }), res).then(
        () => res.statusCode,
      )
    }
    const codes = await Promise.all([patch(one!, 'Erstens.'), patch(two!, 'Zweitens.')])
    assert.deepEqual(codes, [200, 409])
    assert.equal(await readFile(tmpFile, 'utf8'), 'Erstens.\n\nZwei.\n')
  })

  it('takes what waits its turn after a change that failed', async () => {
    await assert.rejects(
      oneAtATime(() => Promise.reject(new Error('failed'))),
      /failed/,
    )
    assert.equal(await oneAtATime(async () => 'next'), 'next')
  })

  // review 2026-10-29: the writes wait for each other, so a body that never ended held every write after it
  it('gives up on a body that does not arrive in time', async () => {
    const never = new Readable({ read() {} }) as unknown as IncomingMessage
    await assert.rejects(readBody(never, 'en', 1_048_576, 50), /did not arrive in time/)
  })

  it('409 on a hash mismatch (file changed elsewhere)', async () => {
    const content = 'Alter Inhalt.\n'
    await writeFile(tmpFile, content, 'utf-8')

    const blockId = crypto.randomUUID()
    // Fill the map with a wrong hash
    blockIdMap.set(blockId, { filePath: tmpFile, start: 0, end: 14, revision: 'falscher-hash', options: {} })

    const body = JSON.stringify({ blockId, newText: 'Neuer Inhalt.' })
    const req = mockReq('POST', '/__hadley/patch', body, { 'content-type': 'application/json' })
    const res = mockRes()
    await handlePatch(req, res)

    assert.deepEqual([res.statusCode, JSON.parse(res.body)], [409, STALE])
    assert.equal(await readFile(tmpFile, 'utf8'), content)
  })

  // decision 4 (2026-12-14): a change names the revision it was made on; one made on another than its block's is
  // stale, and one that names none is no request
  it('takes a change only on the revision its block was read at', async () => {
    const content = 'Alter Inhalt.\n'
    await writeFile(tmpFile, content, 'utf-8')
    const [blockId] = await registerDocument(content)
    const patch = async (revision: unknown) => {
      const res = mockRes()
      const body = JSON.stringify({ blockId, newText: 'Neuer Inhalt.', revision })
      await handlePatch(mockReq('POST', '/__hadley/patch', body, { 'content-type': 'application/json' }), res)
      return [res.statusCode, JSON.parse(res.body)]
    }
    assert.deepEqual(await patch(hash('another text')), [409, STALE])
    assert.deepEqual(await patch(null), [400, { error: 'revision missing or not a string' }])
    assert.deepEqual(await patch(7), [400, { error: 'revision missing or not a string' }])
    assert.equal(await readFile(tmpFile, 'utf8'), content)
    assert.equal((await patch(hash(content)))[0], 200)
  })

  it('422 for broken Markdown after the patch — the file stays unchanged', async () => {
    const content = 'Alter Text.\n'
    await writeFile(tmpFile, content, 'utf-8')
    const [block] = parseBlocks(content)
    const blockId = crypto.randomUUID()
    blockIdMap.set(blockId, {
      filePath: tmpFile,
      start: block.start!,
      end: block.end!,
      revision: hash(content),
      options: {},
    })

    const req = mockReq('POST', '/__hadley/patch', JSON.stringify({ blockId, newText: ':::' }), {
      'content-type': 'application/json',
    })
    const res = mockRes()
    await handlePatch(req, res)

    assert.equal(res.statusCode, 422)
    assert.equal(await readFile(tmpFile, 'utf8'), content)
    // the rule's message, then what the build says of the page after the change
    const [first, ...reasons] = JSON.parse(res.body).error.split('\n')
    assert.equal(first, WOULD_NOT_PUBLISH)
    assert.equal(reasons.length, 1)
  })

  it('200 despite an existing error in ANOTHER block — the page could not publish before either', async () => {
    // The broken <m> wrapper stays confined to its own block (it swallows none of the
    // blocks after it) — "Absatz drei." stays a block of its own that can be edited.
    // The page fails its publish check before the edit and after it: the edit is saved, and says so.
    const content = 'Absatz eins.\n\n<m>kaputt\n\nAbsatz drei.\n'
    await writeFile(tmpFile, content, 'utf-8')
    const [first] = parseBlocks(content)
    const blockId = crypto.randomUUID()
    blockIdMap.set(blockId, {
      filePath: tmpFile,
      start: first.start!,
      end: first.end!,
      revision: hash(content),
      options: {},
    })

    const req = mockReq('POST', '/__hadley/patch', JSON.stringify({ blockId, newText: 'Absatz eins geändert.' }), {
      'content-type': 'application/json',
    })
    const res = mockRes()
    await handlePatch(req, res)

    assert.equal(res.statusCode, 200)
    const written = 'Absatz eins geändert.\n\n<m>kaputt\n\nAbsatz drei.\n'
    assert.equal(await readFile(tmpFile, 'utf8'), written)
    const unpublishable = ['unclosed metadata wrapper']
    assert.deepEqual(JSON.parse(res.body), { ok: true, revision: hash(written), unpublishable })
  })

  it('422 for an error the edit brings into a page that had none, with what the build says', async () => {
    const content = 'Absatz eins.\n\nAbsatz zwei.\n'
    await writeFile(tmpFile, content, 'utf-8')
    const [first] = parseBlocks(content)
    const blockId = crypto.randomUUID()
    blockIdMap.set(blockId, {
      filePath: tmpFile,
      start: first.start!,
      end: first.end!,
      revision: hash(content),
      options: {},
    })

    const req = mockReq('POST', '/__hadley/patch', JSON.stringify({ blockId, newText: '<m>kaputt' }), {
      'content-type': 'application/json',
    })
    const res = mockRes()
    await handlePatch(req, res)

    assert.equal(res.statusCode, 422)
    assert.equal(await readFile(tmpFile, 'utf8'), content)
    assert.deepEqual(JSON.parse(res.body), { error: `${WOULD_NOT_PUBLISH}\nunclosed metadata wrapper` })
  })

  it('normalizes a trailing \\n in newText', async () => {
    const content = 'Alt.\n'
    await writeFile(tmpFile, content, 'utf-8')
    const [block] = parseBlocks(content)
    const blockId = crypto.randomUUID()
    blockIdMap.set(blockId, {
      filePath: tmpFile,
      start: block.start!,
      end: block.end!,
      revision: hash(content),
      options: {},
    })

    // The textarea sends newText with a trailing \n (the user pressed Enter)
    const req = mockReq('POST', '/__hadley/patch', JSON.stringify({ blockId, newText: 'Neu.\n\n' }), {
      'content-type': 'application/json',
    })
    const res = mockRes()
    await handlePatch(req, res)

    assert.equal(res.statusCode, 200)
    const { readFile } = await import('node:fs/promises')
    // Exactly one \n at the end, no \n\n
    assert.equal(await readFile(tmpFile, 'utf-8'), 'Neu.\n')
  })

  it('says of an unknown blockId that it is stale', async () => {
    const body = JSON.stringify({ blockId: 'ghost', newText: 'Text.' })
    const req = mockReq('POST', '/__hadley/patch', body, { 'content-type': 'application/json' })
    const res = mockRes()
    await handlePatch(req, res)
    assert.deepEqual([res.statusCode, JSON.parse(res.body)], [409, STALE])
  })

  it('400 when newText is not a string', async () => {
    const body = JSON.stringify({ blockId: 'x', newText: 42 })
    const req = mockReq('POST', '/__hadley/patch', body, { 'content-type': 'application/json' })
    const res = mockRes()
    await handlePatch(req, res)
    assert.equal(res.statusCode, 400)
  })

  it('415 for a wrong Content-Type', async () => {
    const body = JSON.stringify({ blockId: 'x', newText: 'y' })
    const req = mockReq('POST', '/__hadley/patch', body, { 'content-type': 'text/plain' })
    const res = mockRes()
    await handlePatch(req, res)
    assert.equal(res.statusCode, 415)
  })

  it('400 for invalid JSON', async () => {
    const req = mockReq('POST', '/__hadley/patch', '{kaputt}', { 'content-type': 'application/json' })
    const res = mockRes()
    await handlePatch(req, res)
    assert.equal(res.statusCode, 400)
  })
})

// ─── POST /__hadley/delete ─────────────────────────────────────────────────────

describe('POST /__hadley/delete', () => {
  async function setupBlock(content: string, blockIndex = 0) {
    await writeFile(tmpFile, content, 'utf-8')
    const blocks = parseBlocks(content)
    const block = blocks[blockIndex]
    const id = crypto.randomUUID()
    blockIdMap.set(id, {
      filePath: tmpFile,
      start: block.start!,
      end: block.end!,
      revision: hash(content),
      options: {},
    })
    return id
  }

  it('deletes a block', async () => {
    const content = 'Erster.\n\nZweiter.\n'
    const id = await setupBlock(content, 0)

    const req = mockReq('POST', '/__hadley/delete', JSON.stringify({ blockId: id }), {
      'content-type': 'application/json',
    })
    const res = mockRes()

    await handleDelete(req, res)

    assert.equal(res.statusCode, 200)
    const { readFile } = await import('node:fs/promises')
    const written = await readFile(tmpFile, 'utf-8')
    assert.equal(written, 'Zweiter.\n')
  })

  it('removes the following blank line when there is one', async () => {
    const content = 'Erster.\n\nZweiter.\n'
    const id = await setupBlock(content, 0)

    const req = mockReq('POST', '/__hadley/delete', JSON.stringify({ blockId: id }), {
      'content-type': 'application/json',
    })
    const res = mockRes()

    await handleDelete(req, res)

    const { readFile } = await import('node:fs/promises')
    const written = await readFile(tmpFile, 'utf-8')
    // The blank line between Erster and Zweiter goes too
    assert.ok(!written.includes('\n\n'))
    assert.equal(written, 'Zweiter.\n')
  })

  it('deletes the middle block (three blocks)', async () => {
    // The middle block and the blank line after it are removed
    const content = 'Erster.\n\nMittlerer.\n\nLetzter.\n'
    const id = await setupBlock(content, 1)

    const req = mockReq('POST', '/__hadley/delete', JSON.stringify({ blockId: id }), {
      'content-type': 'application/json',
    })
    const res = mockRes()

    await handleDelete(req, res)

    const { readFile } = await import('node:fs/promises')
    const written = await readFile(tmpFile, 'utf-8')
    assert.equal(written, 'Erster.\n\nLetzter.\n')
  })

  it('deletes the last block — the blank line before it stays (spec: trim forwards only)', async () => {
    // By the spec only a blank line AFTER end is removed; the last block has none
    const content = 'Erster.\n\nLetzter.\n'
    const id = await setupBlock(content, 1)

    const req = mockReq('POST', '/__hadley/delete', JSON.stringify({ blockId: id }), {
      'content-type': 'application/json',
    })
    const res = mockRes()

    await handleDelete(req, res)

    const { readFile } = await import('node:fs/promises')
    const written = await readFile(tmpFile, 'utf-8')
    // Erster.\n + \n (the separating line stays)
    assert.equal(written, 'Erster.\n\n')
  })

  it('409 on a hash mismatch', async () => {
    const content = 'Original.\n'
    const id = await setupBlock(content, 0)
    blockIdMap.get(id)!.revision = hash('anderer Inhalt')

    const req = mockReq('POST', '/__hadley/delete', JSON.stringify({ blockId: id }), {
      'content-type': 'application/json',
    })
    const res = mockRes()

    await handleDelete(req, res)

    assert.equal(res.statusCode, 409)
  })

  it('says of an unknown blockId that it is stale', async () => {
    const req = mockReq('POST', '/__hadley/delete', JSON.stringify({ blockId: 'unbekannt' }), {
      'content-type': 'application/json',
    })
    const res = mockRes()

    await handleDelete(req, res)

    assert.deepEqual([res.statusCode, JSON.parse(res.body)], [409, STALE])
  })

  it('415 for a wrong Content-Type', async () => {
    const req = mockReq('POST', '/__hadley/delete', JSON.stringify({ blockId: 'x' }), { 'content-type': 'text/plain' })
    const res = mockRes()

    await handleDelete(req, res)

    assert.equal(res.statusCode, 415)
  })

  it('400 when blockId is missing', async () => {
    const req = mockReq('POST', '/__hadley/delete', JSON.stringify({}), { 'content-type': 'application/json' })
    const res = mockRes()

    await handleDelete(req, res)

    assert.equal(res.statusCode, 400)
  })
})

// ─── POST /__hadley/move ───────────────────────────────────────────────────────

describe('POST /__hadley/move', () => {
  async function setupBlocks(content: string): Promise<string[]> {
    await writeFile(tmpFile, content, 'utf-8')
    const blocks = parseBlocks(content)
    const h = hash(content)
    return blocks.map((b) => {
      const id = crypto.randomUUID()
      blockIdMap.set(id, { filePath: tmpFile, start: b.start!, end: b.end!, revision: h, options: {} })
      return id
    })
  }

  it('moves the first block down', async () => {
    const [id0] = await setupBlocks('Erster.\n\nZweiter.\n')

    const req = mockReq('POST', '/__hadley/move', JSON.stringify({ blockId: id0, direction: 'down' }), {
      'content-type': 'application/json',
    })
    const res = mockRes()
    await handleMove(req, res)

    assert.equal(res.statusCode, 200)
    const { readFile } = await import('node:fs/promises')
    assert.equal(await readFile(tmpFile, 'utf-8'), 'Zweiter.\n\nErster.\n')
  })

  it('moves the second block up', async () => {
    const [, id1] = await setupBlocks('Erster.\n\nZweiter.\n')

    const req = mockReq('POST', '/__hadley/move', JSON.stringify({ blockId: id1, direction: 'up' }), {
      'content-type': 'application/json',
    })
    const res = mockRes()
    await handleMove(req, res)

    assert.equal(res.statusCode, 200)
    const { readFile } = await import('node:fs/promises')
    assert.equal(await readFile(tmpFile, 'utf-8'), 'Zweiter.\n\nErster.\n')
  })

  it('keeps the separator when it moves the middle one of three blocks', async () => {
    const [, id1] = await setupBlocks('Erster.\n\nMittlerer.\n\nLetzter.\n')

    const req = mockReq('POST', '/__hadley/move', JSON.stringify({ blockId: id1, direction: 'up' }), {
      'content-type': 'application/json',
    })
    const res = mockRes()
    await handleMove(req, res)

    assert.equal(res.statusCode, 200)
    const { readFile } = await import('node:fs/promises')
    assert.equal(await readFile(tmpFile, 'utf-8'), 'Mittlerer.\n\nErster.\n\nLetzter.\n')
  })

  it('400 — first block up', async () => {
    const [id0] = await setupBlocks('Erster.\n\nZweiter.\n')
    const req = mockReq('POST', '/__hadley/move', JSON.stringify({ blockId: id0, direction: 'up' }), {
      'content-type': 'application/json',
    })
    const res = mockRes()
    await handleMove(req, res)
    assert.equal(res.statusCode, 400)
  })

  it('400 — last block down', async () => {
    const [, id1] = await setupBlocks('Erster.\n\nZweiter.\n')
    const req = mockReq('POST', '/__hadley/move', JSON.stringify({ blockId: id1, direction: 'down' }), {
      'content-type': 'application/json',
    })
    const res = mockRes()
    await handleMove(req, res)
    assert.equal(res.statusCode, 400)
  })

  it('400 — invalid direction', async () => {
    const [id0] = await setupBlocks('Erster.\n\nZweiter.\n')
    const req = mockReq('POST', '/__hadley/move', JSON.stringify({ blockId: id0, direction: 'left' }), {
      'content-type': 'application/json',
    })
    const res = mockRes()
    await handleMove(req, res)
    assert.equal(res.statusCode, 400)
  })

  it('409 — hash mismatch', async () => {
    const [id0] = await setupBlocks('Erster.\n\nZweiter.\n')
    blockIdMap.get(id0)!.revision = hash('anderer Inhalt')
    const req = mockReq('POST', '/__hadley/move', JSON.stringify({ blockId: id0, direction: 'down' }), {
      'content-type': 'application/json',
    })
    const res = mockRes()
    await handleMove(req, res)
    assert.equal(res.statusCode, 409)
  })

  it('says of an unknown blockId that it is stale', async () => {
    const req = mockReq('POST', '/__hadley/move', JSON.stringify({ blockId: 'x', direction: 'up' }), {
      'content-type': 'application/json',
    })
    const res = mockRes()
    await handleMove(req, res)
    assert.deepEqual([res.statusCode, JSON.parse(res.body)], [409, STALE])
  })
})

// ─── POST /__hadley/merge ──────────────────────────────────────────────────────

describe('POST /__hadley/merge', () => {
  async function setupParagraphs(content: string): Promise<string[]> {
    await writeFile(tmpFile, content, 'utf-8')
    const blocks = parseBlocks(content)
    const h = hash(content)
    return blocks.map((b) => {
      const id = crypto.randomUUID()
      blockIdMap.set(id, {
        filePath: tmpFile,
        start: b.start!,
        end: b.end!,
        revision: h,
        options: {},
        isParagraph: b.type === 'paragraph',
      })
      return id
    })
  }

  it('merges two paragraphs (merge down)', async () => {
    const [id0] = await setupParagraphs('Erster.\n\nZweiter.\n')

    const req = mockReq('POST', '/__hadley/merge', JSON.stringify({ blockId: id0, direction: 'down' }), {
      'content-type': 'application/json',
    })
    const res = mockRes()
    await handleMerge(req, res)

    assert.equal(res.statusCode, 200)
    const { readFile } = await import('node:fs/promises')
    assert.equal(await readFile(tmpFile, 'utf-8'), 'Erster.\nZweiter.\n')
  })

  it('merges two paragraphs (merge up)', async () => {
    const [, id1] = await setupParagraphs('Erster.\n\nZweiter.\n')

    const req = mockReq('POST', '/__hadley/merge', JSON.stringify({ blockId: id1, direction: 'up' }), {
      'content-type': 'application/json',
    })
    const res = mockRes()
    await handleMerge(req, res)

    assert.equal(res.statusCode, 200)
    const { readFile } = await import('node:fs/promises')
    assert.equal(await readFile(tmpFile, 'utf-8'), 'Erster.\nZweiter.\n')
  })

  it('keeps the surrounding content (three paragraphs, the middle one merged up)', async () => {
    const [, id1] = await setupParagraphs('Erster.\n\nMittlerer.\n\nLetzter.\n')

    const req = mockReq('POST', '/__hadley/merge', JSON.stringify({ blockId: id1, direction: 'up' }), {
      'content-type': 'application/json',
    })
    const res = mockRes()
    await handleMerge(req, res)

    assert.equal(res.statusCode, 200)
    const { readFile } = await import('node:fs/promises')
    assert.equal(await readFile(tmpFile, 'utf-8'), 'Erster.\nMittlerer.\n\nLetzter.\n')
  })

  it('400 when the block is not a paragraph', async () => {
    const content = '## Überschrift\n\nAbsatz.\n'
    await writeFile(tmpFile, content, 'utf-8')
    const blocks = parseBlocks(content)
    const h = hash(content)
    const ids = blocks.map((b) => {
      const id = crypto.randomUUID()
      blockIdMap.set(id, {
        filePath: tmpFile,
        start: b.start!,
        end: b.end!,
        revision: h,
        options: {},
        isParagraph: b.type === 'paragraph',
      })
      return id
    })

    const req = mockReq('POST', '/__hadley/merge', JSON.stringify({ blockId: ids[0], direction: 'down' }), {
      'content-type': 'application/json',
    })
    const res = mockRes()
    await handleMerge(req, res)

    assert.equal(res.statusCode, 400)
  })

  it('400 when the neighbour is not a paragraph', async () => {
    const content = 'Absatz.\n\n## Überschrift\n'
    await writeFile(tmpFile, content, 'utf-8')
    const blocks = parseBlocks(content)
    const h = hash(content)
    const ids = blocks.map((b) => {
      const id = crypto.randomUUID()
      blockIdMap.set(id, {
        filePath: tmpFile,
        start: b.start!,
        end: b.end!,
        revision: h,
        options: {},
        isParagraph: b.type === 'paragraph',
      })
      return id
    })

    const req = mockReq('POST', '/__hadley/merge', JSON.stringify({ blockId: ids[0], direction: 'down' }), {
      'content-type': 'application/json',
    })
    const res = mockRes()
    await handleMerge(req, res)

    assert.equal(res.statusCode, 400)
  })

  it('400 — first block merged up', async () => {
    const [id0] = await setupParagraphs('Erster.\n\nZweiter.\n')
    const req = mockReq('POST', '/__hadley/merge', JSON.stringify({ blockId: id0, direction: 'up' }), {
      'content-type': 'application/json',
    })
    const res = mockRes()
    await handleMerge(req, res)
    assert.equal(res.statusCode, 400)
  })

  it('400 — last block merged down', async () => {
    const [, id1] = await setupParagraphs('Erster.\n\nZweiter.\n')
    const req = mockReq('POST', '/__hadley/merge', JSON.stringify({ blockId: id1, direction: 'down' }), {
      'content-type': 'application/json',
    })
    const res = mockRes()
    await handleMerge(req, res)
    assert.equal(res.statusCode, 400)
  })

  it('409 — hash mismatch', async () => {
    const [id0] = await setupParagraphs('Erster.\n\nZweiter.\n')
    blockIdMap.get(id0)!.revision = hash('anderer Inhalt')
    const req = mockReq('POST', '/__hadley/merge', JSON.stringify({ blockId: id0, direction: 'down' }), {
      'content-type': 'application/json',
    })
    const res = mockRes()
    await handleMerge(req, res)
    assert.equal(res.statusCode, 409)
  })

  it('says of an unknown blockId that it is stale', async () => {
    const req = mockReq('POST', '/__hadley/merge', JSON.stringify({ blockId: 'x', direction: 'down' }), {
      'content-type': 'application/json',
    })
    const res = mockRes()
    await handleMerge(req, res)
    assert.deepEqual([res.statusCode, JSON.parse(res.body)], [409, STALE])
  })

  it('415 for a wrong Content-Type', async () => {
    const req = mockReq('POST', '/__hadley/merge', JSON.stringify({ blockId: 'x', direction: 'down' }), {
      'content-type': 'text/plain',
    })
    const res = mockRes()
    await handleMerge(req, res)
    assert.equal(res.statusCode, 415)
  })
})

it('derives distinct ids for equal blocks and keeps them over a rebuild of the same file', async () => {
  const source = 'One.\n\nOne.\n'
  const ids = await registerDocument(source)
  assert.equal(new Set(ids).size, 2)
  assert.deepEqual(await registerDocument(source), ids)
  const other = await registerDocument(source, join(tmpDir, 'other.md'))
  assert.equal(new Set([...ids, ...other]).size, 4)
  for (const id of ids) assert.equal(blockIdMap.has(id), false)
})

it('reads split UTF-8 bytes as one body and refuses malformed UTF-8', async () => {
  const source = JSON.stringify({ text: 'Nähe ☕' })
  const bytes = Buffer.from(source)
  const chunks = Array.from(bytes, (byte) => Buffer.from([byte]))
  const request = Readable.from(chunks) as unknown as IncomingMessage
  assert.equal(await readBody(request, 'en'), source)
  for (const [lang, message] of [
    ['en', 'request body is not valid UTF-8'],
    ['de', 'Anfrage enthält kein gültiges UTF-8'],
  ] as const) {
    const malformed = Readable.from([Buffer.from([0xc3, 0x28])]) as unknown as IncomingMessage
    await assert.rejects(readBody(malformed, lang), { message })
  }
})

// 2026-11-05: a page's title and subtitle are edited where the theme shows them, from their line or the front matter
describe('the head of a page', () => {
  const post = (url: string, body: unknown) =>
    mockReq('POST', url, JSON.stringify(body), { 'content-type': 'application/json' })
  const register = async (content: string) => {
    await registerDocument(content)
    return pageHeads.get('/a/')!
  }

  it('edits the title and subtitle the text gives as their lines, and never moves, merges or deletes them', async () => {
    const content = '---\ndescription: D\n---\n# Titel\n__Untertitel__\n\nEins.\n\nZwei.\n'
    await writeFile(tmpFile, content, 'utf-8')
    const heads = await register(content)
    assert.equal(heads.title?.from, 'text')
    assert.equal(heads.subtitle?.from, 'text')
    const frontMatter = mockRes()
    await handleGet(mockReq('GET', `/__hadley/block/${heads.frontMatter!.id}`), frontMatter)
    assert.equal(JSON.parse(frontMatter.body).text, 'description: D')
    const getRes = mockRes()
    await handleGet(mockReq('GET', `/__hadley/block/${heads.subtitle!.id}`), getRes)
    // a title or subtitle is edited as its text, its syntax stays the editor's
    assert.equal(JSON.parse(getRes.body).text, 'Untertitel')
    for (const [handler, url, body] of [
      [handleDelete, '/__hadley/delete', { blockId: heads.title!.id }],
      [handleMove, '/__hadley/move', { blockId: heads.title!.id, direction: 'down' }],
      [handleMerge, '/__hadley/merge', { blockId: heads.subtitle!.id, direction: 'down' }],
    ] as const) {
      const res = mockRes()
      await handler(post(url, body), res)
      assert.equal(res.statusCode, 400)
    }
    // the first block of the text has no block above it to move past: the subtitle is no neighbour
    const [first] = [...blockIdMap.entries()].filter(([, e]) => e.filePath === tmpFile && !e.fixed)
    const up = mockRes()
    await handleMove(post('/__hadley/move', { blockId: first![0], direction: 'up' }), up)
    assert.equal(up.statusCode, 400)
    const empty = mockRes()
    await handlePatch(post('/__hadley/patch', { blockId: heads.title!.id, newText: ' \n ' }), empty)
    assert.equal(empty.statusCode, 422)
    const patch = mockRes()
    await handlePatch(post('/__hadley/patch', { blockId: heads.title!.id, newText: 'Ein neuer\nTitel' }), patch)
    assert.equal(patch.statusCode, 200)
    assert.equal(await readFile(tmpFile, 'utf8'), content.replace('# Titel', '# Ein neuer Titel'))
  })

  it('keeps a title or subtitle the text gives as one (review 2026-11-05)', async () => {
    const content = '---\ndescription: D\n---\n# Titel\n__Untertitel__\n\nEins.\n'
    await writeFile(tmpFile, content, 'utf-8')
    let heads = await register(content)
    // `__` inside closes the subtitle early: the line would be a paragraph, which could then be deleted
    const early = mockRes()
    await handlePatch(post('/__hadley/patch', { blockId: heads.subtitle!.id, newText: 'one__ two __three' }), early)
    assert.equal(early.statusCode, 422)
    // a front matter that gives a subtitle would take the place of the one in the text
    heads = await register(content)
    const taken = mockRes()
    await handlePatch(
      post('/__hadley/patch', { blockId: heads.frontMatter!.id, newText: 'description: D\nsubtitle: Replacement' }),
      taken,
    )
    assert.equal(taken.statusCode, 422)
    assert.equal(await readFile(tmpFile, 'utf8'), content)
  })

  it('saves a front matter unchanged as it was, blank lines of a block scalar included (review 2026-11-05)', async () => {
    const content = '---\nnote: |\n  one\n\n\n  two\n---\nText.\n'
    await writeFile(tmpFile, content, 'utf-8')
    const heads = await register(content)
    const getRes = mockRes()
    await handleGet(mockReq('GET', `/__hadley/block/${heads.frontMatter!.id}`), getRes)
    const patch = mockRes()
    await handlePatch(
      post('/__hadley/patch', { blockId: heads.frontMatter!.id, newText: JSON.parse(getRes.body).text }),
      patch,
    )
    assert.equal(patch.statusCode, 200)
    assert.equal(await readFile(tmpFile, 'utf8'), content)
  })

  it('edits a title the front matter gives as the front matter, and refuses one Lima does not read', async () => {
    const content = '---\ntitle: T\nsubtitle: S\n---\nText.\n'
    await writeFile(tmpFile, content, 'utf-8')
    const heads = await register(content)
    assert.equal(heads.title?.from, 'front matter')
    assert.equal(heads.title?.id, heads.subtitle?.id)
    const getRes = mockRes()
    await handleGet(mockReq('GET', `/__hadley/block/${heads.title!.id}`), getRes)
    assert.equal(JSON.parse(getRes.body).text, 'title: T\nsubtitle: S')
    const broken = mockRes()
    await handlePatch(post('/__hadley/patch', { blockId: heads.title!.id, newText: 'title: "T' }), broken)
    assert.equal(broken.statusCode, 422)
    assert.equal(await readFile(tmpFile, 'utf8'), content)
    const patch = mockRes()
    await handlePatch(post('/__hadley/patch', { blockId: heads.title!.id, newText: 'title: Neu\nsubtitle: S' }), patch)
    assert.equal(patch.statusCode, 200)
    assert.equal(await readFile(tmpFile, 'utf8'), '---\ntitle: Neu\nsubtitle: S\n---\nText.\n')
  })

  // the editor's offsets follow from Lima's split of the file (case/prepare-document.ts): the front matter's place,
  // and every block's after it
  for (const [name, shaped] of [
    ['CRLF line ends', (text: string) => text.replace(/\n/g, '\r\n')],
    ['a byte order mark', (text: string) => `\uFEFF${text}`],
  ] as const) {
    it(`edits the front matter and a block of a file with ${name}`, async () => {
      const edit = async (id: string, expected: string, newText: string) => {
        const getRes = mockRes()
        await handleGet(mockReq('GET', `/__hadley/block/${id}`), getRes)
        assert.equal(JSON.parse(getRes.body).text, expected)
        const patch = mockRes()
        await handlePatch(post('/__hadley/patch', { blockId: id, newText }), patch)
        assert.equal(patch.statusCode, 200, patch.body)
        return readFile(tmpFile, 'utf8')
      }
      const content = shaped('---\ntitle: T\nnote: |\n  one\n---\n\nEins.\n\nZwei.\n')
      await writeFile(tmpFile, content, 'utf-8')
      const frontMatter = 'title: Neu\nnote: |\n  one\n  two'
      const edited = await edit((await register(content)).frontMatter!.id, 'title: T\nnote: |\n  one', frontMatter)
      assert.equal(edited, shaped(`---\n${frontMatter}\n---\n\nEins.\n\nZwei.\n`))
      // a block after the front matter, which is longer now
      await register(edited)
      const blocks = [...blockIdMap.entries()].filter(([, entry]) => entry.filePath === tmpFile && !entry.fixed)
      const [last] = blocks.sort(([, a], [, b]) => b.start - a.start)
      const written = await edit(last![0], 'Zwei.', 'Zwei, anders.')
      assert.equal(written, shaped(`---\n${frontMatter}\n---\n\nEins.\n\nZwei, anders.\n`))
    })
  }
})

describe('a front matter, a byte order mark and the blocks below them', () => {
  const register = async (content: string) => {
    await registerDocument(content)
    // the blocks of the text, in the order they stand
    const blocks = [...blockIdMap.entries()].filter(([, entry]) => entry.filePath === tmpFile && !entry.fixed)
    return {
      frontMatter: pageHeads.get('/a/')!.frontMatter?.id,
      blocks: blocks.sort(([, a], [, b]) => a.start - b.start).map(([id]) => id),
    }
  }
  const get = async (id: string) => {
    const res = mockRes()
    await handleGet(mockReq('GET', `/__hadley/block/${id}`), res)
    return JSON.parse(res.body).text
  }
  const patch = async (blockId: string, newText: string) => {
    const res = mockRes()
    const body = JSON.stringify({ blockId, newText })
    await handlePatch(mockReq('POST', '/__hadley/patch', body, { 'content-type': 'application/json' }), res)
    return { status: res.statusCode, body: JSON.parse(res.body), file: await readFile(tmpFile, 'utf8') }
  }

  // review 2026-12-14: hadley took one mark from the text and Markanto a second, but the offsets counted one: GET gave
  // the block without its last character, and a save wrote the file without it
  it('edits a block after two byte order marks as Markanto reads them: over one it passes, one is text', async () => {
    for (const head of ['---\nnote: Q\n---\n', '']) {
      const content = `${head}\uFEFF\uFEFFAlpha.\n\nBeta.\n`
      await writeFile(tmpFile, content, 'utf-8')
      const [alpha, beta] = (await register(content)).blocks
      assert.equal(await get(alpha!), '\uFEFFAlpha.')
      assert.equal(await get(beta!), 'Beta.')
      const same = await patch(alpha!, '\uFEFFAlpha.')
      assert.deepEqual([same.status, same.file], [200, content], JSON.stringify(same.body))
      const edited = await patch(alpha!, '\uFEFFAlpha, edited.')
      assert.deepEqual([edited.status, edited.file], [200, `${head}\uFEFF\uFEFFAlpha, edited.\n\nBeta.\n`])
    }
  })

  // review 2026-12-14: JavaScript's trim() takes U+FEFF as whitespace, Markanto takes it as a character: the line of
  // it that starts this block was dropped as a blank one, and its line end with it
  it('keeps a line of U+FEFF alone, which is no blank line', async () => {
    const content = '---\nnote: Q\n---\n\uFEFF\uFEFF\nAlpha.\n'
    await writeFile(tmpFile, content, 'utf-8')
    const [block] = (await register(content)).blocks
    assert.equal(await get(block!), '\uFEFF\nAlpha.')
    const edited = await patch(block!, '\uFEFF\nBeta.')
    assert.deepEqual([edited.status, edited.file], [200, '---\nnote: Q\n---\n\uFEFF\uFEFF\nBeta.\n'])
    // between two parts and at the end of a block too
    assert.equal(blankLinesOnce('One.\n\n\uFEFF\n\nTwo.\n\uFEFF'), 'One.\n\n\uFEFF\n\nTwo.\n\uFEFF')
    // a fence opens with spaces and tabs alone before its marker, and closes with them alone after it
    assert.equal(blankLinesOnce('\uFEFF```\n\n\nOne.'), '\uFEFF```\n\nOne.')
    assert.equal(blankLinesOnce('```\na\n```\uFEFF\n\n\nb\n```\t \n\n\nc'), '```\na\n```\uFEFF\n\n\nb\n```\t \n\nc')
  })

  it('leaves a line of other whitespace alone to Markanto, which refuses it', async () => {
    const content = 'Alpha.\n'
    await writeFile(tmpFile, content, 'utf-8')
    const refused = await patch((await register(content)).blocks[0]!, 'Alpha.\n\n\u00A0\n\nBeta.')
    assert.deepEqual([refused.status, refused.file], [422, content])
    assert.match(refused.body.error, /paragraph line contains only Unicode whitespace/)
  })

  // review 2026-12-14: a title is its text as the build reads it, trimmed of all that JavaScript takes as whitespace
  // (case/title.ts). Saved with a U+FEFF alone, the page had a title of nothing, and the publish build stopped
  it('refuses a title of a U+FEFF alone, which is no title to the build', async () => {
    const content = '# T\n\nText.\n'
    await writeFile(tmpFile, content, 'utf-8')
    await register(content)
    const empty = await patch(pageHeads.get('/a/')!.title!.id, '\uFEFF')
    assert.deepEqual([empty.status, empty.file], [422, content])
    assert.equal(empty.body.error, 'A title or subtitle is not empty')
  })

  // review 2026-12-14: an error without a place is the edit's own. Taken as one of elsewhere, the edit was refused all
  // the same, but by the check of the other blocks, whose message says nothing of the cause
  it('refuses an edit past a budget of the parser with what the parser says', async () => {
    const content = 'Text.\n\nMore.\n'
    await writeFile(tmpFile, content, 'utf-8')
    const deep = Array.from({ length: 200 }, (_, depth) => `${'  '.repeat(depth)}- x`).join('\n')
    const refused = await patch((await register(content)).blocks[0]!, deep)
    assert.deepEqual([refused.status, refused.file], [422, content])
    const [first, reason] = refused.body.error.split('\n')
    assert.equal(first, WOULD_NOT_PUBLISH)
    assert.match(reason, /^the Markanto parser stopped at a resource limit \(/)
  })

  // decision 2 (2026-12-14): an error of the front matter refused every edit of its page but the one that mended it,
  // so that an author was kept from a page that was broken. The page could not publish before the edit either: it is
  // saved, and says so until it can. Lima reads the front matter untrimmed, so this one has an error
  it('saves every edit of a page whose front matter Lima refuses, and says that it cannot publish yet', async () => {
    let content = '---\n  title: T\n---\nText.\n\nMore.\n'
    await writeFile(tmpFile, content, 'utf-8')
    assert.equal(await get((await register(content)).frontMatter!), '  title: T')
    for (const [block, was, newText] of [
      [0, 'Text.', 'Text, edited.'],
      [1, 'More.', 'More, edited.'],
      ['front matter', '  title: T', '  title: U'],
    ] as const) {
      const page = await register(content)
      const saved = await patch(block === 'front matter' ? page.frontMatter! : page.blocks[block]!, newText)
      content = content.replace(was, newText)
      assert.deepEqual([saved.status, saved.file], [200, content], newText)
      assert.equal(saved.body.revision, hash(content))
      assert.equal(saved.body.unpublishable.length, 1)
      assert.match(saved.body.unpublishable[0], /^front matter: Lima: unexpected indentation/)
    }
    const mended = await patch((await register(content)).frontMatter!, 'title: T')
    const whole = '---\ntitle: T\n---\nText, edited.\n\nMore, edited.\n'
    assert.deepEqual([mended.status, mended.file, mended.body], [200, whole, { ok: true, revision: hash(whole) }])
    // and once it can publish, an edit that would break it is refused
    const broken = await patch((await register(whole)).frontMatter!, '  title: T')
    assert.deepEqual([broken.status, broken.file], [422, whole])
    assert.match(broken.body.error, /\nfront matter: Lima: unexpected indentation/)
  })

  it('saves an edit of a page whose first line is a --- no line closes, and refuses an edit that makes it one', async () => {
    const unclosed = '---\n\nText.\n\nMore.\n'
    await writeFile(tmpFile, unclosed, 'utf-8')
    const [rule, , more] = (await register(unclosed)).blocks
    assert.equal(await get(rule!), '---')
    const same = await patch(rule!, '---')
    assert.deepEqual([same.status, same.file], [200, unclosed])
    assert.match(same.body.unpublishable.join('\n'), /front matter: it has no closing line of ---/)
    const saved = await patch(more!, 'More, edited.')
    assert.deepEqual([saved.status, saved.file], [200, '---\n\nText.\n\nMore, edited.\n'])
    assert.match(saved.body.unpublishable.join('\n'), /front matter: it has no closing line of ---/)
    // an edit of the first block of a page in order that makes it such a line is refused
    const plain = 'Text.\n\nMore.\n'
    await writeFile(tmpFile, plain, 'utf-8')
    const opened = await patch((await register(plain)).blocks[0]!, '---')
    assert.deepEqual([opened.status, opened.file], [422, plain])
    assert.match(opened.body.error, /\nfront matter: it has no closing line of ---/)
  })
})

// 2026-12-14: the editor read a change of a page with no options, the build reads the page with the site's partials,
// aliases and defaults: the front matter of a page that refers to a partial failed the editor's check, and every edit
// of the page was refused
describe('a page of a site, read by the editor as the build reads it', () => {
  const CONFIG = `site:
  origin: https://test.example
  default:
    language: en
    title: Test
metadata:
  title:
    aliases: [titel]
  subtitle:
    aliases: [untertitel]
`
  const page = (frontMatter: string) => `---\n${frontMatter}\n---\nText.\n\nMore.\n`
  const BY_ADA = 'title: T\nauthor: $(persons/ada)'
  let file: string

  /** A site with a person and the article `content`, loaded and registered as the dev server does it. */
  const open = async (content: string) => {
    const root = join(tmpDir, 'site')
    file = join(root, 'content', 'articles', '[a]', 'a.md')
    await mkdir(join(root, 'content', 'meta', 'persons'), { recursive: true })
    await mkdir(join(root, 'content', 'articles', '[a]'), { recursive: true })
    await writeFile(join(root, 'config.lima'), CONFIG)
    await writeFile(join(root, 'content', 'meta', 'persons', 'ada.lima'), 'name: Ada\n')
    await writeFile(file, content)
    const site = await loadSite(root)
    assert.deepEqual(site.content.en!.pages.a!.metadata.author, { name: 'Ada' })
    // as a build hands them to the editor: the publish check of the site, then each page's blocks
    await buildPages(site)
    // the one page's blocks, in the order they stand
    const blocks = [...blockIdMap.entries()].filter(([, entry]) => entry.filePath === file && !entry.fixed)
    return {
      frontMatter: pageHeads.get('/a/')!.frontMatter!.id,
      blocks: blocks.sort(([, a], [, b]) => a.start - b.start).map(([id]) => id),
    }
  }
  const patch = async (blockId: string, newText: string) => {
    const res = mockRes()
    const body = JSON.stringify({ blockId, newText })
    await handlePatch(mockReq('POST', '/__hadley/patch', body, { 'content-type': 'application/json' }), res)
    return { status: res.statusCode, error: JSON.parse(res.body).error, file: await readFile(file, 'utf8') }
  }

  it('saves an edit of a block of a page whose front matter refers to a partial', async () => {
    const { blocks } = await open(page(BY_ADA))
    const saved = await patch(blocks[1]!, 'More, edited.')
    assert.deepEqual([saved.status, saved.file], [200, `---\n${BY_ADA}\n---\nText.\n\nMore, edited.\n`], saved.error)
  })

  // decision 4 (2026-12-14): every rebuild gave every page new ids, so that a change of another page took the blocks
  // of an open page away from the server
  it('keeps the ids of a page over a rebuild after a change of another page, and saves an edit across it', async () => {
    const other = join(tmpDir, 'site', 'content', 'articles', '[b]', 'b.md')
    const others = () => [...blockIdMap].filter(([, e]) => e.filePath === other && !e.fixed).map(([id]) => id)
    await mkdir(join(other, '..'), { recursive: true })
    await writeFile(other, '---\ntitle: B\n---\nOther.\n')
    const shown = await open(page(BY_ADA))
    const [otherShown] = others()
    assert.equal(typeof otherShown, 'string')
    await writeFile(other, '---\ntitle: B\n---\nOther, changed.\n')
    assert.deepEqual(await open(page(BY_ADA)), shown)
    assert.equal(others().length, 1)
    assert.notEqual(others()[0], otherShown, 'the page that changed has new ids')
    const saved = await patch(shown.blocks[1]!, 'More, edited.')
    assert.deepEqual([saved.status, saved.file], [200, `---\n${BY_ADA}\n---\nText.\n\nMore, edited.\n`], saved.error)
  })

  it('saves an edit of that front matter, and refuses one that refers to a partial the site does not have', async () => {
    const { frontMatter } = await open(page(BY_ADA))
    const saved = await patch(frontMatter, 'title: New\nauthor: $(persons/ada)')
    assert.deepEqual([saved.status, saved.file], [200, page('title: New\nauthor: $(persons/ada)')], saved.error)
    const again = await open(saved.file)
    const broken = await patch(again.frontMatter, 'title: New\nauthor: $(persons/nobody)')
    assert.deepEqual([broken.status, broken.file], [422, saved.file])
    const reason = 'front matter: Lima: unresolved reference: "$(persons/nobody)"'
    assert.equal(broken.error, `${WOULD_NOT_PUBLISH}\n${reason}`)
  })

  // review 2026-12-14: the page before the edit is read as the page after it, with the options the build read it
  // with. Read without them, `untertitel` gave no subtitle and the bold line under the title was one, which the edit
  // then seemed to take away
  it('reads the page before an edit with the names config.lima gives a field too', async () => {
    const content = '---\nuntertitel: S\nauthor: $(persons/ada)\n---\n# Heading\n\n__Bold line__\n\nText.\n\nMore.\n'
    const { blocks } = await open(content)
    const saved = await patch(blocks[2]!, 'More, edited.')
    assert.deepEqual([saved.status, saved.file], [200, content.replace('More.', 'More, edited.')], saved.error)
  })

  it('reads the names config.lima gives a field: one given by two of them is refused', async () => {
    const { frontMatter } = await open(page(BY_ADA))
    const twice = await patch(frontMatter, `titel: T\n${BY_ADA}`)
    assert.deepEqual([twice.status, twice.file], [422, page(BY_ADA)])
    const reason = 'front matter: titel and title are both the field title; keep one'
    assert.equal(twice.error, `${WOULD_NOT_PUBLISH}\n${reason}`)
  })
})

describe('the files of a bundle', () => {
  // a page of a bundle, as the build finds its files (lookupDirs)
  let bundle: string
  let page: string
  beforeEach(async () => {
    bundle = join(tmpDir, '[b]')
    page = join(bundle, 'b.md')
    await mkdir(bundle)
    await writeFile(page, 'Text.\n', 'utf-8')
  })

  it('lists plain files beside the page, but no Markdown, nothing hidden or private, no other bundle and no link', async () => {
    for (const name of ['photo.jpg', 'paper.pdf', '_private.txt', '.hidden.png', 'other.md'])
      await writeFile(join(bundle, name), 'x')
    await mkdir(join(bundle, 'images', 'deep', 'deeper'), { recursive: true })
    await writeFile(join(bundle, 'images', 'a.png'), 'x')
    await writeFile(join(bundle, 'images', 'deep', 'b.png'), 'x')
    await writeFile(join(bundle, 'images', 'deep', 'deeper', 'c.png'), 'x')
    await mkdir(join(bundle, '[sub]'))
    await writeFile(join(bundle, '[sub]', 'own.jpg'), 'x')
    await symlink(page, join(bundle, 'link.jpg'))
    assert.deepEqual(await bundleFileNames(page), ['images/a.png', 'images/deep/b.png', 'paper.pdf', 'photo.jpg'])
  })

  // review 2026-11-06: the list showed what the build refuses, and left out what it finds
  it("lists a page in a language directory its own files, then the bundle's, but no other language's", async () => {
    for (const dir of ['en', 'fr']) {
      await mkdir(join(bundle, dir))
      await writeFile(join(bundle, dir, 'b.md'), 'Text.\n')
    }
    await writeFile(join(bundle, 'en', 'chart.png'), 'en')
    await writeFile(join(bundle, 'en', 'photo.jpg'), 'en')
    await writeFile(join(bundle, 'fr', 'graphique.png'), 'fr')
    await writeFile(join(bundle, 'photo.jpg'), 'shared')
    await writeFile(join(bundle, 'map.png'), 'shared')
    // a folder whose Markdown is no page stays one of files
    await mkdir(join(bundle, 'notes'))
    await writeFile(join(bundle, 'notes', 'README.md'), 'x')
    await writeFile(join(bundle, 'notes', 'sketch.png'), 'x')
    // review 2026-11-06 (Astra): a link in the language's folder is what the build takes, not the bundle's file
    await writeFile(join(bundle, 'shadow.png'), 'shared')
    await symlink(join(bundle, 'map.png'), join(bundle, 'en', 'shadow.png'))
    const files = await bundleFiles(join(bundle, 'en', 'b.md'))
    assert.deepEqual([...files.keys()], ['chart.png', 'photo.jpg', 'map.png', 'notes/sketch.png'])
    // a name of both is the language's, as the build takes it
    assert.equal(files.get('photo.jpg'), join(bundle, 'en', 'photo.jpg'))
    assert.deepEqual(await bundleFileNames(page), ['map.png', 'notes/sketch.png', 'photo.jpg', 'shadow.png'])
  })

  it('lists none for a page that is one Markdown file, which has no bundle', async () => {
    await writeFile(join(tmpDir, 'photo.jpg'), 'x')
    assert.deepEqual(await bundleFileNames(tmpFile), [])
  })

  it('serves an image the list holds, and nothing else', async () => {
    await writeFile(join(bundle, 'photo.jpg'), 'jpeg')
    await writeFile(join(bundle, 'paper.pdf'), 'pdf')
    // the page names the photo: the list says so, for the question before a file is taken away (trash.ts)
    await writeFile(page, '# Page\n\nA photo: ![](photo.jpg).\n')
    blockIdMap.set('files-block', { filePath: page, start: 0, end: 5, revision: '', options: {} })
    const list = mockRes()
    await serveBundleFile(list, '/__hadley/files/files-block', 'en')
    assert.equal(list.statusCode, 200)
    assert.deepEqual(JSON.parse(list.body).files, [
      { name: 'paper.pdf', image: false, used: false },
      { name: 'photo.jpg', image: true, used: true },
    ])
    const image = mockRes()
    await serveBundleFile(image, '/__hadley/files/files-block/photo.jpg', 'en')
    assert.equal(image.statusCode, 200)
    for (const url of [
      '/__hadley/files/files-block/paper.pdf',
      '/__hadley/files/files-block/b.md',
      '/__hadley/files/files-block/..%2Fb.md',
      '/__hadley/files/files-block/%2E%2E/photo.jpg',
      '/__hadley/files/files-block/%E0%A4%A',
      '/__hadley/files/unknown/photo.jpg',
    ]) {
      const res = mockRes()
      await serveBundleFile(res, url, 'en')
      assert.notEqual(res.statusCode, 200, url)
    }
  })

  it('takes no file as an image for a name Object knows (review 2026-11-05)', async () => {
    await writeFile(join(bundle, 'plain.constructor'), 'x')
    blockIdMap.set('files-block', { filePath: page, start: 0, end: 5, revision: '', options: {} })
    const list = mockRes()
    await serveBundleFile(list, '/__hadley/files/files-block', 'en')
    assert.deepEqual(JSON.parse(list.body).files, [{ name: 'plain.constructor', image: false, used: false }])
    const file = mockRes()
    await serveBundleFile(file, '/__hadley/files/files-block/plain.constructor', 'en')
    assert.equal(file.statusCode, 404)
  })
})

describe('a picture added to a bundle', () => {
  let bundle: string
  let png: Buffer
  beforeEach(async () => {
    bundle = join(tmpDir, '[b]')
    await mkdir(bundle)
    await writeFile(join(bundle, 'b.md'), 'Text.\n', 'utf-8')
    blockIdMap.set('upload-block', {
      filePath: join(bundle, 'b.md'),
      start: 0,
      end: 5,
      revision: '',
      options: {},
    })
    png = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#468' } })
      .png()
      .toBuffer()
  })
  const upload = async (query: string, body: Buffer, type = 'image/png') => {
    const res = mockRes()
    await handleUpload(
      mockReq('POST', `/__hadley/upload?block=upload-block&${query}`, body, { 'content-type': type }),
      res,
    )
    return { status: res.statusCode, body: JSON.parse(res.body) }
  }
  // nothing half-written stays behind, whatever the answer
  afterEach(async () => {
    for (const dir of [bundle, join(bundle, 'en')])
      assert.deepEqual(
        (await readdir(dir).catch(() => [])).filter((name) => name.startsWith('.hadley-upload')),
        [],
      )
  })

  it('is saved as it is, under the name the editor gives it', async () => {
    assert.deepEqual(await upload('name=karte.png', png), { status: 200, body: { name: 'karte.png', located: false } })
    assert.ok((await readFile(join(bundle, 'karte.png'))).equals(png))
  })

  it('goes into the bundle, shared by its languages, from a page in a language directory', async () => {
    await mkdir(join(bundle, 'en'))
    await writeFile(join(bundle, 'en', 'b.md'), 'Text.\n')
    blockIdMap.set('upload-block', {
      filePath: join(bundle, 'en', 'b.md'),
      start: 0,
      end: 5,
      revision: '',
      options: {},
    })
    assert.equal((await upload('name=map.png', png)).status, 200)
    assert.ok((await readFile(join(bundle, 'map.png'))).equals(png))
  })

  it('says that a photo holds where it was taken, and keeps that in the file', async () => {
    await locatedPhoto(join(tmpDir, 'photo.jpg'), 'jpeg')
    const photo = await readFile(join(tmpDir, 'photo.jpg'))
    const answer = await upload('name=foto.jpg', photo, 'image/jpeg')
    assert.deepEqual(answer, { status: 200, body: { name: 'foto.jpg', located: true } })
    assert.ok((await readFile(join(bundle, 'foto.jpg'))).equals(photo))
  })

  it('takes names of letters, digits, -, _ and . that end in .png, .jpg or .jpeg, and no other', () => {
    for (const name of ['karte.png', 'Übersicht_2026-11.jpeg', '東京.jpg', 'a.b.png'])
      assert.ok(pictureName(name), name)
    const nfd = 'Übersicht.png'.normalize('NFD')
    for (const name of [
      '.x.png',
      '_x.png',
      '-x.png',
      'a/b.png',
      '../a.png',
      'a\\b.png',
      'a b.png',
      'a.gif',
      'a.png.svg',
      'con.png',
      'LPT1.jpg',
      `${'x'.repeat(97)}.png`,
      nfd,
      '',
    ])
      assert.equal(pictureName(name), false, name)
  })

  it('is refused for a page without a bundle, a name or kind that does not fit, and a body too large', async () => {
    const jpeg = await sharp(png).jpeg().toBuffer()
    for (const [query, body, type, status] of [
      ['name=../x.png', png, 'image/png', 400],
      ['name=x.png&replace=yes', png, 'image/png', 400],
      ['name=x.png', png, 'image/jpeg', 415],
      ['name=x.png', jpeg, 'image/png', 415],
      ['name=x.jpg', Buffer.from('<svg/>'), 'image/jpeg', 415],
      ['name=x.png', Buffer.alloc(25 * 1024 * 1024 + 1), 'image/png', 413],
    ] as const) {
      const answer = await upload(query, body, type)
      assert.equal(answer.status, status, query)
    }
    assert.deepEqual(await readdir(bundle), ['b.md'])
    blockIdMap.set('upload-block', { filePath: tmpFile, start: 0, end: 5, revision: '', options: {} })
    assert.equal((await upload('name=x.png', png)).status, 400)
    assert.deepEqual((await readdir(tmpDir)).sort(), ['[b]'])
  })

  it('asks before it replaces a file, whatever the case of its name, and replaces it only by its own name', async () => {
    await writeFile(join(bundle, 'Karte.png'), 'old')
    assert.deepEqual(await upload('name=karte.png', png), {
      status: 409,
      body: { error: 'The bundle already has a file of this name', exists: 'Karte.png' },
    })
    assert.equal((await upload('name=karte.png&replace=1', png)).status, 409)
    assert.equal(await readFile(join(bundle, 'Karte.png'), 'utf8'), 'old')
    assert.equal((await upload('name=Karte.png&replace=1', png)).status, 200)
    assert.ok((await readFile(join(bundle, 'Karte.png'))).equals(png))
    assert.deepEqual((await readdir(bundle)).sort(), ['Karte.png', 'b.md'])
  })

  // review 2026-11-06 (Astra): a PNG cut short passed sharp's metadata() and failed the build
  it('is refused cut short or broken inside, as the build would refuse it', async () => {
    const noisy = () =>
      sharp({
        create: {
          width: 256,
          height: 256,
          channels: 3,
          background: '#000',
          noise: { type: 'gaussian', mean: 128, sigma: 60 },
        },
      })
    const [big, jpeg] = await Promise.all([noisy().png().toBuffer(), noisy().jpeg().toBuffer()])
    // its head whole, its pixels cut short: sharp's metadata() reads it, the build would not
    for (const [name, bytes, type] of [
      ['cut.png', big.subarray(0, big.length / 2), 'image/png'],
      ['cut.jpg', jpeg.subarray(0, Math.floor(jpeg.length * 0.8)), 'image/jpeg'],
    ] as const) {
      assert.ok((await sharp(bytes).metadata()).width, name)
      assert.deepEqual(await upload(`name=${name}`, bytes, type), {
        status: 415,
        body: { error: 'The picture is cut short or broken; the build could not read it' },
      })
    }
    assert.deepEqual(await readdir(bundle), ['b.md'])
  })

  // review 2026-11-06 (Astra): 16 KB of zTXt unpacked to 16 MiB in sharp
  it('is refused when what it holds packed unpacks beyond 8 MiB, and taken with a colour profile', async () => {
    const chunk = (type: string, data: Buffer) => {
      const head = Buffer.alloc(8)
      head.writeUInt32BE(data.length, 0)
      head.write(type, 4, 'latin1')
      const crc = Buffer.alloc(4)
      crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])) >>> 0, 0)
      return Buffer.concat([head, data, crc])
    }
    const text = (size: number) =>
      chunk('zTXt', Buffer.concat([Buffer.from('Comment\0\0', 'latin1'), deflateSync(Buffer.alloc(size, 65))]))
    const withText = (size: number) => Buffer.concat([png.subarray(0, 33), text(size), png.subarray(33)])
    assert.equal((await upload('name=packed.png', withText(9 * 1024 * 1024))).status, 415)
    assert.equal((await upload('name=small.png', withText(1024))).status, 200)
    const profiled = await sharp(png).withIccProfile('p3').png().toBuffer()
    assert.equal((await upload('name=p3.png', profiled)).status, 200)
  })

  // review 2026-11-06 (Astra): for two seconds the dev server took the author's change of the file for the editor's
  it("is the editor's own change until someone else changes the file", async () => {
    assert.equal((await upload('name=own.png', png)).status, 200)
    const path = join(bundle, 'own.png')
    assert.equal(wroteItself(path), true)
    assert.equal(wroteItself(path), true)
    await writeFile(path, await sharp(png).negate().png().toBuffer())
    assert.equal(wroteItself(path), false)
    assert.equal(wroteItself(join(bundle, 'b.md')), false)
  })

  // review 2026-11-06 (Astra): the copy in place of a hard link showed the file half written
  it('without hard links claims the name empty and puts the whole file on it, and never replaces one', async () => {
    const noLink = async () => {
      throw Object.assign(new Error('no hard links'), { code: 'EOPNOTSUPP' })
    }
    await writeFile(join(bundle, '.temp'), png)
    await addOnce(join(bundle, '.temp'), join(bundle, 'plain.png'), noLink)
    assert.ok((await readFile(join(bundle, 'plain.png'))).equals(png))
    await writeFile(join(bundle, '.temp'), 'other')
    await assert.rejects(addOnce(join(bundle, '.temp'), join(bundle, 'plain.png'), noLink), { code: 'EEXIST' })
    assert.ok((await readFile(join(bundle, 'plain.png'))).equals(png))
    await rm(join(bundle, '.temp'))
  })

  it('never writes through a link, nor over a folder', async () => {
    await writeFile(join(tmpDir, 'outside.png'), 'outside')
    await symlink(join(tmpDir, 'outside.png'), join(bundle, 'link.png'))
    await mkdir(join(bundle, 'folder.png'))
    for (const name of ['link.png', 'folder.png']) {
      const answer = await upload(`name=${name}&replace=1`, png)
      assert.equal(answer.status, 409, name)
    }
    assert.equal(await readFile(join(tmpDir, 'outside.png'), 'utf8'), 'outside')
  })
})

describe('a new block below another', () => {
  const post = (body: unknown) =>
    mockReq('POST', '/__hadley/patch', JSON.stringify(body), { 'content-type': 'application/json' })

  it('is written after the block, which stays as it was, byte for byte (review 2026-11-05)', async () => {
    const content = '- one\n\n\n- two\n\nNext.\n'
    await writeFile(tmpFile, content, 'utf-8')
    await registerDocument(content)
    const [list] = [...blockIdMap.entries()].filter(([, e]) => e.filePath === tmpFile)
    const refused = mockRes()
    await handlePatch(post({ blockId: list![0], newText: 'x', below: 'yes' }), refused)
    assert.equal(refused.statusCode, 400)
    const res = mockRes()
    await handlePatch(post({ blockId: list![0], newText: 'Inserted after list.\n\n\n', below: true }), res)
    assert.equal(res.statusCode, 200)
    assert.equal(await readFile(tmpFile, 'utf8'), '- one\n\n\n- two\n\nInserted after list.\n\nNext.\n')
  })

  // review 2026-12-14: a new block of nothing Markanto reads was answered as a request without a text, or saved as
  // nothing; and a line of U+FEFF alone, which JavaScript's trim() takes as blank and Markanto as a paragraph, was
  // dropped without a word
  it('says that spaces and blank lines alone are no block, and writes a U+FEFF alone as the paragraph it is', async () => {
    const content = 'Alpha.\n\nOmega.\n'
    await writeFile(tmpFile, content, 'utf-8')
    const [alpha] = await registerDocument(content)
    for (const newText of ['', '  ', '\n\n', ' \t\n\n \n']) {
      const refused = mockRes()
      await handlePatch(post({ blockId: alpha, newText, below: true }), refused)
      const said = { error: 'Spaces and blank lines alone are no block; nothing was inserted' }
      assert.deepEqual([refused.statusCode, JSON.parse(refused.body)], [422, said], JSON.stringify(newText))
      assert.equal(await readFile(tmpFile, 'utf8'), content)
    }
    const res = mockRes()
    await handlePatch(post({ blockId: alpha, newText: '\uFEFF', below: true }), res)
    assert.equal(res.statusCode, 200, res.body)
    const written = 'Alpha.\n\n\uFEFF\n\nOmega.\n'
    assert.equal(await readFile(tmpFile, 'utf8'), written)
    assert.deepEqual(
      parseBlocks(written).map((block) => block.type),
      ['paragraph', 'paragraph', 'paragraph'],
    )
  })
})

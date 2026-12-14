import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { parseDocument } from '../../case/index.ts'
import { fieldLine, lineAt, nodeLine } from '../lines.ts'

// review 2026-10-28 (C.5): a problem named its file, not its line
describe('the line of a problem', () => {
  const source = '---\ntitle: A\ncover: a.png\n---\n\nText.\n\nSee [x]($nowhere).\n'

  it('is the line of the front matter field it is about, at the top level only', () => {
    assert.equal(fieldLine(source, 'cover', {}), 3)
    assert.equal(fieldLine(source, 'nowhere', {}), undefined)
    assert.equal(fieldLine('title: A\n', 'title', {}), undefined)
  })

  // the front matter is where Lima's split finds it (docs/content.md); before, a heuristic of hadley's own found it
  it('is a line of the front matter as hadley reads it, however its lines end', () => {
    for (const end of ['\n', '\r\n', '\r']) {
      const lines = ['---', 'title: A', 'note: |', '  cover: no field', 'cover: a.png', '---', 'cover: text', '']
      const page = lines.join(end)
      assert.equal(fieldLine(page, 'cover', {}), 5, JSON.stringify(end))
      assert.equal(fieldLine(`\uFEFF${page}`, 'cover', {}), 5)
    }
    // a line of --- that ends in spaces closes; one that ends in a no-break space is a line of the front matter
    assert.equal(fieldLine('--- \ntitle: A\n---\t\ncover: text\n', 'cover', {}), undefined)
    assert.equal(fieldLine('---\ntitle: A\n---\u00a0\ncover: a.png\n---\n', 'cover', {}), 4)
  })

  // review 2026-12-14: the line was the first that started with the key and a colon, so og: stood on the line of
  // og:image:, and a quoted key on none
  it('is the line of the key as Lima reads it: whole, quoted or not, and of no key below another', () => {
    const page = '---\ntitle: T\nog:image: a.png\nog: 7\n"cover": 7\nauthor:\n  name: A\n---\n'
    assert.equal(fieldLine(page, 'og', {}), 4)
    assert.equal(fieldLine(page, 'og:image', {}), 3)
    assert.equal(fieldLine(page, 'cover', {}), 5)
    assert.equal(fieldLine(page, 'author', {}), 6)
    assert.equal(fieldLine(page, 'name', {}), undefined)
  })

  // review 2026-12-14: the key was looked for under the field's name, so a field written under another had no line
  it('is the line of the key as it is written: under another name of the field, or in another Unicode form', () => {
    const page = '---\ntitle: T\nplan: 7\n---\n'
    assert.equal(fieldLine(page, 'sitemap', { plan: 'sitemap' }), 3)
    assert.equal(fieldLine(page, 'sitemap', {}), undefined)
    // no field of its own, and no name of an object's own: `constructor` is a key like another
    assert.equal(fieldLine(page, 'plan', { plan: 'sitemap' }), undefined)
    assert.equal(fieldLine('---\ntitle: T\nconstructor: 7\n---\n', 'constructor', {}), 3)
    // a ü written as u and a combining mark is the ü of the field
    assert.equal(fieldLine('---\ntitle: T\n\u0075\u0308ber: 7\n---\n', '\u00FCber', {}), 3)
  })

  it('is none where the file has no front matter that closes', () => {
    for (const page of ['---\ncover: a.png\n', '---x\ncover: a.png\n---\n', '<!---\ncover: a.png\n--->\n'])
      assert.equal(fieldLine(page, 'cover', {}), undefined, JSON.stringify(page))
  })

  it("is the line of the content's node, counted in the file", () => {
    const doc = parseDocument(source, {} as never)
    const paragraph = doc.parsed.document!.children[1] as { children: object[] }
    assert.equal(nodeLine({ source, doc }, paragraph.children[1]!), 8)
  })

  it('counts the lines of a front matter that end in CRLF or a lone CR', () => {
    for (const end of ['\r\n', '\r']) {
      const page = `---${end}title: A${end}cover: a.png${end}---${end}Text.\n\nSee [x]($nowhere).\n`
      const doc = parseDocument(page, {} as never)
      const paragraph = doc.parsed.document!.children[1] as { children: object[] }
      assert.equal(nodeLine({ source: page, doc }, paragraph.children[1]!), 7, JSON.stringify(end))
      assert.equal(lineAt(page, page.indexOf('See')), 7)
    }
  })

  // Markanto says where its nodes and diagnostics start: a line counted here must be the one Markanto counts
  it('counts CRLF as one line end, at both of its characters, and a lone CR or LF as one each', () => {
    assert.deepEqual(
      [0, 1, 2, 3].map((offset) => lineAt('A\r\nB', offset)),
      [1, 1, 1, 2],
    )
    assert.deepEqual(
      [1, 2, 3, 4].map((offset) => lineAt('A\rB\nC', offset)),
      [1, 2, 2, 3],
    )
  })
})

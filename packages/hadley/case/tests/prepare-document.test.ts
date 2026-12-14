import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { parseDocument } from '../index.ts'
import { prepareDocument } from '../prepare-document.ts'

// hadley splits a page as Lima's front matter fences specify (splitFrontMatter, docs/content.md). Until 0.10.1 it
// split with a regular expression of its own and trimmed what it gave Lima; "before" says what that made of a file
// where the two differ.

const prepare = (rawDoc: string) => prepareDocument(rawDoc, {})
const NO_CLOSING_LINE = 'front matter: it has no closing line of ---'
const LINE_ENDS = ['\n', '\r\n', '\r']
/** The error of a file that opens no front matter that closes, on its first line, after a byte order mark. */
const unopened = (message: string, mark = 0) => [{ message, line: 1, column: mark + 1 }]

describe('where the front matter stands', () => {
  it('reads a front matter after a byte order mark, and counts the mark in every offset', () => {
    const raw = '\uFEFF---\ntitle: T\n---\nText.\n'
    const { md, metadata, baseOffset, frontMatterRange } = prepare(raw)
    assert.equal(metadata.title, 'T')
    assert.equal(raw.slice(frontMatterRange!.start, frontMatterRange!.end), 'title: T\n')
    assert.equal(md, 'Text.\n')
    assert.equal(raw.slice(baseOffset), md)
    // without front matter Markanto gets the mark and passes over it: its offsets count after it
    const { md: text, baseOffset: afterMark, frontMatterRange: none } = prepare('\uFEFFText.\n')
    assert.deepEqual({ text, afterMark, none }, { text: '\uFEFFText.\n', afterMark: 1, none: undefined })
  })

  // a count in code points would give 12 and 16
  it('counts its offsets in UTF-16 code units, as JavaScript indexes a string', () => {
    const raw = '---\nnote: 😀\n---\nOne.\n'
    const { baseOffset, frontMatterRange } = prepare(raw)
    assert.deepEqual({ baseOffset, frontMatterRange }, { baseOffset: 17, frontMatterRange: { start: 4, end: 13 } })
    assert.equal(raw.slice(baseOffset), 'One.\n')
  })

  // before: a lone CR ended no line, so such a file had no front matter and showed it as text
  it('ends a line at LF, CRLF and a lone CR alike', () => {
    for (const end of LINE_ENDS) {
      const raw = ['---', 'title: T', 'tags: [a, b]', '---', 'Text.', ''].join(end)
      const { md, metadata, baseOffset, frontMatterRange, frontMatterErrors } = prepare(raw)
      assert.equal(frontMatterErrors, undefined, JSON.stringify(end))
      assert.equal(metadata.title, 'T')
      assert.deepEqual(metadata.tags, ['a', 'b'])
      assert.equal(raw.slice(frontMatterRange!.start, frontMatterRange!.end), `title: T${end}tags: [a, b]${end}`)
      assert.equal(md, `Text.${end}`)
      assert.equal(raw.slice(baseOffset), md)
    }
  })

  // before: the Markanto text kept the line break after the closing line, and baseOffset pointed at it
  it('starts the Markanto text on the line after the closing ---', () => {
    for (const end of LINE_ENDS) {
      const raw = ['---', 'title: T', '--- ', '', 'Text.', ''].join(end)
      const { md, baseOffset } = prepare(raw)
      assert.equal(md, `${end}Text.${end}`)
      assert.equal(raw.slice(baseOffset), md)
    }
  })

  it('closes with a --- at the end of the file, without a line break', () => {
    const raw = '---\ntitle: T\n---'
    const { md, metadata, baseOffset, frontMatterRange } = prepare(raw)
    assert.equal(metadata.title, 'T')
    assert.deepEqual(
      { md, baseOffset, frontMatterRange },
      { md: '', baseOffset: 16, frontMatterRange: { start: 4, end: 13 } },
    )
  })

  // before: a file that is --- alone, without a line break, had no front matter and no error
  it('reports an opener that no line closes at the opener, and keeps the whole file as text', () => {
    for (const raw of ['---\ntitle: T\n', '---\n', '---\r\n', '---', '--- \t', '---\rtitle: T\r']) {
      const { md, metadata, baseOffset, frontMatterErrors, frontMatterUnread, frontMatterRange } = prepare(raw)
      assert.deepEqual(frontMatterErrors, unopened(NO_CLOSING_LINE), JSON.stringify(raw))
      assert.deepEqual({ ...metadata }, {})
      assert.deepEqual(
        { md, baseOffset, frontMatterUnread, frontMatterRange },
        { md: raw, baseOffset: 0, frontMatterUnread: true, frontMatterRange: undefined },
      )
    }
    // after a byte order mark the opener stands in column 2
    const marked = prepare('\uFEFF---\ntitle: T\n')
    assert.deepEqual(marked.frontMatterErrors, unopened(NO_CLOSING_LINE, 1))
    assert.deepEqual({ md: marked.md, baseOffset: marked.baseOffset }, { md: '\uFEFF---\ntitle: T\n', baseOffset: 1 })
  })

  // before: any whitespace but a line break could follow ---, a no-break space or a form feed too
  it('takes spaces and tabs after --- on both lines, and no other whitespace', () => {
    assert.equal(prepare('--- \t\ntitle: T\n---\t \nText.\n').metadata.title, 'T')
    for (const space of ['\u00a0', '\f', '\v', '\u2028']) {
      // the first line opens nothing: the file has no front matter, and all of it is text
      const raw = `---${space}\ntitle: T\n---\nText.\n`
      const none = prepare(raw)
      assert.deepEqual({ ...none.metadata }, {}, JSON.stringify(space))
      assert.deepEqual({ md: none.md, errors: none.frontMatterErrors }, { md: raw, errors: undefined })
      // the line closes nothing: no other does, so the front matter is unclosed
      const unclosed = prepare(`---\ntitle: T\n---${space}\nText.\n`)
      assert.deepEqual(unclosed.frontMatterErrors, unopened(NO_CLOSING_LINE))
    }
  })

  it('does not close at an indented --- or at ...', () => {
    // in a block scalar they are its text
    const scalar = prepare('---\nnote: |\n  ---\n  ...\ntitle: T\n---\nText.\n')
    assert.deepEqual({ ...scalar.metadata }, { note: '---\n...\n', title: 'T' })
    assert.equal(scalar.md, 'Text.\n')
    // outside one, an indented --- stays in the document, and Lima refuses it on its line
    const raw = '---\ntitle: T\n ---\n---\nText.\n'
    const indented = prepare(raw)
    assert.equal(raw.slice(indented.frontMatterRange!.start, indented.frontMatterRange!.end), 'title: T\n ---\n')
    assert.equal(indented.frontMatterErrors?.[0]?.line, 3)
    assert.equal(indented.md, 'Text.\n')
    // YAML's end of a document closes nothing
    assert.deepEqual(prepare('---\ntitle: T\n...\nText.\n').frontMatterErrors, unopened(NO_CLOSING_LINE))
  })

  // before: --- after a Unicode line or paragraph separator closed the front matter in the middle of a value
  it('starts a line after LF, CRLF or CR only: a Unicode line separator before --- closes nothing', () => {
    for (const separator of ['\u2028', '\u2029']) {
      const { md, metadata } = prepare(`---\nnote: a${separator}---\ntitle: T\n---\nText.\n`)
      assert.deepEqual({ ...metadata }, { note: `a${separator}---`, title: 'T' })
      assert.equal(md, 'Text.\n')
    }
  })

  it('still refuses the form of an HTML comment, <!---, with an error of its own', () => {
    const message = 'front matter: it stands between two lines of ---, not in <!--- … --->'
    const raw = '<!---\ntitle: X\n--->\nText.\n'
    const { md, metadata, baseOffset, frontMatterErrors, frontMatterUnread } = prepare(raw)
    assert.deepEqual(frontMatterErrors, unopened(message))
    assert.deepEqual({ ...metadata }, {})
    assert.deepEqual({ md, baseOffset, frontMatterUnread }, { md: raw, baseOffset: 0, frontMatterUnread: true })
    assert.deepEqual(prepare(`\uFEFF${raw}`).frontMatterErrors, unopened(message, 1))
  })

  // the check is of a file without front matter: applied to the text after one, it would refuse a comment
  it('leaves <!--- after a front matter to Markanto, whose comment it is', () => {
    const raw = '---\ntitle: T\n---\n<!--- text -->\nText.\n'
    const { blocks, metadata, parseErrors } = parseDocument(raw, {})
    assert.equal(parseErrors, undefined)
    assert.equal(metadata.title, 'T')
    assert.deepEqual(
      blocks.map((block) => [block.type, raw.slice(block.start, block.end)]),
      [
        ['commentBlock', '<!--- text -->\n'],
        ['paragraph', 'Text.\n'],
      ],
    )
  })
})

describe('what Lima reads of the front matter', () => {
  const note = (document: string) => prepare(`---\n${document}---\nText.\n`).metadata.note

  it('is the document as it stands, with its last line break: a block scalar at its end keeps its last line', () => {
    assert.equal(note('note: |\n  one\n'), 'one\n')
    // before: spaces and tabs that end the scalar's last line were trimmed away, and so was a last line of spaces
    assert.equal(note('note: |\n  one  \n'), 'one  \n')
    assert.equal(note('note: |-\n  one\t\n'), 'one\t')
    assert.equal(note('note: |\n  one\n   \n'), 'one\n \n')
    // Lima reads strictly and refuses a folded scalar, on its line
    const [folded] = prepare('---\ntitle: T\nnote: >\n  one\n---\n').frontMatterErrors ?? []
    assert.match(folded?.message ?? '', /^front matter: Lima: folded block scalar: ">"/)
    assert.equal(folded?.line, 3)
  })

  // before: the empty line with its tab was trimmed away, and the note read "one\n"
  it('refuses a tab on an empty line of a block scalar at its end, as anywhere in it', () => {
    for (const document of ['note: |\n  one\n\t\n', 'note: |\n  one\n\t\ntitle: T\n']) {
      const { metadata, frontMatterErrors } = prepare(`---\n${document}---\nText.\n`)
      assert.deepEqual({ ...metadata }, {}, JSON.stringify(document))
      assert.deepEqual(frontMatterErrors, [
        {
          message: 'front matter: Lima: tab on an empty block scalar line. Use only spaces on empty lines',
          line: 4,
        },
      ])
    }
  })

  // before: both were read, because the front matter was trimmed before Lima saw it
  it('is not trimmed: Lima refuses an indented first line, and a no-break space after the last value', () => {
    const indented = prepare('---\n  title: T\n---\n')
    assert.equal(indented.metadata.title, undefined)
    assert.match(indented.frontMatterErrors?.[0]?.message ?? '', /^front matter: Lima: unexpected indentation/)
    assert.equal(indented.frontMatterErrors?.[0]?.line, 2)
    const spaced = prepare('---\ntitle: T\u00a0\n---\n')
    assert.equal(spaced.metadata.title, undefined)
    assert.match(spaced.frontMatterErrors?.[0]?.message ?? '', /^front matter: Lima: U\+00A0 in structural whitespace/)
    assert.equal(spaced.frontMatterErrors?.[0]?.line, 2)
  })

  // before: the trimmed front matter had no line end after its last line, and one of exactly 65,536 bytes was read
  it('counts the line end of its last line towards the size Lima takes of a document', () => {
    /** A front matter whose lines, each with its line end, are `bytes` long together. */
    const sized = (bytes: number) => {
      const full = Array.from({ length: Math.floor(bytes / 1000) }, (_, n) => `k${n}: `.padEnd(999, 'x'))
      const rest = bytes % 1000 === 0 ? [] : ['last: '.padEnd((bytes % 1000) - 1, 'x')]
      return `---\n${[...full, ...rest].map((line) => `${line}\n`).join('')}---\n`
    }
    assert.equal(prepare(sized(65_536)).frontMatterErrors, undefined)
    const over = prepare(sized(65_537)).frontMatterErrors
    assert.deepEqual(
      over?.map(({ message }) => message),
      ['front matter: Lima: document bytes exceeds 65536'],
    )
  })

  // before: the error had an offset, counted in lines that end with LF
  it('places a Lima error on its line of the file, whichever way the lines end', () => {
    const message = 'front matter: Lima: unrecognised line: "bad line"'
    for (const end of LINE_ENDS) {
      for (const mark of ['', '\uFEFF']) {
        const raw = mark + ['---', '', 'title: T', 'bad line', '---', 'Text.'].join(end)
        const [error, ...more] = prepare(raw).frontMatterErrors ?? []
        assert.deepEqual({ message: error?.message, line: error?.line, more }, { message, line: 4, more: [] }, raw)
      }
    }
    // a lone CR in a file with LF ends a line too
    const [error] = prepare('---\ntitle: T\rdate: 2026-01-01\nbad line\n---\n').frontMatterErrors ?? []
    assert.deepEqual({ message: error?.message, line: error?.line }, { message, line: 4 })
  })

  it('places an error that Lima gives a column in that column', () => {
    assert.deepEqual(prepare('---\ntitle: T\nby: ${nobody}\n---\n').frontMatterErrors, [
      {
        message: 'front matter: Lima: unresolved reference: "${nobody}"',
        line: 3,
        column: 5,
      },
    ])
  })

  // the line Lima counts is taken from where Lima writes it: what the message quotes of the front matter may say
  // "at line" too, and a hint may follow the line
  it('takes the line Lima counts out of its message, and nothing of what the message quotes', () => {
    const messageOf = (raw: string) => {
      const [error] = prepare(raw).frontMatterErrors ?? []
      return [error?.message, error?.line]
    }
    assert.deepEqual(messageOf('---\nbad at line 8\n---\nText.\n'), [
      'front matter: Lima: unrecognised line: "bad at line 8"',
      2,
    ])
    assert.deepEqual(messageOf('---\nbad at line 1\n---\nText.\n'), [
      'front matter: Lima: unrecognised line: "bad at line 1"',
      2,
    ])
    assert.deepEqual(messageOf('---\na: 1\nx y at line 2: 1\n---\n'), [
      'front matter: Lima: unrecognised line: "x y at line 2: 1". Quote a key containing whitespace',
      3,
    ])
  })
})

describe('the Markanto text after the front matter', () => {
  const blocksOf = (raw: string) =>
    parseDocument(raw, {}).blocks.map((block) => [block.type, raw.slice(block.start, block.end)])

  // before: the text began with the line break after the closing line, so the mark was a character of its first block
  it('leaves a byte order mark at its start to Markanto, and its blocks stand where the file has them', () => {
    assert.deepEqual(blocksOf('---\ntitle: T\n---\n\uFEFF## Heading\n\nText.\n'), [
      ['heading', '## Heading\n'],
      ['paragraph', 'Text.\n'],
    ])
  })

  // Markanto passes over one mark, and hadley none: of two, the second is text of the first block
  it('counts one byte order mark where the text starts with two, as Markanto passes over one', () => {
    assert.equal(prepare('---\nnote: Q\n---\n\uFEFF\uFEFFAlpha.\n').baseOffset, 17)
    assert.deepEqual(blocksOf('---\nnote: Q\n---\n\uFEFF\uFEFFAlpha.\n'), [['paragraph', '\uFEFFAlpha.\n']])
    assert.equal(prepare('\uFEFF\uFEFFAlpha.\n').baseOffset, 1)
    assert.deepEqual(blocksOf('\uFEFF\uFEFFAlpha.\n'), [['paragraph', '\uFEFFAlpha.\n']])
  })

  // before: Markanto got the lone CR after the closing line as the start of its text, which it refuses
  it('starts after a lone CR that ends the closing line', () => {
    const raw = '---\ntitle: T\n---\rText.\n'
    assert.equal(parseDocument(raw, {}).parseErrors, undefined)
    assert.deepEqual(blocksOf(raw), [['paragraph', 'Text.\n']])
  })

  it('gives every block its place in the file, with a byte order mark and with CRLF', () => {
    const page = '---\ntitle: T\n---\n\nOne.\n\nTwo.\n'
    for (const raw of [page, `\uFEFF${page}`, page.replace(/\n/g, '\r\n'), `\uFEFF${page.replace(/\n/g, '\r\n')}`]) {
      const { blocks, heads } = parseDocument(raw, {})
      assert.deepEqual(
        blocks.map((block) => raw.slice(block.start, block.end).trim()),
        ['One.', 'Two.'],
      )
      assert.equal(raw.slice(heads.frontMatter!.start, heads.frontMatter!.end).trim(), 'title: T')
    }
  })
})

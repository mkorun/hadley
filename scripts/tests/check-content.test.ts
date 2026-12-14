import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { checkPage, firstDifference } from '../check-content.ts'

const page = (body: string, front = 'title: T\n') => `---\n${front}---\n${body}`

describe('checkPage', () => {
  it('passes a page whose text is canonical Markanto', () => {
    assert.equal(checkPage(page('# T\n\n**Strong** text.\n'), {}), undefined)
  })

  it('names the line of the file, front matter counted, where the text leaves the canonical form', () => {
    const finding = checkPage(page('# T\n\n__Strong__ text.\n'), {})
    assert.match(finding?.problem ?? '', /^line 6 differs from the canonical Markanto$/)
    assert.equal(finding?.canonical, page('# T\n\n**Strong** text.\n'))
  })

  // review 2026-12-14: the front matter's lines were counted at LF alone, which placed this text on line 1
  it('counts the lines of a front matter that end in a lone CR or in CRLF', () => {
    for (const end of ['\r', '\r\n']) {
      const finding = checkPage(`---${end}title: T${end}---${end}__bold__\n`, {})
      assert.equal(finding?.problem, 'line 4 differs from the canonical Markanto', JSON.stringify(end))
      assert.equal(finding?.canonical, `---${end}title: T${end}---${end}**bold**\n`)
    }
  })

  it('leaves a byte order mark before the text where it is: Markanto passes over it', () => {
    assert.equal(checkPage('\uFEFF---\ntitle: T\n---\n# T\n', {}), undefined)
    assert.equal(checkPage('---\ntitle: T\n---\n\uFEFF# T\n', {}), undefined)
    const finding = checkPage('---\ntitle: T\n---\n\uFEFF__bold__\n', {})
    assert.equal(finding?.problem, 'line 4 differs from the canonical Markanto')
    assert.equal(finding?.canonical, '---\ntitle: T\n---\n\uFEFF**bold**\n')
  })

  // review 2026-12-14: the text was read as the start of a file, where Markanto passes over a U+FEFF: --write took the
  // character away, and the paragraph `## Heading` behind it became a heading
  it('keeps a U+FEFF the text begins with a character, as it is after a byte order mark or a blank line', () => {
    for (const head of ['---\ntitle: T\n---\n\uFEFF', '---\ntitle: T\n---\n\n', '\uFEFF', '\n']) {
      const finding = checkPage(`${head}\uFEFF## Heading\n`, {})
      // Markanto's canonical form writes the character as a reference
      assert.equal(finding?.canonical, `${head}&#65279;## Heading\n`, JSON.stringify(head))
      assert.equal(checkPage(finding.canonical, {}), undefined)
    }
  })

  it('reads the front matter with the starter’s meta files, and reports what Lima refuses', () => {
    const front = 'author: $(persons/odile)\n'
    assert.equal(checkPage(page('# T\n', front), { 'persons/odile': { name: 'Odile' } }), undefined)
    assert.match(checkPage(page('# T\n', 'a: [[1]]\n'), {})?.problem ?? '', /^front matter: /)
  })
})

describe('firstDifference', () => {
  it('is the first line that differs, 1-based', () => {
    assert.equal(firstDifference('a\nb\nc', 'a\nx\nc'), 2)
    assert.equal(firstDifference('a', 'a\nb'), 2)
  })
})

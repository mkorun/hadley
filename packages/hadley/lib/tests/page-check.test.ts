import { after, before, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import loadSite from '../load-site.ts'
import { noTemplate, pageCheck } from '../page-check.ts'
import { faults, settle, type Problem } from '../problems.ts'

// The publish check of one page (lib/page-check.ts): what a publish build would find wrong with a text as the page of
// a file, as far as the page itself says, whatever the page's status.

let dir: string

const CONFIG = `site:
  origin: https://test.example
  default:
    language: en
    title: Test
metadata:
  subtitle:
    aliases: [untertitel]
`
const TEMPLATES = new Set(['article', 'page'])
const FINE = '---\ntitle: A\npublishFrom: 2026-01-02\n---\nText.[^n]\n\n[^n]: A note.\n'
const OTHER = '---\ntitle: B\npublishFrom: 2026-01-02\n---\nOther.\n'

/** A site `name` whose article `a` is `source`, beside the article `b`. */
async function site(name: string, source = FINE): Promise<{ root: string; file: string }> {
  const root = join(dir, name)
  const file = join(root, 'content', 'articles', '[a]', 'a.md')
  await mkdir(join(root, 'content', 'articles', '[a]'), { recursive: true })
  await mkdir(join(root, 'content', 'articles', '[b]'), { recursive: true })
  await writeFile(join(root, 'config.lima'), CONFIG)
  await writeFile(file, source)
  await writeFile(join(root, 'content', 'articles', '[b]', 'b.md'), OTHER)
  return { root, file }
}

/** What the check says of `source` as the article `a` of a site that was loaded with `a` in order. */
const checked = async (name: string, source: string): Promise<string[]> => {
  const { root, file } = await site(name)
  return (await pageCheck(await loadSite(root), TEMPLATES)(file, source)).reasons
}

/** Whether a publish build's first step would take `source` as the article `a`. */
const publishes = async (name: string, source: string): Promise<boolean> => {
  const { root } = await site(name, source)
  try {
    settle((await loadSite(root, true)).problems, true)
    return true
  } catch {
    return false
  }
}

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'hadley-page-check-test-'))
})

after(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('the publish check of one page', () => {
  const article = (frontMatter: string, text = 'Text.\n') => `---\n${frontMatter}\n---\n${text}`
  const DATED = 'title: A\npublishFrom: 2026-01-02'

  // each as the page of a file, against a site that was loaded while the page was in order
  const cases: [name: string, source: string, reason: RegExp | undefined][] = [
    ['in order', FINE, undefined],
    ['without publishFrom, a hint', article('title: A'), undefined],
    ['a field config.lima does not know', article(`${DATED}\nunknown: 1`), /the front matter field unknown is neither/],
    ['a front matter Lima refuses', article(`${DATED}\n  indented: 1`), /^front matter: Lima: /],
    ['a front matter no line closes', `---\n${DATED}\n\nText.\n`, /front matter: it has no closing line of ---/],
    ['no title', article('publishFrom: 2026-01-02'), /title/],
    ['a title given twice', article(DATED, '# A\n\nText.\n'), /the title is given twice/],
    ['a subtitle with a footnote', article('publishFrom: 2026-01-02', '# A\n__S[^n]__\n\n[^n]: N.\n'), /subtitle/],
    ['a footnote the text does not define', article(DATED, 'Text.[^gone]\n'), /\[\^gone\]/],
    ['a status hadley does not know', article(`${DATED}\nstatus: nonsense`), /^status nonsense is not one of /],
    ['an address that is no path', article(`${DATED}\nurlPath: no-slashes`), /^urlPath no-slashes /],
    ['a template that is no text', article(`${DATED}\ntemplate: 7`), /^the front matter field template is not a text$/],
  ]

  for (const [name, source, reason] of cases) {
    it(`says of a page with ${name} what a publish build decides`, async () => {
      const slug = name.replace(/[^a-z]+/g, '-')
      const reasons = await checked(`check-${slug}`, source)
      if (reason === undefined) assert.deepEqual(reasons, [])
      else assert.match(reasons.join('\n'), reason)
      // the same decision as the first step of a publish build of the site with that page
      assert.equal(await publishes(`publish-${slug}`, source), reasons.length === 0, reasons.join('\n'))
    })
  }

  it('judges a draft, a scheduled and an archived page as a published one', async () => {
    const states = [`${DATED}\nstatus: draft`, `${DATED}\nstatus: seed`, `${DATED}\nstatus: archived`]
    for (const state of [...states, 'title: A\npublishFrom: 2999-01-01']) {
      const slug = state.replace(/[^a-z0-9]+/g, '-')
      assert.match((await checked(`state-${slug}`, article(state, 'Text.[^gone]\n'))).join('\n'), /\[\^gone\]/, state)
      assert.deepEqual(await checked(`fine-${slug}`, article(state)), [], state)
    }
    // a publish build leaves the draft out, and so does not stop at it
    assert.equal(await publishes('draft-published', article(`${DATED}\nstatus: draft`, 'Text.[^gone]\n')), true)
  })

  it('refuses a template the theme does not have, and an address of another page', async () => {
    assert.deepEqual(await checked('template', article(`${DATED}\ntemplate: nowhere`)), [noTemplate('nowhere')])
    assert.deepEqual(await checked('template-known', article(`${DATED}\ntemplate: page`)), [])
    assert.deepEqual(await checked('taken', article(`${DATED}\nurlPath: /b/`)), [
      'b/index.html is written by both page en/b and page en/a',
    ])
    // a path that differs in case alone is one path on macOS and Windows (lib/output.ts)
    assert.equal((await checked('taken-case', article(`${DATED}\nurlPath: /B/`))).length, 1)
    assert.deepEqual(await checked('free', article(`${DATED}\nurlPath: /elsewhere/`)), [])
    // its own address stays its own
    assert.deepEqual(await checked('own', article(`${DATED}\nurlPath: /a/`)), [])
  })

  it('leaves out what the page names: a page it links to, a file of its bundle, a picture', async () => {
    const naming = article(DATED, 'A [link]($nowhere), [another](/nowhere/) and ![a picture](missing.png).\n')
    assert.deepEqual(await checked('names', naming), [])
  })

  it('cannot be made for a file that is no page of the site', async () => {
    const { root } = await site('no-page')
    const check = pageCheck(await loadSite(root), TEMPLATES)
    await assert.rejects(check(join(root, 'content', 'articles', '[c]', 'c.md'), FINE), /is no page of the site/)
  })
})

describe('the faults of a publish build', () => {
  const problem = (state: Problem['page']['state'], more: Partial<Problem> = {}): Problem => ({
    page: { file: `${state}.md`, state },
    message: `a problem of a ${state} page`,
    ...more,
  })

  it('are the problems settle stops a publish build with: no hint, nothing of a draft or a seed', () => {
    const stopping = [problem('published'), problem('scheduled'), problem('archived')]
    const passing = [
      problem('draft'),
      problem('seed', { parse: true }),
      problem('published', { hint: true }),
      problem('published', { hint: true, whileWriting: true }),
    ]
    assert.deepEqual(faults([...stopping, ...passing]), stopping)
    assert.deepEqual(faults(passing), [])
    assert.throws(() => settle([...stopping, ...passing], true), {
      message: `cannot publish:\n${stopping.map((p) => `${p.page.file}: ${p.message}`).join('\n')}`,
    })
    // a publish build goes on with the others, and says the hint; a dev build stops at none
    assert.deepEqual(settle(passing, true), ['published.md: a problem of a published page'])
    assert.equal(settle([...stopping, ...passing], false).length, 6)
  })
})

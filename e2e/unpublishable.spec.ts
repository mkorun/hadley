// A page that cannot publish says so (addons/editor/browser/features/heads.ts, docs/dev-server.md, "What is saved"):
// on the badge of its front matter, in words and with what the build says, from the dev server as the page loads and
// from the answer of every change; it stands until the page is mended.
import { test, expect } from './chat-fixture.ts'
import { block, editMode } from './editor.ts'
import { join } from 'node:path'
import { readFile, writeFile } from 'node:fs/promises'

const GONE = 'footnote reference [^gone] has no definition'
const LOST = 'footnote reference [^lost] has no definition'

test('"cannot publish yet" stands on the badge with the reasons, and goes when the page is mended', async ({
  page,
  dev,
}) => {
  const before = await readFile(dev.source, 'utf8')
  const badge = page.locator('.hadley-front-matter-badge')
  const warning = badge.locator('.hadley-badge-warning')
  const field = page.locator('.hadley-textarea')
  await page.goto(dev.origin + '/panel/')
  await editMode(page)
  await expect(badge).toBeVisible()
  await expect(warning).toHaveCount(0)

  // two footnotes the text does not define, written outside the editor: the page as it comes says so
  const broken = before.replace('Second block.', 'Second block.[^gone] And more.[^lost]')
  await dev.rebuild(() => writeFile(dev.source, broken))
  await expect(warning).toHaveText('cannot publish yet')
  await expect(warning).toBeVisible()
  await expect
    .poll(() => badge.getAttribute('title'))
    .toContain(`Saved; this page cannot publish yet:\n${GONE}\n${LOST}`)
  // and so does the page loaded anew
  await page.reload()
  await editMode(page)
  await expect(warning).toBeVisible()

  // an edit that leaves the page so is saved, and the badge says what is left
  await block(page, 'Second block').click({ button: 'right' })
  await expect(field).toHaveValue('Second block.[^gone] And more.[^lost]')
  await field.fill('Second block. And more.[^lost]')
  await page.keyboard.press('Control+s')
  await expect(field).toHaveCount(0)
  await expect
    .poll(() => readFile(dev.source, 'utf8'))
    .toBe(before.replace('Second block.', 'Second block. And more.[^lost]'))
  await expect(warning).toBeVisible()
  await expect.poll(() => badge.getAttribute('title')).toContain(LOST)
  expect(await badge.getAttribute('title')).not.toContain(GONE)

  // mended, it says so no more
  await editMode(page)
  await block(page, 'Second block').click({ button: 'right' })
  await field.fill('Second block.')
  await page.keyboard.press('Control+s')
  await expect(field).toHaveCount(0)
  await expect.poll(() => readFile(dev.source, 'utf8')).toBe(before)
  await expect(warning).toHaveCount(0)
  expect(await badge.getAttribute('title')).not.toContain('cannot publish yet')
})

test('the badge says what the answer of a change says, before any rebuild brings the page', async ({ page, dev }) => {
  // the answer of a save that was written, of a page no rebuild follows
  await page.route('**/__hadley/patch*', (route) =>
    route.fulfill({ json: { ok: true, revision: '0'.repeat(64), unpublishable: ['what the build says'] } }),
  )
  await page.goto(dev.origin + '/panel/')
  await editMode(page)
  const badge = page.locator('.hadley-front-matter-badge')
  await expect(badge.locator('.hadley-badge-warning')).toHaveCount(0)
  await block(page, 'First words').click({ button: 'right' })
  await page.locator('.hadley-textarea').fill('First words, saved.')
  await page.keyboard.press('Control+s')
  await expect(badge.locator('.hadley-badge-warning')).toHaveText('cannot publish yet')
  await expect(badge).toHaveAttribute('title', /^Saved; this page cannot publish yet:\nwhat the build says/)
  expect(await page.evaluate("window.dispatchEvent(new Event('beforeunload', { cancelable: true }))")).toBe(true)
})

for (const missing of ['front matter', 'a marked title']) {
  test(`a page without ${missing} carries the warning on the editor control`, async ({ page, dev }) => {
    const source = missing === 'front matter' ? '# Panel\n\nBody.\n' : await readFile(dev.source, 'utf8')
    await dev.rebuild(async () => {
      if (missing === 'a marked title') {
        const template = join(dev.site, 'theme', 'templates', 'article.chase')
        await writeFile(template, (await readFile(template, 'utf8')).replace(' data-hadley-head="title"', ''))
      }
      await writeFile(dev.source, source + '\nMissing.[^gone]\n')
    })
    await page.goto(dev.origin + '/panel/')
    await editMode(page)
    const warning = page.locator('#hadley-dev-bar .hadley-publish-warning')
    await expect(page.locator('.hadley-front-matter-badge')).toHaveCount(0)
    await expect(warning).toBeVisible()
    await expect(warning).toHaveText('cannot publish yet')
    await expect(warning).toHaveAttribute('title', /has no definition/)
    await dev.rebuild(() => writeFile(dev.source, source))
    await expect(warning).toBeHidden()
  })
}

test('a heads reply from before a save cannot clear the new warning', async ({ page, dev }) => {
  await page.goto(dev.origin + '/panel/')
  await editMode(page)
  const badge = page.locator('.hadley-front-matter-badge')
  await expect(badge).toBeVisible()
  const held = Promise.withResolvers<void>()
  const arrived = Promise.withResolvers<void>()
  await page.route('**/__hadley/heads*', async (route) => {
    const response = await route.fetch()
    arrived.resolve()
    await held.promise
    await route.fulfill({ response })
  })
  await page.evaluate("document.dispatchEvent(new Event('hadley:refreshed'))")
  await arrived.promise
  await page.route('**/__hadley/patch*', (route) => route.fulfill({ json: { ok: true, unpublishable: [GONE] } }))
  await block(page, 'First words').click({ button: 'right' })
  await page.locator('.hadley-textarea').fill('Edited.')
  await page.keyboard.press('Control+s')
  await expect(badge).toHaveAttribute('title', /has no definition/)
  const arrivedAtPage = page.waitForResponse((response) => response.url().includes('/__hadley/heads'))
  held.resolve()
  await (await arrivedAtPage).finished()
  await expect(badge).toHaveAttribute('title', /has no definition/)
})

test('a save answered after a different field opens cannot set its warning', async ({ page, dev }) => {
  await page.goto(dev.origin + '/panel/')
  await editMode(page)
  const held = Promise.withResolvers<void>()
  const arrived = Promise.withResolvers<void>()
  await page.route('**/__hadley/patch*', async (route) => {
    arrived.resolve()
    await held.promise
    await route.fulfill({ json: { ok: true, unpublishable: [GONE] } })
  })
  await block(page, 'First words').click({ button: 'right' })
  const field = page.locator('.hadley-textarea')
  await field.fill('Edited.')
  await page.keyboard.press('Control+s')
  await arrived.promise
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Discard', exact: true }).click()
  await block(page, 'Second block').click({ button: 'right' })
  await expect(field).toHaveValue('Second block.')
  const response = page.waitForResponse((reply) => reply.url().includes('/__hadley/patch'))
  held.resolve()
  await (await response).finished()
  await expect(page.locator('.hadley-front-matter-badge')).not.toHaveAttribute('title', /has no definition/)
})

test('a refreshed head without front matter removes the existing badge', async ({ page, dev }) => {
  await page.goto(dev.origin + '/panel/')
  await editMode(page)
  const badge = page.locator('.hadley-front-matter-badge')
  await expect(badge).toBeVisible()
  await page.route('**/__hadley/heads*', (route) => route.fulfill({ json: { unpublishable: [GONE] } }))
  await page.evaluate("document.dispatchEvent(new Event('hadley:refreshed'))")
  await expect(badge).toHaveCount(0)
  await expect(page.locator('.hadley-publish-warning')).toBeVisible()
})

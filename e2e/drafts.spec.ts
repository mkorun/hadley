// A field's text is not lost to the page (addons/editor/browser/, docs/dev-server.md, "What is saved"): not to an
// answer that comes late, not to a change of another page, and not to a reload, which waits until the field is closed.
import { test, expect } from './chat-fixture.ts'
import { block, dialogs, editMode, fromMenu, openBlock } from './editor.ts'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Page } from '@playwright/test'

// a mark on the window: it survives a change in place, never a reload
const mark = (page: Page) => page.evaluate('window.__hadleyMark = 1')
const marked = (page: Page) => page.evaluate('window.__hadleyMark === 1')

const discard = (page: Page) =>
  page.locator('.hadley-discard').getByRole('button', { name: 'Discard', exact: true }).click()
const waiting = (page: Page) => page.getByRole('status').filter({ hasText: 'The page has changed' })

// review 2026-12-14: a save gives the blocks of its file new ids. The page learns the head's from /__hadley/heads; with
// that answer held back, a click on the front matter's badge asked for a block the server no longer knew, and its
// answer, held back too, reloaded the page under a field opened and written in meanwhile
test('an answer that comes late, after another field was opened, changes neither that field nor the page', async ({
  page,
  dev,
}) => {
  const messages = dialogs(page)
  let holdHeads = false
  const heads: (() => void)[] = []
  await page.route('**/__hadley/heads*', async (route) => {
    if (holdHeads) await new Promise<void>((resolve) => heads.push(resolve))
    await route.continue().catch(() => {})
  })
  const field = await openBlock(page, dev.origin)
  await page.waitForLoadState('networkidle')
  // a save: the page comes in place, and asks for its heads anew; that answer is held back
  holdHeads = true
  await field.fill('First words, saved once.')
  await page.keyboard.press('Control+s')
  await expect(block(page, 'First words, saved once.')).toBeVisible()
  await expect(field).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Toggle edit mode', exact: true })).toBeEnabled()
  await mark(page)

  // the badge, with the id from before the save: the server's answer, that the page is stale, is held back
  let release!: () => void
  const held = new Promise<void>((resolve) => (release = resolve))
  let reached!: () => void
  const there = new Promise<void>((resolve) => (reached = resolve))
  const statuses: number[] = []
  let first = true
  await page.route('**/__hadley/block/*', async (route) => {
    const response = await route.fetch()
    statuses.push(response.status())
    if (first) {
      first = false
      reached()
      await held
    }
    await route.fulfill({ response }).catch(() => {})
  })
  await page.locator('.hadley-front-matter-badge').click()
  await there
  expect(statuses).toEqual([409])

  // meanwhile a paragraph is opened, and a text begun
  await block(page, 'Second block').click({ button: 'right' })
  await expect(field).toHaveValue('Second block.')
  await field.fill('Second block, a text just begun.')
  release()
  await page.waitForTimeout(500)
  await expect(field).toHaveValue('Second block, a text just begun.')
  expect(await marked(page)).toBe(true)
  expect(messages).toEqual([])
  // and the text is saved as any
  await page.keyboard.press('Control+s')
  await expect.poll(() => readFile(dev.source, 'utf8')).toContain('Second block, a text just begun.')
  for (const go of heads) go()
})

// decision 4 (2026-12-14): the answer to a save, refused as stale, reloaded the page, whichever field was open by then
test('an answer to a save that comes late, after its field was closed and another opened, changes neither', async ({
  page,
  dev,
}) => {
  const messages = dialogs(page)
  let release!: () => void
  const held = new Promise<void>((resolve) => (release = resolve))
  let first = true
  await page.route('**/__hadley/patch*', async (route) => {
    if (!first) return route.continue()
    first = false
    await held
    const body = { error: 'The page has changed since it was shown here; nothing was written', stale: true }
    await route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify(body) })
  })
  const field = await openBlock(page, dev.origin)
  await mark(page)
  await field.fill('First words, never saved.')
  await page.keyboard.press('Control+s')
  await expect(page.getByRole('button', { name: 'Saving…', exact: true })).toBeDisabled()
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  await discard(page)
  await expect(field).toHaveCount(0)

  // meanwhile a paragraph is opened, and a text begun
  await block(page, 'Second block').click({ button: 'right' })
  await expect(field).toHaveValue('Second block.')
  await field.fill('Second block, a text just begun.')
  release()
  // that nothing was saved is said, and that is all
  const refused = 'Error saving (409):\nThe page has changed since it was shown here; nothing was written'
  await expect.poll(() => messages).toEqual([refused])
  await expect(field).toHaveValue('Second block, a text just begun.')
  await expect(waiting(page)).toHaveCount(0)
  expect(await marked(page)).toBe(true)
  // and the text is saved as any
  await page.keyboard.press('Control+s')
  await expect.poll(() => readFile(dev.source, 'utf8')).toContain('Second block, a text just begun.')
  expect(await readFile(dev.source, 'utf8')).not.toContain('never saved')
})

// decision 4 (2026-12-14): every rebuild gave every block a new id, so the field of a page was lost to a change of
// another page: its save was refused, and the page reloaded
test('a field stays open, and saves, while another page changes', async ({ page, dev }) => {
  const messages = dialogs(page)
  const field = await openBlock(page, dev.origin)
  await mark(page)
  await field.fill('First words, written while another page changes.')
  const other = join(dev.site, 'content', 'articles', '[panel]', 'de', 'panel.md')
  await dev.rebuild(async () => writeFile(other, (await readFile(other, 'utf8')) + '\nEine Zeile mehr.\n'))
  await page.waitForTimeout(500)
  await expect(field).toHaveValue('First words, written while another page changes.')
  expect(await marked(page)).toBe(true)
  await page.keyboard.press('Control+s')
  await expect(block(page, 'First words, written while another page changes.')).toBeVisible()
  await expect(field).toHaveCount(0)
  expect(await readFile(dev.source, 'utf8')).toContain('First words, written while another page changes.')
  expect(await marked(page)).toBe(true)
  expect(messages).toEqual([])
})

// decision 4 (2026-12-14): a change to the theme reloaded the page under an open field, and its text was gone
test('a reload of the page waits while a field is open, and comes once it is closed', async ({ page, dev }) => {
  const before = await readFile(dev.source, 'utf8')
  const field = await openBlock(page, dev.origin)
  await mark(page)
  await field.fill('First words, written while the theme changes.')
  const css = join(dev.site, 'theme', 'assets', 'css', 'style.css')
  await dev.rebuild(async () =>
    writeFile(css, (await readFile(css, 'utf8')) + '\nbody { outline: 3px solid rgb(1, 2, 3); }\n'),
  )
  await expect(waiting(page)).toBeVisible({ timeout: 15_000 })
  await expect(field).toHaveValue('First words, written while the theme changes.')
  expect(await marked(page)).toBe(true)
  // closed, by the author: the reload comes
  await page.keyboard.press('Escape')
  await discard(page)
  await expect(page.locator('body')).toHaveCSS('outline-color', 'rgb(1, 2, 3)', { timeout: 15_000 })
  expect(await marked(page)).toBe(false)
  expect(await readFile(dev.source, 'utf8')).toBe(before)
})

// a save that is not answered yet may still be refused: the field is a text that is not saved until then
test('a reload that comes while a save is not answered waits: refused, the field keeps its text', async ({
  page,
  dev,
}) => {
  const before = await readFile(dev.source, 'utf8')
  const messages = dialogs(page)
  let release!: () => void
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route('**/__hadley/patch*', async (route) => {
    await held
    await route.continue()
  })
  const field = await openBlock(page, dev.origin)
  await mark(page)
  // a code fence no line closes: the page could not publish any more, so the save is refused
  const text = 'First words, and a fence.\n\n```\nnever closed'
  await field.fill(text)
  await page.keyboard.press('Control+s')
  await expect(page.getByRole('button', { name: 'Saving…', exact: true })).toBeDisabled()
  const css = join(dev.site, 'theme', 'assets', 'css', 'style.css')
  await dev.rebuild(async () =>
    writeFile(css, (await readFile(css, 'utf8')) + '\nbody { outline: 3px solid rgb(1, 2, 3); }\n'),
  )
  await expect(waiting(page)).toBeVisible({ timeout: 15_000 })
  release()
  await expect.poll(() => messages.length).toBe(1)
  expect(messages[0]).toContain('unclosed code fence')
  await expect(field).toHaveValue(text)
  expect(await marked(page)).toBe(true)
  // closed, by the author: the reload comes
  await page.keyboard.press('Escape')
  await discard(page)
  await expect(page.locator('body')).toHaveCSS('outline-color', 'rgb(1, 2, 3)', { timeout: 15_000 })
  expect(await readFile(dev.source, 'utf8')).toBe(before)
})

test('a field that is saved does not hold the reload its own page asks for', async ({ page, dev }) => {
  const field = await openBlock(page, dev.origin)
  await mark(page)
  await field.fill('First words, saved while the theme changes.')
  const css = join(dev.site, 'theme', 'assets', 'css', 'style.css')
  await writeFile(css, (await readFile(css, 'utf8')) + '\nbody { outline: 3px solid rgb(1, 2, 3); }\n')
  await page.keyboard.press('Control+s')
  await expect(page.locator('body')).toHaveCSS('outline-color', 'rgb(1, 2, 3)', { timeout: 15_000 })
  await expect(block(page, 'First words, saved while the theme changes.')).toBeVisible()
  await expect(field).toHaveCount(0)
})

test('only the last request may open a field while both block reads are pending', async ({ page, dev }) => {
  await page.goto(dev.origin + '/panel/')
  await editMode(page)
  const first = Promise.withResolvers<void>()
  const second = Promise.withResolvers<void>()
  const requests = [first, second]
  await page.route('**/__hadley/block/*', async (route) => {
    const held = requests.shift()!
    await held.promise
    await route.continue()
  })
  await block(page, 'First words').click({ button: 'right' })
  await expect.poll(() => requests.length).toBe(1)
  await block(page, 'Second block').click({ button: 'right' })
  await expect.poll(() => requests.length).toBe(0)
  const answered = page.waitForResponse((response) => response.url().includes('/__hadley/block/'))
  first.resolve()
  await (await answered).finished()
  second.resolve()
  await expect(page.locator('.hadley-textarea')).toHaveValue('Second block.')
})

test('leaving edit mode by keyboard asks before discarding the field', async ({ page, dev }) => {
  const field = await openBlock(page, dev.origin)
  const toggle = page.getByRole('button', { name: 'Toggle edit mode' })
  await field.fill('Unsaved words.')
  await toggle.focus()
  await toggle.press('Enter')
  await expect(page.locator('.hadley-discard')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(field).toHaveValue('Unsaved words.')
  await expect(toggle).toHaveAttribute('aria-pressed', 'true')
  await toggle.press('Enter')
  await discard(page)
  await expect(toggle).toHaveAttribute('aria-pressed', 'false')
  await expect(field).toHaveCount(0)
})

test('a dirty field survives the restart and its requests wait for the first build', async ({ page, dev }) => {
  const field = await openBlock(page, dev.origin)
  const id = await block(page, 'First words').getAttribute('data-hadley-id')
  await field.fill('Unsaved across a restart.')
  const asked = page.waitForEvent('dialog')
  await Promise.all([
    dev.restart(undefined, undefined, 'block,files,heads,history,patch,delete,move,merge,upload,trash'),
    (async () => {
      const dialog = await asked
      expect(dialog.type()).toBe('beforeunload')
      await dialog.dismiss()
      // No time passes on the tab's fallback clock after the author declines Vite's reload.
      await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') })
      await page.clock.pauseAt(new Date('2026-01-02T00:00:00Z'))
      await expect(field).toHaveValue('Unsaved across a restart.')
      const api = dev.origin + '/__hadley/'
      const post = (route: string, data: object) =>
        page.request.post(api + route, { headers: { Origin: dev.origin }, data })
      // Stale block writes and invalid file operations leave the draft's revision alone.
      const stale = { path: '/panel/', blockId: 'old', revision: '0'.repeat(64), direction: 'down' }
      const requests = Promise.all([
        ...['block/' + id, 'files/' + id, 'heads?path=/panel/', 'history/steps?path=/panel/'].map(async (route) => {
          expect((await page.request.get(api + route)).status(), route).toBe(200)
        }),
        ...['delete', 'move', 'merge'].map(async (route) =>
          expect((await post(route, stale)).status(), route).toBe(409),
        ),
        post('upload?block=' + id, {}).then((reply) => expect(reply.status()).toBe(400)),
        post('trash', { block: id, name: 'absent.png' }).then(async (reply) =>
          expect((await reply.json()).error).toContain('absent.png'),
        ),
      ])
      await Promise.all([requests, page.keyboard.press('Control+s')])
    })(),
  ])
  await expect(field).toHaveCount(0)
  await expect(block(page, 'Unsaved across a restart.')).toBeVisible()
  expect(await readFile(dev.source, 'utf8')).toContain('Unsaved across a restart.')
})

test('the completion of a delete cannot release another field’s held reload', async ({ page, dev }) => {
  const messages = dialogs(page)
  await page.goto(dev.origin + '/panel/')
  const arrived = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  await page.route('**/__hadley/delete*', async (route) => {
    arrived.resolve()
    await release.promise
    await route.fulfill({ json: { ok: true } })
  })
  await fromMenu(page, 'Second block', 'Delete block')
  await arrived.promise
  await block(page, 'First words').click({ button: 'right' })
  const field = page.locator('.hadley-textarea')
  await field.fill('Unsaved during delete.')
  await mark(page)
  await page.evaluate(`window.reloadRequests = 0
    document.addEventListener('hadley:reload', () => ++window.reloadRequests)`)
  await page.clock.install()
  await page.evaluate("document.dispatchEvent(new Event('hadley:reload', { cancelable: true }))")
  await expect(waiting(page)).toBeVisible()
  release.resolve()
  await expect(page.locator('#hadley-edit-toggle')).toBeDisabled()
  // The pending delete neither releases the held reload nor arms the fallback that would request another.
  expect(await page.evaluate('window.reloadRequests')).toBe(1)
  await page.clock.fastForward(16_000)
  expect(await page.evaluate('window.reloadRequests')).toBe(1)
  await expect(waiting(page)).toBeVisible()
  await expect(field).toHaveValue('Unsaved during delete.')
  expect(await marked(page)).toBe(true)
  expect(messages).toEqual([])
  await page.keyboard.press('Escape')
  await discard(page)
  await expect.poll(() => marked(page)).toBe(false)
})

test('a partial first build serves editable blocks and leaves an unbuilt draft ready to retry', async ({
  page,
  dev,
}) => {
  await page.goto(dev.origin + '/de/panel/')
  await editMode(page)
  await block(page, 'Erste Wörter').click({ button: 'right' })
  const field = page.locator('.hadley-textarea')
  const german = join(dev.site, 'content', 'articles', '[panel]', 'de', 'panel.md')
  const draft = 'Words kept until the page is built.'
  await field.fill(draft)
  const id = await block(page, 'Erste Wörter').getAttribute('data-hadley-id')
  // Only the German templates fail when they ask for the German home. The English pages have been written.
  const home = join(dev.site, 'content', 'pages', '[home]', 'de', 'home.md')
  const homeText = await readFile(home, 'utf8')
  const original = await readFile(dev.source, 'utf8')
  const asked = page.waitForEvent('dialog')
  await Promise.all([
    dev.restart(async () => {
      await writeFile(home, homeText.replace('template: home', 'template: page'))
      await writeFile(dev.source, original.replace('Second block.', 'Changed before startup.'))
    }, 'has no page with the home template'),
    asked.then((dialog) => dialog.dismiss()),
  ])
  const other = await page.context().newPage()
  await other.goto(dev.origin + '/panel/')
  await editMode(other)
  await block(other, 'Changed before startup.').click({ button: 'right' })
  await expect(other.locator('.hadley-textarea')).toHaveValue('Changed before startup.')
  await other.keyboard.press('Escape')
  const undo = other.getByRole('button', { name: 'Undo', exact: true })
  await dev.rebuild(() => undo.click(), 'has no page with the home template')
  expect(await readFile(dev.source, 'utf8')).toBe(original)
  await expect(other.getByRole('status').filter({ hasText: 'The rebuild failed' })).toBeVisible()
  await expect(other.getByRole('button', { name: 'Redo', exact: true })).toBeEnabled()
  // The next partial build frees the former home address for the editor.
  const englishHome = join(dev.site, 'content', 'pages', '[home]', 'home.md')
  await dev.rebuild(async () => {
    const source = await readFile(englishHome, 'utf8')
    await writeFile(englishHome, source.replace('urlPath: /', 'urlPath: /elsewhere/'))
  }, 'has no page with the home template')
  const heads = await other.request.get(dev.origin + '/__hadley/heads?path=/panel/')
  const { frontMatter } = await heads.json()
  const front = await other.request.get(dev.origin + '/__hadley/block/' + frontMatter.id)
  const { revision, text } = await front.json()
  await dev.rebuild(async () => {
    const moved = await other.request.post(dev.origin + '/__hadley/patch', {
      headers: { Origin: dev.origin },
      data: { blockId: frontMatter.id, revision, newText: text + '\nurlPath: /' },
    })
    expect(moved.status()).toBe(200)
  }, 'has no page with the home template')

  // Before any complete build, every request from the previously rendered address is stale.
  const stale = await other.evaluate(
    async ({ id, revision }) => {
      const url = '/__hadley/editor/core/request.ts'
      const { readBlock, change } = await import(url)
      return [
        await readBlock(id),
        await change('/__hadley/patch', { blockId: id, revision, newText: 'Stale.' }),
        await change('/__hadley/history/step', { way: 'undo', revision }),
      ]
    },
    { id: frontMatter.id, revision },
  )
  expect(stale[0]).toEqual({ stale: true })
  for (const result of stale.slice(1)) expect(result).toMatchObject({ status: 409, stale: true })
  for (const route of ['heads', 'history', 'history/steps', 'history/version']) {
    const previous = await other.request.get(dev.origin + '/__hadley/' + route + '?path=/panel/')
    expect(previous.status(), route).toBe(409)
    expect((await previous.json()).stale).toBe(true)
  }
  await other.close()

  for (const url of ['/__hadley/block/' + id, '/__hadley/heads?path=/de/panel/', '/__hadley/history?path=/de/panel/']) {
    const response = await page.request.get(dev.origin + url)
    expect(response.status()).toBe(503)
    expect(await response.json()).toEqual({ error: 'The page is not built yet. See the terminal for the reason.' })
  }
  const step = await page.request.post(dev.origin + '/__hadley/history/step', {
    headers: { Origin: dev.origin },
    data: { path: '/de/panel/', way: 'undo', revision },
  })
  expect(step.status()).toBe(409)
  expect((await step.json()).stale).toBe(true)
  await Promise.all([
    page.waitForEvent('dialog').then(async (dialog) => {
      expect(dialog.message()).toContain('The page is not built yet. See the terminal')
      await dialog.accept()
    }),
    page.keyboard.press('Control+s'),
  ])
  await expect(field).toHaveValue(draft)
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeEnabled()
  await dev.rebuild(() => writeFile(home, homeText))
  await page.keyboard.press('Control+s')
  await expect.poll(() => readFile(german, 'utf8')).toContain(draft)
})

test('a reload arriving after another action completes is held by the open field', async ({ page, dev }) => {
  await page.goto(dev.origin + '/panel/')
  const arrived = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  await page.route('**/__hadley/delete*', async (route) => {
    arrived.resolve()
    await release.promise
    await route.fulfill({ json: { ok: true } })
  })
  await fromMenu(page, 'Second block', 'Delete block')
  await arrived.promise
  await block(page, 'First words').click({ button: 'right' })
  await page.locator('.hadley-textarea').fill('Still writing.')
  release.resolve()
  await expect(page.locator('#hadley-edit-toggle')).toBeDisabled()
  expect(await page.evaluate("document.dispatchEvent(new Event('hadley:reload', { cancelable: true }))")).toBe(false)
})

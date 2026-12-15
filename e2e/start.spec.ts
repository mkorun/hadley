// How the editor starts (addons/editor/browser/main.ts): its stylesheet before it and the chat's script after it, so
// that the chat finds the editor's bar however long the stylesheet takes; served as JavaScript from TypeScript
// (browser-files.ts).
import { readFile, writeFile } from 'node:fs/promises'
import { test, expect } from './chat-fixture.ts'

test("the chat finds the editor's bar, however long the stylesheet takes", async ({ page, dev }) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route('**/__hadley/editor/editor.css', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1500))
    await route.continue()
  })
  await page.goto(dev.origin + '/panel/')
  await expect(
    page.locator('#hadley-dev-bar .hadley-pill').getByRole('button', { name: 'Chat', exact: true }),
  ).toBeVisible()
  expect(errors).toEqual([])
})

test('the editor is served as JavaScript, the stylesheet as CSS, and nothing else under its path', async ({ dev }) => {
  const main = await fetch(dev.origin + '/__hadley/editor/main.ts')
  expect(main.status).toBe(200)
  expect(main.headers.get('content-type')).toBe('application/javascript; charset=utf-8')
  expect(await main.text()).toContain('sourceMappingURL=data:application/json;base64,')
  const css = await fetch(dev.origin + '/__hadley/editor/editor.css')
  expect(css.headers.get('content-type')).toBe('text/css; charset=utf-8')
  for (const path of ['tsconfig.json', '../plugin.ts', '%2e%2e/plugin.ts', 'missing.ts'])
    expect((await fetch(dev.origin + '/__hadley/editor/' + path)).status, path).toBe(404)
})

test('an open tab loads the editor during the first build and receives its reload', async ({ page, dev }) => {
  await Promise.all([page.waitForResponse('**/__hadley/heads?*'), page.goto(dev.origin + '/panel/')])
  await expect(page.getByText('Second block.', { exact: true })).toBeVisible()
  // An unknown editor route still answers while the restarted build is waiting for this heads request.
  await page.route(
    '**/__hadley/heads?*',
    async (route) => {
      const missing = await page.request.get(dev.origin + '/__hadley/history/missing')
      expect(missing.status()).toBe(404)
      await route.continue()
    },
    { times: 1 },
  )
  await dev.restart(
    async () => {
      const source = await readFile(dev.source, 'utf8')
      await writeFile(dev.source, source.replace('Second block.', 'Changed during restart.'))
    },
    undefined,
    'heads',
  )
  await expect(page.getByText('Changed during restart.', { exact: true })).toBeVisible()
})

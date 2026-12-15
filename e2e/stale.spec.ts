// A file that changed on disk after the page was rendered: the server answers that a block of it, opened or saved, is
// stale (addons/editor/write.ts). The editor says so, and reloads the page, or, where a field is open, keeps its text
// and reloads once the field is closed. The window is the one before the dev server's rebuild registers the file anew:
// it waits 150 ms after the write, and then builds.
import { test, expect } from './chat-fixture.ts'
import { block, dialogs, editMode, openBlock } from './editor.ts'
import { readFile, writeFile } from 'node:fs/promises'

const STALE = 'The page has changed since it was shown here.\nIt is loaded anew.'
const KEPT =
  'The page has changed since this field was opened; its text cannot be saved any more.\nIt stays here, to be copied. The page is loaded anew once the field is closed.'

const changeOnDisk = async (source: string) => {
  const changed = (await readFile(source, 'utf8')).replace('Second block.', 'Second block, changed on disk.')
  await writeFile(source, changed)
  return changed
}

test('a block of a file that changed is not opened: the editor says so and reloads', async ({ page, dev }) => {
  const messages = dialogs(page)
  await page.goto(dev.origin + '/panel/')
  await editMode(page)
  await changeOnDisk(dev.source)
  await block(page, 'First words').click({ button: 'right' })
  await expect.poll(() => messages).toEqual([STALE])
  await expect(page.locator('.hadley-textarea')).toHaveCount(0)
  // reloaded, the page shows the file as it is
  await expect(block(page, 'Second block')).toHaveText('Second block, changed on disk.')
})

// decision 4 (2026-12-14): the editor reloaded the page, and the text of the field was gone
test('a save into a file that changed is refused: the field keeps its text, and the page comes once it is closed', async ({
  page,
  dev,
}) => {
  const messages = dialogs(page)
  const field = await openBlock(page, dev.origin)
  await page.evaluate('window.__hadleyMark = 1')
  await field.fill('First words, edited too late.')
  const changed = await changeOnDisk(dev.source)
  await page.keyboard.press('Control+s')
  await expect.poll(() => messages).toEqual([KEPT])
  // the text stays, to be copied; it cannot be saved any more, and Save says so
  await expect(field).toHaveValue('First words, edited too late.')
  const save = page.getByRole('button', { name: 'Save', exact: true })
  await expect(save).toBeDisabled()
  await expect(save).toHaveAttribute('title', 'The page has changed: this text cannot be saved any more, only copied')
  await page.keyboard.press('Control+s')
  await page.waitForTimeout(500)
  await expect(field).toHaveValue('First words, edited too late.')
  expect(await page.evaluate('window.__hadleyMark === 1')).toBe(true)
  expect(messages).toEqual([KEPT])
  // closed, the page is loaded anew and shows the file as it is
  await page.keyboard.press('Escape')
  await page.locator('.hadley-discard').getByRole('button', { name: 'Discard', exact: true }).click()
  await expect(block(page, 'Second block')).toHaveText('Second block, changed on disk.')
  await expect(page.locator('.hadley-textarea')).toHaveCount(0)
  expect(await page.evaluate('window.__hadleyMark === 1')).toBe(false)
  expect(await readFile(dev.source, 'utf8')).toBe(changed)
})

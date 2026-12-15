// Exercise Windows sharing violations on every platform, including the revision recheck before each retry.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { afterEach, beforeEach, it } from 'node:test'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { replaceFile } from '../replace.ts'

let dir: string
let page: string
beforeEach(async () => {
  dir = await fs.mkdtemp(join(tmpdir(), 'hadley-replace-'))
  page = join(dir, 'page.md')
  await fs.writeFile(page, 'Old.')
})
afterEach(() => fs.rm(dir, { recursive: true, force: true }))

it('creates the replacement with the requested permissions', { skip: process.platform === 'win32' }, async (t) => {
  const open = fs.open.bind(fs)
  let createdMode: number | undefined
  t.mock.method(fs, 'open', async (...args: Parameters<typeof fs.open>) => {
    const handle = await open(...args)
    createdMode = (await handle.stat()).mode & 0o777
    return handle
  })
  const previous = process.umask(0o022)
  try {
    await replaceFile(page, 'Private.', undefined, 0o600)
    assert.equal(createdMode, 0o600)
  } finally {
    process.umask(previous)
  }
})

it('retries Windows sharing violations and rechecks the page before every rename', async (t) => {
  const calls: string[] = []
  const denied = ['EPERM', 'EACCES', 'EBUSY']
  const rename = fs.rename.bind(fs)
  t.mock.method(fs, 'rename', async (...args: Parameters<typeof fs.rename>) => {
    calls.push('rename')
    const code = denied.shift()
    if (code) throw Object.assign(new Error(code), { code })
    return rename(...args)
  })
  await replaceFile(
    page,
    'New.',
    async () => {
      calls.push('check')
    },
    undefined,
    'win32',
  )
  assert.equal(await fs.readFile(page, 'utf8'), 'New.')
  assert.deepEqual(calls, Array.from({ length: 4 }, () => ['check', 'rename']).flat())
})

it('stops retrying a busy Windows file and propagates other failures immediately', async (t) => {
  let code = 'EBUSY'
  const rename = t.mock.method(fs, 'rename', async () => {
    throw Object.assign(new Error(code), { code })
  })
  await assert.rejects(replaceFile(page, 'New.', undefined, undefined, 'win32'), { code })
  assert.equal(rename.mock.callCount(), 6)
  await assert.rejects(replaceFile(page, 'New.', undefined, undefined, 'linux'), { code })
  code = 'ENOENT'
  await assert.rejects(replaceFile(page, 'New.', undefined, undefined, 'win32'), { code })
  assert.equal(rename.mock.callCount(), 8)
  assert.equal(await fs.readFile(page, 'utf8'), 'Old.')
  assert.deepEqual(await fs.readdir(dir), ['page.md'])
})

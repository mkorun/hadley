// A page, history object or log becomes visible with a single rename in its own directory.
import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { dirname, join } from 'node:path'

export class DirectoryNotWritable extends Error {}

const RENAME_RETRIES = 5
const RENAME_RETRY_STEP_MS = 10
const PREFIX = '.hadley-write-'
export const isEditorTemp = (name: string): boolean =>
  name.startsWith(PREFIX) && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(name.slice(PREFIX.length))

/** Windows may deny a rename while another program has the target open. Recheck the page before every attempt. */
async function renameFile(
  temp: string,
  target: string,
  beforeRename: (() => Promise<void>) | undefined,
  platform: NodeJS.Platform,
): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    await beforeRename?.()
    try {
      return await fs.rename(temp, target)
    } catch (error) {
      if (
        platform !== 'win32' ||
        attempt >= RENAME_RETRIES ||
        !['EPERM', 'EACCES', 'EBUSY'].includes((error as NodeJS.ErrnoException).code ?? '')
      )
        throw error
      await delay(RENAME_RETRY_STEP_MS * (attempt + 1))
    }
  }
}

export async function replaceFile(
  target: string,
  text: string,
  beforeRename?: () => Promise<void>,
  mode?: number,
  platform = process.platform,
) {
  const temp = join(dirname(target), PREFIX + randomUUID())
  const handle = await fs.open(temp, 'wx', mode).catch((error: NodeJS.ErrnoException) => {
    if (['EACCES', 'EPERM', 'EROFS'].includes(error.code ?? ''))
      throw new DirectoryNotWritable(dirname(target), { cause: error })
    throw error
  })
  try {
    try {
      await fs.writeFile(handle, text)
      if (mode !== undefined) await handle.chmod(mode)
      await handle.sync()
    } finally {
      await handle.close()
    }
    await renameFile(temp, target, beforeRename, platform)
  } catch (error) {
    await fs.rm(temp, { force: true })
    throw error
  }
}

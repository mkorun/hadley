// The editor while the page is brought up to date (../refresh/): after a change of its own it is locked (ADR-14) until
// the page is, the changed block dimmed; a change from outside and a reload of the page wait while a field is open, so
// that no text is lost to them; a rebuild that fails frees it and says so; nothing for WAIT ms reloads the page.
// Reading, scrolling, the chat and the cards stay free.
import { state } from '../core/state.ts'
import { T } from '../core/texts.ts'
import { reload } from '../refresh/reload.ts'

const WAIT = 15_000

export interface Updating {
  /**
   * after a change of the editor's: locked until the page is up to date, `block` dimmed meanwhile; `finish` then,
   * or when the rebuild failed (the saved field closes)
   */
  wait(block?: Element | null, finish?: () => void): void
}

export function updating(on: {
  lock(): void
  unlock(): void
  note(text: string | null): void
  /** the page changed in place: what hangs on its blocks, anew */
  refreshed(): void
}): Updating {
  let waiting = false
  // what waits for the open field to close: the page changed in place, or loaded anew, which covers the other
  let held: 'refresh' | 'reload' | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let dimmed: Element | null = null
  let finishing: (() => void) | undefined

  const done = () => {
    clearTimeout(timer)
    finishing?.()
    finishing = undefined
    dimmed?.classList.remove('hadley-pending')
    dimmed = null
    if (!waiting) return
    waiting = false
    on.unlock()
  }

  // a change from outside or a reload while a field is open: after the field, not under it
  const hold = (what: 'refresh' | 'reload') => (event: Event) => {
    // a field that is saved waits for this very change, and does not hold it. One whose save is not answered yet does:
    // refused, it keeps its text
    if (!state.block || finishing) return
    event.preventDefault()
    if (held !== 'reload') held = what
    on.note(T.waitingForField)
  }
  /** What was held comes now: the field is closed, or saved. */
  const letGo = () => {
    if (!held) return
    const release = held === 'reload' ? reload : () => document.dispatchEvent(new CustomEvent('hadley:refresh-release'))
    held = undefined
    // after the field's own close, which the event comes from
    queueMicrotask(release)
  }
  document.addEventListener('hadley:refresh', hold('refresh'))
  document.addEventListener('hadley:reload', hold('reload'))
  document.addEventListener('hadley:editor-close', letGo)
  const refreshed = (event: Event) => {
    done()
    on.note(event.type === 'hadley:build-failed' ? T.buildFailed : null)
    on.refreshed()
  }
  document.addEventListener('hadley:refreshed', refreshed)
  document.addEventListener('hadley:build-failed', refreshed)

  return {
    wait(block, finish) {
      waiting = true
      // what came while the field's save was not answered: the field is saved, and waits for it
      if (finish) {
        finishing = finish
        letGo()
      }
      if (!held) on.note(null)
      on.lock()
      dimmed = block ?? null
      dimmed?.classList.add('hadley-pending')
      clearTimeout(timer)
      if (!held) timer = setTimeout(reload, WAIT)
    },
  }
}

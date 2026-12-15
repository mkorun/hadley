// After a rebuild that changed only the Markdown of pages, the dev server says `hadley:built` instead of reloading the
// pages (lib/dev-server.ts): each open page fetches itself and brings itself up to date in place (swap.ts), so that
// its scroll position, open cards and focus stay. Other successful builds send `hadley:reload` (reload.ts). The dev
// server loads this module first so a rebuild can reload the page even if the editor fails.
//
// What it says to the editor and to themes, as document events:
// - `hadley:refresh` (cancelable) before it changes the page, once it knows that the page changed; the editor holds it
//   while a field is open, and lets it go with `hadley:refresh-release`
// - `hadley:reload` (cancelable) before it reloads the page, which the editor holds alike (reload.ts)
// - `hadley:swapping` right before it changes the page, in the same task: what an animation left on the blocks goes
// - `hadley:refreshed` after a successful build, once the page is up to date
// - `hadley:content-updated` with `detail.added`, the new elements, when it changed (docs/themes.md)
// - `hadley:build-failed` when the rebuild failed, after checking what it wrote
import { reconnect, reload } from './reload.ts'
import { swap } from './swap.ts'

interface HotContext {
  on(event: string, callback: () => void): void
}

const page = (): string => location.pathname + location.search
const fetchPage = async (): Promise<string | null> => {
  const res = await fetch(page(), { cache: 'no-store' })
  if (res.status === 404) return null
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.text()
}

// the page as the server sent it: what the live page came from
let base = fetchPage()
// a load cut off by a reload is no error of the page; a refresh that awaits it still meets the failure
base.catch(() => {})
let release: (() => void) | undefined
let running: Promise<void> | undefined

const parse = (html: string): Document => new DOMParser().parseFromString(html, 'text/html')

/** The first block of the content in view, to keep it where it is. */
function anchor(): { element: Element; top: number } | undefined {
  for (const element of document.querySelectorAll('[data-hadley-id]')) {
    const { top, bottom } = element.getBoundingClientRect()
    if (bottom > 0) return { element, top }
  }
  return undefined
}

async function refresh(failed: boolean): Promise<boolean> {
  release = undefined
  const [before, html] = await Promise.all([base, fetchPage()])
  if (before === null || html === null) {
    if (!failed) reload()
    return false
  }
  // the page as it stands, as after a change of another page: nothing to change, and nothing to hold
  if (html === before) return true
  // asked once the page is fetched: a field opened meanwhile holds it too (review 2026-11-09: its block was swapped
  // under it)
  if (!document.dispatchEvent(new CustomEvent('hadley:refresh', { cancelable: true }))) {
    release = () => queue(failed)
    return false
  }
  const kept = anchor()
  const [then, now] = [parse(before), parse(html)]
  document.dispatchEvent(new CustomEvent('hadley:swapping'))
  const result = swap(document, then, now)
  if (result.kind === 'reload') {
    console.info(`hadley: reloading, ${result.why}`)
    reload()
    return false
  }
  base = Promise.resolve(html)
  if (kept?.element.isConnected) window.scrollBy(0, kept.element.getBoundingClientRect().top - kept.top)
  // a calm fade, colour and opacity only: under reduced motion too
  for (const element of result.added) element.animate?.([{ opacity: 0 }, { opacity: 1 }], 150)
  if (result.changed)
    document.dispatchEvent(new CustomEvent('hadley:content-updated', { detail: { added: result.added } }))
  return true
}

/** One refresh at a time; one asked for meanwhile runs after it. */
function queue(failed = false): void {
  running = (running ?? Promise.resolve()).then(async () => {
    try {
      if ((await refresh(failed)) && !failed) document.dispatchEvent(new CustomEvent('hadley:refreshed'))
    } catch (error) {
      console.info('hadley: reloading after an error', error)
      reload()
    }
    if (failed) document.dispatchEvent(new CustomEvent('hadley:build-failed'))
  })
}

document.addEventListener('hadley:refresh-release', () => release?.())

// Vite's client, which the dev server puts in each page: a variable, so that the type checker does not look for it
const client = '/@vite/client'
try {
  const { createHotContext } = (await import(/* @vite-ignore */ client)) as {
    createHotContext(owner: string): HotContext
  }
  const hot = createHotContext('/__hadley/editor/refresh/index.ts')
  hot.on('hadley:built', () => queue())
  hot.on('hadley:reload', reload)
  hot.on('hadley:build-failed', () => queue(true))
  hot.on('vite:ws:disconnect', () => document.addEventListener('hadley:written', reconnect, { once: true }))
} catch (error) {
  console.info('hadley: no soft refresh', error)
}

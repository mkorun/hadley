// The page's head: its title and subtitle, edited where the theme shows them, and the front matter's badge, which says
// what the page lacks: a description, or what keeps it from publishing (docs/dev-server.md, "What is saved").
//
// hadley takes the title and subtitle out of the text, and the theme shows them where it likes; in a dev build it marks
// them, data-hadley-head="title" and "subtitle" (docs/themes.md). The dev server names the block that edits each, its
// line of Markdown or the front matter that gives it; a right click opens it as any block, without a block menu.
import { clickedWord } from '../core/caret.ts'
import { el } from '../core/dom.ts'
import { icon } from '../core/icons.ts'
import { state, isEditMode } from '../core/state.ts'
import { T, withLang } from '../core/texts.ts'
import type { OpenOptions } from './field.ts'

const HEAD = { title: '[data-hadley-head="title"]', subtitle: '[data-hadley-head="subtitle"]' }

interface Head {
  id?: unknown
  from?: unknown
}

export interface Heads {
  /** the heads as the dev server names them now: their blocks' ids change with every change of the file */
  refresh(): Promise<void>
}

/** The heads made editable; `edit` opens a block's field, `badge` places the front matter's badge. */
export function heads(on: {
  edit(blockId: string, el: HTMLElement, options?: OpenOptions): void
  badge(badge: HTMLElement): void
  place(warning: HTMLElement): void
}): Heads {
  const ids: { title?: string; subtitle?: string; frontMatter?: string } = {}
  // an element is bound once; one the page brought anew (../refresh/) is bound at the next refresh
  const bound = new WeakSet<Element>()
  let badge: HTMLButtonElement | undefined
  let generation = 0
  const warning = el('p', 'hadley-bar-note hadley-publish-warning')
  warning.setAttribute('role', 'status')
  warning.hidden = true
  on.place(warning)
  // what the badge says of the page, as the dev server said it last
  let undescribed = false
  const free = () => isEditMode() && !state.block && !state.locked

  async function refresh(): Promise<void> {
    type Said = { title?: Head; subtitle?: Head; frontMatter?: Head; undescribed?: unknown; unpublishable?: unknown }
    const mine = ++generation
    const path = location.pathname
    let heads: Said | undefined
    try {
      const res = await fetch(withLang(`/__hadley/heads?path=${encodeURIComponent(path)}`))
      if (!res.ok) return
      heads = (await res.json()) as typeof heads
    } catch {
      return
    }
    if (mine !== generation || path !== location.pathname) return
    for (const which of ['title', 'subtitle'] as const) {
      const head = heads?.[which]
      const id = head?.id
      if (!head || typeof id !== 'string') {
        delete ids[which]
        continue
      }
      ids[which] = id
      const element = document.querySelector<HTMLElement>(HEAD[which])
      if (!element) continue
      element.dataset['hadleyHeadEditable'] = ''
      // the front matter, where it gives the title or subtitle, is Lima, not text to rewrite (addons/chat)
      if (head.from === 'front matter') element.dataset['hadleyFrontMatter'] = ''
      else delete element.dataset['hadleyFrontMatter']
      if (bound.has(element)) continue
      bound.add(element)
      element.addEventListener('contextmenu', (e) => {
        const now = ids[which]
        if (!free() || now === undefined) return
        e.preventDefault()
        e.stopPropagation()
        on.edit(now, element)
      })
      // a double click, as on a block, the cursor on the word clicked
      element.addEventListener('dblclick', (e) => {
        const now = ids[which]
        if (!free() || now === undefined) return
        e.preventDefault()
        on.edit(now, element, { word: clickedWord(element, e) })
      })
    }
    // the front matter, from a badge right above the title, shown in edit mode only
    const frontMatterId = heads?.frontMatter?.id
    if (typeof frontMatterId === 'string') ids.frontMatter = frontMatterId
    else delete ids.frontMatter
    if (ids.frontMatter !== undefined && document.querySelector(HEAD.title)) badge ??= makeBadge()
    else {
      badge?.remove()
      badge = undefined
    }
    // an article without a description: a dot on the badge, and its name says why (Michael, 2026-11-09); gone once one
    // is saved, as the page comes back in place
    undescribed = heads?.undescribed === true
    describe(reasons(heads?.unpublishable))
  }

  const reasons = (said: unknown): string[] =>
    Array.isArray(said) ? said.filter((reason): reason is string => typeof reason === 'string') : []

  /** What the badge says: that the page cannot publish yet, in words and with the reasons, and the dot. */
  function describe(unpublishable: string[]): void {
    const cannot = unpublishable.length > 0
    warning.hidden = !!badge || !cannot
    warning.textContent = warning.hidden ? '' : T.cannotPublishYet
    warning.title = cannot ? T.cannotPublish(unpublishable) : ''
    if (!badge) return
    // its name stays; the title, beside a name of its own, is what a screen reader says after it
    badge.setAttribute('aria-label', T.frontMatter)
    const notes = [...(cannot ? [T.cannotPublish(unpublishable)] : []), ...(undescribed ? [T.noDescription] : [])]
    badge.title = notes.join('\n\n') || T.frontMatter
    badge.querySelector('.hadley-badge-warning')?.remove()
    badge.querySelector('.hadley-badge-dot')?.remove()
    if (cannot) badge.append(Object.assign(el('span', 'hadley-badge-warning'), { textContent: T.cannotPublishYet }))
    if (!undescribed) return
    const dot = el('span', 'hadley-badge-dot')
    dot.setAttribute('aria-hidden', 'true')
    badge.append(dot)
  }

  // a change that was written says what still keeps the page from publishing (core/request.ts): the badge says it at
  // once, and still where the rebuild that follows fails and brings no page to ask the dev server about
  document.addEventListener('hadley:swapping', () => ++generation)
  document.addEventListener('hadley:written', (event) => {
    ++generation
    describe(reasons((event as CustomEvent<{ unpublishable?: unknown }>).detail?.unpublishable))
  })

  function makeBadge(): HTMLButtonElement {
    const made = el('button', 'hadley-front-matter-badge')
    made.type = 'button'
    made.append(icon('data'))
    made.append(Object.assign(el('span'), { textContent: T.frontMatter }))
    made.dataset['hadleyFrontMatter'] = ''
    made.addEventListener('click', () => {
      const id = ids.frontMatter
      const title = document.querySelector(HEAD.title)
      if (!free() || id === undefined || !title) return
      // the badge sits over the page: the field opens in it, above the title
      on.edit(id, made, { place: (wrapper) => title.before(wrapper) })
    })
    // beside the frames' layer, placed with it, not before the title: the page does not move when edit mode turns on;
    // not in that layer, which is hidden from assistive technology
    on.badge(made)
    document.body.append(made)
    return made
  }

  return { refresh }
}

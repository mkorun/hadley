// The field a block is edited in: loaded from the server (edits.ts), in the page's flow after the block (ADR-10), and
// saved back to the page's file, after which the page is brought up to date (ADR-3, ../refresh/). Save is on only
// where the text changed (Michael, 2026-11-09). Ctrl+Enter or Ctrl+S
// (Cmd on a Mac) saves it, Escape (main.ts) closes it; Enter is a new line, which Markdown blocks need (lists, tables,
// code). The chat (addons/chat) hears of it by `hadley:editor-open` and
// `hadley:editor-close`.
//
// A field's text is not lost to the page (docs/dev-server.md, "What is saved"): an answer that comes late, to a block
// asked for before another or to a save of a field closed since, changes neither the open field nor the page; and a
// text that cannot be saved, because the file changed under the field, stays in it until the author closes it.
import { wordIn, type Clicked } from '../core/word.ts'
import { el, fitTextarea } from '../core/dom.ts'
import { askDiscard } from './discard.ts'
import { drawers, type Drawers } from './drawers.ts'
import { change, readBlock, type Block } from '../core/request.ts'
import { state, clearHash, failAction } from '../core/state.ts'
import { T } from '../core/texts.ts'
import { reload } from '../refresh/reload.ts'

export interface OpenOptions {
  /** a new block below the one given */
  below?: boolean
  /** where the field goes, else right after the block */
  place?: ((wrapper: HTMLElement) => void) | undefined
  /** the word a double click opened it on: the cursor in it where the pointer was, else at the end */
  word?: Clicked | undefined
}

export interface Field {
  open(blockId: string, blockEl: HTMLElement, options?: OpenOptions): Promise<void>
  /** Cancel or Escape: closes it, after a question where its text changed (discard.ts) */
  cancel(afterClose?: () => void): void
}

/** What a field shows beside its text: the front matter's table, the bundle's files, and pictures added to it. */
export interface Parts {
  closeMenu(): void
  /** saved: the block that changed (none for a new one); `finish` closes the field once the page shows it anew */
  saved(block: HTMLElement | null, finish: () => void): void
  table(textarea: HTMLTextAreaElement): HTMLElement
  /** the bundle's files, in their drawer (drawers.ts) */
  files(blockId: string, textarea: HTMLTextAreaElement, drawers: Drawers): void
  pictures(blockId: string, textarea: HTMLTextAreaElement, toolbar: HTMLElement, drawers: Drawers): void
}

export function field(parts: Parts): Field {
  // the open field's text as it opened, the revision of the file it was read at, which its save names, and where the
  // question before discarding goes
  let opened: {
    text: string
    revision: string
    toolbar: HTMLElement
    below: boolean
    saving(on: boolean): void
    /** the file changed under the field: its text cannot be saved any more, and stays to be copied */
    stale: boolean
  } | null = null
  // the last block asked for: an answer to an earlier one comes late (open)
  let asked = 0
  document.addEventListener('hadley:swapping', () => ++asked)

  function cancel(afterClose?: () => void) {
    ++asked
    // saved already, the field waits only for the page
    if (state.saving && opened?.toolbar.querySelector<HTMLButtonElement>('.hadley-cancel-btn')?.disabled) return
    const wrapper = state.wrapper
    const textarea = state.textarea
    if (!wrapper || !textarea || !opened) return afterClose?.()
    const discard = () => {
      close()
      afterClose?.()
    }
    if (textarea.value === opened.text) return discard()
    askDiscard(wrapper, opened.toolbar, discard, () => textarea.focus())
  }

  function beforeUnload(event: BeforeUnloadEvent) {
    if (state.textarea && opened && state.textarea.value !== opened.text) {
      event.preventDefault()
      event.returnValue = true
    }
  }

  function close() {
    window.removeEventListener('beforeunload', beforeUnload)
    opened = null
    state.saving = false
    document.dispatchEvent(new CustomEvent('hadley:editor-close'))
    state.wrapper?.remove()
    state.wrapper = null
    state.textarea = null
    state.block = null
    document.body.classList.remove('hadley-editing')
  }

  function openEditor(
    blockId: string,
    blockEl: HTMLElement,
    text: string,
    revision: string,
    { below = false, place, word }: OpenOptions,
  ) {
    state.block = blockId
    document.body.classList.add('hadley-editing')

    const wrapper = el('div', 'hadley-editor')

    const textarea = el('textarea', 'hadley-textarea')
    textarea.value = text
    textarea.setAttribute('aria-label', T.editAriaLabel)
    textarea.setAttribute('spellcheck', 'true')

    const editorToolbar = el('div', 'hadley-editor-toolbar')

    const saveBtn = el('button', 'hadley-save-btn')
    saveBtn.type = 'button'
    saveBtn.textContent = T.save

    // Cancel as a word beside Save, as GitHub and Google Docs edit in place (Michael, 2026-11-09: a × said too little)
    const cancelBtn = el('button', 'hadley-cancel-btn')
    cancelBtn.type = 'button'
    cancelBtn.textContent = T.cancel
    cancelBtn.title = T.escToCancel

    editorToolbar.append(saveBtn, cancelBtn)
    // the seldom needed tools at the toolbar's right, folded away under it
    const tools = drawers(editorToolbar)
    const frontMatter = blockEl.dataset['hadleyFrontMatter'] !== undefined
    wrapper.append(frontMatter ? parts.table(textarea) : textarea, editorToolbar)
    // after the block, or where the caller puts it (the front matter's badge)
    if (place) place(wrapper)
    else blockEl.insertAdjacentElement('afterend', wrapper)
    if (!frontMatter) {
      parts.files(blockId, textarea, tools)
      parts.pictures(blockId, textarea, editorToolbar, tools)
    }

    state.wrapper = wrapper
    state.textarea = textarea

    textarea.focus()
    // a double click: the cursor where the pointer was, in the word clicked; else at the end
    const at = word ? wordIn(textarea.value, word) : -1
    const caret = word && at !== -1 ? at + (word.inner ?? 0) : textarea.value.length
    textarea.setSelectionRange(caret, caret)

    // Save only where there is something to save, and where it can be saved; its title says why not
    const unchanged = () => textarea.value === text
    const showSave = () => {
      const stale = opened?.stale === true
      saveBtn.disabled = unchanged() || stale
      saveBtn.title = stale ? T.staleNoSave : unchanged() ? T.noChanges : T.saveShortcut
    }
    showSave()
    textarea.addEventListener('input', () => {
      fitTextarea(textarea)
      showSave()
    })
    fitTextarea(textarea)

    saveBtn.addEventListener('click', () => void save(blockId, blockEl, saveBtn))
    // while saving (Michael, 2026-11-09: saving can take a while): the field stays, its text locked, Save turns and
    // says so, until the page shows the block anew; then it closes
    const saving = (on: boolean) => {
      state.saving = on
      textarea.readOnly = on
      wrapper.classList.toggle('is-saving', on)
      if (!on) {
        saveBtn.textContent = T.save
        cancelBtn.disabled = false
        return showSave()
      }
      const spinner = el('span', 'hadley-spinner')
      spinner.setAttribute('aria-hidden', 'true')
      saveBtn.replaceChildren(spinner, T.saving)
      saveBtn.disabled = true
    }
    opened = { text: textarea.value, revision, toolbar: editorToolbar, below, saving, stale: false }
    window.addEventListener('beforeunload', beforeUnload)
    cancelBtn.addEventListener('click', () => cancel())
    document.dispatchEvent(
      new CustomEvent('hadley:editor-open', {
        detail: {
          block: blockId,
          // the front matter is Lima, which the chat does not rewrite
          frontMatter,
          textarea,
          wrapper,
          // a drawer of the field's for the chat's rewrite (drawers.ts), and opening it
          drawer: tools.drawer,
          openDrawer: tools.open,
          insert(start: number, end: number, replacement: string) {
            if (state.textarea !== textarea) return false
            textarea.focus()
            textarea.setSelectionRange(start, end)
            // insertText participates in the browser's native undo history; assigning value does not.
            const inserted = document.execCommand('insertText', false, replacement)
            // what came in stays selected, so that it shows, and the next action rewrites it again
            if (inserted) textarea.setSelectionRange(start, start + replacement.length)
            fitTextarea(textarea)
            return inserted
          },
        },
      }),
    )
  }

  async function open(blockId: string, blockEl: HTMLElement, { below = false, place, word }: OpenOptions = {}) {
    if (state.block) return
    parts.closeMenu()

    const mine = ++asked
    // review 2026-12-14: the answer to a click on the front matter's badge, held back, reloaded the page under a field
    // opened and written in since
    const late = () => mine !== asked || state.block !== null
    let block: Block
    try {
      block = await readBlock(blockId)
    } catch {
      if (!late()) alert(T.connectionFailedDev)
      return
    }
    if (late()) return
    // the file changed since the page was rendered, and its blocks are others now
    if ('stale' in block) {
      alert(T.staleReload)
      clearHash()
      reload()
      return
    }
    if ('failed' in block) return alert(T.loadBlockError(block.failed, block.error))
    const { text, revision } = block

    try {
      openEditor(blockId, blockEl, below ? '' : text, revision, { below, place, word })
    } catch (error) {
      // openEditor sets the open block first; without this reset no block could be edited any more.
      close()
      failAction(error)
    }
  }

  async function save(blockId: string, blockEl: HTMLElement, saveBtn: HTMLButtonElement) {
    const written = state.textarea?.value
    const field = opened
    if (written === undefined || !field) return
    // nothing changed, and a new block of nothing: no edit, the field just closes. What Markanto reads as a block is
    // the server's to say (operations.ts): a new block of spaces alone is refused there, and stays here
    if (written === field.text) {
      close()
      return
    }
    // a new block goes to the server alone, which writes it after the block (edits.ts, handlePatch: below)
    const { below } = field

    field.saving(true)
    try {
      clearHash()
    } catch (error) {
      failAction(error)
      field.saving(false)
      return
    }

    try {
      // on the revision the field was opened at: a file that changed since is not written over
      const { revision } = field
      const patch = { blockId, revision, newText: written, ...(below ? { below: true } : {}) }
      const saved = await change('/__hadley/patch', patch)

      // the field was closed meanwhile, by Cancel: its answer comes late, and changes neither a field nor the page.
      // What it saved the page brings as any change; that it saved nothing is still said
      if (opened !== field) {
        if (!saved.ok) alert(T.saveError(saved.status, saved.error))
        return
      }

      if (saved.ok) {
        // saved: nothing to cancel any more; the field closes once the page shows the block anew
        field.text = written
        field.toolbar.querySelector<HTMLButtonElement>('.hadley-cancel-btn')?.setAttribute('disabled', '')
        parts.saved(below ? null : blockEl, () => {
          if (opened === field) close()
        })
        return
      }

      // the file changed under the field: the text stays, to be copied, and the page is loaded anew once the field
      // is closed (updating.ts holds the reload until then)
      if (saved.stale) {
        field.stale = true
        field.saving(false)
        alert(T.staleKept)
        reload()
        state.textarea?.focus()
        return
      }

      // refused, with why (the rule, or an edit that did not do what it meant): the text stays to be mended
      if (saved.status === 422) {
        alert(saved.error)
        field.saving(false)
        state.textarea?.focus()
        return
      }

      alert(T.saveError(saved.status, saved.error))
      field.saving(false)
    } catch {
      alert(T.connectionFailedRetry)
      // not of a field closed since: another may be open, and saving
      if (opened === field) field.saving(false)
    }
  }

  // Ctrl+S or Ctrl+Enter (Cmd on a Mac) saves the open block, not the page
  document.addEventListener('keydown', (e) => {
    // Ctrl+Shift+Enter is the chat's: it rewrites the block (addons/chat)
    const saves = e.key.toLowerCase() === 's' || (e.key === 'Enter' && !e.shiftKey)
    if (!state.block || !(e.ctrlKey || e.metaKey) || !saves) return
    e.preventDefault()
    if (state.saving) return
    // unchanged, Save is off: the keys only close the field
    if (state.textarea && state.textarea.value === opened?.text) return close()
    state.wrapper?.querySelector<HTMLElement>('.hadley-save-btn')?.click()
  })

  return { open, cancel }
}

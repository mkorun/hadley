/**
 * What is wrong with a page, from any step of the build, as data, and the one place that decides what becomes of it:
 *
 *   publish build  every fault of a step stops the build, all of them listed; a hint is a warning
 *   dev build      a fault or a hint of a page it would publish is a warning, and the page is shown as it can be
 *   draft, seed    silent in either build: it is meant to be unfinished, and shows in its page what it can; but a
 *                  dev build warns of text the parser could not read, which may be missing from the page, or read
 *                  otherwise than meant
 *   while writing  a hint for the page as it is written (an article without a description) is a warning of a dev
 *                  build alone, drafts included; a publish build says nothing of it
 *
 * A fault is what makes the page wrong (a file it names and does not have, a field of the wrong kind, a URL it may not
 * have); a hint is what may well be meant (an essay without a VG Wort pixel).
 */
import type { Page } from './site.ts'

export interface Problem {
  page: Pick<Page, 'file' | 'state'>
  message: string
  line?: number // in the page's file, when the problem has one
  hint?: true
  // the parser could not read the text there (2026-11-09: a mistyped `:::tldr` made blocks of a draft disappear), or,
  // with hint, read it otherwise than the source may mean (indented code is a paragraph)
  parse?: true
  // with hint, for the page as it is written (lib/load-site.ts, a missing description)
  whileWriting?: true
}

const shown = (problem: Problem) =>
  `${problem.page.file}${problem.line === undefined ? '' : `:${problem.line}`}: ${problem.message}`

/** What a build says of `problems`: all of a page it would publish, of a draft or seed what the table above names. */
const told = (problems: readonly Problem[], isPublish: boolean): Problem[] =>
  problems.filter((problem) => {
    if (problem.whileWriting) return !isPublish
    const unfinished = problem.page.state === 'draft' || problem.page.state === 'seed'
    return !unfinished || (!isPublish && problem.parse === true)
  })

/** The problems that stop a publish build: every fault of a page it would publish. */
export const faults = (problems: readonly Problem[]): Problem[] =>
  told(problems, true).filter((problem) => !problem.hint)

/** The warnings of a step's problems; throws, for a publish build, with every fault among them. */
export function settle(problems: readonly Problem[], isPublish: boolean): string[] {
  const stopping = isPublish ? faults(problems) : []
  if (stopping.length > 0) throw new Error(`cannot publish:\n${stopping.map(shown).join('\n')}`)
  return told(problems, isPublish).map(shown)
}

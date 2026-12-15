/**
 * The editor's two checks (docs/dev-server.md, "What is saved"). The reader accepts the page's file, the theme has
 * its template and its address is free. To publish, it also passes the checks on its front matter and text when
 * judged as a published page. All other checks belong to the build.
 */
import { PageInputError } from './front-matter.ts'
import { Output } from './output.ts'
import { htmlPath, pageOwner } from './page-files.ts'
import { faults } from './problems.ts'
import type { Page, PageReader, Site } from './site.ts'

/** The part of a page the build's HTML output plan claims. */
export type Address = Pick<Page, 'file' | 'urlPath'> & { owner: string }

const addressOf = (page: Page): Address => ({ file: page.file, urlPath: page.urlPath, owner: pageOwner(page) })

export interface CheckedPage {
  builds: boolean
  reasons: string[]
  claim?: Address
}

export type PageCheck = (file: string, source: string, saved?: ReadonlyMap<string, Address>) => Promise<CheckedPage>

/** What a build says of a page whose template the theme does not have. */
export const noTemplate = (template: string): string =>
  `the theme has no template ${template} (templates/${template}.chase)`

/** The check for the pages of `site` as a dev build loaded it, drafts and all, with the templates the theme has. */
export function pageCheck(site: Site, templates: ReadonlySet<string>): PageCheck {
  const addresses = Object.values(site.content).flatMap(({ pages }) => Object.values(pages).map(addressOf))
  return async (file, source, saved) => {
    const reader = site.reader(file)
    if (!reader) throw new Error(`${file} is no page of the site as it was last built`)
    let read: Awaited<ReturnType<PageReader>>
    try {
      read = await reader(source)
    } catch (error) {
      // Only a reader error of this file belongs to the page. A site or configuration failure propagates.
      if (!(error instanceof PageInputError) || !error.message.startsWith(`${file}: `)) throw error
      return { builds: false, reasons: [error.message.slice(file.length + 2)] }
    }
    const { page } = read
    // a draft, a scheduled and an archived page are judged as a published one (lib/problems.ts)
    const judged = read.problems.map((problem) => ({ ...problem, page: { file, state: 'published' as const } }))
    const reasons: string[] = []
    if (!templates.has(page.template)) reasons.push(noTemplate(page.template))
    // the build's plan (lib/output.ts) with the place of every other page taken: this page's is none of them
    const plan = new Output('')
    for (const other of addresses)
      if (other.file !== file && !saved?.has(other.file)) plan.claim(htmlPath(other), other.owner)
    for (const other of saved?.values() ?? []) if (other.file !== file) plan.claim(htmlPath(other), other.owner)
    const checked: CheckedPage = { builds: false, reasons }
    try {
      plan.claim(htmlPath(page), pageOwner(page))
      checked.claim = addressOf(page)
      checked.builds = reasons.length === 0
    } catch (error) {
      if (!(error instanceof Error)) throw error
      reasons.push(error.message)
    }
    reasons.push(...faults(judged).map((problem) => problem.message))
    return checked
  }
}

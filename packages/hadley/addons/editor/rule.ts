/**
 * Every change of the editor follows the same rule (docs/dev-server.md, "What is saved"). Each level the old page
 * passes must still pass after the change. A check that cannot run propagates its failure to the writer.
 */
import type { Address, CheckedPage, PageCheck } from '../../lib/page-check.ts'

const saved = new Map<string, Address>()
let check: PageCheck | undefined

/** Adopt the site whose build reached rendering. */
export function usePageCheck(next: PageCheck): void {
  saved.clear()
  check = next
}

/** Check the proposed source against the last build that reached rendering and the addresses claimed since. */
export function checkPage(file: string, source: string): Promise<CheckedPage> {
  if (!check) throw new Error('no build has read the site yet')
  return check(file, source, saved)
}

/** Claim the address of a page once its replacement succeeds. */
export function claimAddress(page: Address): void {
  saved.set(page.file, page)
}

/** The proposed page and the level a write would regress on, if any. */
export interface Verdict {
  candidate: CheckedPage
  refused?: 'wouldNotBuild' | 'wouldNotPublish'
}

/** Check the candidate first. Only a failing candidate needs the base checked too. */
export async function judge(file: string, before: string, after: string): Promise<Verdict> {
  const candidate = await checkPage(file, after)
  if (candidate.reasons.length) {
    const base = await checkPage(file, before)
    if (base.builds && !candidate.builds) return { refused: 'wouldNotBuild', candidate }
    if (!base.reasons.length) return { refused: 'wouldNotPublish', candidate }
  }
  return { candidate }
}

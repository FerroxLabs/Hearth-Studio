import { applyPatches, sourceBlocks } from '../editor/source-map'
import { checkedPivotAmount, displayAmount } from './pivot'

export interface PivotReportValues {
  period: string
  amount: number
  count: number
  totalCount: number
  unit: string
  when: string
}

export interface PivotReportReceipt extends PivotReportValues {
  digest: string
  sourceHash: string
  revision: number
}

export interface PeriodReportRequest {
  revision: number
  path: string
  token: string
  id: string
  generation: number
  values: PivotReportValues
  previous?: PivotReportReceipt
  valid: () => boolean
}

// Only the source basename is public; never embed a path, row ID or filter.
export function pivotReportParagraph(basename: string, values: PivotReportValues): string {
  const {period, amount, count, totalCount, unit, when} = values
  if (!basename.trim() || /[\x00-\x1f\x7f/\\]/.test(basename) ||
      !/^\d{4}(?:-(?:0[1-9]|1[0-2]|Q[1-4]))?$/.test(period) ||
      !Number.isSafeInteger(amount) || !Number.isSafeInteger(count) || count < 1 ||
      !Number.isSafeInteger(totalCount) || totalCount < count || totalCount > 100000 || !/^[A-Z]{3}$/.test(unit) ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(when) ||
      !Number.isFinite(Date.parse(when)) || new Date(when).toISOString() !== when) {
    throw Error('Invalid period summary evidence. Recheck the saved pivot.')
  }
  const name = basename.replace(/[&<>\[\]*_`~!]/g, character => `&#${character.charCodeAt(0)};`)
  return `Period ${period} sum: ${displayAmount(unit, checkedPivotAmount(amount))} from ${name}; ${count} contributing records out of ${totalCount} records (full-table scope). Computed ${when}.`
}

export async function pivotReportDigest(paragraph: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(paragraph))
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('')
}

// Check every literal occurrence, including protected and nested blocks, before
// accepting the one exact top-level source paragraph. Keep raw offsets transient.
export async function updatePivotReport(text: string, basename: string, previous: PivotReportReceipt, next: PivotReportValues): Promise<string> {
  const oldParagraph = pivotReportParagraph(basename, previous)
  if (previous.period !== next.period || previous.unit !== next.unit || previous.digest !== await pivotReportDigest(oldParagraph)) {
    throw Error('The private receipt does not match the period summary. Review the report manually.')
  }
  const offset = text.indexOf(oldParagraph)
  if (offset === -1) throw Error('No matching period summary paragraph in this report.')
  if (text.indexOf(oldParagraph, offset + 1) !== -1) {
    throw Error('Multiple matching period summaries. Choose a report with one unique paragraph.')
  }
  const blocks = sourceBlocks(text, true)
  const match = blocks.find(block => block.from === offset && block.to === offset + oldParagraph.length &&
    block.markdown === oldParagraph && !block.protected)
  if (!match) throw Error('The matching summary is not an unprotected whole paragraph. Review the report manually.')
  return applyPatches(text, [{from: match.from, to: match.to, insert: pivotReportParagraph(basename, next)}])
}

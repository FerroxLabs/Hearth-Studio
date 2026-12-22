import type { AggregatePreview } from './analysis-brief'
import { amount } from './format-aggregate'

type Decimal = { value: bigint; scale: number }

function decimal(text: string): Decimal {
  const [whole, fraction = ''] = text.split('.')
  return { value: BigInt(whole + fraction), scale: fraction.length }
}

function differenceText(value: bigint, scale: number) {
  const digits = value.toString().padStart(scale + 1, '0')
  if (!scale) return digits
  const fraction = digits.slice(-scale).replace(/0+$/, '')
  return digits.slice(0, -scale) + (fraction ? '.' + fraction : '')
}

// Use only the complete, compatible decimal statistics already computed by the
// local comparison. This retains the exact mean ordering even after rounding,
// and does not revisit any records or compare different measures.
export function localInsights(preview: AggregatePreview) {
  const insights: { field: string; observations: string[] }[] = []
  for (const field of preview.fields) {
    const { total, mean, median, min, max } = field
    if (field.reason || preview.count < 2 || field.populated !== preview.count ||
        total === undefined || mean === undefined || median === undefined || min === undefined || max === undefined) continue
    const decimals = [total, mean, median, min, max].map(decimal)
    const scale = Math.max(...decimals.map(value => value.scale))
    const [sum, roundedMean, middle, lowest, highest] = decimals.map(value => value.value * 10n ** BigInt(scale - value.scale))
    const unit = field.unit || (field.unitHint === 'USD from column name' ? 'USD' : undefined)
    const format = (value: bigint) => amount(differenceText(value, scale), unit)
    const observations: string[] = []
    if (lowest === highest) {
      observations.push('All selected values are equal.')
    } else {
      const scaledMedian = middle * BigInt(preview.count)
      if (sum !== scaledMedian) {
        const meanLabel = roundedMean === middle ? 'The mean before rounding' : 'The mean'
        observations.push(`${meanLabel} is ${sum > scaledMedian ? 'above' : 'below'} the median.`)
      }
      const below = middle - lowest
      const above = highest - middle
      if (below === above) {
        observations.push(`The minimum and maximum are each ${format(below)} from the median.`)
      } else if (below === 0n) {
        observations.push(`The maximum is ${format(above)} above the median, the minimum equals the median.`)
      } else if (above === 0n) {
        observations.push(`The minimum is ${format(below)} below the median, the maximum equals the median.`)
      } else {
        observations.push(`The minimum is ${format(below)} below the median and the maximum is ${format(above)} above it.`)
      }
    }
    if (lowest < 0n && highest > 0n) observations.push('The selection includes both positive and negative values.')
    insights.push({ field: field.name, observations })
  }
  return insights
}

// Suggest investigations only from the current table's schema and a measure
// already verified locally. Matching names gives no evidence about row values,
// customer uniqueness, currency compatibility of other columns or causality.
export function localFollowUps(preview: AggregatePreview, columnNames: readonly string[]) {
  const normalized = (name: string) => name.toLowerCase().replace(/[\s_-]+/g, '_')
  const has = (pattern: RegExp) => columnNames.some(name => pattern.test(normalized(name)))
  const monetary = preview.fields.find(field => !field.reason && field.total !== undefined &&
    field.populated === preview.count && /^(?:net|gross|revenue|sales|spend|spending)(?:_(?:amount|total|usd|eur|gbp))*$/.test(normalized(field.name)))
  if (!monetary) return []
  const measure = monetary.name
  const questions: string[] = []
  if (preview.count >= 10 && !monetary.concentration && monetary.min===undefined && decimal(monetary.total!).value>0n) {
    questions.push(`How much of ${measure} comes from the highest-value 10% of selected rows?`)
  }
  if (has(/^(?:tier|customer_tier|membership_tier)$/)) {
    questions.push(`How does ${measure} vary by tier, accounting for the number of rows in each tier?`)
  }
  if (has(/^(?:orders(?:_\d+mo)?|order_count|order_frequency)$/)) {
    questions.push(`How does ${measure} per order compare across order-frequency groups?`)
  }
  if (has(/^refunds?(?:_(?:amount|total|usd|eur|gbp))*$/)) {
    questions.push(`How do refunds relate to ${measure} after checking compatible units?`)
  }
  return questions.slice(0, 4)
}

export function localConcentration(preview: AggregatePreview) {
  return preview.fields.flatMap(field => {
    const concentration = field.concentration
    if (!concentration || field.reason || field.populated !== preview.count) return []
    const unit = field.unit || (field.unitHint === 'USD from column name' ? 'USD' : undefined)
    const {rows, total, share, tied} = concentration
    return [{ field: field.name, text: `The highest 10% of rows (${rows.toLocaleString()} of ${preview.count.toLocaleString()}, rounded up) contribute ${amount(total, unit)}, about ${share}% of the total.${tied ? ' Equal values cross the cutoff; the contribution is unchanged whichever tied rows are included.' : ''}` }]
  })
}

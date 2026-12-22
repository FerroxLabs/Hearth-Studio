import { describe, expect, it } from 'vitest'
import { aggregateBriefWithPreview } from '../src/data/analysis-brief'
import { localConcentration, localFollowUps, localInsights } from '../src/data/local-insights'

function compare(values: string[], comparison = true) {
  return localInsights(aggregateBriefWithPreview(['Net_USD,Other', ...values.map(value => `${value},x`)].join('\n'), 'csv', ['Net_USD'], undefined, comparison).preview)
}

describe('local aggregate observations', () => {
  it('describes the exact spread and direction for a synthetic 996-record selection', () => {
    const insights = compare([...Array(995).fill('1000'), '38718.45'])
    expect(insights).toEqual([{ field: 'Net_USD', observations: [
      'The mean is above the median.',
      'The maximum is $37,718.45 above the median, the minimum equals the median.'
    ] }])
  })

  it('requires the explicit comparison and a complete compatible measure', () => {
    expect(compare(['1', '2', '3'], false)).toEqual([])
    expect(compare(['1', ' ', '3'])).toEqual([])
    const preview = aggregateBriefWithPreview('Net_USD,Currency\n1,USD\n2,EUR', 'csv', ['Net_USD'], undefined, true).preview
    expect(localInsights(preview)).toEqual([])
  })

  it('does not pick a winner when extremes are equally distant or values identical', () => {
    expect(compare(['1', '2', '3'])[0].observations).toEqual(['The minimum and maximum are each $1.00 from the median.'])
    expect(compare(['4', '4', '4'])[0].observations).toEqual(['All selected values are equal.'])
  })

  it('keeps small groups descriptive and identifies values on both sides of zero', () => {
    expect(compare(['-5', '5'])[0].observations).toEqual([
      'The minimum and maximum are each $5.00 from the median.',
      'The selection includes both positive and negative values.'
    ])
    expect(compare(['-10', '-9', '-9'])[0].observations).toEqual([
      'The mean is below the median.',
      'The minimum is $1.00 below the median, the maximum equals the median.'
    ])
  })

  it('does not compare rounding artifacts or combine unlike units', () => {
    const preview = aggregateBriefWithPreview('Net_USD,Cost_EUR\n1,10\n1,10\n1.01,20', 'csv', ['Net_USD', 'Cost_EUR'], undefined, true).preview
    expect(localInsights(preview).map(insight => insight.field)).toEqual(['Net_USD', 'Cost_EUR'])
    // Although the displayed mean rounds to the median, the exact mean is above it.
    expect(compare(['1','1','1.01'])[0].observations[0]).toBe('The mean before rounding is above the median.')
  })
})


describe('local contribution and suggested investigations', () => {
  const previewFor = (values: string[], comparison = true) => aggregateBriefWithPreview(
    ['Net_USD,Other', ...values.map(value => `${value},x`)].join('\n'), 'csv', ['Net_USD'], undefined, comparison
  )
  it('computes exact highest-decile contribution without sharing it in the brief', () => {
    const {preview, brief} = previewFor([...Array(9).fill('10'), '90'])
    expect(preview.fields[0].concentration).toEqual({rows: 1, total: '90', share: '50', tied: false})
    expect(localConcentration(preview)[0].text).toContain('$90.00, about 50% of the total')
    expect(brief).not.toMatch(/concentrat|highest|share|50%/i)
  })
  it('rounds the row count up and describes a tie at the cutoff without ranking identities', () => {
    const values = [...Array(8).fill('1'), '2', '2', '2']
    const {preview} = previewFor(values)
    expect(preview.fields[0].concentration).toEqual({rows: 2, total: '4', share: '28.6', tied: true})
    expect(localConcentration(preview)[0].text).toContain('Equal values cross the cutoff')
    expect(previewFor(values.reverse()).preview.fields[0].concentration).toEqual(preview.fields[0].concentration)
  })
  it('omits concentration for mixed units, negative, incomplete, zero-total, small or unreviewed spread', () => {
    for (const values of [Array(10).fill('0'), [...Array(9).fill('1'), '-1'], [...Array(9).fill('1'), ' '], ['1','2']]) {
      expect(localConcentration(previewFor(values).preview)).toEqual([])
      expect(localFollowUps(previewFor(values).preview,['Net_USD'])).toEqual([])
    }
    expect(localConcentration(previewFor(Array(10).fill('1'), false).preview)).toEqual([])
    const mixed = aggregateBriefWithPreview('Net_USD,Currency\n'+Array.from({length:10},(_,i)=>`1,${i?'USD':'EUR'}`).join('\n'), 'csv', ['Net_USD'], undefined, true)
    expect(localConcentration(mixed.preview)).toEqual([])
    expect(localFollowUps(mixed.preview, ['Tier', 'Orders_12mo'])).toEqual([])
  })
  it('prioritizes only unanswered questions supported by schema, without including other header labels', () => {
    const totals = previewFor(Array(10).fill('10'), false).preview
    const columns = ['Net_USD','Tier','Orders_12mo','Refunds_USD','First_Name','Email']
    expect(localFollowUps(totals, columns)).toEqual([
      'How much of Net_USD comes from the highest-value 10% of selected rows?',
      'How does Net_USD vary by tier, accounting for the number of rows in each tier?',
      'How does Net_USD per order compare across order-frequency groups?',
      'How do refunds relate to Net_USD after checking compatible units?'
    ])
    expect(localFollowUps(previewFor(Array(10).fill('10')).preview, columns)).toHaveLength(3)
    expect(localFollowUps(totals, ['Net_USD', 'First_Name', 'Tier_Notes'])).toHaveLength(1)
  })
})

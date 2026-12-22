import { expect, test } from 'vitest'
import { analyzeData } from '../src/data/analysis'
import { linkedValue } from '../src/data/links'
import { parseDelimited } from '../src/data/delimited'
import { runScalar } from '../src/data/scalar-plan'
import { aggregateBrief, aggregateBriefWithPreview } from '../src/data/analysis-brief'

test('region groups match category without treating IDs as measures', () => {
  for (const header of ['Region','Category']) {
    const text = `Region ID,${header},Amount\n1,East,1\n2,West,9\n3,East,10\n4,West,20`
    const result = analyzeData(text, 'csv', [10, 8, 4, 2])
    expect(result).toContain(`${header} East: 11 Amount (rows 11, 5)`)
    expect(result).toContain(`${header} West: 29 Amount (rows 9, 3)`)
    expect(result).not.toContain('Region ID total')
  }
})

test.each(['csv','tsv'])('full 300,000 row %s analysis retains final refund and group totals', kind => {
  const delimiter = kind === 'csv' ? ',' : '\t'
  const text = ['Record ID,Region,Amount'.replaceAll(',', delimiter), ...Array.from({ length: 300_000 }, (_, i) =>
    [i+1, i%2?'West':'East', i===299_999?-1000:10].join(delimiter))].join('\n')
  const evidence: string[] = []
  const result = analyzeData(text, kind, undefined, undefined, evidence)
  expect(result).toContain('300000 data rows')
  expect(result).toContain('Amount total: 2998990 (rows 2–300001)')
  expect(result).toContain('Lowest: -1000 (row 300001)')
  expect(result).toContain('Region East: 1500000 Amount')
  expect(result).toContain('Region West: 1498990 Amount')
  expect(result).not.toContain('Record ID total')
  expect(result.length).toBeLessThan(1000)
}, 20000)

test('high cardinality groups are omitted with coverage, while total is retained', () => {
  const text = 'Category,Amount\n'+Array.from({length:51},(_,i)=>`Group ${i},1`).join('\n')
  const result = analyzeData(text, 'csv')
  expect(result).toContain('subgroup totals omitted')
  expect(result).toContain('Amount total: 51')
  expect(result).not.toContain('Group 0:')
})

test('aggregate brief keeps checked totals, scope order and units; excludes other labels and values', () => {
  const text = 'ID,Region,Amount,Currency,Private\n001,Secret East,10,USD,PRIVATE111\n002,Secret West,20,USD,PRIVATE222'
  const result = aggregateBrief(text, 'csv', ['Amount','Currency'], [10,2])
  expect(result).toContain('11, 3 · 2 records')
  expect(result).toContain('total 30 · unit "USD"')
  for (const privateText of ['Private','PRIVATE111','PRIVATE222','Secret East','Secret West','001','002','Region']) expect(result).not.toContain(privateText)
  const uncheckedUnit = aggregateBrief(text, 'csv', ['Amount'], [10,2])
  expect(uncheckedUnit).toContain('no total')
  expect(uncheckedUnit).not.toContain('USD')
  expect(() => aggregateBrief(text,'csv',['Amount'],[2,2])).toThrow('source rows changed')
  expect(() => aggregateBrief(text,'csv',['No longer here'])).toThrow('current source columns')
})

test('analysis and aggregate brief preserve decimal source totals', () => {
  const text = 'Group,Amount\nA,0.123\nA,0.2\nB,-0.001'
  expect(analyzeData(text,'csv')).toContain('Amount total: 0.322')
  expect(analyzeData(text,'csv')).toContain('Group A: 0.323 Amount')
  expect(aggregateBrief(text,'csv',['Amount'])).toContain('total 0.322')
  expect(aggregateBrief('Group,Amount\nA,10 USD\nB,20 EUR','csv',['Amount'])).toContain('no total')
})

test('analysis refuses excessive field width before parsing the remainder of a malformed row', () => {
  const tooWide = Array.from({length: 128}, (_, i) => `Column ${i}`).join(',') + ',"unterminated'
  expect(analyzeData(tooWide, 'csv')).toContain('at most 128 columns')
  expect(analyzeData('A\tB\n' + '1\t'.repeat(129) + '"unterminated', 'tsv')).toContain('at most 128 columns')
})

test('exploratory reports omit nonadditive measures named by header or unit', () => {
  const text = 'Group,Conversion Rate,Cost Ratio,Margin %,Metric,Spend\nA,60 %,0.6,60,60 %,10\nA,70 %,0.7,70,70 %,20'
  const result = analyzeData(text, 'csv')
  for (const column of ['Conversion Rate','Cost Ratio','Margin %','Metric']) {
    expect(result).toContain(`${column}: no total`)
    expect(result).not.toContain(`${column} total:`)
  }
  expect(result).toContain('Spend total: 30')
  expect(result).toContain('Group A: 30 Spend')
  const brief = aggregateBrief(text,'csv',['Conversion Rate','Cost Ratio','Margin %','Metric','Spend'])
  for (const column of ['Conversion Rate','Cost Ratio','Margin %','Metric']) {
    expect(brief.split('\n').find(line => line.startsWith(JSON.stringify(column)))).toContain('no total')
  }
  expect(brief).toContain('total 30')
  expect(brief).not.toContain('total 130')
  expect(aggregateBrief('Group,Metric,Unit\nA,60,percentage\nB,70,percentage','csv',['Metric','Unit'])).toContain('nonadditive unit; no total')
})

test('keeps every filtered row in the summary when row numbers are too fragmented',()=>{
  const ids=Array.from({length:996},(_,i)=>1+10*i)
  const brief=aggregateBrief('Contact,Amount\n'+ids.map(i=>'hidden'+i+',10').join('\n'),'csv',['Amount'],ids)
  expect(brief).toContain('record numbers omitted · 996 records')
  expect(brief).toContain('total 9960')
  expect(brief).not.toContain('hidden')
})

test('refuses duplicate headers and never totals a single populated value',()=>{
  expect(()=>aggregateBrief('Amount,Amount\n9,80\n11,90','csv',['Amount'])).toThrow('unique')
  const sparse=aggregateBrief('ID,Amount\nA,9999\nB,','csv',['Amount'])
  expect(sparse).toContain('no total')
  expect(sparse).not.toContain('9999')
})


test('aggregate presentation covers 996 scattered records and only checked fields', () => {
  const ids = Array.from({length: 996}, (_, i) => 1 + 10 * i)
  const text = 'Contact,Revenue_USD,Quantity,Rate\n' + ids.map(i => `private${i},0.125,2,0.5`).join('\n')
  const { brief, preview } = aggregateBriefWithPreview(text, 'csv', ['Revenue_USD', 'Quantity', 'Rate'], ids)
  expect(brief).toBe(aggregateBrief(text, 'csv', ['Revenue_USD', 'Quantity', 'Rate'], ids))
  expect(brief).toContain('total 124.5 · unit "USD from column name"')
  expect(preview).toEqual({ count: 996, excluded: 1, scattered: true, fields: [
    { name: 'Revenue_USD', populated: 996, total: '124.5', mean: '0.125', unitHint: 'USD from column name' },
    { name: 'Quantity', populated: 996, total: '1992', mean: '2', unitHint: undefined },
    { name: 'Rate', populated: 996, reason: 'identifier or nonadditive field; no total.' }
  ] })
  expect(JSON.stringify(preview)).not.toContain('private')
  expect(JSON.stringify(preview)).not.toContain('Contact')
})

test('currency suffix does not replace explicit units or rescue incompatible totals', () => {
  const explicit = aggregateBriefWithPreview('Revenue_USD,Currency\n1,EUR\n2,EUR', 'csv', ['Revenue_USD', 'Currency'])
  expect(explicit.preview.fields[0]).toEqual({ name: 'Revenue_USD', populated: 2, total: '3', mean: '1.5', unit: 'EUR' })
  for (const [text, columns] of [
    ['Revenue_USD,Group\n1 USD,A\n2 EUR,B', ['Revenue_USD']],
    ['Revenue_USD,Currency\n1,USD\n2,EUR', ['Revenue_USD', 'Currency']],
    ['Revenue_USD,Currency\n1,EUR\n2,EUR', ['Revenue_USD']],
  ] as const) {
    const { brief, preview } = aggregateBriefWithPreview(text, 'csv', columns)
    expect(preview.fields[0].total).toBeUndefined()
    expect(preview.fields[0].unitHint).toBeUndefined()
    expect(preview.fields[0].reason).toContain('no total')
    expect(brief).not.toContain('USD from column name')
  }
  const contrary = aggregateBriefWithPreview('Revenue_USD,Revenue Currency\n1,EUR\n2,EUR', 'csv', ['Revenue_USD'])
  expect(contrary.preview.fields[0].unitHint).toBeUndefined()
  expect(contrary.brief).not.toContain('EUR')
})


test.each(['Net Currency', 'Currency', 'Net USD Currency', 'Net Ccy'])(
  'unit checks cover %s, including unchecked conflicting and missing values', descriptor => {
    for (const second of ['USD', '']) {
      const text = `Net_USD,${descriptor}\n1,EUR\n2,${second}`
      for (const columns of [['Net_USD'], ['Net_USD', descriptor]]) {
        const {brief, preview} = aggregateBriefWithPreview(text, 'csv', columns, undefined, true)
        expect(preview.fields[0]).toMatchObject({name: 'Net_USD', reason: expect.stringContaining('no total')})
        for (const stat of ['total', 'mean', 'median', 'min', 'max', 'unitHint'])
          expect(preview.fields[0]).not.toHaveProperty(stat)
        expect(brief).not.toContain('EUR')
        expect(brief).not.toContain('USD from column name')
      }
      expect(() => linkedValue(text, 'csv', {column: 'Net_USD'}, 1)).toThrow('inconsistent units')
      expect(analyzeData(text, 'csv')).not.toContain('Net_USD total:')
      expect(() => runScalar({datasetId:'table', revision:1, table:parseDelimited(text,'csv')},
        {op:'sum',column:'Net_USD'})).toThrow('inconsistent units')
    }
    const positive = `Net_USD,${descriptor}\n1,EUR\n2,EUR`
    const checked = aggregateBriefWithPreview(positive, 'csv', ['Net_USD', descriptor], undefined, true)
    expect(checked.preview.fields[0]).toMatchObject({total:'3',unit:'EUR',mean:'1.5',median:'1.5',min:'1',max:'2'})
    const unchecked = aggregateBriefWithPreview(positive, 'csv', ['Net_USD'], undefined, true)
    expect(unchecked.preview.fields[0].total).toBeUndefined()
    expect(unchecked.brief).not.toContain('EUR')
    expect(linkedValue(positive,'csv',{column:'Net_USD'},1)).toMatchObject({value:3,units:'EUR'})
  }
)

test('named and aliased descriptors must agree, and aliases must identify one measure', () => {
  for (const text of [
    'Net_USD,Net Currency,Net USD Currency\n1,EUR,USD\n2,EUR,USD',
    'Net_USD,Net_EUR,Net Currency\n1,8,USD\n2,9,USD'
  ]) {
    expect(aggregateBriefWithPreview(text,'csv',['Net_USD'],undefined,true).preview.fields[0].total).toBeUndefined()
    expect(() => linkedValue(text,'csv',{column:'Net_USD'},1)).toThrow('inconsistent units')
    expect(analyzeData(text,'csv')).not.toContain('Net_USD total:')
  }
  expect(linkedValue('Amount,Amount Currency,Other Currency\n1,USD,EUR\n2,USD,GBP','csv',{column:'Amount'},1)).toMatchObject({value:3,units:'USD'})
})

test('local mean and opt-in comparisons preserve exact decimals and reviewed disclosure', () => {
  const text = 'Contact,Net_USD\nPRIVATE1,10.01\nPRIVATE2,-0.02\nPRIVATE3,5.00\nPRIVATE4,-0.01'
  const baseline = aggregateBriefWithPreview(text, 'csv', ['Net_USD'], [100,5,2,99])
  const compared = aggregateBriefWithPreview(text, 'csv', ['Net_USD'], [100,5,2,99], true)
  expect(baseline.preview.fields[0]).toMatchObject({total:'14.98',mean:'3.75'})
  for (const stat of ['median','min','max']) expect(baseline.preview.fields[0]).not.toHaveProperty(stat)
  expect(compared.preview.fields[0]).toMatchObject({total:'14.98',mean:'3.75',median:'2.495',min:'-0.02',max:'10.01'})
  expect(compared.brief).toBe(baseline.brief)
  expect(compared.brief).not.toMatch(/14.98.*(?:mean|median)|3.75|2.495|PRIVATE|Contact/)
  expect(JSON.stringify(compared.preview)).not.toMatch(/PRIVATE|Contact/)
  for (const [values, total, mean, median, min, max] of [
    [['-0.01','-0.02'], '-0.03', '-0.02', '-0.015', '-0.02', '-0.01'],
    [['0.123','0.2','-0.001'], '0.322', '0.107', '0.123', '-0.001', '0.2'],
    [['9007199254740992.01','9007199254740992.02'], '18014398509481984.03', '9007199254740992.02', '9007199254740992.015', '9007199254740992.01','9007199254740992.02'],
    [['0','0'], '0', '0', '0', '0', '0'],
  ] as const) {
    expect(aggregateBriefWithPreview('Item,Amount\n'+values.map((value,i)=>`${i},${value}`).join('\n'),'csv',['Amount'],undefined,true).preview.fields[0])
      .toMatchObject({total,mean,median,min,max})
  }
})

test('partial and nonadditive fields retain coverage without mean or comparisons', () => {
  const text = 'Amount,Margin %,Rate,Metric,Order Number\n1,10,0.1,10 %,101\n,20,0.2,20 %,102'
  const {preview} = aggregateBriefWithPreview(text,'csv',['Amount','Margin %','Rate','Metric','Order Number'],undefined,true)
  expect(preview.count).toBe(2)
  expect(preview.fields[0].populated).toBe(1)
  for (const field of preview.fields) {
    expect(field.reason).toContain('no total')
    for (const stat of ['total','mean','median','min','max']) expect(field).not.toHaveProperty(stat)
  }
  expect(() => aggregateBriefWithPreview('Item,Amount\nX,1','csv',['Amount'],undefined,true)).toThrow('at least two records')
})

test('same-sized sorted filter swap recalculates from precisely supplied records', () => {
  const headers = ['Contact','Net_USD']
  const source = {header:headers.join(','), rows:['A,10','B,20','C,70','D,80']}
  const summary = (ids: number[]) => aggregateBriefWithPreview([source.header,...ids.map(id=>source.rows[id-1])].join('\n'),'csv',['Net_USD'],ids,true)
  const first = summary([2,1]), swapped = summary([4,3])
  expect(first.preview.fields[0]).toMatchObject({total:'30',mean:'15',median:'15',min:'10',max:'20'})
  expect(swapped.preview.fields[0]).toMatchObject({total:'150',mean:'75',median:'75',min:'70',max:'80'})
  expect(summary([1,2]).preview.fields).toEqual(first.preview.fields)
  expect(first.brief).toContain('3, 2 · 2 records')
  expect(swapped.brief).toContain('5, 4 · 2 records')
})

test('996 of 100000 matched records preserve the exact local summary', () => {
  const count = 996, totalCents = 103371845, ids: number[] = [], rows: string[] = []
  const headers = ['Customer_ID','First_Name','Last_Name','Email','Phone','Address','City','State','ZIP','Signup_Date','Last_Order','Category','Channel','Orders_12mo','Gross_USD','Refunds_USD','Net_USD','Tier','Email_Opt_In']
  for(let i=0;i<100000;i++) {
    if(Math.floor((i+1)*count/100000)===Math.floor(i*count/100000)) continue
    const cells = Array(headers.length).fill('')
    cells[0] = `DECOY_${i+1}`
    cells[1] = 'Owen'
    const cents = Math.floor(totalCents/count)+Number(ids.length<totalCents%count)
    cells[16] = (cents/100).toFixed(2)
    ids.push(i+1)
    rows.push(cells.join(','))
  }
  const {brief,preview} = aggregateBriefWithPreview([headers.join(','),...rows].join('\n'),'csv',['Net_USD'],ids)
  expect(preview).toMatchObject({count,excluded:18,scattered:true,fields:[{name:'Net_USD',populated:996,total:'1033718.45',mean:'1037.87',unitHint:'USD from column name'}]})
  expect(brief).toContain('total 1033718.45')
  expect(brief).not.toMatch(/1037.87|DECOY_|Owen|Customer_ID|First_Name/)
})


test('large opt-in comparison covers all 300000 records, including final refund', () => {
  const text = 'Record ID,Amount\n'+Array.from({length:300000},(_,i)=>`${i+1},${i===299999?-1000:10}`).join('\n')
  const {brief,preview} = aggregateBriefWithPreview(text,'csv',['Amount'],undefined,true)
  expect(preview).toMatchObject({count:300000,fields:[{total:'2998990',mean:'10',median:'10',min:'-1000',max:'10'}]})
  expect(brief).toContain('2–300001 · 300000 records')
  expect(brief).not.toContain('-1000')
}, 20000)

test.each([['Net_NZD','Net Currency'],['Net_USD','Net  Currency'],['Gross_ZAR','Gross Currency Code']])('no total for mismatched units in %s and %s',(measure,descriptor)=>{
  const text=measure+','+descriptor+'\n1,EUR\n2,USD'
  const {brief,preview}=aggregateBriefWithPreview(text,'csv',[measure],undefined,true)
  expect(preview.fields[0].total).toBeUndefined()
  expect(preview.fields[0].mean).toBeUndefined()
  expect(brief).not.toContain('EUR')
  expect(analyzeData(text,'csv')).not.toContain(measure+' total:')
})

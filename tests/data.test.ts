import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { analyzeData, extrapolate, forecastSeries, linkedSum, pinSelectedRows } from '../src/data/analysis'
import { encodeRange, parseDelimited, updateCell } from '../src/data/delimited'
import { findLinkedValue, linkedValue, MAX_PREVIOUS_ANCHORS, replaceLinkedValue, updateLinkedAnchors, type LinkRecord } from '../src/data/links'

test('CSV field edit changes only its source span, preserving mixed EOL, quotes and zeros', () => {
  const source = 'id,description,cost\r\n0012,"First\nline",120\n0013,"a ""quote""",\r'
  const table = parseDelimited(source, 'csv')
  expect(table.rows[0].map(field => field.value)).toEqual(['0012', 'First\nline', '120'])
  expect(table.rows[1].map(field => field.value)).toEqual(['0013', 'a "quote"', ''])
  expect(updateCell(source, table, table.rows[0][2], '180')).toBe(source.replace('120', '180'))
  expect(encodeRange(table, [table.rows[1]])).toBe('id,description,cost\n0013,"a ""quote""",')
})

test('TSV parses embedded delimiters and reports malformed records', () => {
  expect(parseDelimited('one\ttwo\r\n"a\tb"\tvalue', 'tsv').rows[0][0].value).toBe('a\tb')
  expect(() => parseDelimited('a,b\r\n1,2\n3', 'csv')).toThrow('Row 3')
  expect(() => parseDelimited('a,b\n"unclosed,2', 'csv')).toThrow('Row 2')
})

test('forecast fits intercept and verifies the specified held-out point', () => {
  const series = 'month,amount\n' + [100, 110, 120, 130, 140, 150].map((value, index) =>
    `2026-0${index + 1},${value}`).join('\n')
  const result = extrapolate(series, 'csv')
  expect(result).toContain('2026-07  160 estimate')
  expect(result).toContain('2026-08  170 estimate')
  expect(result).toContain('2026-09  180 estimate')
  expect(result).toContain('Held-out absolute error: 0.')
  expect(extrapolate(series.replace('150', '160'), 'csv')).toContain('Held-out absolute error: 10.')
  expect(extrapolate(series.replace('2026-03', '2026-04'), 'csv')).toContain('gaps and duplicates')
})

test('sum uses the chosen measure and rejects identifiers and mixed currencies', () => {
  const data = readFileSync(new URL('../resources/Island weekend/Trip costs.csv', import.meta.url), 'utf8')
  const result = linkedValue(data, 'csv', { column: 'Amount' }, 4)
  expect(result.value).toBe(210)
  expect(linkedValue(data.replace('120', '180'), 'csv', { column: 'Amount' }, 4).value).toBe(225)
  expect(analyzeData(data, 'csv')).toContain('Amount total: 840')
  expect(analyzeData(data, 'csv')).toContain('Category Food: 144 Amount (rows 4, 5)')
  expect(analyzeData('id,amount\n1,480', 'csv')).not.toContain('id total')
  expect(() => linkedSum(parseDelimited('item,cost\nA,$10\nB,€20', 'csv'), { column: 'cost' })).toThrow('inconsistent units')
})

test('linked proposal targets the approved anchor and refuses a hand edit', () => {
  const record: LinkRecord = { id: 'l', sourceId: 's', sourcePath: '/data.csv', targetId: 't',
    targetPath: '/report.md', range: { column: 'cost' }, divisor: 4, previous: '210',
    before: 'Per person\n\n', units: '', digits: 2 }
  expect(replaceLinkedValue('210 elsewhere\n\nPer person\n\n210', record, '225'))
    .toBe('210 elsewhere\n\nPer person\n\n225')
  expect(replaceLinkedValue('Per person\n\n210.50', record, '225')).toBeUndefined()
  expect(replaceLinkedValue('Per person\n\n211', record, '225')).toBeUndefined()
})

test('approved prior anchor survives report Undo and refuses manually changed values', () => {
  const record: LinkRecord = { id: 'l', sourceId: 's', sourcePath: '/data.csv', targetId: 't',
    targetPath: '/report.md', range: { column: 'cost' }, divisor: 4, previous: '225', previousValues: ['210'],
    before: 'Per person\n\n', units: '', digits: 2 }
  expect(replaceLinkedValue('Per person\n\n210', record, '225')).toBe('Per person\n\n225')
  expect(replaceLinkedValue('Per person\n\n225', record, '240')).toBe('Per person\n\n240')
  expect(replaceLinkedValue('Per person\n\n217', record, '240')).toBeUndefined()
})

test('selected link follows identifiable rows after source reorder and detects ambiguity', () => {
  const table = parseDelimited('Item,Amount\nHotel,480\nFood,120\nTaxi,36', 'csv')
  const range = pinSelectedRows(table, { column: 'Amount', rows: [2] })
  expect(linkedValue('Item,Amount\nTaxi,36\nFood,180\nHotel,480', 'csv', range, 4).value).toBe(45)
  expect(() => linkedValue('Item,Amount\nTaxi,36\nFood,180\nFood,120', 'csv', range, 4)).toThrow('ambiguous')
})

test('separate currency labels cannot be mixed and follow the selected rows and linked divisor', () => {
  const text = 'Category,Amount,Currency\nFood,10,USD\nTravel,20,EUR\nFood,40,USD'
  const table = parseDelimited(text, 'csv')
  expect(() => linkedSum(table, { column: 'Amount' })).toThrow('inconsistent units')
  expect(analyzeData(text, 'csv')).not.toContain('Amount total:')
  expect(analyzeData(text, 'csv')).toContain('inconsistent units')
  expect(linkedValue(text, 'csv', { column: 'Amount', filter: 'Food' }, 2)).toMatchObject({
    value: 25, count: 2, units: 'USD', formatted: '25 USD',
  })
  expect(linkedSum(table, { column: 'Amount', rows: [2] })).toMatchObject({ value: 20, units: 'EUR' })
  expect(() => linkedValue(text.replace('40,USD', '40,'), 'csv', { column: 'Amount', rows: [1, 3] })).toThrow('inconsistent units')
})

test('separate units and inline units agree before summing, without treating numeric Units as labels', () => {
  const text = 'Item\tWeight\tWeight Unit\tUnits\nA\t10\tkg\t4\nB\t15\tg\t2'
  expect(() => linkedValue(text, 'tsv', { column: 'Weight' })).toThrow('inconsistent units')
  expect(linkedValue(text, 'tsv', { column: 'Units' }).formatted).toBe('6')
  expect(linkedValue(text.replace('\tg\t', '\tkg\t'), 'tsv', { column: 'Weight' }).formatted).toBe('25 kg')
  const cost = 'CurrencyCode,Amount\nUSD,$20\nUSD,$30'
  expect(linkedValue(cost, 'csv', { column: 'Amount' }).formatted).toBe('$50')
  expect(() => linkedValue(cost.replaceAll('USD', 'EUR'), 'csv', { column: 'Amount' })).toThrow('inconsistent units')
})

test('identifier headers do not become sums or forecast candidates', () => {
  const ids = ['CustomerID', 'SKU', 'Order Number', 'postalCode', 'transaction_id', 'invoiceNo']
  const text = [...ids, 'Amount Paid'].join(',') + '\n' + [1, 2].map(n => [...ids.map(() => n + 100), n * 10].join(',')).join('\n')
  const table = parseDelimited(text, 'csv')
  const analysis = analyzeData(text, 'csv')
  for (const column of ids) {
    expect(() => linkedSum(table, { column })).toThrow('Choose a numeric measure')
    expect(analysis).not.toContain(column + ' total:')
  }
  expect(analysis).toContain('Amount Paid total: 30')
  const series = 'Month,CustomerID,Amount,Currency\n' + [1, 2, 3, 4, 5, 6].map(n =>
    `2026-0${n},${1000 + n},${10 * n},USD`).join('\n')
  expect(extrapolate(series, 'csv')).toContain('2026-07  70 USD estimate')
  expect(extrapolate(series.replace('USD', 'EUR'), 'csv')).toContain('inconsistent units')
  expect(extrapolate(series.replace('Amount', 'SKU'), 'csv')).toContain('Choose one complete numeric measure')
})

test('analysis keeps original row numbers after filtering and sorting', () => {
  const text = 'Category,Amount,Note\nFuel,10,\nFood,20,A\nFuel,10,'
  const report = analyzeData(text, 'csv', [30, 5, 2])
  expect(report).toContain('Matching rows: 31, 3.')
  expect(report).toContain('Note: 2 missing (rows 31, 3)')
  expect(report).toContain('Amount total: 40 (rows 31, 6, 3)')
  expect(report).toContain('Category Fuel: 20 Amount (rows 31, 3)')
  expect(analyzeData(text, 'csv', [1, 2])).toContain('Select the rows again')
})

test('forecast chart data preserves observed amounts, estimate dates, units and held-out error', () => {
  const series = 'month,amount,Currency\n' + [100, 110, 120, 130, 140, 150].map((value, index) =>
    `2026-0${index + 1},${value},USD`).join('\n')
  const result = forecastSeries(series, 'csv')
  if (typeof result === 'string') throw new Error(result)
  expect(result.field).toBe('amount')
  expect(result.units).toBe('USD')
  expect(result.error).toBe(0)
  expect(result.observed.map(point => point.value)).toEqual([100, 110, 120, 130, 140, 150])
  expect(result.estimates).toEqual([
    { period: '2026-07', value: 160 },
    { period: '2026-08', value: 170 },
    { period: '2026-09', value: 180 },
  ])
  const text = extrapolate(series, 'csv')
  for (const { period, value } of result.estimates) expect(text).toContain(`${period}  ${value} USD estimate`)
  expect(forecastSeries(series.replace('150', '160'), 'csv')).toMatchObject({ error: 10 })
  expect(forecastSeries(series.replace('USD', 'EUR'), 'csv')).toContain('inconsistent units')
})

test('forecast points support zero and negative daily series across year boundaries', () => {
  const daily = 'Day\tValue\n' + [26, 27, 28, 29, 30, 31].map(day => `2026-12-${day}\t0`).join('\n')
  for (const value of [0, -5]) {
    const series = forecastSeries(daily.replaceAll('\t0', '\t' + value), 'tsv')
    expect(series).toMatchObject({ estimates: [
      { period: '2027-01-01', value }, { period: '2027-01-02', value }, { period: '2027-01-03', value },
    ] })
  }
})

test('large subgroup results retain exact row lists while showing counts and source extremes first',()=>{
  const text='Trip ID,Category,Amount\n'+Array.from({length:100},(_,i)=>[i,i%2?'Ferry':'Bus',i+1].join(',')).join('\n')
  const evidence:string[]=[]
  const answer=analyzeData(text,'csv',undefined,undefined,evidence)
  expect(answer).toContain('Highest Amount: 100 (row 101)')
  expect(answer).toMatch(/Ferry: 2550 Amount .*50 records/)
  expect(answer.length).toBeLessThan(500)
  expect(evidence.find(x=>x.startsWith('Ferry'))).toContain(Array.from({length:50},(_,i)=>3+i*2).join(', '))
})

test('a pinned row follows named fields even when old positional keys select the wrong row', () => {
  const table = parseDelimited('First,Second,Amount\nA,B,10\nB,A,90', 'csv')
  const range = pinSelectedRows(table, {column:'Amount',rows:[1]})
  expect(range.fields).toEqual(['First','Second','Amount'])
  expect(range.rowKeys).not.toContain(JSON.stringify(['A','B']))
  const changed = 'Second,Amount,First\nA,90,B\nB,14,A'
  expect(linkedValue(changed, 'csv', JSON.parse(JSON.stringify(range)), 1)).toMatchObject({count:1,value:14})
  expect(() => linkedValue(changed, 'csv', {...range,fields:undefined}, 1)).toThrow(/unverified/)
  expect(() => linkedValue(changed, 'csv', {column:'Amount',rowKeys:['["A","B"]']}, 1)).toThrow(/unverified/)
  expect(() => linkedValue(changed, 'csv', {...range,rowKeys:[...range.rowKeys!,...range.rowKeys!]}, 1)).toThrow(/ambiguous/)
  expect(() => linkedValue(changed+'\nB,88,A', 'csv',range,1)).toThrow(/ambiguous/)
})

test('schema checks apply to complete, filtered, positional and selected links', () => {
  const table=parseDelimited('Item,Amount\nA,10\nB,20','csv')
  for (const scope of [{},{filter:'B'},{first:2,last:2},{rows:[2]}]){
    const range=pinSelectedRows(table,{column:'Amount',...scope})
    expect(range.fields).toEqual(['Item','Amount'])
    const result=linkedValue('Amount,Item\n25,B\n11,A','csv',range,1)
    expect(result.value).toBe('first' in scope?11:'filter' in scope||'rows' in scope?25:36)
    for(const changed of ['Amount,Name\n10,A\n20,B','Amount,Item,Note\n10,A,x\n20,B,y','Amount,Item,ITEM\n10,A,x\n20,B,y'])
      expect(()=>linkedValue(changed,'csv',range,1)).toThrow(/unique|columns changed/)
    expect(()=>linkedSum(table,{...range,fields:['Amount','Amount']})).toThrow(/ambiguous/)
  }
})

test('an anchor at the beginning of a report cannot consume the suffix of an edited number',()=>{
  const record:LinkRecord={id:'l',sourceId:'s',sourcePath:'/data.csv',targetId:'t',targetPath:null,
    range:{column:'cost'},divisor:4,previous:'225',previousValues:['210'],before:'',units:'',digits:2}
  expect(replaceLinkedValue('210\r\nNotes',record,'240')).toBe('240\r\nNotes')
  for(const text of ['1210','1225','-225','210.5','210\n210','210\n225'])
    expect(replaceLinkedValue(text,record,'240')).toBeUndefined()
  expect(replaceLinkedValue('',{...record,previous:''},'240')).toBeUndefined()
  expect(replaceLinkedValue('225',{...record,previousValues:['']},'240')).toBeUndefined()
  const surrounded={...record,before:'Cost ',after:' USD'}
  expect(replaceLinkedValue('Cost 210 USD and Cost 225 USD',surrounded,'240')).toBeUndefined()
})


const reportPath = '/report.md'
const reportIdentity = 'a'.repeat(64)

function reportLink(id: string, text: string, value: string, rightContext = false): LinkRecord {
  const from = text.indexOf(value)
  const to = from + value.length
  expect(from).toBeGreaterThanOrEqual(0)
  expect(text.lastIndexOf(value)).toBe(from)
  return {
    id, sourceId: `source-${id}`, sourcePath: `/${id}.csv`, targetId: 'report',
    targetPath: reportPath, targetIdentity: reportIdentity, range: {column:'cost'}, divisor:1,
    previous:value, before:text.slice(Math.max(0,from-64),from),
    ...(rightContext ? {after:text.slice(to,to+64)} : {}), units:'', digits:2,
  }
}

function refreshReport(items: LinkRecord[], text: string, id: string, value: string) {
  const record = items.find(item=>item.id===id)!
  const anchor = findLinkedValue(text,record)!
  expect(anchor).toBeDefined()
  return {
    items:updateLinkedAnchors(items,record,{...record,previous:value},text,anchor),
    text:text.slice(0,anchor.from)+value+text.slice(anchor.to),
  }
}

function expectReportValues(items: LinkRecord[], text:string, values:string[]) {
  expect(items.map(item=>findLinkedValue(text,item))).toEqual(values.map(value=>({
    value, from:text.indexOf(value), to:text.indexOf(value)+value.length,
  })))
}

test('approved neighboring refreshes keep three separately linked values through length changes and report Undo/Redo',()=>{
  const text='Trips\n\n840\n\n210\n\n70'
  const items=[reportLink('total',text,'840',true),reportLink('share',text,'210',true),reportLink('other',text,'70')]
  const first=refreshReport(items,text,'total','1200')
  expect(first.text).toBe('Trips\n\n1200\n\n210\n\n70')
  expectReportValues(first.items,first.text,['1200','210','70'])
  const second=refreshReport(first.items,first.text,'share','300')
  expect(second.text).toBe('Trips\n\n1200\n\n300\n\n70')
  expectReportValues(second.items,second.text,['1200','300','70'])
  const third=refreshReport(second.items,second.text,'other','100')
  expect(third.text).toBe('Trips\n\n1200\n\n300\n\n100')
  const restored:LinkRecord[]=JSON.parse(JSON.stringify(third.items))
  // An editor Undo/Redo replays the original report bytes; saved link records
  // remain unchanged. All affected values follow each approved report state.
  for(const [snapshot,values] of [
    [third.text,['1200','300','100']], [second.text,['1200','300','70']],
    [first.text,['1200','210','70']], [text,['840','210','70']],
    [first.text,['1200','210','70']], [second.text,['1200','300','70']],
    [third.text,['1200','300','100']],
  ] as [string,string[]][]) expectReportValues(restored,snapshot,values)
  expectReportValues(items,text,['840','210','70'])
})

test('refresh preserves an adjacent legacy left-only anchor, without mixing approved old values and new contexts',()=>{
  const text='Trips\n\n840\n\n210'
  const items=[reportLink('total',text,'840'),reportLink('share',text,'210')]
  const first=refreshReport(items,text,'total','900')
  const final=refreshReport(first.items,first.text,'share','225')
  expectReportValues(final.items,final.text,['900','225'])
  expectReportValues(final.items,text,['840','210'])
  expectReportValues(final.items,first.text,['900','210'])
  expect(findLinkedValue('Trips\n\n840\n\n225',final.items[1])).toBeUndefined()
  expect(findLinkedValue('Trips\n\n900\n\n217',final.items[1])).toBeUndefined()
  expect(findLinkedValue('Trips\n\n900\n\n1225',final.items[1])).toBeUndefined()
})

test('refresh updates only verified neighbors on the same physical report or same unsaved tab',()=>{
  const text='Trips\n\n840\n\n210'
  const total=reportLink('total',text,'840')
  const share=reportLink('share',text,'210')
  const same={...share,targetId:'reopened-report'}
  const otherPath={...share,id:'otherPath',targetPath:'/other.md'}
  const otherIdentity={...share,id:'otherIdentity',targetIdentity:'b'.repeat(64)}
  const unverified={...share,id:'legacySaved',targetIdentity:undefined}
  const result=refreshReport([total,same,otherPath,otherIdentity,unverified],text,'total','900')
  expectReportValues(result.items.slice(0,2),result.text,['900','210'])
  expect(result.items.slice(2)).toEqual([otherPath,otherIdentity,unverified])

  const draftTotal={...total,targetPath:null,targetIdentity:undefined}
  const draftShare={...share,targetPath:null,targetIdentity:undefined}
  const anotherDraft={...draftShare,id:'otherDraft',targetId:'other-report'}
  const draft=refreshReport([draftTotal,draftShare,anotherDraft],text,'total','900')
  expectReportValues(draft.items.slice(0,2),draft.text,['900','210'])
  expect(draft.items[2]).toEqual(anotherDraft)
})

test('refresh refuses overlap and ambiguous or newly resolved neighbors, and preserves an already hand-edited neighbor',()=>{
  const text='Trips\n\n840\n\n210'
  const total=reportLink('total',text,'840')
  const share=reportLink('share',text,'210')
  const overlap={...total,id:'overlap',previous:'40',before:'Trips\n\n8'}
  expect(()=>refreshReport([total,overlap],text,'total','900')).toThrow()
  const ambiguous={...share,previousAnchors:[{before:'Other: ',value:'210'}]}
  expect(()=>refreshReport([total,ambiguous],text+'\nOther: 210','total','900')).toThrow()
  const newlyResolved=reportLink('share','Trips\n\n900\n\n210','210')
  expect(()=>refreshReport([total,newlyResolved],text,'total','900')).toThrow()
  const edited=text.replace('210','211')
  const accepted=refreshReport([total,share],edited,'total','900')
  expect(accepted.items[1]).toEqual(share)
  expect(findLinkedValue(accepted.text,accepted.items[1])).toBeUndefined()
})

test('Relink uses the explicitly selected value and remaps verified neighbors in the newly bound report',()=>{
  const text='Trips\n\n777\n\n210'
  const old=reportLink('total','Trips\n\n840\n\n210','840')
  const newIdentity='c'.repeat(64)
  const share={...reportLink('share',text,'210'),targetIdentity:newIdentity}
  const oldShare={...share,id:'oldShare',targetIdentity:reportIdentity}
  const from=text.indexOf('777')
  const anchor={from,to:from+3,value:'777'}
  const updated={...old,targetIdentity:newIdentity,sourcePath:'/new-source.csv',previous:'900',
    before:text.slice(0,from),after:text.slice(anchor.to)}
  const records=updateLinkedAnchors([old,share,oldShare],old,updated,text,anchor,true)
  expect(records[0]).toMatchObject({sourcePath:'/new-source.csv',targetIdentity:newIdentity,previous:'900'})
  expectReportValues(records.slice(0,2),'Trips\n\n900\n\n210',['900','210'])
  expectReportValues(records.slice(0,2),text,['777','210'])
  expect(records[2]).toEqual(oldShare)
})


test('legacy approved values migrate with their original context when a neighbor changes',()=>{
  const text='Trips\n\n840\n\n210'
  const total=reportLink('total',text,'840')
  const share={...reportLink('share',text,'210'),previousValues:['205']}
  const result=refreshReport([total,share],text,'total','900')
  expect(findLinkedValue('Trips\n\n840\n\n205',result.items[1])?.value).toBe('205')
  expect(findLinkedValue('Trips\n\n900\n\n205',result.items[1])).toBeUndefined()
  expectReportValues(result.items,result.text,['900','210'])
})

test('neighbor contexts intersecting only the edge of a changed value stay usable',()=>{
  const text='840\n'+'x'.repeat(60)+'\n\n210'
  const items=[reportLink('total',text,'840',true),reportLink('share',text,'210')]
  expect(items[0].after).toHaveLength(64)
  expect(items[1].before).toHaveLength(64)
  expect(items[1].before).toMatch(/^0\n/)
  const first=refreshReport(items,text,'total','9001')
  const second=refreshReport(first.items,first.text,'share','3250')
  expectReportValues(second.items,second.text,['9001','3250'])
  expectReportValues(second.items,first.text,['9001','210'])
  expectReportValues(second.items,text,['840','210'])
})

test('anchor history remains bounded while retaining the immediately preceding approved context',()=>{
  const text='Trips\n\n840\n\n210'
  const total=reportLink('total',text,'840')
  const share={...reportLink('share',text,'210'),previousAnchors:Array.from({length:MAX_PREVIOUS_ANCHORS},
    (_,index)=>({before:`Approved ${index}\nShare `,value:'210'}))}
  const result=refreshReport([total,share],text,'total','900')
  expect(result.items[1].previousAnchors!.length).toBe(MAX_PREVIOUS_ANCHORS)
  expectReportValues(result.items,result.text,['900','210'])
  expectReportValues(result.items,text,['840','210'])
})

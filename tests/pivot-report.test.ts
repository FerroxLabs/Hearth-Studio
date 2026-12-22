import {createHash} from 'node:crypto'
import {expect,it} from 'vitest'
import {pivotReportDigest,pivotReportParagraph,updatePivotReport,type PivotReportReceipt,type PivotReportValues} from '../src/data/pivot-report'

const basename='Expenses.csv'
const first:PivotReportValues={period:'2026-02',amount:40000,count:3,totalCount:5,unit:'USD',when:'2026-12-20T04:00:00.000Z'}
const next:PivotReportValues={...first,amount:41500,count:4,totalCount:6,when:'2026-12-20T05:00:00.000Z'}
const paragraph=pivotReportParagraph(basename,first)
const expected=pivotReportParagraph(basename,next)
const digest=createHash('sha256').update(paragraph).digest('hex')
const receipt:PivotReportReceipt={...first,digest,sourceHash:'a'.repeat(64),revision:1}
const update=(text:string)=>updatePivotReport(text,basename,receipt,next)

it('generates a canonical dated currency summary with full scope and exact digest',async()=>{
  expect(paragraph).toBe('Period 2026-02 sum: 400 USD from Expenses.csv; 3 contributing records out of 5 records (full-table scope). Computed 2026-12-20T04:00:00.000Z.')
  expect(await pivotReportDigest(paragraph)).toBe(digest)
  expect(pivotReportParagraph(basename,{...first,amount:-105})).toContain('-1.05 USD')
  expect(()=>pivotReportParagraph('/private/Expenses.csv',first)).toThrow()
  expect(()=>pivotReportParagraph(basename,{...first,count:6})).toThrow()
})

it('replaces only the exact approved paragraph while preserving mixed line endings, unrelated values and protected text',async()=>{
  const text='---\r\nowner: Ava\r\n---\r\n\r\n# Trips\n\n400\r\n\r\n'+paragraph+'\n\n400 USD is the cap.\r\n'
  expect(await update(text)).toBe(text.replace(paragraph,expected))
})

it('refuses missing, altered, partial, protected, and ambiguous matches, including protected duplicates',async()=>{
  for(const text of ['400 USD',paragraph.replace('400 USD','401 USD'),paragraph+' extra',
    'Context\n'+paragraph, '    '+paragraph, '> '+paragraph, '- '+paragraph,
    '---\n'+paragraph+'\n---\n', '```\n'+paragraph+'\n```', '<!--\n'+paragraph+'\n-->',
    paragraph+'\n\n'+paragraph, paragraph+'\n\n~~~\n'+paragraph+'\n~~~',
    paragraph+'\n\n> '+paragraph]){
    await expect(update(text)).rejects.toThrow(/match|summary|paragraph/i)
  }
})

it('does not authorize a different period, currency, basename or receipt digest',async()=>{
  await expect(updatePivotReport(paragraph,basename,{...receipt,digest:'f'.repeat(64)},next)).rejects.toThrow()
  await expect(updatePivotReport(paragraph,'Other.csv',receipt,next)).rejects.toThrow()
  await expect(updatePivotReport(paragraph,basename,receipt,{...next,period:'2026-01'})).rejects.toThrow()
  await expect(updatePivotReport(paragraph,basename,receipt,{...next,unit:'EUR'})).rejects.toThrow()
})

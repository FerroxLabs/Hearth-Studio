import {it,expect} from 'vitest'
import {parseDelimited} from '../src/data/delimited'
import {profileData,profileSource} from '../src/data/explore'
for(const kind of ['csv','tsv'])it('keeps profile results with shared values and multiline '+kind,()=>{
  const text=['ID,Amount,Currency,Note','001,-12.30,USD,"hello ""word""\n🌊"','002,,USD,USD','002,,USD,USD'].join('\r\n').replaceAll(',',kind==='csv'?',':'\t')
  const table=parseDelimited(text,kind)
  expect(table.rows[0][3].value).toBe('hello "word"\n🌊')
  expect(profileSource(text,kind,{1:'number'})).toEqual(profileData(table,{1:'number'}))
})

import {gridScope,encodeRange} from '../src/data/delimited'
for(const str of ['id,value\n0001,a','id,value\r\n0001,a\r\n','id,value\r0001,b\r','id,value\n"0001","a,b"\n0002,"a\nb"\n','id,value\n'+'12,"a ""b"""\n'.repeat(2050)]){
 it('keeps the exact canonical AI range for '+str.length+' characters and sorted subsets',()=>{
   const table=parseDelimited(str,'csv')
   const rows=table.rows.map(row=>({row}))
   expect(gridScope(table,str,rows,true)).toEqual(encodeRange(table,table.rows))
   expect(gridScope(table,str,rows.reverse(),false)).toEqual(encodeRange(table,table.rows.slice().reverse()))
   expect(gridScope(table,str,[],false)).toBe('')
 })
}

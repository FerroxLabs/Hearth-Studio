import {expect,it,vi} from 'vitest'
import {encodeField, encodeRange, gridScope, parseDelimited, updateCell} from '../src/data/delimited'
import {editTable, filterPacked, packSource, restoreTable, sourceOrder, unpackTable} from '../src/data/table-transfer'
import {replaceGridCell, restoreGridCell} from '../src/data/grid-patch'
import {exportRows, serializeTable} from '../src/data/export'

for(const [kind,input] of [
  ['csv','ID,Notes,Other\r\n0001,"Hello, ""Maya""\r\n東京",🛳\n0002,Short,\r\n0003,Final,end'],
  ['tsv','ID\tNotes\tOther\n0001\t"Two\titems"\t"Hola!"\r\n0002\tShort\t\n0003\tFinal\tend'],
]){
  it('preserves all '+kind+' cells and UTF-16 source spans across transferable delivery',async()=>{
    const table=parseDelimited(input,kind)
    const packed=packSource(input,kind)
    const message=structuredClone(packed,{transfer:[packed.spans.buffer]})
    expect(packed.spans.byteLength).toBe(0)
    expect(await unpackTable(input,message)).toEqual(table)
  })
  it('restores an exact immutable '+kind+' edit, including shifted neighbors, on undo and redo',()=>{
    const table=parseDelimited(input,kind)
    for(const [i,row] of table.rows.entries()){
      for(const [c,f] of row.entries()){
        for(const value of ['','line\r\nbreak','single','東京\t,💥"Hello"']){
          const next=updateCell(input,table,f,value)
          const encoded=encodeField(value,table.delimiter,f.quoted)
          const edited=replaceGridCell(table,input,i,c,{value,from:f.from,to:f.from+encoded.length,quoted:encoded.startsWith('"')})
          expect(edited.table).toEqual(parseDelimited(next,kind))
          expect(restoreGridCell(edited.table,next,input+' ',edited.inverse)).toBeUndefined()
          const undo=restoreGridCell(edited.table,next,input,edited.inverse)!
          expect(undo.table).toEqual(parseDelimited(input,kind))
          expect(restoreGridCell(undo.table,input,next,undo.inverse)!.table).toEqual(edited.table)
          expect(table).toEqual(parseDelimited(input,kind))
        }
      }
    }
  })
}

it('reports the same invalid header, width and quotation errors in worker and editor',()=>{
  for(const text of ['', 'a,a','a','a,b\n1','a,b\n1,2,3','a,b\n"bad','a,b\n1\n"bad','a,b\n1,2"']){
    let message=''
    try{parseDelimited(text,'csv')}catch(error){message=(error as Error).message}
    expect(message).not.toBe('')
    expect(()=>packSource(text,'csv')).toThrow(message)
  }
})
it('discards a cancelled large grid during reconstruction',async()=>{
  const text='id,amount\n'+'001,10\n'.repeat(50000)
  const packed=packSource(text,'csv')
  const clock=vi.spyOn(performance,'now').mockReturnValueOnce(0).mockReturnValue(100)
  try{expect(await unpackTable(text,packed,()=>true)).toBeUndefined()}
  finally{clock.mockRestore()}
})

it('reads only the requested page and keeps an unquoted whole-table scope without decoding hidden cells',async()=>{
  const text='id,amount\n'+'001,10\n'.repeat(50000)
  const packed=packSource(text,'csv')
  expect(packed.spans.byteLength).toBe(packed.spans.buffer.byteLength)
  let reads=0
  const spans=new Proxy(packed.spans,{get(target,key){
    if(typeof key==='string' && /^\d+$/.test(key))reads++
    return Reflect.get(target,key,target)
  }})
  const table=(await unpackTable(text,{...packed,spans}))!
  const view=sourceOrder(table)
  expect(view.length).toBe(50000)
  expect(gridScope(table,text,view,true)).toBe(text.slice(0,-1))
  expect(view.slice(49900).map(entry=>entry.row[0].value)).toEqual(Array(100).fill('001'))
  expect(reads).toBe(101*2*2)
})

for(const kind of ['csv','tsv'])it('preserves lazy '+kind+' snapshots across edits, Undo, Redo, selection and export',async()=>{
  const delimiter=kind==='csv'?',':'\t'
  const input=['ID,Amount,Note',...Array.from({length:11000},(_,i)=>i+',10,"hello ""Maya""\n🌊"')].join('\r\n').replaceAll(',',delimiter)
  const table=(await unpackTable(input,packSource(input,kind)))!
  const visible=sourceOrder(table)
  const snapshot={table,visible,selected:[10999,1],name:'measure',ordering:'source',filter:'',revision:0,eol:'\r\n'}
  for(const [row,value] of [[0,'a"b\n東京'],[5000,'44'],[10999,'']] as const){
    const field=table.rows[row][1]
    const next=updateCell(input,table,field,value)
    const encoded=encodeField(value,delimiter)
    const edited=editTable(table,input,next,row,1,{from:field.from,to:field.from+encoded.length,value,quoted:encoded.startsWith('"')})
    const expected=parseDelimited(next,kind)
    for(const i of [row,Math.min(10999,row+1),10999])expect(edited.table.rows[i]).toEqual(expected.rows[i])
    expect(restoreTable(edited.table,next,input+' ',edited.inverse)).toBeUndefined()
    const undo=restoreTable(edited.table,next,input,edited.inverse)!
    expect(undo.table.rows[row]).toEqual(table.rows[row])
    expect(undo.table.rows.at(-1)).toEqual(table.rows.at(-1))
    const redo=restoreTable(undo.table,input,next,undo.inverse)!
    expect(redo.table.rows[row]).toEqual(expected.rows[row])
  }
  expect(exportRows(snapshot,'selected').map(entry=>entry.index)).toEqual([1,10999])
  expect(serializeTable(snapshot,exportRows(snapshot,'full'),[0,1,2],kind==='csv'?'csv':'tsv',false)).toBe(input)
  expect(gridScope(table,input,visible,true)).toBe(encodeRange(table,table.rows))
})

for(const kind of ['csv','tsv'] as const)it('matches decoded '+kind+' filters, scope and exports without caching hidden rows',async()=>{
  const delimiter=kind==='csv'?',':'\t'
  const input='ID,Group,Note\r\n'+Array.from({length:11000},(_,i)=>
    'R'+i+','+(i%4===0?'West':'East')+','+(i%2?'memo':'')+['\n','\r','\r\n'][i%3]
  ).join('')
  const text=input.replaceAll(',',delimiter)
  const table=(await unpackTable(text,packSource(text,kind)))!
  const decoded=parseDelimited(text,kind)
  expect(filterPacked(decoded,'west')).toBeUndefined()
  for(const needle of ['',delimiter,'t'+delimiter+'m','t\nr','t\rr','"','é'])
    expect(filterPacked(table,needle)).toBeUndefined()
  for(const term of ['west','r','absent','group']){
    const result=filterPacked(table,term)!
    const expected=decoded.rows.map((row,index)=>({row,index}))
      .filter(entry=>entry.row.some(f=>f.value.toLowerCase().includes(term)))
    expect(result.sourceRows).toEqual(expected.map(e=>e.index+1))
    expect(result.scope).toBe(gridScope(decoded,text,expected,false))
    expect(result.visible.length).toBe(expected.length)
    if(term==='west'){
      expect(Object.getOwnPropertyDescriptor(table.rows,'10996')?.value).toBeUndefined()
      expect(result.visible.slice(0,2)).toEqual(expected.slice(0,2))
      expect(Object.getOwnPropertyDescriptor(table.rows,'10996')?.value).toBeUndefined()
      const snapshot={table,visible:result.visible,selected:[10996,1,4],name:'Filtered',ordering:'source',filter:term,revision:0,eol:'\r\n'}
      expect(exportRows(snapshot,'selected').map(e=>e.index)).toEqual([4,10996])
      expect(serializeTable(snapshot,exportRows(snapshot,'view'),[0,1,2],kind,false))
        .toBe(serializeTable(snapshot,expected,[0,1,2],kind,false))
    }
  }
  const old=table.rows[1][1]
  const next=updateCell(text,table,old,'West')
  const edit=editTable(table,text,next,1,1,{...old,value:'West'})
  expect(filterPacked(edit.table,'west')!.sourceRows.slice(0,3)).toEqual([1,2,5])
  expect(filterPacked(table,'west')!.sourceRows.slice(0,3)).toEqual([1,5,9])
  const undo=restoreTable(edit.table,next,text,edit.inverse)!
  expect(filterPacked(undo.table,'west')!.scope).toBe(filterPacked(table,'west')!.scope)
})

it('keeps non-ASCII and quoted packed inputs on the decoded filter path',async()=>{
  for(const first of ['\uFEFFID,Note\n1,plain','ID,Note\n1,İstanbul','ID,Note\n1,"a,b\n""hello"""']){
    const text=first+'\n'+'2,plain\n'.repeat(16400)
    const table=(await unpackTable(text,packSource(text,'csv')))!
    expect(filterPacked(table,'plain')).toBeUndefined()
  }
})

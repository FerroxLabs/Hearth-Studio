import {expect,it,vi} from 'vitest'
import {closedTab,reopenTab} from '../src/closed-tabs'
import type {Doc} from '../src/shell-types'

const path='/synthetic/Trips.csv'
const disk={path,text:'x'.repeat(1024*1024+1),token:'same',encoding:'utf8'}
const tab:Doc={...disk,id:'a',name:'Trips.csv',kind:'csv',mode:'Chart',saved:disk.text,status:'Saved',revision:3,savedRevision:3,undo:['prior'],redo:[]}

it('stores only a file reference for a clean large tab and validates it before reopening',async()=>{
  const snapshot=vi.fn((doc:Doc)=>doc)
  const entry=closedTab(tab,snapshot)
  expect(snapshot).not.toHaveBeenCalled()
  expect(JSON.stringify(entry).length).toBeLessThan(512)
  expect(await reopenTab(entry,async()=>disk)).toEqual({...tab,undo:[]})
  for(const change of [{token:'other'},{path:'replacement.csv'},{encoding:'utf16le'}])
    await expect(reopenTab(entry,async()=>({...disk,...change}))).rejects.toThrow('changed on disk')
  await expect(reopenTab(entry,async()=>{throw Error('missing')})).rejects.toThrow('location and permissions')
})

it('does not discard small-file history or uncommitted text',async()=>{
  for(const item of [{...tab,text:'small',saved:'small'}, {...tab,text:'changed'}, {...tab,status:'Recovered'}]){
    const entry=closedTab(item,value=>structuredClone(value))
    const read=vi.fn()
    expect(await reopenTab(entry,read)).toEqual(item)
    expect(read).not.toHaveBeenCalled()
  }
})

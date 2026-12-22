// H13 incident. Reconstruct the synthetic input without needing a user's profile.
const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs/promises')
const path=require('node:path')
const {createStudioAccess}=require('../electron/studio-access.cjs')
const {setTimeout:delay}=require('node:timers/promises')
const csv=`Category,Amount,Currency,Receipt
Travel,125.50,USD,H-001
Meals,34.75,USD,H-002
Supplies,44.00,USD,H-003
Venue,226.00,USD,H-004
Travel,103.25,USD,H-005
Meals,21.00,USD,H-006
Supplies,39.99,USD,H-007
Venue,312.00,USD,H-008
Travel,120.00,USD,H-009
Meals,28.50,USD,H-010
Supplies,38.00,USD,H-011
Venue,199.00,USD,H-012
Travel,73.00,USD,H-013
Meals,14.75,USD,H-014
Supplies,51.00,USD,H-015
Venue,233.25,USD,H-016
Travel,48.00,USD,H-017
Venue,62.50,USD,H-020
`
async function setup(t){
  const tmp=await fs.mkdtemp(path.resolve('.test-harbor-'))
  t.after(()=>fs.rm(tmp,{recursive:true,force:true}))
  const profile=path.join(tmp,'Profile'),root=path.join(tmp,'Reports')
  await fs.mkdir(profile);await fs.mkdir(root)
  const map=new Map()
  const access=createStudioAccess({profile,isOpen:()=>false,confirm:async()=>true,pick:async()=>root,
    records:{load:async k=>map.get(k)??null,store:async(k,v)=>map.set(k,v)}})
  await access.restore()
  access.attach({id:'peer',name:'Sample',studio:{configId:'local',fingerprint:'test'}})
  const {id:folder}=await access.api(()=>{}).pickStudioFolder()
  await access.api(()=>{}).authorizeStudio('peer',{mode:'full',folderIds:[folder],remember:false,reconnect:false})
  const table={folder,path:'Costs.csv'}
  const write=text=>fs.writeFile(path.join(root,table.path),text)
  await write(csv)
  const call=(tool,input)=>access.run('peer','studio_'+tool,input,()=>{})
  async function finish(operationId){
    for(let i=0;i<100;i++){
      const r=await call('operation',{operationId})
      if(r.status!=='running')return r
      await delay(100)
    }
    assert.fail('No terminal receipt')
  }
  return {root,table,write,call,finish}
}
test('Example CSV, unpinned headers, pinned IDs, grouped chart file and duplicate check',async t=>{
  const {root,table,call,finish}=await setup(t)
  if(process.env.HARBOR_INPUT)assert.equal(await fs.readFile(process.env.HARBOR_INPUT,'utf8'),csv)
  const {revision,data}=await call('describe_table',table)
  assert.deepEqual(data.columns.map(c=>c.id),['c1','c2','c3','c4'])
  for(const [measure,group,receipt,base] of [['Amount','Category','Receipt',table],['c2','c1','c4',{...table,revision}]]){
    const stats=(await call('summarize_distribution',{...base,measure})).data
    assert.equal(Number(stats.total),1774.49)
    assert.equal(Number(stats.median),56.75)
    const totals=(await call('aggregate_rows',{...base,measure,group})).data
    assert.deepEqual(Object.fromEntries(totals.series.map(s=>[s.label,s.value])),{Travel:469.75,Meals:99,Supplies:172.99,Venue:1032.75})
    assert.equal((await call('find_duplicate_keys',{...base,columns:[receipt]})).data.duplicateGroups,0)
    assert.equal((await call('select_rows',{...base,filter:{column:group,operator:'equals',value:'Venue'},sort:{column:measure,direction:'ascending'}})).data.total,5)
  }
  const chart={...table,revision,measure:'amount',group:'Category'}
  const svg=(await call('preview_chart',chart)).data.svg
  await call('apply',{folder:table.folder,operationId:'chart',changes:[{kind:'chart',path:'Costs.svg',chart}]})
  assert.equal((await finish('chart')).status,'completed')
  assert.equal(await fs.readFile(path.join(root,'Costs.svg'),'utf8'),svg)
  if(process.env.HARBOR_SVG)await fs.writeFile(process.env.HARBOR_SVG,svg,{flag:'wx'})
})
test('missing, ambiguous and conflicting references refuse instead of guessing',async t=>{
  const {table,call,write}=await setup(t)
  const sum=measure=>call('summarize_distribution',{...table,measure})
  await assert.rejects(sum('nope'),/Unknown column.*studio_describe_table/)
  await write('Amount,AMOUNT\n10,90')
  await assert.rejects(sum('Amount'),/Ambiguous column/)
  await write('Name,c1\n10,90')
  await assert.rejects(sum('c1'),/Ambiguous column/)
  await write('Name,Amount,Currency\nx,10,USD\ny,90,EUR')
  await assert.rejects(call('aggregate_rows',{...table,measure:'Amount'}),/numeric|unit/i)
  await assert.rejects(call('apply',{folder:table.folder,operationId:'svg',changes:[{path:'Costs.svg',kind:'write',text:'raw'}]}),/kind chart/)
})
test('same calculation via ID replaces earlier header-based evidence only after recalculation',async t=>{
  const {table,call,write,finish}=await setup(t)
  await call('summarize_distribution',{...table,measure:'Amount'})
  await write(csv.replace('103.25','87.50'))
  const stats=await call('summarize_distribution',{...table,measure:'c2'})
  assert.equal(Number(stats.data.total),1758.74)
  await call('apply',{folder:table.folder,operationId:'update',changes:[{kind:'write',path:'New.md',text:String(stats.data.total)}]})
  assert.equal((await finish('update')).status,'completed')
})

// M3 adds bounded read-side operations. Writes still use the original review paths.
const {setTimeout:pause}=require('node:timers/promises')
const docs=require('./agent-m3-doc.cjs')
const data=require('./agent-m3-data.cjs')
const {validate}=require('./agent-m2.cjs')
const id={type:'string',minLength:1,maxLength:128}
const tool=(name,description,properties,required=Object.keys(properties))=>({
  name,description,inputSchema:{type:'object',properties,required,additionalProperties:false}
})
const tools=[...docs.tools,...data.tools,
  tool('build_evidence_report','Preview a Markdown brief with literal matches, source revisions and UTF-16 citations from up to eight readable passages.',{
    grantIds:{type:'array',items:id,minItems:1,maxItems:8},query:{type:'string',minLength:1,maxLength:256}
  }),
  tool('build_table_report','Preview Markdown totals, distribution and optional segment breakdown from readable, calculation-approved rows. No save.',{
    grantId:id,measure:id,group:id
  },['grantId','measure']),
  tool('wait_for_review','Wait for your own review receipt (up to 20 seconds). A queued or committing status is not a completed change.',{
    operationId:id,timeoutMs:{type:'integer',minimum:100,maximum:20000}
  },['operationId'])
]
const scope=()=>Error('M3_SCOPE: No active grant for this operation.')
const invalid=()=>Error('M3_INPUT: Check the operation arguments.')
const limit=()=>Error('M3_LIMIT: Narrow the selection or request.')
const plain=text=>String(text).replace(/[\r\n\t]+/g,' ').replace(/[\\`*_{}[\]()<>#+.!|~&-]/g,'\\$&')
function evidence(grants,query){
  const lines=['# Evidence brief','','Literal matches for **'+plain(query)+'**','']
  const sources=grants.map(g=>{
    const {matches,limited}=docs.run('find_document_citations',{query,limit:8},g)
    lines.push('## '+plain(g.name)+' · revision '+g.revision,'')
    if(!matches.length)lines.push('No exact match in this selection.')
    for(const hit of matches)lines.push('- '+plain(hit.context)+' (UTF-16 '+hit.start+'–'+hit.end+')')
    if(limited)lines.push('Further matches omitted.')
    lines.push('')
    return {grantId:g.id,revision:g.revision,matches,limited}
  })
  return {sources,markdown:lines.join('\n')}
}
function tableReport(table,input,grant){
  const stats=data.run('summarize_distribution',input,table)
  const measure=table.columns.find(c=>c.id===input.measure)
  const units=plain(stats.units??'unspecified units')
  const lines=['# '+plain(measure.label)+' report','',
    '**Total** '+stats.total+' '+units,'',
    'Mean '+stats.mean+' · Median '+stats.median+' · Range '+stats.min+' to '+stats.max,'',
    'Based on '+stats.coverage+' approved rows from '+plain(grant.name)+' · revision '+grant.revision+'.','',stats.meanRounding]
  if(input.group){
    const {segments}=data.run('compare_segments',input,table)
    lines.push('','## By '+plain(table.columns.find(c=>c.id===input.group).label),'')
    for(const segment of segments)lines.push('- '+plain(segment.values[0]||'(blank)')+' — '+segment.total+' '+units+' ('+segment.count+' rows)')
  }
  return {...stats,grantId:grant.id,revision:grant.revision,markdown:lines.join('\n')}
}
async function run(name,input,{access,receipt}){
  const spec=tools.find(t=>t.name===name)
  if(!spec||!validate(spec.inputSchema,input)||Buffer.byteLength(JSON.stringify(input))>8192)throw invalid()
  if(name==='wait_for_review'){
    const end=performance.now()+(input.timeoutMs??10000)
    for(;;){
      const r=receipt(input.operationId)
      if(!r)throw scope()
      const remaining=end-performance.now()
      if(!['queued','committing'].includes(r.status)||remaining<=0)
        return {operationId:input.operationId,status:r.status,...(r.revisionAllowed?{revision:r.revision}:{})}
      await pause(Math.min(150,remaining))
    }
  }
  const rows=name==='build_table_report'||data.tools.some(t=>t.name===name)
  const ids=input.grantIds??[input.grantId]
  if(new Set(ids).size!==ids.length)throw invalid()
  let size=0
  const grants=ids.map(key=>{
    const g=access(key)
    if(!g||!g.actions.includes('read')||rows!==(g.grantType==='rows')||
      (rows&&!['describe_table','aggregate_rows'].every(a=>g.actions.includes(a))))throw scope()
    size+=Buffer.byteLength(g.text)
    if(size>900000||g.text.length>250000)throw limit()
    return g
  })
  const [g]=grants
  let value
  if(rows){
    const table=require('./agent-data.bundle.cjs').approvedRows(g.text,g.name.toLowerCase().endsWith('.tsv')?'tsv':'csv')
    value=name==='build_table_report'?tableReport(table,input,g):data.run(name,input,table)
  }else value=name==='build_evidence_report'?evidence(grants,input.query):docs.run(name,input,g)
  if(grants.some(grant=>access(grant.id)!==grant))throw scope()
  if(Buffer.byteLength(JSON.stringify(JSON.stringify(value)))>240000)throw limit()
  return value
}
module.exports={tools,run}

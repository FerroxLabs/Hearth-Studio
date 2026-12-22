// Static catalog. Discovery must work without opening a project or pairing.
const {m2Tools}=require('./agent-m2.cjs')
const m3=require('./agent-m3.cjs')
const object=(properties,required=Object.keys(properties))=>({type:'object',properties,required,additionalProperties:false})
const text=(maxLength,minLength=1)=>({type:'string',minLength,maxLength})
const list=(items,maxItems)=>({type:'array',items,minItems:1,maxItems})
const cursor={type:'integer',minimum:0,maximum:Number.MAX_SAFE_INTEGER}
const folder=text(64),path=text(1024),revision=text(128),operationId=text(96)
const chart=object({folder,path,revision,measure:text(128),group:text(128)})
const change=object({kind:{type:'string',enum:['mkdir','write','delete','chart']},path,text:text(800000,0),revision,chart},['kind','path'])
const tools=[]
function add(name,description,props,required){
  tools.push({name,description,inputSchema:object(props,required)})
}
add('studio_status','Check connection, granted mode and folder IDs. Paths are relative to one approved folder. No separate job is needed.',{})
add('studio_list','List one directory including verified Hearth SVG charts with size and revision, up to 100 entries per page. Omit path at the root. Continue with nextCursor.',{folder,path,cursor},['folder'])
add('studio_read','Read a document, table or verified Hearth SVG chart. The returned revision can pin a report source. For another page supply nextCursor and the same revision.',{folder,path,cursor,revision},['folder','path'])
add('studio_open','Open a document or table. Success confirms that the editor activated the requested revision. Open the report to see its embedded chart.',{folder,path,revision},['folder','path'])
add('studio_read_many','Read up to 300 files. If the returned page fills, continue with nextCursor on the same list. Large single files use studio_read.',{folder,paths:list(path,300),cursor},['folder','paths'])
add('studio_apply','Submit a recoverable local batch. Put mkdir before children. Write text without a revision to create, with the current revision to replace. Delete requires revision. For a new .svg use kind chart with chart containing the input CSV/TSV folder, path, revision, measure and group. Use column IDs or unique headers for measure and group. Hearth renders the SVG. Raw SVG writes are unsupported. Verify the saved chart with studio_read and use its revision as a report source. Use a unique operationId and check studio_operation until completed. Supervised writes need local approval. Include sources with the exact input revisions for reports. Recent analyses on this connection are also checked.',{folder,operationId,changes:list(change,500),sources:list(object({folder,path,revision}),300)},['folder','operationId','changes'])
add('studio_operation','Check the outcome of a batch on this connection. Only completed means written.',{operationId})
add('studio_cancel','Request cancellation of a queued or running batch. A committed result is final.',{operationId})
const native=m2Tools(['A','B']).filter(t=>['get_outline','describe_table','select_rows','aggregate_rows','preview_chart'].includes(t.name))
const analyses=[...native,...m3.tools.filter(t=>t.inputSchema.properties.grantId)]
for(const t of analyses){
  const {grantId,...extra}=t.inputSchema.properties
  add('studio_'+t.name,t.description+' Use a relative file path and optionally pin the revision. For CSV/TSV use unique header names or column IDs from studio_describe_table. Use the complete file.',{folder,path,revision,...extra},
    ['folder','path',...t.inputSchema.required.filter(k=>k!=='grantId')])
}
module.exports={tools}

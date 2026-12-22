// Workspace controls are separate from the versioned business catalog.
const kinds=['draft','sources','comparison','custom'];
const schema=(properties,required=[])=>({type:'object',properties,required,additionalProperties:false});
const tools=[
  {name:'request_job',description:'Check list_shared_documents first. Request missing or changed access. Already granted calls need no request_job. Workspace pairing allows automatic creation of unsaved drafts. Comparison needs a table and editable passage.',
    inputSchema:schema({kind:{type:'string',enum:kinds}})},
  {name:'job_status',description:'Check job state. Even while idle, list_shared_documents returns scopes approved for this connection.',inputSchema:schema({})},
  {name:'end_job',description:'Cancel pending actions and rotate grant IDs. List unchanged permissions again on this connection. Keep operation IDs unique across jobs on this connection. No permissions carry over on reconnect.',
    inputSchema:schema({jobId:{type:'string',minLength:1,maxLength:64}},['jobId'])}
];
function validateBundle(kind,items,previews){
  const sources=items.filter(g=>g.grantType!=='draft');
  if(!items.length&&!previews)throw Error('Choose at least one permission.');
  if(kind==='draft'&&!items.some(g=>g.grantType==='draft'))throw Error('Allow creation of a new draft.');
  if(kind==='sources'&&!sources.length)throw Error('Choose a source.');
  if(kind==='comparison'&&(!sources.some(g=>g.grantType==='rows'&&g.actions.includes('aggregate_rows')&&g.actions.includes('read'))||
    !sources.some(g=>!g.grantType&&g.actions.includes('read')&&g.actions.includes('propose'))))
    throw Error('Choose a readable table with calculation and a readable passage with suggestions.');
}
function covers(kind,items,previews){
  try{validateBundle(kind,items,previews);return true}
  catch{return false}
}
module.exports={tools,kinds,validateBundle,covers};

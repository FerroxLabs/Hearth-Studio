const {createHash} = require('node:crypto');
const id = {type:'string',minLength:1,maxLength:128};
const text = maxLength => ({type:'string',maxLength});
const int = (minimum,maximum) => ({type:'integer',minimum,maximum});
const choice = (...values) => ({enum:values});
const list = (items,minItems,maxItems) => ({type:'array',items,minItems,maxItems});
const object = (properties,required=Object.keys(properties)) => ({type:'object',properties,required,additionalProperties:false});
const grantId = {grantId:id}, opId = {operationId:id};
const filter = object({column:id,operator:choice('equals','less','greater','blank'),value:text(512)},['column','operator']);
const definitions = {
  A:{
    get_operation_status:object(opId), get_outline:object(grantId),
    search_shared:object({grantIds:list(id,1,8),query:{...text(256),minLength:1},limit:int(1,50)},['grantIds','query']),
    get_connections:object({grantIds:list(id,1,8),root:id,depth:int(1,2)},['grantIds','root']),
    compare_shared:object({left:id,right:id}),
  },
  B:{
    describe_table:object(grantId),
    select_rows:object({...grantId,offset:int(0,5000),limit:int(1,100),filter,
      sort:object({column:id,direction:choice('ascending','descending')})},['grantId']),
    aggregate_rows:object({...grantId,measure:id,group:id},['grantId']),
    preview_chart:object({...grantId,measure:id,group:id}),
    propose_patch:object({...grantId,...opId,revision:int(0,Number.MAX_SAFE_INTEGER),changes:list(
      object({start:int(0,Number.MAX_SAFE_INTEGER),end:int(0,Number.MAX_SAFE_INTEGER),expected:text(100000),replacement:text(100000)}),1,25)}),
  },
  C:{
    preview_import:object({previewId:id}),
    prepare_export:object({...grantId,...opId,format:choice('html','pdf','docx')}),
    cancel_operation:object(opId),
  },
};
const descriptions = {
  get_operation_status:'Read the status of your own current operation.',
  get_outline:'Read headings within one approved snapshot.',
  search_shared:'Find literal matches in approved snapshots.',
  get_connections:'Follow links between approved snapshots.',
  compare_shared:'Compare two approved snapshots.',
  describe_table:'Profile approved table cells only.',
  select_rows:'Filter, order and page approved rows.',
  aggregate_rows:'Compute local totals from approved rows.',
  preview_chart:'Prepare a chart preview from approved values.',
  propose_patch:'Request review of one bounded change set.',
  preview_import:'Read the preview the user prepared in Hearth.',
  prepare_export:'Request an in-app export preview.',
  cancel_operation:'Cancel a pending operation you started.',
};
const unavailable = () => Error('M2_UNAVAILABLE: This operation is not available.');
const forbidden = () => Error('M2_SCOPE: No active grant for this operation.');
const invalid = () => Error('M2_INPUT: Check the operation arguments.');
function validate(schema,value) {
  if (schema.enum) return schema.enum.includes(value);
  switch(schema.type) {
    case 'object': return !!value && typeof value === 'object' && !Array.isArray(value) &&
      schema.required.every(key => Object.hasOwn(value,key)) &&
      Object.keys(value).every(key => Object.hasOwn(schema.properties,key) && validate(schema.properties[key],value[key]));
    case 'string': return typeof value === 'string' && value.length >= (schema.minLength ?? 0) && value.length <= schema.maxLength;
    case 'integer': return Number.isSafeInteger(value) && value >= schema.minimum && value <= schema.maximum;
    case 'array': return Array.isArray(value) && value.length >= schema.minItems && value.length <= schema.maxItems &&
      value.every(item => validate(schema.items,item));
    default:return false;
  }
}
function m2Tools(enabled = []) {
  return [...new Set(enabled)].filter(wave=>Object.hasOwn(definitions,wave)).flatMap(wave =>
    Object.keys(definitions[wave]).map(name => ({ name, description:descriptions[name], inputSchema:structuredClone(definitions[wave][name]) })));
}
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const anchor = (grant,start,end) => ({
  grantId:grant.id,revision:grant.revision,start:grant.start + start,end:grant.start + end,
  anchor:digest([grant.client,grant.id,grant.revision,grant.start + start,grant.start + end]),
});
const splits = (value,index) => index > 0 && /[\uD800-\uDBFF]/.test(value.charAt(index-1)) && /[\uDC00-\uDFFF]/.test(value.charAt(index));
function bounds(value,start,end) {
  return [splits(value,start) ? start-1 : start,splits(value,end) ? end+1 : end];
}

function outline(access) {
  const headings = [];
  let fence = '';
  for (const match of access.text.matchAll(/^.*$/gm)) {
    const [line] = match;
    const marker = line.match(/^ {0,3}([\x60]{3,}|~{3,})(.*)$/);
    if (marker) {
      if (!fence) fence = marker[1];
      else if (marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = '';
      continue;
    }
    if (fence) continue;
    const heading = line.match(/^ {0,3}(#{1,6})[ \t]+(.+)$/);
    if (heading && heading[2].length <= 512) headings.push({
      level:heading[1].length,title:heading[2],...anchor(access,match.index,match.index+line.length),
    });
    if (headings.length >= 100) break;
  }
  return {headings,limited:headings.length===100};
}

function search(snapshots,query,limit) {
  const matches = [];
  outer: for (const access of snapshots) {
    for (let from = 0; from < access.text.length;) {
      const at = access.text.indexOf(query,from);
      if (at < 0) break;
      const end = at + query.length;
      from = end;
      if (splits(access.text,at) || splits(access.text,end)) continue;
      const [left,right] = bounds(access.text,Math.max(0,at-40),Math.min(access.text.length,end+40));
      matches.push({...anchor(access,at,end),snippet:access.text.slice(left,right)});
      if (matches.length >= limit) break outer;
    }
  }
  return {matches,coverage:snapshots.map(access=>({grantId:access.id,revision:access.revision,characters:access.text.length})),limited:matches.length===limit};
}

function compare(left,right) {
  let start = 0, a = left.text.length, b = right.text.length;
  while (start < a && start < b && left.text[start] === right.text[start]) start++;
  if (start === a && start === b) return {identical:true,changes:[]};
  while (a > start && b > start && left.text[a-1] === right.text[b-1]) { a--; b--; }
  const [x,y] = bounds(left.text,start,a), [p,q] = bounds(right.text,start,b);
  return {identical:false,changes:[{left:anchor(left,x,y),right:anchor(right,p,q)}]};
}

function connections(supplied,eligible,input) {
  if (!Array.isArray(supplied) || supplied.length > 400) throw unavailable();
  const edges = [];
  let frontier = new Set([input.root]);
  const visited = new Set();
  for (let hop = 0; hop < (input.depth ?? 1); hop++) {
    const next = new Set();
    for (const edge of supplied) {
      if (!edge || visited.has(edge) || (!frontier.has(edge.from) && !frontier.has(edge.to))) continue;
      const from = eligible.get(edge.from), to = eligible.get(edge.to);
      if (!from || !to || !['link','embed'].includes(edge.kind) || !Number.isSafeInteger(edge.start) ||
          !Number.isSafeInteger(edge.end) || edge.start < from.start || edge.end > from.end || edge.end <= edge.start ||
          typeof edge.evidence !== 'string' || edge.evidence.length > 512) continue;
      const start = edge.start-from.start, end = edge.end-from.start;
      if (splits(from.text,start) || splits(from.text,end) || from.text.slice(start,end) !== edge.evidence) continue;
      visited.add(edge);
      edges.push({from:from.id,to:to.id,kind:edge.kind,evidence:edge.evidence,...anchor(from,start,end)});
      next.add(from.id); next.add(to.id);
      if (edges.length === 50) return {edges,limited:true};
    }
    frontier = next;
  }
  return {edges,limited:false};
}

function projectTable(value, access) {
  if (!value || value.client !== access.client || value.grantId !== access.id || value.revision !== access.revision) throw unavailable();
  if (!Array.isArray(value.columns) || value.columns.length < 1 || value.columns.length > 32 ||
      !Array.isArray(value.rows) || value.rows.length > 5000 || value.columns.length * value.rows.length > 80000) throw invalid();
  const columns = value.columns.map(column => {
    if (!column || !validate(id,column.id) || !validate(text(200),column.label) ||
        !['text','number','date'].includes(column.type)) throw invalid();
    return {id:column.id,label:column.label,type:column.type,...(column.measureComplete === true ? {measureComplete:true} : {})};
  });
  if (new Set(columns.map(column => column.id)).size !== columns.length) throw invalid();
  const rows = value.rows.map(row => {
    if (!row || !validate(id,row.id) || !Array.isArray(row.cells) || row.cells.length !== columns.length ||
        row.cells.some(cell => typeof cell !== 'string' || cell.length > 2048)) throw invalid();
    return {id:row.id,cells:[...row.cells]};
  });
  if (new Set(rows.map(row => row.id)).size !== rows.length || Buffer.byteLength(JSON.stringify(rows)) > 750000) throw invalid();
  return {columns,rows};
}

function scalar(raw,type) {
  const value = raw.trim();
  if (!value) return;
  if (type === 'text') return raw;
  if (type === 'number') {
    if (!/^[+-]?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value)) return;
    const parsed = Number(value);
    if (Number.isFinite(parsed) && Math.abs(parsed) <= Number.MAX_SAFE_INTEGER) return parsed;
  }
  if (type === 'date' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const date = Date.parse(value);
    if (Number.isFinite(date) && new Date(date).toISOString().slice(0,10) === value) return value;
  }
}
function columnIndex(table,id) {
  const index = table.columns.findIndex(column => column.id === id);
  if (index < 0) throw invalid();
  return index;
}
function selectRows(table,input,access) {
  let rows = table.rows;
  if (input.filter) {
    const {column,operator,value} = input.filter;
    const index = columnIndex(table,column);
    const type = table.columns[index].type;
    if (operator === 'blank') rows = rows.filter(row=>!row.cells[index].trim());
    else {
      const target = scalar(value ?? '',type);
      if (target === undefined) throw invalid();
      rows = rows.filter(row=>{
        const actual = scalar(row.cells[index],type);
        return actual !== undefined && (operator === 'equals' ? actual === target : operator === 'less' ? actual < target : actual > target);
      });
    }
  }
  if (input.sort) {
    const index = columnIndex(table,input.sort.column);
    const type = table.columns[index].type, direction = input.sort.direction === 'ascending' ? 1 : -1;
    rows = rows.map(row=>({row,value:scalar(row.cells[index],type)})).sort((a,b)=>{
      if (a.value === undefined) return b.value === undefined ? 0 : 1;
      if (b.value === undefined) return -1;
      return direction * (a.value < b.value ? -1 : a.value > b.value ? 1 : 0);
    }).map(entry=>entry.row);
  }
  const offset = input.offset ?? 0, limit = input.limit ?? 50;
  return {resultId:digest([access.client,access.id,access.revision,input.filter ?? null,input.sort ?? null,table]),
    columns:table.columns,rows:rows.slice(offset,offset+limit),total:rows.length,coverage:table.rows.length,
    nextOffset:offset+limit<rows.length ? offset+limit : null};
}
const statuses = new Set(['queued','declined','expired','stale','applied','undone','cancelled','created','failed','committing','exported']);
async function runM2(name,input,context) {
  const tool = m2Tools(context.waves).find(candidate=>candidate.name===name);
  if (!tool) throw unavailable();
  if (!context.client || !validate(tool.inputSchema,input) || Buffer.byteLength(JSON.stringify(input)) > 1_000_000) throw invalid();
  const consumed = new Map();
  const now = () => typeof context.now === 'function' ? context.now() : context.now ?? Date.now();
  async function checked(id) {
    const value = await context.getGrant?.(id);
    if (!value || value.id !== id || value.client !== context.client || !Array.isArray(value.actions) ||
      !value.actions.includes(name) || !(value.expiresAt > now()) || !Number.isSafeInteger(value.start) ||
      value.start < 0 || !Number.isSafeInteger(value.end) || !Number.isSafeInteger(value.revision) || value.revision < 0 ||
      typeof value.text !== 'string' || value.text.length > 250000 || value.end - value.start !== value.text.length) throw forbidden();
    return {id,client:value.client,start:value.start,end:value.end,text:value.text,revision:value.revision};
  }
  async function grant(id) {
    const value = await checked(id);
    consumed.set(id,value);
    return value;
  }
  async function current() {
    for (const [id,before] of consumed) {
      const after = await checked(id);
      if (after.revision !== before.revision || after.start !== before.start || after.end !== before.end || after.text !== before.text) throw forbidden();
    }
  }
  async function all(ids) { return Promise.all([...new Set(ids)].map(grant)); }

  let result;
  switch(name) {
    case 'get_outline': result = outline(await grant(input.grantId)); break;
    case 'search_shared': result = search(await all(input.grantIds),input.query,input.limit??25); break;
    case 'compare_shared': result = compare(await grant(input.left),await grant(input.right)); break;
    case 'get_connections': {
      const eligible = new Map((await all(input.grantIds)).map(value => [value.id,value]));
      if (!eligible.has(input.root)) throw forbidden();
      if (!context.getConnections) throw unavailable();
      result = connections(await context.getConnections([...eligible.keys()]),eligible,input);
      break;
    }
    case 'get_operation_status':
    case 'cancel_operation': {
      const receipt = await context.getReceipt?.(input.operationId);
      if (!receipt || receipt.client !== context.client || receipt.operationId !== input.operationId ||
          !(receipt.expiresAt > now()) || !statuses.has(receipt.status)) throw forbidden();
      if (name === 'cancel_operation' && receipt.status === 'queued') {
        if (!context.cancelOperation) throw unavailable();
        const status = await context.cancelOperation(receipt.operationId);
        if (!statuses.has(status)) throw unavailable();
        result = {operationId:receipt.operationId,status};
      } else {
        result = {operationId:receipt.operationId,status:receipt.status};
        if (receipt.revisionAllowed === true && Number.isSafeInteger(receipt.revision)) result.revision = receipt.revision;
      }
      break;
    }
    case 'describe_table':
    case 'select_rows':
    case 'aggregate_rows':
    case 'preview_chart': {
      const access = await grant(input.grantId);
      const table = projectTable(await context.datasets?.(input.grantId),access);
      if (name === 'select_rows') result = selectRows(table,input,access);
      else {
        if (input.measure !== undefined) columnIndex(table,input.measure);
        if (input.group !== undefined) columnIndex(table,input.group);
        if (!context.dataOperation) throw unavailable();
        result = await context.dataOperation(name,table,input);
      }
      break;
    }
    case 'propose_patch': {
      const access = await grant(input.grantId);
      const changes = [...input.changes].sort((a,b)=>a.start-b.start || a.end-b.end);
      if (input.revision !== access.revision || changes.some((change,i)=>{
        const start = change.start-access.start, end = change.end-access.start;
        return start<0 || end<start || end>access.text.length || splits(access.text,start) ||
          splits(access.text,end) || (i>0 && (change.start < changes[i-1].end || change.start === changes[i-1].start)) ||
          access.text.slice(start,end)!==change.expected;
      })) throw forbidden();
      if (!context.queuePatch) throw unavailable();
      await current();
      result = await context.queuePatch({client:context.client,grantId:access.id,revision:access.revision,operationId:input.operationId,changes});
      break;
    }
    case 'preview_import': {
      const preview = await context.getImportPreview?.(input.previewId);
      if (!preview || preview.id !== input.previewId || preview.client !== context.client || !(preview.expiresAt > now()) ||
          !validate(text(80),preview.format) || !validate(text(4096),preview.summary) || !validate(text(8192),preview.preview)) throw forbidden();
      result = {format:preview.format,summary:preview.summary,preview:preview.preview};
      break;
    }
    case 'prepare_export': {
      const access = await grant(input.grantId);
      if (!context.prepareExport) throw unavailable();
      await current();
      result = await context.prepareExport({client:context.client,grantId:access.id,revision:access.revision,operationId:input.operationId,format:input.format});
      break;
    }
    default: throw unavailable();
  }
  await current();
  if (result === undefined || Buffer.byteLength(JSON.stringify(result)) > 900000) throw unavailable();
  return result;
}

module.exports = {m2Tools,runM2,validate};

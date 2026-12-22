const grantId = {type:'string',minLength:1,maxLength:128};
const offset = {type:'integer',minimum:0,maximum:Number.MAX_SAFE_INTEGER};
const integer = (minimum,maximum) => ({type:'integer',minimum,maximum});
function tool(name,description,extra={},required=Object.keys(extra)) {
  return {name,description,inputSchema:{type:'object',properties:{grantId,...extra},
    required:['grantId',...required],additionalProperties:false}};
}
const tools = [
  tool('get_document_statistics','Count characters, words and lines in the approved text only.'),
  tool('list_document_sections','Locate Markdown ATX headings and their section ranges within the approved text.'),
  tool('read_document_excerpt','Read a bounded absolute UTF-16 range within the approved text (up to 12000 code units).',{start:offset,end:offset}),
  tool('find_document_citations','Find exact, case-sensitive literal evidence in the approved text.',
    {query:{type:'string',minLength:1,maxLength:256},limit:integer(1,100)},['query']),
  tool('list_document_checklist','Extract explicit Markdown checklist markers and their literal wording within the approved text.'),
  tool('list_document_links','Locate literal inline Markdown and wiki link syntax in the approved text without following links.'),
];
const invalid = () => Error('M3_INPUT: Check the document arguments.');
const cap = 100;
const split = (text,index) => index > 0 && index < text.length &&
  /[\uD800-\uDBFF]/.test(text[index-1]) && /[\uDC00-\uDFFF]/.test(text[index]);
function range(access,start,end) {
  return {start:access.start+start,end:access.start+end};
}
function *lines(text) {
  let fence = '';
  for (const match of text.matchAll(/[^\r\n]*(?:\r\n|\r|\n|$)/g)) {
    if (!match[0]) continue;
    const line = match[0].replace(/(?:\r\n|\r|\n)$/,'');
    const marker = line.match(/^ {0,3}([`]{3,}|~{3,})(.*)$/);
    if (marker) {
      if (!fence) fence = marker[1];
      else if (fence[0] === marker[1][0] && marker[1].length >= fence.length && !marker[2].trim()) fence = '';
      continue;
    }
    if (!fence) yield {line,start:match.index};
  }
}
function statistics(text) {
  let words = 0;
  for (const _ of text.matchAll(/[\p{L}\p{N}][\p{L}\p{N}\p{M}]*(?:['’][\p{L}\p{N}][\p{L}\p{N}\p{M}]*)*/gu)) words++;
  let codePoints = 0;
  for (const _ of text) codePoints++;
  let lineCount = text.length ? 1 : 0;
  for (const _ of text.matchAll(/\r\n|\r|\n/g)) lineCount++;
  return {codeUnits:text.length,codePoints,words,lines:lineCount,
    wordDefinition:'Runs of Unicode letters and numbers with combining marks and internal apostrophes.'};
}
function sections(access) {
  const items = [], stack = [];
  let limited = false;
  for (const {line,start} of lines(access.text)) {
    const heading = line.match(/^ {0,3}(#{1,6})[ \t]+(.+)$/);
    if (!heading) continue;
    const level = heading[1].length;
    while (stack.length && stack.at(-1).level >= level) stack.pop().sectionEnd = access.start+start;
    if (items.length === cap || heading[2].length > 512) { limited = true; continue; }
    const item = {level,title:heading[2],...range(access,start,start+line.length),sectionEnd:access.end};
    items.push(item);
    stack.push(item);
  }
  return {sections:items,limited};
}
function excerpt(access,input) {
  const start = input.start-access.start, end = input.end-access.start;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start ||
      end > access.text.length || end-start > 12000 || split(access.text,start) || split(access.text,end)) throw invalid();
  return {...range(access,start,end),text:access.text.slice(start,end)};
}
function citations(access,input) {
  const {query,limit=50} = input;
  if (typeof query !== 'string' || !query.length || query.length > 256 || !Number.isSafeInteger(limit) || limit < 1 || limit > cap) throw invalid();
  const matches = [];
  let limited = false;
  for (let from = 0; from < access.text.length;) {
    const start = access.text.indexOf(query,from);
    if (start === -1) break;
    const end = start+query.length;
    from = end;
    if (split(access.text,start) || split(access.text,end)) continue;
    if (matches.length === limit) { limited = true; break; }
    let left = Math.max(0,start-60), right = Math.min(access.text.length,end+60);
    if (split(access.text,left)) left--;
    if (split(access.text,right)) right++;
    matches.push({...range(access,start,end),text:query,context:access.text.slice(left,right),contextStart:access.start+left});
  }
  return {matches,limited};
}
function checklist(access) {
  const items = [];
  let limited = false;
  for (const {line,start} of lines(access.text)) {
    const checkbox = line.match(/^ {0,3}(?:[-+*]|\d{1,9}[.)])[ \t]+\[([ xX])\][ \t]+(.+)$/);
    if (!checkbox) continue;
    if (items.length === cap || checkbox[2].length > 512) { limited = true; continue; }
    items.push({...range(access,start,start+line.length),checked:checkbox[1]!==' ',text:checkbox[2]});
  }
  return {items,limited};
}
function links(access) {
  const items = [];
  let limited = false;
  for (const {line,start} of lines(access.text)) {
    // Bounded simple inline syntax. Do not resolve destinations or infer references.
    for (const match of line.matchAll(/\[\[([^\[\]\r\n]{1,512})\]\]|\[([^\[\]\r\n]{1,256})\]\(([^()\r\n]{1,512})\)/g)) {
      if (items.length === cap) { limited = true; return {links:items,limited}; }
      const wiki = match[1] !== undefined;
      const alias = wiki ? match[1].indexOf('|') : -1;
      const target = wiki ? (alias < 0 ? match[1] : match[1].slice(0,alias)) : match[3];
      const label = wiki ? (alias < 0 ? target : match[1].slice(alias+1)) : match[2];
      items.push({...range(access,start+match.index,start+match.index+match[0].length),
        kind:wiki?'wiki':'markdown',label,target});
    }
  }
  return {links:items,limited};
}
function run(name,input,access) {
  const coverage = {grantId:access.id,revision:access.revision,start:access.start,end:access.end};
  let result;
  switch(name) {
    case 'get_document_statistics': result = statistics(access.text); break;
    case 'list_document_sections': result = sections(access); break;
    case 'read_document_excerpt': result = excerpt(access,input); break;
    case 'find_document_citations': result = citations(access,input); break;
    case 'list_document_checklist': result = checklist(access); break;
    case 'list_document_links': result = links(access); break;
    default:throw invalid();
  }
  return {coverage,...result};
}
module.exports={tools,run};

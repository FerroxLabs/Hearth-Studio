const {test} = require('node:test');
const assert = require('node:assert/strict');
const {tools,run} = require('../electron/agent-m3-doc.cjs');

const grantId = 'synthetic-grant';
function access(text) {
  return {text,id:grantId,revision:4,start:19,end:19+text.length,name:'synthetic.md'};
}
function call(name,source,input={}) { return run(name,{grantId,...input},source); }

test('six schemas require an explicit grant; statistics and excerpts preserve UTF-16 scope',() => {
  assert.equal(tools.length,6);
  for (const tool of tools) assert.ok(tool.inputSchema.required.includes('grantId'));
  const source = access('é 🚢 café\r\nsecond');
  const result = call('get_document_statistics',source);
  assert.deepEqual(result.coverage,{grantId,revision:4,start:19,end:source.end});
  assert.equal(result.codeUnits,source.text.length);
  assert.equal(result.codePoints,[...source.text].length);
  assert.equal(result.words,3);
  assert.equal(result.lines,2);
  const start = source.start+2, end = start+2;
  assert.equal(call('read_document_excerpt',source,{start,end}).text,'🚢');
  for (const bounds of [{start:start+1,end},{start,end:end-1},{start:18,end},{start,end:source.end+1}]) {
    assert.throws(() => call('read_document_excerpt',source,bounds),/M3_INPUT/);
  }
});

test('section ranges end at a peer or ancestor heading; fenced headings ignored',() => {
  const source = access('# Intro\r\ntext 🚢\n## Evidence\nbody\n```md\n# hidden\n```\r# Next\nrest');
  const result = call('list_document_sections',source);
  const found = result.sections;
  const next = source.start+source.text.indexOf('# Next');
  assert.deepEqual(found.map(x=>[x.title,x.level,x.sectionEnd]),[['Intro',1,next],['Evidence',2,next],['Next',1,source.end]]);
  assert.equal(source.text.slice(found[1].start-source.start,found[1].end-source.start),'## Evidence');
});

test('lookup is exact and bounded; no matching half of a surrogate pair',() => {
  const source = access('🚢 literal 🚢 LITERAL literal');
  const match = call('find_document_citations',source,{query:'literal',limit:1});
  assert.equal(match.matches.length,1);
  assert.equal(match.matches[0].start,source.start+3);
  assert.equal(match.limited,true);
  assert.equal(call('find_document_citations',source,{query:'🚢'}).matches.length,2);
  assert.equal(call('find_document_citations',source,{query:'\ud83d'}).matches.length,0);
  assert.throws(() => call('find_document_citations',source,{query:''}),/M3_INPUT/);
  assert.equal(call('find_document_citations',source,{query:'outside grant'}).matches.length,0);
});

test('checklists include explicit literal negation and never infer tasks from prose',() => {
  const source = access('Do not share the file.\n- [ ] Do not send 🚢\n1. [x] Check the logs\n- ordinary instruction\n```\n- [ ] sample only\n```');
  const result = call('list_document_checklist',source);
  assert.deepEqual(result.items.map(x=>[x.checked,x.text]),[[false,'Do not send 🚢'],[true,'Check the logs']]);
  const item = result.items[0];
  assert.equal(source.text.slice(item.start-source.start,item.end-source.start),'- [ ] Do not send 🚢');
});

test('literal link locations preserve aliases, Unicode and original source ranges',() => {
  const source = access('🚢 [ref](manual.md) [[chapter|Chapter 🚢]]\n~~~\n[[code]]\n~~~');
  const result = call('list_document_links',source);
  assert.deepEqual(result.links.map(x=>[x.kind,x.label,x.target]),[['markdown','ref','manual.md'],['wiki','Chapter 🚢','chapter']]);
  assert.equal(source.text.slice(result.links[1].start-source.start,result.links[1].end-source.start),'[[chapter|Chapter 🚢]]');
});

test('large collections report truncation and section ranges remain bounded',() => {
  const source = access(Array.from({length:101},(_,i)=>`# Heading ${i}\n- [ ] item\n[[ref]]`).join('\n'));
  const sections = call('list_document_sections',source);
  const checklist = call('list_document_checklist',source);
  const links = call('list_document_links',source);
  assert.equal(sections.sections.length,100);
  assert.equal(sections.sections.at(-1).sectionEnd,source.start+source.text.indexOf('# Heading 100'));
  assert.equal(checklist.items.length,100);
  assert.equal(links.links.length,100);
  assert.equal(sections.limited && checklist.limited && links.limited,true);
});

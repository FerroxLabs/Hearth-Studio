import { expect, test } from "vitest";
import m2 from "../electron/agent-m2.cjs";
const grant = (id,text,extra={}) => ({
  id,client:"writer",revision:4,start:20,end:20+text.length,text,expiresAt:200,
  actions:m2.m2Tools(["A","B","C"]).map(tool=>tool.name),...extra,
});
const context = (grants,extra={}) => ({
  client:"writer",now:100,waves:["A","B","C"],getGrant:id=>grants.find(g=>g.id===id),...extra,
});

test("ships disabled and ignores hidden snapshots across search, outline and comparisons", async () => {
  expect(m2.m2Tools()).toEqual([]);
  expect(m2.m2Tools(["A","B","C"])).toHaveLength(13);
  const a = grant("a","# Shared\nLaunch Friday. 🙂\n```md\n# Example\n```");
  const b = grant("b","Launch Sunday.");
  const hidden = grant("secret","Launch NEVER.",{client:"someone else"});
  const run = (name,input,grants) => m2.runM2(name,input,context(grants));
  expect(await run("search_shared",{grantIds:["a","b"],query:"Launch"},[a,b,hidden]))
    .toEqual(await run("search_shared",{grantIds:["a","b"],query:"Launch"},[a,b]));
  await expect(run("search_shared",{grantIds:["a","secret"],query:"Launch"},[a,b,hidden])).rejects.toThrow("M2_SCOPE");
  expect((await run("get_outline",{grantId:"a"},[a])).headings.map(h=>h.title)).toEqual(["Shared"]);
  const cmp = await run("compare_shared",{left:"a",right:"b"},[a,b]);
  expect(cmp.changes[0].right).toMatchObject({grantId:"b",revision:4});
  expect(JSON.stringify(cmp)).not.toContain("Sunday");
});

test("checks each connection endpoint and exact evidence again before disclosure", async () => {
  const a = grant("a","[[B]]"), b = grant("b","[[C]]"), c = grant("c","Fine");
  const edges = [
    {from:"a",to:"b",kind:"link",start:20,end:25,evidence:"[[B]]"},
    {from:"b",to:"c",kind:"link",start:20,end:25,evidence:"[[C]]"},
    {from:"a",to:"secret",kind:"link",start:20,end:25,evidence:"[[B]]"},
    {from:"a",to:"c",kind:"link",start:20,end:25,evidence:"PRIVATE"},
  ];
  expect((await m2.runM2("get_connections",{grantIds:["a","b","c"],root:"a",depth:2},
    context([a,b,c],{getConnections:()=>edges}))).edges.map(edge=>edge.to)).toEqual(["b","c"]);
  let live = true;
  const ctx = context([a,b],{getGrant:id=>live ? [a,b].find(entry=>entry.id===id) : null,
    getConnections:()=>{live=false;return edges;}});
  await expect(m2.runM2("get_connections",{grantIds:["a","b"],root:"a"},ctx)).rejects.toThrow("M2_SCOPE");
});

test("selects only approved projections, orders numbers correctly and denies unauthorized columns", async () => {
  const a = grant("a","approved projection");
  const dataset = {client:"writer",grantId:"a",revision:4,columns:[{id:"amount",label:"Amount",type:"number"}],
    rows:[{id:"r2",cells:["20"]},{id:"r4",cells:["3"]}]};
  const ctx = context([a],{datasets:()=>dataset});
  const result = await m2.runM2("select_rows",{grantId:"a",limit:1,sort:{column:"amount",direction:"ascending"}},ctx);
  expect(result).toMatchObject({rows:[{id:"r4",cells:["3"]}],coverage:2,total:2,nextOffset:1});
  await expect(m2.runM2("select_rows",{grantId:"a",sort:{column:"private",direction:"ascending"}},ctx)).rejects.toThrow("M2_INPUT");
  await expect(m2.runM2("aggregate_rows",{grantId:"a",measure:"amount"},ctx)).rejects.toThrow("M2_UNAVAILABLE");
});

test("rejects overlapping and Unicode-splitting patches before review", async () => {
  const a = grant("a","🙂xyz");
  const queued = [];
  const ctx = context([a],{queuePatch:p=>{queued.push(p);return {status:"queued"};}});
  const base = {grantId:"a",revision:4,operationId:"op"};
  const run = changes => m2.runM2("propose_patch",{...base,changes},ctx);
  await expect(run([{start:21,end:22,expected:"\ude42",replacement:"!"}])).rejects.toThrow("M2_SCOPE");
  await expect(run([{start:22,end:24,expected:"xy",replacement:"!"},{start:23,end:25,expected:"yz",replacement:"?"}])).rejects.toThrow("M2_SCOPE");
  await expect(run([{start:22,end:25,expected:"xyz",replacement:"new"}])).resolves.toEqual({status:"queued"});
  expect(queued).toHaveLength(1);
});

test("isolates receipts and import previews by client", async () => {
  const ctx = context([],{
    getReceipt:operationId=>({operationId,client:"other",expiresAt:200,status:"queued"}),
    getImportPreview:id=>({id,client:"writer",expiresAt:200,format:"docx",summary:"Preview only",preview:"Synthetic",path:"private"}),
  });
  await expect(m2.runM2("get_operation_status",{operationId:"guess"},ctx)).rejects.toThrow("M2_SCOPE");
  await expect(m2.runM2("preview_import",{previewId:"local"},ctx)).resolves.toEqual({format:"docx",summary:"Preview only",preview:"Synthetic"});
  await expect(m2.runM2("preview_import",{previewId:"local",path:"private"},ctx)).rejects.toThrow("M2_INPUT");
});

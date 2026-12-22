import { expect, it } from "vitest";
import { dataOperation } from "../src/data/m2-engine";
import m2 from "../electron/agent-m2.cjs";

const columns = [
  {id:"group",label:"Group",type:"text" as const},
  {id:"amount",label:"Amount",type:"number" as const,measureComplete:true},
  {id:"currency",label:"Currency",type:"text" as const},
];
const approved = [
  {id:"r2",cells:["Fuel","-3","USD"]},
  {id:"r4",cells:["Food","20","USD"]},
  {id:"r7",cells:["Fuel","10","USD"]},
];
const grant = {id:"g",client:"a",start:0,end:6,text:"scoped",revision:4,expiresAt:1000,
  actions:["aggregate_rows","describe_table","preview_chart"]};
function context(rows = approved, selectedColumns = columns) {
  return {client:"a",now:10,waves:["B"],getGrant:()=>grant,
    datasets:()=>({grantId:"g",client:"a",revision:4,columns:selectedColumns,rows}),dataOperation};
}
it("uses shared local totals and chart rendering over approved rows only", async()=>{
  const args = {grantId:"g",measure:"amount",group:"group"};
  const result = await m2.runM2("aggregate_rows",args,context());
  expect(result).toEqual({coverage:3,measure:"amount",group:"group",series:[
    {label:"Fuel",value:7,units:"USD",rows:["r2","r7"]},
    {label:"Food",value:20,units:"USD",rows:["r4"]},
  ]});
  const chart = await m2.runM2("preview_chart",args,context());
  expect(chart.caption).toContain("3 approved rows");
  expect(chart.svg).toContain("USD");
  expect(chart.svg).not.toContain("<script");
});
it("returns approved row identities for profile findings",async()=>{
  const result = await m2.runM2("describe_table",{grantId:"g"},context());
  expect(result.columns[1]).toMatchObject({min:{value:-3,row:"r2"},max:{value:20,row:"r4"},sumCandidateUnits:"USD"});
  expect(result.coverage).toBe(3);
});
it("fails closed for incomplete or mixed units, including separate grouped currencies",async()=>{
  const args = {grantId:"g",measure:"amount",group:"group"};
  const mixed = [approved[0], {...approved[1],cells:["Food","20","EUR"]}];
  await expect(m2.runM2("aggregate_rows",args,context(mixed))).rejects.toThrow(/inconsistent units/);
  await expect(m2.runM2("preview_chart",args,context(mixed))).rejects.toThrow(/inconsistent units/);
  await expect(m2.runM2("aggregate_rows",args,
    context(approved,columns.map(c=>({...c,measureComplete:false}))))).rejects.toThrow(/complete approved/);
  await expect(m2.runM2("aggregate_rows",{...args,measure:"hidden"},context())).rejects.toThrow(/M2_INPUT/);
});

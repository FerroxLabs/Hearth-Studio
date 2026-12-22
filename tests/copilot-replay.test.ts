import {expect,it} from 'vitest'
import {groundResponse} from '../src/intelligence'
import {sameCapturedScope} from '../src/provider-scope'

// Deterministic local replays, independent of model availability or wording.
const samples=['North','South','Tokyo','東京','🚢','Café','Café','ลม','Δ','West']
for (const [i,name] of samples.entries()){
  const quote=name+' ticket costs $'+(20+i)+'.'
  const evidence=[{quote}]
  const answer='Ticket price confirmed.'
  const response={answer,evidence}
  it('invalid response shape '+i,()=>{
    const wrong=[null,{},[],{answer:1,evidence},{answer:'',evidence},{answer:' ',evidence},{answer},{answer,evidence:null},{answer,evidence:''},{answer,evidence:{}}]
    expect(()=>groundResponse(wrong[i],quote,'summarize')).toThrow(/invalid response/)
  })
  it('missing exact span '+i,()=>{
    expect(groundResponse(response,quote.replace(name,'Unknown'),'analyze')).toMatchObject({unsupported:true,quotes:[]})
  })
  it('ambiguous exact span '+i,()=>{
    expect(groundResponse({...response,rewrite:quote},quote+'\n'+quote,'ask')).toMatchObject({unsupported:true,quotes:[],rewrite:undefined})
  })
  it('unsupported computed amount '+i,()=>{
    const invented='Total $'+(40+2*i)+'.'
    expect(groundResponse({answer:invented,evidence:[{quote,claim:invented}]},quote,'analyze')).toMatchObject({unsupported:true,citations:[]})
  })
  it('invented extraction '+i,()=>{
    const presets={Amounts:[{quote,value:'$'+(100+i)}]}
    expect(groundResponse({...response,presets,tasks:[]},quote,'extract')).toMatchObject({unsupported:true,presets:{Amounts:[]}})
  })
  it('refuses stale source revision '+i,()=>{
    const request={id:name,scopeId:'document',revision:i,text:quote}
    expect(sameCapturedScope(request,{...request,revision:i+1})).toBe(false)
  })
}

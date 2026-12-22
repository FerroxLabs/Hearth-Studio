import { test, expect } from 'vitest'
import { agentEdit } from '../src/agent-bridge'
import type {Doc} from '../src/shell-types'

test('a client can propose edits only to the exact text and revision shared',()=>{
 const doc={id:'a',name:'draft.md',text:'Keep this private.',revision:2} as Doc
 const grant={client:'Writer',docId:'a',revision:2,start:5,end:9,actions:['propose'],expiresAt:Date.now()+10000}
 const request={id:'q',grantId:'g',client:'Writer',docId:'a',revision:2,start:5,end:9,expected:'this',replacement:'it',action:'propose' as const}
 expect(agentEdit(doc,request,grant)?.text).toBe('Keep it private.')
 for(const variant of [{client:'Other'},{docId:'b'},{start:0,expected:'Keep this'},{end:10,expected:'this '},{expected:'that'},{revision:1}]){
    expect(agentEdit(doc,{...request,...variant},grant)).toBeNull()
 }
 expect(agentEdit(doc,request,{...grant,expiresAt:0})).toBeNull()
 expect(agentEdit(doc,request,{...grant,actions:['read']})).toBeNull()
 expect(doc.text).toBe('Keep this private.')
})

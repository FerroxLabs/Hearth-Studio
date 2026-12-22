import {test,expect} from 'vitest'
import {vaultNetwork,connectionsFor,notePaths} from '../src/connections'
import type {VaultFile,VaultIndex} from '../src/vault-resolve'
import {createRequire} from 'node:module'
const {webAddress}=createRequire(import.meta.url)('../electron/external.cjs')
function file(relative:string,targets:string[]):VaultFile{
 return {path:'/Vault/'+relative,relative,name:relative.split('/').at(-1)!,kind:relative.endsWith('.md')?'note':'image',aliases:[],links:targets.map((target,i)=>({target,line:i+1,context:'[['+target+']]',embed:target.endsWith('.png')}))}
}
test('groups local relations by file, separates missing and ambiguous names, isolates attachments',()=>{
 const main=file('Home.md',['Log','Log#Next','Plan','Absent','Map.png','Home#Heading'])
 const other=file('Crew/Log.md',['Home','A/Plan'])
 const index:VaultIndex={root:'/Vault',failures:[],files:[main,other,file('A/Plan.md',[]),file('B/Plan.md',[]),file('Assets/Map.png',[])]}
 const c=connectionsFor(index,main.path)
 expect(c.incoming).toHaveLength(1)
 expect(c.outgoing).toHaveLength(2)
 expect(c.outgoing[0]).toMatchObject({count:2,mutual:true,file:other})
 expect(c.outgoing[1]).toMatchObject({embed:true,mutual:false})
 expect(c.unresolved.map(m=>m.ambiguous)).toEqual([true,false])
 expect(vaultNetwork(index)).toMatchObject({noteCount:4,linkCount:4,unresolvedCount:2})
 expect(vaultNetwork(index).edges).toContainEqual({from:'Vault root',to:'Crew',count:2})
 expect(vaultNetwork({...index,files:[main]}).linkCount).toBe(0)
})
test('system browser bridge accepts only user-facing web addresses',()=>{
 expect(webAddress('https://example.org/a b')).toBe('https://example.org/a%20b')
 for(const s of ['file:///tmp/one','mailto:me','javascript:void(0)','//example.org','https://user@example.org','https://example.org\\bad','https://example.org\n'])expect(()=>webAddress(s)).toThrow()
})

test('note graph follows two links, preserves direction and source context and terminates cycles',()=>{
 const home=file('Home.md',['North','Map.png'])
 const north=file('North.md',['South','Home'])
 const south=file('South.md',['West'])
 const west=file('West.md',['Home'])
 const index={root:'/Vault',failures:[],files:[home,north,south,west,file('Map.png',[])]}
 expect(notePaths(index,home.path,1,'both').map(route=>route.file.name)).toEqual(['North.md','West.md'])
 expect(notePaths(index,home.path,2,'outgoing')[1].steps.map(step=>step.edge.context)).toEqual(['[[North]]','[[South]]'])
 expect(notePaths(index,home.path,2,'incoming')[2].steps.map(step=>step.source.name)).toEqual(['West.md','South.md'])
 expect(notePaths(index,home.path,2,'mutual').map(route=>route.file.name)).toEqual(['North.md'])
})

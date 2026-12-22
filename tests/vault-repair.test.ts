import {it,expect} from 'vitest'
import {createRequire} from 'node:module'
import {planRepairs} from '../src/vault-repair'
import type {VaultFile,VaultIndex} from '../src/vault-resolve'
const {metadata} = createRequire(import.meta.url)('../electron/vault.cjs')
const root='/vault'
function note(relative:string,text=''):VaultFile {
  return {path:root+'/'+relative,relative,name:relative.split('/').at(-1)!,kind:'note',...metadata(text)}
}
const original='---\naliases: [Earlier]\n---\n[[Old]]'
const target=note('Old.md',original)
const next='/vault/Places/New map.md'
function fixture(text:string){
  const source=note('Crew/Notes.md',text)
  const index:VaultIndex={root,files:[target,source],failures:[]}
  const read=async(path:string)=>({path,text:path===target.path?original:text,token:'current',encoding:'utf8'})
  return {index,read}
}
it('stages self and incoming destinations and preserves exact aliases, fragments, code and mixed endings', async()=>{
  const text='---\r\nlink: "[[Old#Top|Label]]"\n---\r\n![[Old.md#^x\\|Here]] and [[Old]] and [[Earlier]]\r\n[Text](../Old.md#Chapter "Keep")\n~~~\n[[Old]]\n~~~\n\x60[[Old]]\x60'
  const {index,read}=fixture(text)
  const changes=await planRepairs(index,target.path,next,read)
  expect(changes).toHaveLength(2)
  expect(changes[0].snapshot.path).toBe(target.path)
  expect(changes[0].text).toBe(original.replace('[[Old]]','[[Places/New map]]'))
  expect(changes[1].snapshot.text).toBe(text)
  expect(changes[1].text).toBe(text.replace('Old#','Places/New map#').replace('Old.md#','Places/New map.md#').replace('and [[Old]]','and [[Places/New map]]').replace('../Old.md','../Places/New%20map.md'))
})
it('refuses stale, ambiguous, escaping and colliding repairs',async()=>{
  const {index,read}=fixture('[[Old]]')
  await expect(planRepairs(index,target.path,next,async path=>({...await read(path),text:'new'}))).rejects.toThrow(/out of date/)
  for(const path of ['/other/Old.md','/vault/../x.md','/vault/Private/x.md','/vault/Crew/Notes.md','/vault/Bad#Name.md']) {
    await expect(planRepairs(index,target.path,path,read)).rejects.toThrow()
  }
  const moved=note('A/Old.md')
  await expect(planRepairs({...index,files:[moved,note('B/Old.md'),index.files[1]]},moved.path,next,read)).rejects.toThrow(/ambiguous/)
})

function scenario(contents: Record<string,string>) {
  const files=Object.entries(contents).map(([relative,body])=>note(relative,body))
  const index:VaultIndex={root,files,failures:[]}
  const read=async(path:string)=>({path,text:contents[path.slice(root.length+1)],token:'token',encoding:'utf8'})
  return {index,read}
}

it('moves a source with relative Markdown, self anchors, outbound attachments, same-name notes and aliases',async()=>{
  const text='[Self](Old.md#H) [Heading](#H) [[#^abc]]\r\n[Map](Map.md) [[./Map#Chapter|Map]]\n![Deck](assets/Deck.png) [[North]]'
  const {index,read}=scenario({'A/Old.md':text,'A/Map.md':'---\naliases: [North]\n---','Places/Map.md':'Other','A/assets/Deck.png':''})
  index.files[3].kind='image'
  const changes=await planRepairs(index,'/vault/A/Old.md',next,read)
  expect(changes).toHaveLength(1)
  expect(changes[0].snapshot.path).toBe('/vault/A/Old.md')
  expect(changes[0].text).toBe('[Self](./New%20map.md#H) [Heading](#H) [[#^abc]]\r\n[Map](../A/Map.md) [[A/Map#Chapter|Map]]\n![Deck](../A/assets/Deck.png) [[North]]')
})
it('verifies unrelated notes so a newly introduced backlink cannot silently be missed', async()=>{
  const contents={'Old.md':'unchanged','Somewhere.md':'none'}
  const {index,read}=scenario(contents)
  contents['Somewhere.md']='new [[Old]]'
  await expect(planRepairs(index,target.path,next,read)).rejects.toThrow(/out of date/)
})
it('rejects unresolved source references and alias conflicts introduced or present before moving',async()=>{
  const unresolved=scenario({'Old.md':'[[No such file]]'})
  await expect(planRepairs(unresolved.index,target.path,next,unresolved.read)).rejects.toThrow(/missing/)
  const alias='---\naliases: [North]\n---'
  const ambiguous=scenario({'Old.md':alias,'Other.md':alias,'Home.md':'[[North]]'})
  await expect(planRepairs(ambiguous.index,target.path,next,ambiguous.read)).rejects.toThrow(/ambiguous/)
  const displaced=scenario({'Old.md':'','Other.md':alias,'Home.md':'[[North]]'})
  await expect(planRepairs(displaced.index,target.path,'/vault/North.md',displaced.read)).rejects.toThrow(/redirect/)
})
it('preserves inline and fenced code while changing all 25 actual inbound notes and the moving note',async()=>{
  const body='See [[Old#Watch|caption]] and \x60[[Old]]\x60\r\n~~~\r\n[[Old]]\n~~~'
  const files:Record<string,string>={'Old.md':'[[Old]]'}
  for(let i=0;i<25;i++) files['Note '+i+'.md']=body
  const {index,read}=scenario(files)
  const changes=await planRepairs(index,target.path,next,read)
  expect(changes).toHaveLength(26)
  for(const entry of changes.slice(1))expect(entry.text).toBe(body.replace('[[Old#','[[Places/New map#'))
})

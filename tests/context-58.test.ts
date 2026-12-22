import {describe,it,expect} from 'vitest'
import {documentProfile,localOverview} from '../src/overview'

const doc=(text:string)=>({id:'synthetic',revision:0,kind:'md',text,path:'/synthetic/Untitled.md',token:'test'})

describe('bounded local document context',()=>{
  it('reuses the unchanged document result and invalidates a same-length edit',()=>{
    const active=doc('# Report\nFinding: a test.')
    const initial=documentProfile(active)
    expect(initial.profile?.label).toBe('Report')
    expect(documentProfile(active)).toBe(initial)
    active.text='# Draft!\nFinding: a test.'
    expect(active.text.length).toBe('# Report\nFinding: a test.'.length)
    expect(documentProfile(active).profile?.label).toBe('Draft or article')
    expect(documentProfile(active)).not.toBe(initial)
  })
  it('isolates documents with equal titles, identifiers, text lengths and revisions',()=>{
    const a=doc('# Report\nFindings.')
    const b=doc('# Chapter\nContent.')
    expect(a.text.length).toBe(b.text.length)
    const before=documentProfile(a)
    expect(documentProfile(b).profile?.label).toBe('Prose')
    expect(documentProfile(a)).toBe(before)
  })
  it('invalidates each revision and file identity change even with identical text',()=>{
    const active=doc('# Notes\n- [ ] Review sample')
    let previous=documentProfile(active)
    for(const change of [{revision:1},{id:'new'},{path:'/synthetic/Changed.md'},{token:'changed'},{kind:'csv'}]){
      Object.assign(active,change)
      const next=documentProfile(active)
      expect(next).not.toBe(previous)
      expect(documentProfile(active)).toBe(next)
      previous=next
    }
    expect(previous.profile).toBeNull()
  })
  it('excludes metadata, fenced code, indented code and ambiguous conflicting headings',()=>{
    const text=['---','# Report','Decision: bogus','---','~~~','# Meeting','- [ ] bogus','~~~','    # Article','    Question: fake','word'].join('\n')
    expect(documentProfile(doc(text))).toEqual({...localOverview(text),profile:null})
    expect(documentProfile(doc('# Meeting\n# Draft')).profile).toBeNull()
    expect(documentProfile(doc('# Unknown')).profile).toBeNull()
  })
  it('uses content signals and does not place source excerpts into suggested questions',()=>{
    const cases=[
      ['# Meeting notes\n- [ ] Sample private phrase','Meeting notes','assigned actions'],
      ['Decision: Sample private phrase','Project notes','decisions'],
      ['Question: Sample private phrase','Notes','open questions'],
      ['- [ ] Sample private phrase','Notes','unfinished tasks'],
      ['# Report\nSample private phrase','Report','findings'],
      ['# Article draft\nSample private phrase','Draft or article','structure'],
      ['# Chapter 1\nSample private phrase','Prose','flow']
    ]
    for(const [text,label,signal] of cases){
      const result=documentProfile(doc(text))
      expect(result.profile).toMatchObject({label,question:expect.stringContaining(signal)})
      expect(JSON.stringify(result.profile)).not.toContain('Sample private phrase')
      expect(result.profile?.basis).toContain('Based on the document text')
    }
  })
  it('bounds large Unicode samples without inferring unseen headings or task markers',()=>{
    const prefix='# Notes\n- [ ] Follow up\n'
    const text=prefix+'🌏'.repeat(125000)+'\n# Article\nDecision: unseen'
    const result=documentProfile(doc(text))
    expect(result).toEqual({...localOverview(text),profile:expect.objectContaining({label:'Notes'})})
    expect(result).toMatchObject({partial:true,tasks:1,decisions:0,lines:2})
    expect(result.profile?.basis).toContain('first 250,000 UTF-16 code units')
    expect(result.profile?.question).toContain('coverage limits')
    expect(documentProfile(doc('🌏'.repeat(125000)+'\n# Report')).profile).toBeNull()
  })
})

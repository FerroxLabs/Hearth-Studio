// @vitest-environment jsdom
import {expect,test} from 'vitest'
import {freezeSource,isCurrent,publishDocument} from '../src/publish'
import {makeDocument} from '../src/shell-types'

function documentOf(text:string) {
  return makeDocument({path:'/private/workspace/Source.md',token:'private-token',encoding:'utf8',text})
}

test('only approved visible content and inert formatting survive',()=>{
  const doc=documentOf('---\nprivate: hidden-value\n---\n# Heading\n\n**210** and [Evidence](file:///private/work/secret.md)\n\n- Leave\n- Arrive\n\n| Cost | Units |\n| --- | --- |\n| 225 | USD |\n\n<!-- hidden -->\n\n[[folder/Note|Label]] ![[restricted note]]\n\n<script>remote()</script>\n\n<img onerror="evil()" src="https://invalid.example">')
  const result=publishDocument(doc,new Map(),true)
  const page=new DOMParser().parseFromString(result.html,'text/html')
  expect(page.querySelector('h1')?.textContent).toBe('Heading')
  expect(page.querySelector('strong')?.textContent).toBe('210')
  expect(page.querySelectorAll('li')).toHaveLength(2)
  expect(page.querySelector('td')?.textContent).toBe('225')
  expect(page.body.textContent).toContain('Evidence')
  expect(page.body.textContent).toContain('Label')
  expect(page.body.textContent).toContain('last-approved')
  expect(page.querySelector('script,a,img,iframe,[onclick],[onerror],[href],link,object,embed')).toBeNull()
  expect(result.html).not.toMatch(/private|hidden|restricted|remote\(|invalid\.example|evil\(|folder\/Note/)
  expect(result.html).toContain("default-src 'none'")
  expect(result.tables).toBe(1)
})

test('image approval never adds unrelated or remote files and rejects markup disguised as an image',()=>{
  const doc=documentOf('![Route](assets/Route%20map.png)\n\n![Remote](https://invalid.example/r.png)\n\n![Bad](%2e%2e/private.png)\n\n![Secret](.settings/photo.png)')
  const empty=publishDocument(doc)
  expect(empty.images).toEqual(['assets/Route%20map.png'])
  expect(empty.included).toBe(0)
  expect(empty.html).not.toMatch(/<img|invalid\.example|\.png/)
  const png='data:image/png;base64,SGVsbG8='
  const result=publishDocument(doc,new Map([[empty.images[0],png]]))
  expect(result.included).toBe(1)
  expect(result.body).toContain('src="'+png+'"')
  expect(result.html).not.toContain('assets/')
  expect(()=>publishDocument(doc,new Map([[empty.images[0],png+'" onload="test()']]))).toThrow()
})

test('stale snapshots and large or malformed reports are detected',()=>{
  const doc=documentOf('Before')
  const captured=freezeSource(doc)
  expect(isCurrent(captured,doc)).toBe(true)
  doc.revision++
  doc.text='After'
  expect(isCurrent(captured,doc)).toBe(false)
  expect(publishDocument(captured).body).toContain('Before')
  expect(()=>publishDocument(documentOf('---\nkey: value'))).toThrow(/closing/)
  expect(()=>publishDocument(documentOf('x'.repeat(2*1024*1024+1)))).toThrow(/2 MiB/)
})

test('absolute local paths, network shares and bare URLs never become dependencies',()=>{
  for (const text of ['/etc/secret.txt','file:///tmp/secret.txt','\\\\share\\folder\\secret.txt','https://invalid.example/secret.txt','C:\\user\\secret.txt']) {
    expect(publishDocument(documentOf(text)).body).not.toContain('secret.txt')
  }
})

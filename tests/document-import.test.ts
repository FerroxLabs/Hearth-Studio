import {expect,test} from 'vitest'
import {zipSync,strToU8} from 'fflate'
import {convertDocument} from '../src/import/documents'
import {readOffice} from '../src/import/zip'
import office from '../electron/office-export.cjs'

test('inert HTML includes structured content without fetching or retaining scripts and media',async()=>{
  const input=strToU8('<h2>Map</h2><p>North <em>Pier</em> <a href="https://example.invalid/route">map</a></p><ol><li>One<ul><li>nested</li></ul></li></ol><table><tr><th>Cost</th></tr><tr><td>225</td></tr></table><!-- private --><script>secret()</script><img src="https://example.invalid/hide.png">')
  const before=input.slice()
  const result=await convertDocument(input,'html')
  expect(result.text).toContain('## Map')
  expect(result.text).toContain('*Pier* [map](https://example.invalid/route)')
  expect(result.text).toContain('1. One\n    - nested')
  expect(result.text).toContain('| 225 |')
  expect(result.text).not.toMatch(/private|secret|hide.png/)
  expect(result.warnings.join(' ')).toMatch(/media/)
  expect(input).toEqual(before)
})

test('DOCX imports headings, lists, tables, links and explicit change labels',async()=>{
  const input=zipSync({
    '[Content_Types].xml':strToU8('<Types/>'),
    'word/document.xml':strToU8(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>
    <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Trip</w:t></w:r></w:p>
    <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/></w:numPr></w:pPr><w:r><w:rPr><w:b/></w:rPr><w:t>Deck</w:t></w:r></w:p>
    <w:p><w:del><w:r><w:delText>old</w:delText></w:r></w:del><w:ins><w:r><w:t>new</w:t></w:r></w:ins></w:p>
    <w:p><w:hyperlink r:id="x"><w:r><w:t>Map</w:t></w:r></w:hyperlink></w:p>
    <w:tbl><w:tr><w:tc><w:p><w:r><w:t>Cost</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
    </w:body></w:document>`),
    'word/_rels/document.xml.rels':strToU8('<Relationships><Relationship Type="test/hyperlink" Id="x" TargetMode="External" Target="https://example.invalid/map"/></Relationships>'),
    'word/media/p.png':new Uint8Array(0),
    'word/comments.xml':strToU8('<comments/>')
  })
  const before=input.slice()
  const result=await convertDocument(input,'docx')
  for(const token of ['# Trip','- **Deck**','[Deleted] old','[Inserted] new','[Map](https://example.invalid/map)','| Cost |'])expect(result.text).toContain(token)
  expect(result.warnings.join(' ')).toMatch(/Tracked changes/)
  expect(result.warnings.join(' ')).toMatch(/Comments/)
  expect(input).toEqual(before)
})

test('DOCX restores all six heading levels from Hearth exports without changing the original',async()=>{
  const levels=[1,2,3,4,5,6]
  const input=new Uint8Array(office.document(levels.map(n=>`<h${n}>Section ${n}</h${n}>`).join('')))
  const before=input.slice()
  const result=await convertDocument(input,'docx')
  expect(result.text.split('\n').filter(Boolean)).toEqual(levels.map(n=>'#'.repeat(n)+` **Section ${n}**`))
  expect(input).toEqual(before)
})

test('DOCX outline fallback respects named headings and lists and ignores invalid or body levels',async()=>{
  const paragraph=(props:string,text:string)=>`<w:p><w:pPr>${props}</w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`
  const outline=(value:string)=>`<w:outlineLvl w:val="${value}"/>`
  const ignored=['','-1','1.5','2abc','6','9']
  const body=[
    paragraph('<w:pStyle w:val="Heading 3"/>'+outline('0'),'Named'),
    paragraph('<w:pStyle w:val="Custom"/>'+outline('1'),'Custom'),
    paragraph('<w:numPr><w:ilvl w:val="0"/></w:numPr>'+outline('1'),'Bullet'),
    paragraph('<w:pStyle w:val="ListNumber"/>'+outline('0'),'Ordered'),
    '<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Bold</w:t></w:r></w:p>',
    paragraph('<w:outlineLvl/>','Missing'),
    ...ignored.map((value,i)=>paragraph(outline(value),'Plain '+i)),
  ].join('')
  const input=zipSync({
    '[Content_Types].xml':strToU8('<Types/>'),
    'word/document.xml':strToU8(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`),
  })
  const result=await convertDocument(input,'docx')
  expect(result.text.split('\n').filter(Boolean)).toEqual([
    '### Named','## Custom','- Bullet','1. Ordered','**Bold**','Missing',...ignored.map((_,i)=>'Plain '+i),
  ])
})

test('archive rejects path traversal, encrypted entries and incomplete or altered data',()=>{
  expect(()=>readOffice(zipSync({'../a':strToU8('x')}))).toThrow()
  const original=zipSync({'safe.xml':strToU8('text')},{level:0})
  expect(()=>readOffice(original.slice(0,-1))).toThrow()
  const damaged=original.slice()
  damaged[38]^=1
  expect(()=>readOffice(damaged)).toThrow()
  const encrypted=original.slice()
  const view=new DataView(encrypted.buffer)
  encrypted[view.getUint32(encrypted.length-6,true)+8]|=1
  expect(()=>readOffice(encrypted)).toThrow(/Password/)
})

function fixturePDF(content:string) {
  const parts = ['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
    ...[1,2].map(()=> '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 5 0 R /Resources << /Font << /F1 6 0 R >> >> >>'),
    '<< /Length '+content.length+' >>\nstream\n'+content+'\nendstream',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>']
  let data='%PDF-1.4\n'
  let table='xref\n0 7\n0000000000 65535 f \n'
  for(const [i,item]of parts.entries()){
    table+=String(data.length).padStart(10,'0')+' 00000 n \n'
    data+=(i+1)+' 0 obj\n'+item+'\nendobj\n'
  }
  return strToU8(data+table+'trailer\n<< /Root 1 0 R /Size 7 >>\nstartxref\n'+data.length+'\n%%EOF')
}
test('real PDF text preserves page boundaries, excludes empty text without OCR',async()=>{
  const input=fixturePDF('BT /F1 12 Tf 20 50 Td (Hello) Tj ET')
  const before=input.slice()
  const result=await convertDocument(input,'pdf')
  expect(result.text).toBe('## Page 1\n\nHello\n\n## Page 2\n\nHello')
  expect(result.warnings.join(' ')).toMatch(/Reading order/)
  expect(input).toEqual(before)
  await expect(convertDocument(fixturePDF('q Q'),'pdf')).rejects.toThrow(/No extractable text/)
})

test('DOCX wrapper runs retain displayed text without evaluating field instructions',async()=>{
  const archive=zipSync({
    '[Content_Types].xml':strToU8('<Types/>'),
    'word/document.xml':strToU8(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>
      <w:proofErr w:type="spellStart"/><w:smartTag><w:r><w:t>North</w:t></w:r></w:smartTag>
      <w:customXml><w:r><w:t> Pier</w:t></w:r></w:customXml>
      <w:fldSimple w:instr="DO-NOT-IMPORT"><w:r><w:t> July</w:t></w:r></w:fldSimple>
      <w:r><w:instrText>DO-NOT-IMPORT</w:instrText></w:r>
      <w:r><w:t> noon</w:t></w:r></w:p></w:body></w:document>`)
  })
  const preview=await convertDocument(archive,'docx')
  expect(preview.text).toBe('North Pier July noon')
  expect(preview.warnings.join(' ')).toMatch(/field/i)
  expect(preview.warnings.join(' ')).not.toMatch(/Unsupported Word elements/)
})

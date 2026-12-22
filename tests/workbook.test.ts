import {expect,test} from 'vitest'
import {strToU8,zipSync,unzipSync,strFromU8} from 'fflate'
import {workbook} from '../src/import/workbook'

function fixture(date1904=false,external=false) {
  return zipSync({
    '[Content_Types].xml':strToU8('<Types/>'),
    'xl/workbook.xml':strToU8(`<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><workbookPr date1904="${Number(date1904)}"/><sheets><sheet name="Private" state="veryHidden" r:id="a"/><sheet name="Trips" r:id="b"/></sheets></workbook>`),
    'xl/_rels/workbook.xml.rels':strToU8(`<Relationships><Relationship Id="b" Type="office/worksheet" ${external?'TargetMode="External"':''} Target="worksheets/sheet2.xml"/></Relationships>`),
    'xl/sharedStrings.xml':strToU8('<sst><si><t>Code</t></si><si><r><t>0</t></r><r><t>0003</t></r></si></sst>'),
    'xl/styles.xml':strToU8('<styleSheet><numFmts><numFmt numFmtId="164" formatCode="00000"/></numFmts><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="164"/></cellXfs></styleSheet>'),
    'xl/worksheets/sheet2.xml':strToU8(`<worksheet><cols><col min="4" max="4" hidden="1"/></cols><sheetData>
      <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="inlineStr"><is><t>Date</t></is></c><c r="C1" t="str"><v>Amount</v></c><c r="D1" t="str"><v>Private</v></c></row>
      <row r="2"><c r="A2" t="s"><v>1</v></c><c r="B2" s="1"><v>61</v></c><c r="C2"><f>1+3</f><v>9</v></c><c r="D2"><v>888</v></c></row>
      <row r="3" hidden="1"><c r="A3"><v>999</v></c></row>
      <row r="4"><c r="A4" s="2"><v>8</v></c><c r="C4"><f>42</f></c></row></sheetData>
      <mergeCells><mergeCell ref="A4:B4"/></mergeCells></worksheet>`),
  })
}

test('XLSX previews visible worksheet data, preserves codes and excludes private rows and columns',()=>{
  const bytes=fixture()
  const before=bytes.slice()
  const result=workbook(bytes)
  expect(bytes).toEqual(before)
  expect(result.sheets).toEqual([{name:'Private',hidden:true},{name:'Trips',hidden:false}])
  expect(result.dimensions).toBe('A1:D4')
  expect(result.text).toBe('Code,Date,Amount\r\n00003,1900-03-01,9\r\n00008,,[Unknown]')
  for(const term of ['Hidden','Merged','stale','Unknown','1900'])expect(result.warnings.join(' ')).toContain(term)
})
test('XLSX raw, calendar and range controls use source coordinates',()=>{
  expect(workbook(fixture(),{raw:true}).text).toBe('Code,Date,Amount\r\n00003,61,9\r\n8,,[Unknown]')
  expect(workbook(fixture(true),{first:2,last:2,end:2}).text).toBe('Date\r\n1904-03-02')
  expect(()=>workbook(fixture(),{sheet:0})).toThrow(/visible/)
  expect(()=>workbook(fixture(),{header:3})).toThrow(/header/)
  expect(()=>workbook(fixture(),{first:3,last:1})).toThrow(/range/)
  expect(()=>workbook(fixture(false,true))).toThrow(/external/)
})

test('a blank cover sheet does not hide later sheets',()=>{
  const parts=unzipSync(fixture())
  const book='xl/workbook.xml', rels='xl/_rels/workbook.xml.rels'
  parts[book]=strToU8(strFromU8(parts[book]).replace('state="veryHidden"',''))
  parts[rels]=strToU8(strFromU8(parts[rels]).replace('</Relationships>','<Relationship Id="a" Type="office/worksheet" Target="worksheets/sheet1.xml"/></Relationships>'))
  parts['xl/worksheets/sheet1.xml']=strToU8('<worksheet><sheetData/></worksheet>')
  const data=zipSync(parts)
  expect(workbook(data).sheets?.length).toEqual(2)
  expect(workbook(data).problem).toMatch(/no values/)
  expect(workbook(data,{sheet:1}).text).toContain('00003')
})

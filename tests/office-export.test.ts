import { expect, it } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import { worksheetValues, exportRows, type TableSnapshot } from "../src/data/export";
import { parseDelimited } from "../src/data/delimited";
import { publishDocument } from "../src/publish";
import publishModule from "../electron/publish.cjs";

async function capture(kind: string, request: Record<string, string|string[]>) {
  let archive: Uint8Array | undefined;
  const filename = "/synthetic/out." + kind;
  const publish = publishModule.createPublisher({
    dialog: { showSaveDialog: async () => ({ canceled: false, filePath: filename }) },
  }, async (_path: string, bytes: Uint8Array) => { archive = bytes; });
  expect(await publish({ isDestroyed: () => false }, new Set(), { kind, ...request })).toBe(true);
  return unzipSync(archive!);
}

it("writes only selected frozen values, with numbers and inert exact strings", async () => {
  const snapshot: TableSnapshot = {
    table: parseDelimited('Code,Amount,Text\n0012,-3,"=SUM(1,2)"\n0050,10,excluded\n0030,1234567890123456,@note\n', "csv"),
    visible: [], selected: [], revision: 4, name: "Test", ordering: "Source order", filter: "", eol: "\n",
  };
  snapshot.visible = exportRows(snapshot, "full").filter(entry => entry.index !== 1).reverse();
  const content = worksheetValues(snapshot, exportRows(snapshot, "view"), [1, 0, 2]);
  const files = await capture("xlsx", { name: "test.xlsx", content });
  expect(Object.keys(files)).toHaveLength(5);
  const sheet = strFromU8(files["xl/worksheets/sheet1.xml"]);
  expect(sheet).toContain('<c r="A3" t="n"><v>-3</v></c>');
  expect(sheet).toMatch(/A2" t="inlineStr".*?1234567890123456/);
  expect(sheet).toContain(">0012<");
  expect(sheet).toContain("=SUM(1,2)");
  expect(sheet).not.toMatch(/<f[\s>]|excluded|private\/canary|externalLink/);
});

it("writes an editable DOCX with semantic content and approved raster media only", async () => {
  const source = { id: "test", revision: 1, path: "/private/report.md", name: "report.md", kind: "md",
    text: "# Layout\n\nHello **reader**.\n\n1. First\n2. Second\n\n| Value |\n| ----- |\n| 9 |\n\n![Approved](chart.png)\n![Remote](https://example.invalid/private.png)\n" };
  const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aB9sAAAAASUVORK5CYII=";
  const { html } = publishDocument(source, new Map([["chart.png", png]]));
  const files = await capture("docx", { name: "report.md", html });
  const document = strFromU8(files["word/document.xml"]);
  expect(document).toMatch(/<w:outlineLvl[^>]+>.*Layout/);
  expect(document).toMatch(/<w:b\/>.*reader/);
  expect(document).toContain("<w:numPr>");
  expect(document).toContain("<w:tblGrid>");
  expect(document).toContain('descr="Approved"');
  expect(document).not.toMatch(/example\.invalid|private\/report/);
  expect(Object.keys(files).filter(file => file.startsWith("word/media/"))).toEqual(["word/media/image1.png"]);
  expect(Buffer.from(files["word/media/image1.png"]).equals(Buffer.from(png.split(",")[1], "base64"))).toBe(true);
});

it('writes rectangular Word grids, independent ordered lists and nested levels with inert link labels', async()=>{
  const source={id:'r',name:'Report.md',path:null,revision:2,kind:'md',text:
    '1. One\n2. Two\n    1. Nested\n\nDifferent [web label](https://example.invalid/hidden)\n\n4. Four\n\n| Name | Cost | Count |\n| --- | --- | --- |\n| Pier | 3 | 2 |'}
  const {html,warnings}=publishDocument(source)
  const archive=await capture('docx',{name:source.name,html})
  const body=strFromU8(archive['word/document.xml'])
  const numbering=strFromU8(archive['word/numbering.xml'])
  expect(body).toContain('<w:tblGrid>'+'<w:gridCol w:w="3000"/>'.repeat(3)+'</w:tblGrid>')
  expect(body).toContain('<w:ilvl w:val="1"/>')
  expect(numbering).toContain('<w:lvlOverride w:ilvl="0"><w:startOverride w:val="4"/>')
  expect(numbering).toContain('<w:lvlOverride w:ilvl="1"><w:startOverride w:val="1"/>')
  expect(body).toContain('web label')
  expect(warnings.join(' ')).toMatch(/Links are shown as text/)
  expect(strFromU8(archive['word/_rels/document.xml.rels'])).not.toMatch(/TargetMode="External"|example\.invalid/)
})

it('limits DOCX hyperlinks to approved HTTPS destinations and decodes inserted table text',async()=>{
  const source={id:'page',name:'Map.md',path:null,kind:'md',revision:2,
    text:'[Pier](https://example.invalid/pier) [Private](file:///private/data) [Unknown](https://example.invalid/others)\n\n| gross&#95;margin |\n| --- |\n| &#91;Unknown&#93; |'}
  const links=['https://example.invalid/pier']
  const {html}=publishDocument(source,new Map(),false,links)
  const files=await capture('docx',{name:source.name,html,links})
  const text=strFromU8(files['word/document.xml'])
  expect(text).toContain('gross_margin')
  expect(text).toContain('[Unknown]')
  expect(text).toContain('<w:hyperlink')
  const rels=strFromU8(files['word/_rels/document.xml.rels'])
  expect(rels).toContain('Target="https://example.invalid/pier" TargetMode="External"')
  expect(rels).not.toMatch(/private|others/)
  await expect(capture('docx',{name:source.name,html,links:['file:///private/data']})).rejects.toThrow()
})

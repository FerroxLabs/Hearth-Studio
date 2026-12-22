// Only generated OPC parts enter the archive. The renderer supplies validated
// report markup or a rectangular array of cell values, never a file or a part.
const { deflateRawSync } = require("node:zlib");
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const OFFICE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PACKAGE = "http://schemas.openxmlformats.org/package/2006/relationships";
const WORD = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const SHEET = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";

const escapeXml = value => String(value)
  .replace(/[^\u0009\u000a\u000d\u0020-\uD7ff\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, "\uFFFD")
  .replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]);

const crcTable = Uint32Array.from({ length: 256 }, (_, i) => {
  for (let k = 0; k < 8; k++) i = (i >>> 1) ^ (i & 1 ? 0xedb88320 : 0);
  return i;
});
function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
  return (crc ^ 0xffffffff) >>> 0;
}

function zip(parts) {
  const body = [], directory = [];
  let offset = 0, size = 0;
  for (const [path, content] of Object.entries(parts)) {
    const name = Buffer.from(path);
    const plain = Buffer.isBuffer(content) ? content : Buffer.from(content);
    const data = deflateRawSync(plain);
    const crc = crc32(plain);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(33, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(plain.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(33, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(plain.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    body.push(local, name, data);
    directory.push(central, name);
    offset += local.length + name.length + data.length;
    size += central.length + name.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(directory.length / 2, 8);
  end.writeUInt16LE(directory.length / 2, 10);
  end.writeUInt32LE(size, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...body, ...directory, end]);
}

const rels = entries => XML + '<Relationships xmlns="' + PACKAGE + '">' +
  entries.map(([id, type, target]) => '<Relationship Id="' + id + '" Type="' + OFFICE + "/" + type +
    '" Target="' + escapeXml(target) + (type==='hyperlink'?'" TargetMode="External"/>':'"/>')).join("") + '</Relationships>';

function types(overrides, raster = false) {
  return XML + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    (raster ? '<Default Extension="png" ContentType="image/png"/>' : "") +
    overrides.map(([part, type]) => '<Override PartName="/' + part +
      '" ContentType="application/vnd.openxmlformats-officedocument.' + type + '+xml"/>').join("") + '</Types>';
}

function columnName(index) {
  let value = index + 1, name = "";
  while (value > 0) {
    value--;
    name = String.fromCharCode(65 + value % 26) + name;
    value = Math.floor(value / 26);
  }
  return name;
}

function workbook(rows) {
  if (!Array.isArray(rows) || !rows.length || rows.length > 100001 || !Array.isArray(rows[0]) ||
      !rows[0].length || rows[0].length > 16384 || rows[0].length * rows.length > 1_200_000) {
    throw Error("Choose up to 100,000 rows and 1,200,000 cells for XLSX.");
  }
  const content = rows.map((row, ri) => {
    if (!Array.isArray(row) || row.length !== rows[0].length) throw Error("Invalid worksheet shape.");
    const cells = row.map((value, ci) => {
      const ref = columnName(ci) + (ri + 1);
      if (typeof value === "number" && ri > 0 && Number.isFinite(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER) {
        return '<c r="' + ref + '" t="n"><v>' + value + '</v></c>';
      }
      if (typeof value !== "string" || value.length > 32767) throw Error("XLSX text cells are limited to 32,767 characters.");
      // Escape literal OOXML escape patterns and preserve string line endings.
      const text = escapeXml(value.replace(/_x[0-9a-f]{4}_/gi, match => "_x005F_" + match.slice(1))).replace(/\r/g, "&#13;");
      return '<c r="' + ref + '" t="inlineStr"><is><t xml:space="preserve">' + text + '</t></is></c>';
    }).join("");
    return '<row r="' + (ri + 1) + '">' + cells + '</row>';
  }).join("");
  return zip({
    "[Content_Types].xml": types([
      ["xl/workbook.xml", "spreadsheetml.sheet.main"],
      ["xl/worksheets/sheet1.xml", "spreadsheetml.worksheet"],
    ]),
    "_rels/.rels": rels([["rId1", "officeDocument", "xl/workbook.xml"]]),
    "xl/workbook.xml": XML + '<workbook xmlns="' + SHEET + '" xmlns:r="' + OFFICE +
      '"><sheets><sheet name="Data" sheetId="1" r:id="rId1"/></sheets></workbook>',
    "xl/_rels/workbook.xml.rels": rels([["rId1", "worksheet", "worksheets/sheet1.xml"]]),
    "xl/worksheets/sheet1.xml": XML + '<worksheet xmlns="' + SHEET + '"><sheetData>' + content + '</sheetData></worksheet>',
  });
}

// Tokenize only the generated grammar accepted by publish.cjs.
function wordTree(body) {
  const root = { name: "root", children: [] };
  const stack = [root];
  for (const match of body.matchAll(/<([^>]+)>|([^<]+)/g)) {
    if (match[2] !== undefined) stack.at(-1).children.push(match[2]);
    else {
      const tag = match[1];
      if (tag.startsWith("/")) { stack.pop(); continue; }
      const node = { name: tag.split(" ", 1)[0], tag, children: [] };
      stack.at(-1).children.push(node);
      if (!["img","br","hr"].includes(node.name)) stack.push(node);
    }
  }
  return root.children;
}

const entities = { amp: "&", lt: "<", gt: ">", quot: '"' };
function decode(value) {
  return value.replace(/&(amp|lt|gt|quot|#\d{1,7});/g, (token, key) => {
    if(!key.startsWith('#'))return entities[key];
    const code=Number(key.slice(1));
    return code<=0x10ffff?String.fromCodePoint(code):token;
  });
}
function run(text, style = "") {
  return '<w:r>' + (style ? '<w:rPr>' + style + '</w:rPr>' : '') +
    decode(text).split("\n").map(line => '<w:t xml:space="preserve">' + escapeXml(line) + '</w:t>').join("<w:br/>") + '</w:r>';
}
function paragraph(text, props = "") {
  return '<w:p>' + (props ? '<w:pPr>' + props + '</w:pPr>' : '') + text + '</w:p>';
}

function document(body, pngBytes, destinations=[]) {
  const parts = {};
  const links = [["rId1","numbering","numbering.xml"]];
  const numbering = [];
  let imageId = 0;
  function image(node) {
    const match = /^img alt="([^"]*)" src="([^"]+)"$/.exec(node.tag);
    if (!match) throw Error("Invalid raster snapshot.");
    const bytes = pngBytes(match[2]);
    const factor = Math.min(1, 560 / bytes.readUInt32BE(16), 640 / bytes.readUInt32BE(20));
    const w = Math.max(1, Math.round(bytes.readUInt32BE(16) * factor * 9525));
    const h = Math.max(1, Math.round(bytes.readUInt32BE(20) * factor * 9525));
    const id = ++imageId, rid = "image" + id, name = rid + ".png";
    parts["word/media/" + name] = bytes;
    links.push([rid, "image", "media/" + name]);
    return '<w:r><w:drawing><wp:inline><wp:extent cx="' + w + '" cy="' + h +
      '"/><wp:docPr id="' + id + '" name="Image ' + id + '" descr="' + escapeXml(decode(match[1])) +
      '"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic>' +
      '<pic:nvPicPr><pic:cNvPr id="' + id + '" name="' + name + '"/><pic:cNvPicPr/></pic:nvPicPr>' +
      '<pic:blipFill><a:blip r:embed="' + rid + '"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
      '<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="' + w + '" cy="' + h + '"/></a:xfrm>' +
      '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic>' +
      '</wp:inline></w:drawing></w:r>';
  }
  function inline(nodes, style = "") {
    return nodes.map(node => {
      if (typeof node === "string") return run(node, style);
      if (node.name === "span") {
        const url=destinations[Number(node.tag.split('"')[1])];
        const id='link'+links.length;
        links.push([id,'hyperlink',url]);
        return '<w:hyperlink r:id="'+id+'">'+inline(node.children,style+'<w:u w:val="single"/>')+'</w:hyperlink>';
      }
      if (node.name === "img") return image(node);
      if (node.name === "br") return '<w:r><w:br/></w:r>';
      const property = { strong: "<w:b/>", em: "<w:i/>", del: "<w:strike/>",
        code: '<w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/>' }[node.name] || "";
      return inline(node.children, property + style);
    }).join("");
  }
  function blocks(nodes, depth = 0) {
    return nodes.map(node => {
      if (typeof node === "string") return node.trim() ? paragraph(run(node)) : "";
      if (/^h[1-6]$/.test(node.name)) {
        const level = Number(node.name[1]);
        return paragraph(inline(node.children, '<w:b/><w:sz w:val="' + (36 - 2 * level) + '"/>'),
          '<w:keepNext/><w:outlineLvl w:val="' + (level - 1) + '"/>');
      }
      if (node.name === "table") {
        const rows = node.children.flatMap(group => group.children || []).filter(row => row.name === "tr");
        const columns = Math.max(1, ...rows.map(row => row.children.filter(cell => cell.name === "th" || cell.name === "td").length));
        return '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid>' +
          ('<w:gridCol w:w="' + Math.floor(9000 / columns) + '"/>').repeat(columns) + '</w:tblGrid>' + rows.map(row =>
            '<w:tr>' + row.children.filter(cell => cell.name === "th" || cell.name === "td").map(cell =>
              '<w:tc>' + paragraph(inline(cell.children, cell.name === "th" ? "<w:b/>" : "")) + '</w:tc>').join("") + '</w:tr>'
          ).join("") + '</w:tbl>';
      }
      if (node.name === "ul" || node.name === "ol") {
        const id = numbering.length + 1;
        const level = Math.min(depth, 8);
        const start = Number(/^ol start="([0-9]{1,9})"$/.exec(node.tag)?.[1] ?? 1);
        numbering.push('<w:num w:numId="' + id + '"><w:abstractNumId w:val="' +
          (node.name === "ol" ? 1 : 0) + '"/><w:lvlOverride w:ilvl="' + level +
          '"><w:startOverride w:val="' + start + '"/></w:lvlOverride></w:num>');
        const props = '<w:numPr><w:ilvl w:val="' + level + '"/><w:numId w:val="' + id + '"/></w:numPr>';
        return node.children.filter(item => item.name === "li").map(item =>
          paragraph(inline(item.children.filter(child => child.name !== "ul" && child.name !== "ol")), props) +
          blocks(item.children.filter(child => child.name === "ul" || child.name === "ol"), depth + 1)).join("");
      }
      if (node.name === "blockquote") return paragraph(inline(node.children), '<w:ind w:left="360"/>');
      if (node.name === "img") return paragraph(image(node));
      return paragraph(inline(node.children));
    }).join("");
  }
  const output = blocks(wordTree(body));
  const abstract = (id, format) => '<w:abstractNum w:abstractNumId="' + id +
    '"><w:multiLevelType w:val="multilevel"/>' + Array.from({length:9}, (_, level) =>
      '<w:lvl w:ilvl="' + level + '"><w:start w:val="1"/><w:numFmt w:val="' + format + '"/><w:lvlText w:val="' +
      (format === 'bullet' ? '•' : '%' + (level + 1) + '.') +
      '"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="' + (360 * (level + 1)) +
      '" w:hanging="180"/></w:pPr></w:lvl>').join('') + '</w:abstractNum>';
  return zip({
    "[Content_Types].xml": types([["word/document.xml", "wordprocessingml.document.main"],
      ["word/numbering.xml", "wordprocessingml.numbering"]], imageId > 0),
    "_rels/.rels": rels([["rId1","officeDocument","word/document.xml"]]),
    "word/_rels/document.xml.rels": rels(links),
    "word/numbering.xml": XML + '<w:numbering xmlns:w="' + WORD + '">' +
      abstract(0,"bullet") + abstract(1,"decimal") + numbering.join("") + '</w:numbering>',
    "word/document.xml": XML + '<w:document xmlns:w="' + WORD + '" xmlns:r="' + OFFICE +
      '" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body>' +
      output + '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1020" w:right="1020" w:bottom="1020" w:left="1020"/></w:sectPr></w:body></w:document>',
    ...parts,
  });
}

module.exports = { workbook, document };

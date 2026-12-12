import test from "node:test";
import assert from "node:assert/strict";
import {
  fileKind,
  fileExt,
  formatBytes,
  parseZip,
  decodeDocx,
  decodeXlsx,
  decodePptx,
  decodeOpenDoc,
  parseDelimited,
  renderMarkdown,
  extractRtfText,
  parseIcs,
  extractEmbeddedJpeg,
} from "../public/js/file-formats.js";

/** Build a valid ZIP (stored or deflate-raw) for testing Office decoders. */
async function makeZip(files, compress = true) {
  const enc = new TextEncoder();
  const chunks = [];
  const central = [];
  let offset = 0;

  for (const [name, content] of Object.entries(files)) {
    const nameBytes = enc.encode(name);
    const raw = content instanceof Uint8Array ? content : enc.encode(content);
    let data = raw;
    let method = 0;
    if (compress) {
      const cs = new CompressionStream("deflate-raw");
      const w = cs.writable.getWriter();
      w.write(raw);
      w.close();
      const parts = [];
      const r = cs.readable.getReader();
      for (;;) {
        const { value, done } = await r.read();
        if (done) break;
        parts.push(value);
      }
      const total = parts.reduce((n, p) => n + p.byteLength, 0);
      data = new Uint8Array(total);
      let pos = 0;
      for (const p of parts) {
        data.set(p, pos);
        pos += p.byteLength;
      }
      method = 8;
    }

    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(8, method, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, raw.length, true);
    lv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);

    const cd = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(10, method, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, raw.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    cd.set(nameBytes, 46);

    chunks.push(local, data);
    central.push(cd);
    offset += local.length + data.length;
  }

  const cdStart = offset;
  const cdSize = central.reduce((n, c) => n + c.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, central.length, true);
  ev.setUint16(10, central.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, cdStart, true);

  const all = [...chunks, ...central, eocd];
  const out = new Uint8Array(all.reduce((n, a) => n + a.length, 0));
  let pos = 0;
  for (const a of all) {
    out.set(a, pos);
    pos += a.length;
  }
  return out;
}

test("fileKind detects extensions and MIME types accurately", () => {
  assert.equal(fileExt("Rider Snekker Andersen 2026.docx"), "docx");
  assert.equal(fileKind("Rider.pdf"), "pdf");
  assert.equal(fileKind("Kjøreplan.png"), "image");
  assert.equal(fileKind("IMG_0429.HEIC"), "heic");
  assert.equal(fileKind("Rider.docx"), "docx");
  assert.equal(fileKind("Budget.xlsx"), "xlsx");
  assert.equal(fileKind("Deck.pptx"), "pptx");
  assert.equal(fileKind("soundcheck.mp3"), "audio");
  assert.equal(fileKind("promo.mp4"), "video");
  assert.equal(fileKind("unknown", "application/pdf"), "pdf");
  assert.equal(formatBytes(18_100_000), "17.3 MB");
});

test("parseZip and decodeDocx render headings, formatting, lists, tables and safe links", async () => {
  const zip = await makeZip({
    "word/document.xml": `<?xml version="1.0" encoding="UTF-8"?>
      <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
                  xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
        <w:body>
          <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Teknisk Rider</w:t></w:r></w:p>
          <w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Get-in:</w:t></w:r><w:r><w:t> 14:30 &amp; lydprøve</w:t></w:r></w:p>
          <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/></w:numPr></w:pPr><w:r><w:t>2 mikrofoner</w:t></w:r></w:p>
          <w:p><w:hyperlink r:id="rId1"><w:r><w:t>Sceneplan</w:t></w:r></w:hyperlink></w:p>
          <w:p><w:hyperlink r:id="rIdBad"><w:r><w:t>IgnoredJS</w:t></w:r></w:hyperlink></w:p>
          <w:tbl>
            <w:tr><w:tc><w:p><w:r><w:t>Kanal</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Mikrofon</w:t></w:r></w:p></w:tc></w:tr>
            <w:tr><w:tc><w:p><w:r><w:t>1</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>SM58</w:t></w:r></w:p></w:tc></w:tr>
          </w:tbl>
        </w:body>
      </w:document>`,
    "word/_rels/document.xml.rels": `<?xml version="1.0" encoding="UTF-8"?>
      <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rId1" Target="https://buenkulturhus.no/" TargetMode="External"/>
        <Relationship Id="rIdBad" Target="javascript:alert(1)" TargetMode="External"/>
      </Relationships>`,
  });
  const entries = parseZip(zip);
  assert.ok(entries.has("word/document.xml"));
  const html = await decodeDocx(zip);
  assert.match(html, /<h1>Teknisk Rider<\/h1>/);
  assert.match(html, /<strong>Get-in:<\/strong> 14:30 &amp; lydprøve/);
  assert.match(html, /<ul>\n<li>2 mikrofoner<\/li>\n<\/ul>/);
  assert.match(html, /href="https:\/\/buenkulturhus\.no\/"/);
  assert.ok(!html.includes("javascript:"));
  assert.match(html, /<th><p>Kanal<\/p><\/th>/);
  assert.match(html, /<td><p>SM58<\/p><\/td>/);
});

test("decodeXlsx reads shared strings, sheets and sparse cell columns", async () => {
  const zip = await makeZip({
    "xl/sharedStrings.xml": `<sst><si><t>Tid</t></si><si><t>Hva</t></si><si><t>Innslipp</t></si></sst>`,
    "xl/workbook.xml": `<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
      <sheets><sheet name="Kjøreplan" r:id="rId1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`,
    "xl/worksheets/sheet1.xml": `<worksheet><sheetData>
      <row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row>
      <row r="2"><c r="A2"><v>1930</v></c><c r="C2" t="s"><v>2</v></c></row>
    </sheetData></worksheet>`,
  });
  const sheets = await decodeXlsx(zip);
  assert.equal(sheets.length, 1);
  assert.equal(sheets[0].name, "Kjøreplan");
  assert.deepEqual(sheets[0].rows, [
    ["Tid", "", "Hva"],
    ["1930", "", "Innslipp"],
  ]);
});

test("decodePptx and decodeOpenDoc extract slides and text cleanly", async () => {
  const pptx = await makeZip({
    "ppt/slides/slide2.xml": `<sld><p><r><t>Slide Two</t></r></p></sld>`,
    "ppt/slides/slide1.xml": `<sld><p><r><t>Welcome</t></r></p><p><r><t>Buen</t></r></p></sld>`,
  });
  const slides = await decodePptx(pptx);
  assert.deepEqual(slides.map((s) => s.lines), [["Welcome", "Buen"], ["Slide Two"]]);

  const odt = await makeZip({
    "content.xml": `<office:document-content><office:body><office:text>
      <text:h text:outline-level="1">Info</text:h>
      <text:p>Hei &lt;verden&gt;</text:p>
    </office:text></office:body></office:document-content>`,
  });
  const doc = await decodeOpenDoc(odt, "odt");
  assert.equal(doc.type, "html");
  assert.match(doc.html, /<h1>Info<\/h1>/);
  assert.match(doc.html, /<p>Hei &lt;verden&gt;<\/p>/);
});

test("parseDelimited, renderMarkdown, extractRtfText, parseIcs and extractEmbeddedJpeg work", () => {
  const rows = parseDelimited('Tid;Hva\n19:30;"Dører, sal 1"\n20:00;Konsert');
  assert.deepEqual(rows, [["Tid", "Hva"], ["19:30", "Dører, sal 1"], ["20:00", "Konsert"]]);

  const md = renderMarkdown("# Plan\n- **19:30** Doors\n<script>x</script>");
  assert.match(md, /<h1>Plan<\/h1>/);
  assert.match(md, /<strong>19:30<\/strong> Doors/);
  assert.ok(!md.includes("<script>"));

  const rtf = extractRtfText("{\\rtf1\\ansi{\\fonttbl{\\f0 Arial;}}Hei \\u248?l\\par Get-in 14:30}");
  assert.equal(rtf, "Hei øl\nGet-in 14:30");

  const ics = parseIcs("BEGIN:VEVENT\r\nSUMMARY:Konsert\r\nLOCATION:Storsalen\r\nEND:VEVENT");
  assert.deepEqual(ics, [{ SUMMARY: "Konsert", LOCATION: "Storsalen" }]);

  // Fake HEIC bytes containing an embedded 1200-byte JPEG thumbnail
  const fakeHeic = new Uint8Array(1500);
  fakeHeic.set([0xff, 0xd8, 0xff, 0xe1], 100);
  fakeHeic.set([0xff, 0xd9], 1300);
  const jpg = extractEmbeddedJpeg(fakeHeic);
  assert.ok(jpg);
  assert.equal(jpg.byteLength, 1202);
});

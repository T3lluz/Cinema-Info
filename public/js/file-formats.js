/**
 * Pure, zero-dependency file format detection and document decoders for
 * in-app previews: ZIP (via native DecompressionStream), DOCX, XLSX, PPTX,
 * ODT/ODS/ODP, CSV/TSV, Markdown, RTF, ICS, JSON and HEIC thumbnail scan.
 *
 * Uses only standard Web APIs (DecompressionStream, TextDecoder, DataView)
 * so it runs both in the browser and in Node unit tests.
 */

const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export function fileExt(name = "") {
  const m = String(name).trim().match(/\.([a-z0-9]{1,8})(?:[?#].*)?$/i);
  return m ? m[1].toLowerCase() : "";
}

const KIND_MAP = {
  // Images
  png: "image", jpg: "image", jpeg: "image", gif: "image", webp: "image",
  avif: "image", bmp: "image", ico: "image", svg: "svg",
  heic: "heic", heif: "heic",
  // Documents
  pdf: "pdf",
  docx: "docx", xlsx: "xlsx", pptx: "pptx",
  odt: "odt", ods: "ods", odp: "odp",
  rtf: "rtf",
  // Text & data
  txt: "text", log: "text", md: "md", markdown: "md",
  csv: "csv", tsv: "tsv", json: "json", xml: "text", ics: "ics",
  // Media
  mp3: "audio", wav: "audio", ogg: "audio", m4a: "audio", aac: "audio", flac: "audio",
  mp4: "video", webm: "video", mov: "video",
};

export function fileKind(name = "", mime = "") {
  const ext = fileExt(name);
  if (ext && KIND_MAP[ext]) return KIND_MAP[ext];
  const m = String(mime || "").split(";")[0].trim().toLowerCase();
  if (m === "application/pdf") return "pdf";
  if (m === "image/heic" || m === "image/heif") return "heic";
  if (m === "image/svg+xml") return "svg";
  if (m.startsWith("image/")) return "image";
  if (m.startsWith("audio/")) return "audio";
  if (m.startsWith("video/")) return "video";
  if (m === "text/csv") return "csv";
  if (m === "text/tab-separated-values") return "tsv";
  if (m === "application/json") return "json";
  if (m === "text/calendar") return "ics";
  if (m === "application/rtf" || m === "text/rtf") return "rtf";
  if (m.startsWith("text/")) return "text";
  if (m.includes("wordprocessingml")) return "docx";
  if (m.includes("spreadsheetml")) return "xlsx";
  if (m.includes("presentationml")) return "pptx";
  if (m.includes("opendocument.text")) return "odt";
  if (m.includes("opendocument.spreadsheet")) return "ods";
  if (m.includes("opendocument.presentation")) return "odp";
  return "other";
}

export function isBrowserThumbImage(name = "", mime = "") {
  const k = fileKind(name, mime);
  return k === "image" || k === "svg";
}

export function formatBytes(n) {
  if (!Number.isFinite(n) || n <= 0) return "";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/* —— Minimal ZIP reader (Central Directory + DecompressionStream) ——— */

const MAX_ZIP_ENTRIES = 500;
const MAX_ZIP_UNCOMPRESSED = 25 * 1024 * 1024;

async function inflateRaw(compressed) {
  const ds = new DecompressionStream("deflate-raw");
  const writer = ds.writable.getWriter();
  writer.write(compressed);
  writer.close();
  const chunks = [];
  const reader = ds.readable.getReader();
  let total = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_ZIP_UNCOMPRESSED) throw new Error("Entry too large");
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.byteLength;
  }
  return out;
}

/**
 * Parse a ZIP archive (DOCX/XLSX/PPTX/ODT/ODS/ODP) into a lazy entry map:
 *   entries.get("word/document.xml") → { name, size, bytes(), text() }
 */
export function parseZip(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const len = bytes.byteLength;
  if (len < 22) throw new Error("Not a ZIP file");

  // Locate End of Central Directory (PK\x05\x06) scanning backwards up to 65KB.
  const minPos = Math.max(0, len - 65557);
  let eocd = -1;
  for (let i = len - 22; i >= minPos; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("ZIP directory not found");

  const entryCount = view.getUint16(eocd + 10, true);
  const cdSize = view.getUint32(eocd + 12, true);
  const cdOffset = view.getUint32(eocd + 16, true);
  if (entryCount > MAX_ZIP_ENTRIES || cdOffset + cdSize > len) {
    throw new Error("Invalid ZIP directory");
  }

  const utf8 = new TextDecoder("utf-8", { fatal: false });
  const entries = new Map();
  let offset = cdOffset;
  for (let i = 0; i < entryCount && offset + 46 <= cdOffset + cdSize; i++) {
    if (view.getUint32(offset, true) !== 0x02014b50) break;
    const method = view.getUint16(offset + 10, true);
    const compSize = view.getUint32(offset + 20, true);
    const uncompSize = view.getUint32(offset + 24, true);
    const nameLen = view.getUint16(offset + 28, true);
    const extraLen = view.getUint16(offset + 30, true);
    const commentLen = view.getUint16(offset + 32, true);
    const localOffset = view.getUint32(offset + 42, true);
    const name = utf8.decode(bytes.subarray(offset + 46, offset + 46 + nameLen));
    offset += 46 + nameLen + extraLen + commentLen;

    if (name.endsWith("/")) continue;
    entries.set(name, {
      name,
      method,
      compSize,
      size: uncompSize,
      async bytes() {
        if (uncompSize > MAX_ZIP_UNCOMPRESSED) throw new Error("Entry too large");
        if (localOffset + 30 > len || view.getUint32(localOffset, true) !== 0x04034b50) {
          throw new Error("Invalid local header");
        }
        const lName = view.getUint16(localOffset + 26, true);
        const lExtra = view.getUint16(localOffset + 28, true);
        const dataStart = localOffset + 30 + lName + lExtra;
        const slice = bytes.subarray(dataStart, dataStart + compSize);
        if (method === 0) return slice.slice();
        if (method === 8) return await inflateRaw(slice);
        throw new Error(`Unsupported ZIP method ${method}`);
      },
      async text() {
        return utf8.decode(await this.bytes());
      },
    });
  }
  return entries;
}

/* —— Lightweight XML tag walker (works in browser AND Node) ——————— */

const decodeXml = (s) =>
  String(s || "")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");

function parseAttrs(raw) {
  const out = {};
  const re = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(raw))) out[m[1]] = decodeXml(m[2] ?? m[3] ?? "");
  return out;
}

/** Parse XML string into a simple tree `{ tag, local, attrs, children, text }`. */
export function parseXml(xml) {
  const root = { tag: "#root", local: "#root", attrs: {}, children: [], text: "" };
  const stack = [root];
  const re = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[([\s\S]*?)\]\]>|<(\/)?([\w:.-]+)([^>]*?)(\/)?>|([^<]+)/g;
  let m;
  while ((m = re.exec(xml))) {
    const parent = stack[stack.length - 1];
    if (m[1] !== undefined) {
      parent.children.push({ tag: "#text", local: "#text", text: m[1] });
    } else if (m[6] !== undefined) {
      parent.children.push({ tag: "#text", local: "#text", text: decodeXml(m[6]) });
    } else if (m[3]) {
      const closing = Boolean(m[2]);
      const selfClosing = Boolean(m[5]);
      const tag = m[3];
      if (closing) {
        for (let i = stack.length - 1; i > 0; i--) {
          if (stack[i].tag === tag) {
            stack.length = i;
            break;
          }
        }
      } else {
        const idx = tag.indexOf(":");
        const node = {
          tag,
          local: idx >= 0 ? tag.slice(idx + 1) : tag,
          attrs: parseAttrs(m[4] || ""),
          children: [],
          text: "",
        };
        parent.children.push(node);
        if (!selfClosing) stack.push(node);
      }
    }
  }
  return root;
}

function findAll(node, local, out = []) {
  if (!node?.children) return out;
  for (const c of node.children) {
    if (c.local === local) out.push(c);
    if (c.children) findAll(c, local, out);
  }
  return out;
}

function findOne(node, local) {
  if (!node?.children) return null;
  for (const c of node.children) {
    if (c.local === local) return c;
    const deeper = findOne(c, local);
    if (deeper) return deeper;
  }
  return null;
}

function textOf(node) {
  if (!node) return "";
  if (node.local === "#text") return node.text;
  return (node.children || []).map(textOf).join("");
}

function attrVal(node, localName) {
  if (!node?.attrs) return "";
  if (localName in node.attrs) return node.attrs[localName];
  const suffix = ":" + localName;
  for (const [k, v] of Object.entries(node.attrs)) {
    if (k.endsWith(suffix)) return v;
  }
  return "";
}

function parseRels(xml) {
  const map = new Map();
  if (!xml) return map;
  const tree = parseXml(xml);
  for (const rel of findAll(tree, "Relationship")) {
    const id = rel.attrs.Id;
    const target = rel.attrs.Target;
    if (id && target) map.set(id, { target, mode: rel.attrs.TargetMode || "", type: rel.attrs.Type || "" });
  }
  return map;
}

function resolveZipPath(baseDir, target) {
  const clean = target.replace(/^\/+/, "");
  if (target.startsWith("/")) return clean;
  const parts = (baseDir ? baseDir.split("/") : []).concat(clean.split("/"));
  const out = [];
  for (const p of parts) {
    if (!p || p === ".") continue;
    if (p === "..") out.pop();
    else out.push(p);
  }
  return out.join("/");
}

function mediaMime(path) {
  const ext = fileExt(path);
  return (
    {
      png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif",
      webp: "image/webp", bmp: "image/bmp", svg: "image/svg+xml",
    }[ext] || "application/octet-stream"
  );
}

/* —— DOCX decoder —————————————————————————————————————————————————— */

/**
 * Decode a .docx ArrayBuffer/Uint8Array into `{ html, media }`.
 * `media` is an array of `{ placeholder, bytes, mime }` so the caller can
 * bind blob URLs (or omit in headless tests).
 */
export async function decodeDocx(buffer, makeBlobUrl = null) {
  const zip = parseZip(buffer);
  const docEntry = zip.get("word/document.xml");
  if (!docEntry) throw new Error("Missing word/document.xml");
  const docXml = parseXml(await docEntry.text());
  const relsEntry = zip.get("word/_rels/document.xml.rels");
  const rels = relsEntry ? parseRels(await relsEntry.text()) : new Map();

  // Preload referenced embedded images if a blob factory is provided.
  const imgUrls = new Map();
  if (makeBlobUrl) {
    for (const [id, rel] of rels.entries()) {
      if (rel.mode === "External") continue;
      const zipPath = resolveZipPath("word", rel.target);
      if (!/\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(zipPath)) continue;
      const entry = zip.get(zipPath);
      if (!entry) continue;
      try {
        const raw = await entry.bytes();
        imgUrls.set(id, makeBlobUrl(raw, mediaMime(zipPath)));
      } catch {
        // Skip unreadable image.
      }
    }
  }

  function renderRun(r) {
    const rPr = findOne(r, "rPr");
    const bold = Boolean(rPr && findOne(rPr, "b") && attrVal(findOne(rPr, "b"), "val") !== "0");
    const italic = Boolean(rPr && findOne(rPr, "i") && attrVal(findOne(rPr, "i"), "val") !== "0");
    const strike = Boolean(rPr && findOne(rPr, "strike") && attrVal(findOne(rPr, "strike"), "val") !== "0");
    const underline = Boolean(rPr && findOne(rPr, "u") && attrVal(findOne(rPr, "u"), "val") !== "none");

    let inner = "";
    for (const c of r.children || []) {
      if (c.local === "t") inner += esc(textOf(c));
      else if (c.local === "tab") inner += "&emsp;";
      else if (c.local === "br" || c.local === "cr") inner += "<br>";
      else if (c.local === "drawing" || c.local === "pict") {
        const blip = findOne(c, "blip") || findOne(c, "imagedata");
        const rid = blip ? (attrVal(blip, "embed") || attrVal(blip, "id")) : "";
        const src = rid && imgUrls.get(rid);
        if (src) inner += `<img class="fp-doc-img" src="${esc(src)}" alt="">`;
      }
    }
    if (!inner) return "";
    if (bold) inner = `<strong>${inner}</strong>`;
    if (italic) inner = `<em>${inner}</em>`;
    if (underline) inner = `<u>${inner}</u>`;
    if (strike) inner = `<s>${inner}</s>`;
    return inner;
  }

  function renderParagraph(p) {
    const pPr = findOne(p, "pPr");
    const style = attrVal(findOne(pPr, "pStyle"), "val") || "";
    const isList = Boolean(findOne(pPr, "numPr"));
    let html = "";
    for (const c of p.children || []) {
      if (c.local === "r") html += renderRun(c);
      else if (c.local === "hyperlink") {
        const rid = attrVal(c, "id");
        const rel = rid && rels.get(rid);
        const linkText = (c.children || []).filter((x) => x.local === "r").map(renderRun).join("");
        if (rel && /^(https?:|mailto:)/i.test(rel.target)) {
          html += `<a href="${esc(rel.target)}" target="_blank" rel="noopener noreferrer">${linkText}</a>`;
        } else {
          html += linkText;
        }
      }
    }
    if (!html.trim()) return { html: "", isList: false };
    const hm = style.match(/^(?:Heading|Overskrift|Title|Subtitle)\s*(\d)?/i);
    if (hm) {
      const level = /^Title$/i.test(style) ? 1 : /^Subtitle$/i.test(style) ? 2 : Math.min(4, Math.max(1, Number(hm[1] || 2)));
      return { html: `<h${level}>${html}</h${level}>`, isList: false };
    }
    if (isList) return { html: `<li>${html}</li>`, isList: true };
    return { html: `<p>${html}</p>`, isList: false };
  }

  function renderTable(tbl) {
    const rows = (tbl.children || []).filter((c) => c.local === "tr");
    if (!rows.length) return "";
    const body = rows.map((tr, rIdx) => {
      const cells = (tr.children || []).filter((c) => c.local === "tc");
      const tag = rIdx === 0 ? "th" : "td";
      const tds = cells.map((tc) => {
        const parts = (tc.children || [])
          .filter((c) => c.local === "p")
          .map((p) => renderParagraph(p).html)
          .filter(Boolean)
          .join("");
        return `<${tag}>${parts || "&nbsp;"}</${tag}>`;
      }).join("");
      return `<tr>${tds}</tr>`;
    }).join("");
    return `<div class="fp-table-wrap"><table class="fp-table">${body}</table></div>`;
  }

  const body = findOne(docXml, "body") || docXml;
  const blocks = [];
  let inList = false;
  for (const child of body.children || []) {
    if (child.local === "p") {
      const rendered = renderParagraph(child);
      if (!rendered.html) continue;
      if (rendered.isList && !inList) {
        blocks.push("<ul>");
        inList = true;
      } else if (!rendered.isList && inList) {
        blocks.push("</ul>");
        inList = false;
      }
      blocks.push(rendered.html);
    } else if (child.local === "tbl") {
      if (inList) {
        blocks.push("</ul>");
        inList = false;
      }
      const tblHtml = renderTable(child);
      if (tblHtml) blocks.push(tblHtml);
    }
  }
  if (inList) blocks.push("</ul>");
  return blocks.join("\n");
}

/* —— XLSX decoder —————————————————————————————————————————————————— */

function colIndex(ref) {
  const letters = (ref || "").replace(/[^A-Z]/gi, "").toUpperCase();
  let n = 0;
  for (let i = 0; i < letters.length; i++) n = n * 26 + (letters.charCodeAt(i) - 64);
  return Math.max(0, n - 1);
}

/** Decode .xlsx into `[{ name, rows: string[][] }]`. */
export async function decodeXlsx(buffer) {
  const zip = parseZip(buffer);
  const shared = [];
  const ssEntry = zip.get("xl/sharedStrings.xml");
  if (ssEntry) {
    const ssXml = parseXml(await ssEntry.text());
    for (const si of findAll(ssXml, "si")) {
      shared.push(findAll(si, "t").map(textOf).join(""));
    }
  }

  const wbEntry = zip.get("xl/workbook.xml");
  const relsEntry = zip.get("xl/_rels/workbook.xml.rels");
  const rels = relsEntry ? parseRels(await relsEntry.text()) : new Map();
  const sheetDefs = [];
  if (wbEntry) {
    const wbXml = parseXml(await wbEntry.text());
    for (const sh of findAll(wbXml, "sheet")) {
      const name = sh.attrs.name || "Sheet";
      const rid = attrVal(sh, "id");
      const rel = rid && rels.get(rid);
      const path = rel ? resolveZipPath("xl", rel.target) : "";
      if (path && zip.has(path)) sheetDefs.push({ name, path });
    }
  }
  if (!sheetDefs.length) {
    for (const key of [...zip.keys()].filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k)).sort()) {
      sheetDefs.push({ name: key.replace(/^.*\//, "").replace(/\.xml$/i, ""), path: key });
    }
  }

  const sheets = [];
  for (const def of sheetDefs.slice(0, 12)) {
    const xml = parseXml(await zip.get(def.path).text());
    const rows = [];
    let maxCol = 0;
    for (const row of findAll(xml, "row").slice(0, 500)) {
      const vals = [];
      let nextCol = 0;
      for (const c of (row.children || []).filter((x) => x.local === "c")) {
        const col = c.attrs.r ? colIndex(c.attrs.r) : nextCol;
        nextCol = col + 1;
        if (col > 40) continue;
        const type = c.attrs.t || "";
        let value = "";
        if (type === "s") {
          const v = findOne(c, "v");
          value = shared[Number(textOf(v))] ?? "";
        } else if (type === "inlineStr") {
          value = findAll(c, "t").map(textOf).join("");
        } else if (type === "b") {
          value = textOf(findOne(c, "v")) === "1" ? "TRUE" : "FALSE";
        } else {
          value = textOf(findOne(c, "v"));
        }
        vals[col] = value;
        if (value !== "" && col + 1 > maxCol) maxCol = col + 1;
      }
      if (vals.some((v) => v != null && v !== "")) rows.push(vals);
    }
    const normalized = rows.map((r) => Array.from({ length: maxCol }, (_, i) => r[i] ?? ""));
    sheets.push({ name: def.name, rows: normalized });
  }
  return sheets;
}

/* —— PPTX decoder —————————————————————————————————————————————————— */

/** Decode .pptx into `[{ index, lines: string[], images: string[] }]`. */
export async function decodePptx(buffer, makeBlobUrl = null) {
  const zip = parseZip(buffer);
  const slideKeys = [...zip.keys()]
    .filter((k) => /^ppt\/slides\/slide(\d+)\.xml$/i.test(k))
    .sort((a, b) => Number(a.match(/(\d+)\.xml$/)[1]) - Number(b.match(/(\d+)\.xml$/)[1]));
  const slides = [];
  for (let i = 0; i < slideKeys.length && i < 60; i++) {
    const key = slideKeys[i];
    const xml = parseXml(await zip.get(key).text());
    const lines = [];
    for (const p of findAll(xml, "p")) {
      const line = findAll(p, "t").map(textOf).join("").trim();
      if (line) lines.push(line);
    }
    const images = [];
    if (makeBlobUrl) {
      const relPath = key.replace("ppt/slides/", "ppt/slides/_rels/") + ".rels";
      const relEntry = zip.get(relPath);
      if (relEntry) {
        const rels = parseRels(await relEntry.text());
        for (const rel of rels.values()) {
          if (rel.mode === "External") continue;
          const imgPath = resolveZipPath("ppt/slides", rel.target);
          if (!/\.(png|jpe?g|gif|webp|bmp)$/i.test(imgPath)) continue;
          const entry = zip.get(imgPath);
          if (!entry) continue;
          try {
            images.push(makeBlobUrl(await entry.bytes(), mediaMime(imgPath)));
          } catch {
            // Skip unreadable slide image.
          }
        }
      }
    }
    slides.push({ index: i + 1, lines, images });
  }
  return slides;
}

/* —— OpenDocument (ODT / ODS / ODP) decoder ———————————————————————— */

export async function decodeOpenDoc(buffer, kind) {
  const zip = parseZip(buffer);
  const content = zip.get("content.xml");
  if (!content) throw new Error("Missing content.xml");
  const xml = parseXml(await content.text());

  if (kind === "ods") {
    const sheets = [];
    for (const tbl of findAll(xml, "table").slice(0, 10)) {
      const name = attrVal(tbl, "name") || `Sheet ${sheets.length + 1}`;
      const rows = [];
      let maxCol = 0;
      for (const tr of findAll(tbl, "table-row").slice(0, 400)) {
        const vals = [];
        for (const tc of (tr.children || []).filter((c) => c.local === "table-cell")) {
          const repeat = Math.min(20, Number(attrVal(tc, "number-columns-repeated")) || 1);
          const text = findAll(tc, "p").map(textOf).join(" ").trim();
          for (let r = 0; r < repeat && vals.length < 40; r++) vals.push(text);
        }
        while (vals.length && !vals[vals.length - 1]) vals.pop();
        if (vals.length) {
          maxCol = Math.max(maxCol, vals.length);
          rows.push(vals);
        }
      }
      sheets.push({ name, rows: rows.map((r) => Array.from({ length: maxCol }, (_, i) => r[i] ?? "")) });
    }
    return { type: "sheets", sheets };
  }

  if (kind === "odp") {
    const slides = findAll(xml, "page").slice(0, 60).map((page, i) => ({
      index: i + 1,
      lines: findAll(page, "p").map(textOf).map((s) => s.trim()).filter(Boolean),
      images: [],
    }));
    return { type: "slides", slides };
  }

  const blocks = [];
  for (const node of findAll(xml, "h").concat([])) {
    void node;
  }
  const officeText = findOne(xml, "text") || xml;
  for (const child of officeText.children || []) {
    if (child.local === "h") {
      const lvl = Math.min(4, Math.max(1, Number(attrVal(child, "outline-level")) || 2));
      const txt = textOf(child).trim();
      if (txt) blocks.push(`<h${lvl}>${esc(txt)}</h${lvl}>`);
    } else if (child.local === "p") {
      const txt = textOf(child).trim();
      if (txt) blocks.push(`<p>${esc(txt)}</p>`);
    } else if (child.local === "list") {
      const items = findAll(child, "list-item").map((li) => textOf(li).trim()).filter(Boolean);
      if (items.length) blocks.push(`<ul>${items.map((it) => `<li>${esc(it)}</li>`).join("")}</ul>`);
    } else if (child.local === "table") {
      const rows = findAll(child, "table-row").map((tr, rIdx) => {
        const tag = rIdx === 0 ? "th" : "td";
        const cells = (tr.children || []).filter((c) => c.local === "table-cell")
          .map((tc) => `<${tag}>${esc(textOf(tc).trim())}</${tag}>`).join("");
        return `<tr>${cells}</tr>`;
      }).join("");
      if (rows) blocks.push(`<div class="fp-table-wrap"><table class="fp-table">${rows}</table></div>`);
    }
  }
  return { type: "html", html: blocks.join("\n") };
}

/* —— CSV / TSV parser —————————————————————————————————————————————— */

export function parseDelimited(text, forceTab = false) {
  const clean = String(text || "").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const firstLine = clean.split("\n")[0] || "";
  const sep = forceTab
    ? "\t"
    : (firstLine.split(";").length > firstLine.split(",").length ? ";" : ",");

  const rows = [];
  let row = [];
  let cell = "";
  let inQuotes = false;
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"' && clean[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"' && cell === "") {
      inQuotes = true;
    } else if (ch === sep) {
      row.push(cell);
      cell = "";
    } else if (ch === "\n") {
      row.push(cell);
      if (row.some((v) => v !== "")) rows.push(row);
      row = [];
      cell = "";
      if (rows.length >= 500) break;
    } else {
      cell += ch;
    }
  }
  if (cell !== "" || row.length) {
    row.push(cell);
    if (row.some((v) => v !== "")) rows.push(row);
  }
  const maxCol = rows.reduce((n, r) => Math.max(n, r.length), 0);
  return rows.map((r) => Array.from({ length: maxCol }, (_, i) => r[i] ?? ""));
}

/* —— Safe Markdown renderer ———————————————————————————————————————— */

export function renderMarkdown(raw) {
  const lines = String(raw || "").replace(/\r\n/g, "\n").split("\n");
  const out = [];
  let inCode = false;
  let codeBuf = [];
  let inList = false;

  const inline = (s) =>
    esc(s)
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/\*([^*]+)\*/g, "<em>$1</em>")
      .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');

  const closeList = () => {
    if (inList) {
      out.push("</ul>");
      inList = false;
    }
  };

  for (const line of lines) {
    if (/^```/.test(line.trim())) {
      closeList();
      if (inCode) {
        out.push(`<pre class="fp-code">${esc(codeBuf.join("\n"))}</pre>`);
        codeBuf = [];
        inCode = false;
      } else {
        inCode = true;
      }
      continue;
    }
    if (inCode) {
      codeBuf.push(line);
      continue;
    }
    if (!line.trim()) {
      closeList();
      continue;
    }
    const hm = line.match(/^(#{1,4})\s+(.+)$/);
    if (hm) {
      closeList();
      out.push(`<h${hm[1].length}>${inline(hm[2])}</h${hm[1].length}>`);
      continue;
    }
    if (/^[-*_]{3,}\s*$/.test(line.trim())) {
      closeList();
      out.push("<hr>");
      continue;
    }
    const bq = line.match(/^>\s?(.*)$/);
    if (bq) {
      closeList();
      out.push(`<blockquote>${inline(bq[1])}</blockquote>`);
      continue;
    }
    const li = line.match(/^\s*(?:[-*+]|\d+\.)\s+(.+)$/);
    if (li) {
      if (!inList) {
        out.push("<ul>");
        inList = true;
      }
      out.push(`<li>${inline(li[1])}</li>`);
      continue;
    }
    closeList();
    out.push(`<p>${inline(line)}</p>`);
  }
  closeList();
  if (inCode && codeBuf.length) out.push(`<pre class="fp-code">${esc(codeBuf.join("\n"))}</pre>`);
  return out.join("\n");
}

/* —— RTF plain-text extractor —————————————————————————————————————— */

export function extractRtfText(raw) {
  const src = String(raw || "");
  const skipDestinations = new Set([
    "fonttbl", "colortbl", "stylesheet", "info", "pict", "object", "header", "footer", "themedata", "colorschememapping",
  ]);
  const stack = [{ skip: false, uc: 1 }];
  let out = "";
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === "{") {
      const top = stack[stack.length - 1];
      stack.push({ skip: top.skip, uc: top.uc });
      i++;
    } else if (ch === "}") {
      if (stack.length > 1) stack.pop();
      i++;
    } else if (ch === "\\") {
      i++;
      if (i >= src.length) break;
      const next = src[i];
      const top = stack[stack.length - 1];
      if (next === "\\" || next === "{" || next === "}") {
        if (!top.skip) out += next;
        i++;
      } else if (next === "~") {
        if (!top.skip) out += " ";
        i++;
      } else if (next === "'") {
        const hex = src.slice(i + 1, i + 3);
        if (/^[0-9a-f]{2}$/i.test(hex)) {
          if (!top.skip) out += String.fromCharCode(parseInt(hex, 16));
          i += 3;
        } else i++;
      } else if (next === "*") {
        top.skip = true;
        i++;
      } else if (/[a-z]/i.test(next)) {
        const m = src.slice(i).match(/^([a-z]+)(-?\d+)?[ ]?/i);
        if (m) {
          const word = m[1].toLowerCase();
          const num = m[2] !== undefined ? Number(m[2]) : null;
          i += m[0].length;
          if (skipDestinations.has(word)) top.skip = true;
          else if (word === "uc" && num != null) top.uc = Math.max(0, num);
          else if (!top.skip) {
            if (word === "par" || word === "line") out += "\n";
            else if (word === "tab") out += "\t";
            else if (word === "u" && num != null) {
              const code = num < 0 ? num + 65536 : num;
              out += String.fromCharCode(code);
              i += top.uc;
            }
          }
        } else i++;
      } else {
        i++;
      }
    } else if (ch === "\r" || ch === "\n") {
      i++;
    } else {
      if (!stack[stack.length - 1].skip) out += ch;
      i++;
    }
  }
  return out.replace(/\n{3,}/g, "\n\n").trim();
}

/* —— ICS calendar parser ——————————————————————————————————————————— */

export function parseIcs(raw) {
  const unfolded = String(raw || "").replace(/\r\n[ \t]/g, "").replace(/\r\n/g, "\n");
  const events = [];
  let cur = null;
  for (const line of unfolded.split("\n")) {
    if (line === "BEGIN:VEVENT") {
      cur = {};
      continue;
    }
    if (line === "END:VEVENT") {
      if (cur) events.push(cur);
      cur = null;
      continue;
    }
    if (!cur) continue;
    const idx = line.indexOf(":");
    if (idx < 0) continue;
    const key = line.slice(0, idx).split(";")[0].toUpperCase();
    const val = line.slice(idx + 1).replace(/\\n/g, "\n").replace(/\\,/g, ",").replace(/\\;/g, ";");
    cur[key] = val;
  }
  return events;
}

/* —— HEIC embedded JPEG thumbnail scanner —————————————————————————— */

/**
 * Scan a HEIC/HEIF container for an embedded EXIF/preview JPEG stream
 * (SOI FF D8 FF ... EOI FF D9). Returns the largest valid JPEG slice if
 * present, else null. Useful when Chrome/Android/Firefox cannot decode HEVC.
 */
export function extractEmbeddedJpeg(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  let best = null;
  for (let i = 0; i < bytes.length - 4; i++) {
    if (bytes[i] !== 0xff || bytes[i + 1] !== 0xd8 || bytes[i + 2] !== 0xff) continue;
    const marker = bytes[i + 3];
    // Common JPEG second markers: APP0..APP15 (E0..EF) or DQT (DB) or SOF0 (C0).
    if (!((marker >= 0xe0 && marker <= 0xef) || marker === 0xdb || marker === 0xc0)) continue;
    for (let j = i + 4; j < bytes.length - 1; j++) {
      if (bytes[j] === 0xff && bytes[j + 1] === 0xd9) {
        const slice = bytes.subarray(i, j + 2);
        if (slice.byteLength >= 1024 && (!best || slice.byteLength > best.byteLength)) {
          best = slice;
        }
        i = j + 1;
        break;
      }
    }
  }
  return best;
}

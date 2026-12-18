/**
 * Multi-format in-app file preview modal for Buen Kulturhus attachments.
 * Uses a native <dialog> so Escape, backdrop clicks and focus trapping
 * integrate cleanly with the event sheet without extra focus management.
 */
import { S, icon, escapeHtml as esc } from "./core.js?v=dev";
import { hapticTick } from "./ui.js?v=dev";
import {
  fileExt,
  fileKind,
  formatBytes,
  decodeDocx,
  decodeXlsx,
  decodePptx,
  decodeOpenDoc,
  parseDelimited,
  renderMarkdown,
  extractRtfText,
  parseIcs,
  extractEmbeddedJpeg,
} from "./file-formats.js?v=dev";

const say = (nb, en) => (S.lang === "en" ? en : nb);

/** Build download & inline preview URLs for a Kulturhus file object. */
export function fileUrls(f) {
  if (f?.key) {
    const base = new URL("../api/kulturhus/files/" + f.key, import.meta.url).href;
    return { download: base, inline: base + "?inline=1", external: false };
  }
  if (/^https:\/\//i.test(f?.url || "")) {
    return { download: f.url, inline: f.url, external: true };
  }
  return { download: "", inline: "", external: false };
}

let dialog = null;
let files = [];
let idx = 0;
let blobs = [];
let aborter = null;
let zoomed = false;

function cleanup() {
  aborter?.abort();
  aborter = null;
  for (const url of blobs) URL.revokeObjectURL(url);
  blobs = [];
  zoomed = false;
}

function makeBlobUrl(bytes, mime) {
  const url = URL.createObjectURL(new Blob([bytes], { type: mime || "application/octet-stream" }));
  blobs.push(url);
  return url;
}

function ensureDialog() {
  if (dialog) return dialog;
  dialog = document.createElement("dialog");
  dialog.className = "fp-dialog";
  dialog.setAttribute("aria-labelledby", "fpTitle");
  dialog.innerHTML = `<div class="fp-shell">
    <header class="fp-bar">
      <div class="fp-meta">
        <span class="ku-type fp-badge" id="fpBadge"></span>
        <div class="fp-titles">
          <h2 class="fp-title" id="fpTitle"></h2>
          <p class="fp-sub" id="fpSub"></p>
        </div>
      </div>
      <div class="fp-actions">
        <span class="fp-nav" id="fpNav" hidden>
          <button type="button" class="fp-btn" data-fp="prev" aria-label="Forrige">${icon("chevronLeft", "icon icon-sm")}</button>
          <span class="fp-count" id="fpCount"></span>
          <button type="button" class="fp-btn" data-fp="next" aria-label="Neste">${icon("chevronRight", "icon icon-sm")}</button>
        </span>
        <button type="button" class="fp-btn" id="fpZoom" data-fp="zoom" hidden></button>
        <a class="fp-btn" id="fpOpen" target="_blank" rel="noopener noreferrer">${icon("external", "icon icon-sm")}</a>
        <a class="fp-btn fp-dl" id="fpDownload" download>${icon("download", "icon icon-sm")}</a>
        <button type="button" class="fp-btn fp-close" data-fp="close">${icon("close", "icon icon-sm")}</button>
      </div>
    </header>
    <div class="fp-stage" id="fpStage"></div>
  </div>`;
  document.body.append(dialog);

  dialog.addEventListener("click", (e) => {
    if (e.target === dialog) return closePreview();
    const act = e.target.closest("[data-fp]")?.dataset.fp;
    if (act === "close") return closePreview();
    if (act === "prev") return step(-1);
    if (act === "next") return step(1);
    if (act === "zoom") return toggleZoom();
    const sheetTab = e.target.closest("[data-fp-sheet]");
    if (sheetTab) {
      const targetIdx = Number(sheetTab.dataset.fpSheet);
      for (const b of dialog.querySelectorAll("[data-fp-sheet]")) {
        b.setAttribute("aria-selected", String(Number(b.dataset.fpSheet) === targetIdx));
      }
      for (const panel of dialog.querySelectorAll("[data-fp-sheet-panel]")) {
        panel.hidden = Number(panel.dataset.fpSheetPanel) !== targetIdx;
      }
      return;
    }
    if (e.target.closest(".fp-img-wrap img")) toggleZoom();
  });

  dialog.addEventListener("keydown", (e) => {
    if (e.key === "ArrowLeft" && files.length > 1) {
      e.preventDefault();
      step(-1);
    } else if (e.key === "ArrowRight" && files.length > 1) {
      e.preventDefault();
      step(1);
    }
  });

  dialog.addEventListener("close", () => {
    if (dialog.open) return;
    cleanup();
    dialog.querySelector("#fpStage").replaceChildren();
    files = [];
  });
  window.addEventListener("popstate", closePreview);
  return dialog;
}

function closePreview() {
  if (!dialog?.open) return;
  dialog.close();
}

function step(dir) {
  if (files.length < 2) return;
  idx = (idx + dir + files.length) % files.length;
  hapticTick("light");
  renderCurrent();
}

function toggleZoom() {
  const wrap = dialog?.querySelector(".fp-img-wrap");
  if (!wrap) return;
  zoomed = !zoomed;
  wrap.classList.toggle("is-zoomed", zoomed);
  const btn = dialog.querySelector("#fpZoom");
  if (btn) {
    btn.setAttribute("aria-pressed", String(zoomed));
    btn.textContent = zoomed ? "1:1" : say("Zoom", "Zoom");
  }
}

function tableHtml(rows) {
  if (!rows.length) return `<p class="fp-empty">${esc(say("Tomt regneark.", "Empty spreadsheet."))}</p>`;
  const [head, ...rest] = rows;
  const thead = `<thead><tr>${head.map((c) => `<th>${esc(c)}</th>`).join("")}</tr></thead>`;
  const tbody = rest.length
    ? `<tbody>${rest.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join("")}</tr>`).join("")}</tbody>`
    : "";
  return `<div class="fp-table-wrap"><table class="fp-table fp-sheet-table">${thead}${tbody}</table></div>`;
}

function sheetsHtml(sheets) {
  if (!sheets.length) return `<p class="fp-empty">${esc(say("Ingen ark funnet.", "No sheets found."))}</p>`;
  const tabs = sheets.length > 1
    ? `<div class="fp-sheet-tabs" role="tablist">${sheets.map((sh, i) =>
        `<button type="button" role="tab" data-fp-sheet="${i}" aria-selected="${i === 0}">${esc(sh.name)}</button>`
      ).join("")}</div>`
    : "";
  const panels = sheets.map((sh, i) =>
    `<div class="fp-sheet-panel" data-fp-sheet-panel="${i}"${i > 0 ? " hidden" : ""}>${tableHtml(sh.rows)}</div>`
  ).join("");
  return `<div class="fp-sheets">${tabs}${panels}</div>`;
}

function slidesHtml(slides) {
  if (!slides.length) return `<p class="fp-empty">${esc(say("Ingen lysbilder funnet.", "No slides found."))}</p>`;
  return `<div class="fp-slides">${slides.map((sl) => `<article class="fp-slide">
    <header class="fp-slide-head">${esc(say(`Lysbilde ${sl.index}`, `Slide ${sl.index}`))}</header>
    ${sl.lines.map((line, i) => (i === 0 ? `<h3>${esc(line)}</h3>` : `<p>${esc(line)}</p>`)).join("")}
    ${sl.images.map((src) => `<img class="fp-doc-img" src="${esc(src)}" alt="">`).join("")}
  </article>`).join("")}</div>`;
}

function fallbackHtml(file, urls, message) {
  const ext = (fileExt(file.name) || say("Fil", "File")).toUpperCase();
  return `<div class="fp-fallback">
    <span class="ku-type fp-fallback-badge" data-ext="${esc(ext)}">${esc(ext)}</span>
    <h3>${esc(file.name)}</h3>
    <p>${esc(message)}</p>
    <div class="fp-fallback-actions">
      <a class="btn btn-primary" href="${esc(urls.download)}" ${urls.external ? 'target="_blank" rel="noopener noreferrer"' : "download"}>
        ${icon("download", "icon icon-sm")}${esc(say("Last ned fil", "Download file"))}
      </a>
      ${urls.inline ? `<a class="btn" href="${esc(urls.inline)}" target="_blank" rel="noopener noreferrer">
        ${icon("external", "icon icon-sm")}${esc(say("Åpne i ny fane", "Open in new tab"))}
      </a>` : ""}
    </div>
  </div>`;
}

async function fetchBuffer(url, signal) {
  const res = await fetch(url, { credentials: "same-origin", signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}

async function renderCurrent() {
  cleanup();
  const file = files[idx];
  if (!file || !dialog) return;

  const urls = fileUrls(file);
  const ext = (fileExt(file.name) || say("FIL", "FILE")).toUpperCase();
  const kind = fileKind(file.name, file.mime);

  const badge = dialog.querySelector("#fpBadge");
  badge.textContent = ext;
  badge.dataset.ext = ext;
  dialog.querySelector("#fpTitle").textContent = file.name || say("Fil", "File");
  const subParts = [file.description, formatBytes(file.size)].filter(Boolean);
  const sub = dialog.querySelector("#fpSub");
  sub.textContent = subParts.join(" · ");
  sub.hidden = !subParts.length;

  const nav = dialog.querySelector("#fpNav");
  nav.hidden = files.length < 2;
  dialog.querySelector("#fpCount").textContent = `${idx + 1} / ${files.length}`;
  dialog.querySelector('[data-fp="prev"]').setAttribute("aria-label", say("Forrige fil", "Previous file"));
  dialog.querySelector('[data-fp="next"]').setAttribute("aria-label", say("Neste fil", "Next file"));

  const zoomBtn = dialog.querySelector("#fpZoom");
  zoomBtn.hidden = true;
  zoomBtn.setAttribute("aria-pressed", "false");
  zoomBtn.textContent = say("Zoom", "Zoom");

  const openLink = dialog.querySelector("#fpOpen");
  openLink.href = urls.inline || urls.download;
  openLink.hidden = !urls.inline;
  openLink.title = say("Åpne i ny fane", "Open in new tab");
  openLink.setAttribute("aria-label", openLink.title);

  const dlLink = dialog.querySelector("#fpDownload");
  dlLink.hidden = !urls.download;
  dlLink.href = urls.download;
  dlLink.title = say("Last ned", "Download");
  dlLink.setAttribute("aria-label", dlLink.title);
  if (urls.external) dlLink.removeAttribute("download");
  else dlLink.setAttribute("download", file.name || "");

  const closeBtn = dialog.querySelector(".fp-close");
  closeBtn.title = say("Lukk", "Close");
  closeBtn.setAttribute("aria-label", closeBtn.title);

  const stage = dialog.querySelector("#fpStage");
  if (!urls.inline) {
    stage.innerHTML = fallbackHtml(file, urls, say("Kan ikke åpne denne filen her.", "Cannot open this file here."));
    return;
  }

  // Direct streaming formats (no full fetch needed first)
  if (kind === "image") {
    zoomBtn.hidden = false;
    stage.innerHTML = `<div class="fp-img-wrap"><img src="${esc(urls.inline)}" alt="${esc(file.name)}"></div>`;
    const img = stage.querySelector("img");
    img.addEventListener("error", () => {
      if (!stage.contains(img)) return;
      zoomBtn.hidden = true;
      stage.innerHTML = fallbackHtml(file, urls, say("Kunne ikke vise bildet.", "Could not display this image."));
    }, { once: true });
    return;
  }

  if (kind === "pdf") {
    stage.innerHTML = `<div class="fp-pdf-wrap">
      <iframe class="fp-pdf" src="${esc(urls.inline)}#view=FitH" title="${esc(file.name)}"></iframe>
      <div class="fp-pdf-bar">
        <span>${esc(say("Ser du bare side 1 på mobil?", "Only seeing page 1 on mobile?"))}</span>
        <a class="btn" href="${esc(urls.inline)}" target="_blank" rel="noopener noreferrer">${icon("external", "icon icon-sm")}${esc(say("Åpne fullskjerm", "Open full screen"))}</a>
      </div>
    </div>`;
    return;
  }

  if (kind === "audio") {
    stage.innerHTML = `<div class="fp-media-wrap">
      <div class="fp-audio-card">
        <span class="ku-type fp-fallback-badge" data-ext="${esc(ext)}">${esc(ext)}</span>
        <h3>${esc(file.name)}</h3>
        <audio controls preload="metadata" src="${esc(urls.inline)}"></audio>
      </div>
    </div>`;
    return;
  }

  if (kind === "video") {
    stage.innerHTML = `<div class="fp-media-wrap">
      <video class="fp-video" controls playsinline preload="metadata" src="${esc(urls.inline)}"></video>
    </div>`;
    return;
  }

  if (kind === "other") {
    stage.innerHTML = fallbackHtml(
      file,
      urls,
      say("Forhåndsvisning støttes ikke for denne filtypen ennå.", "Preview is not supported for this file type yet.")
    );
    return;
  }

  // Formats that decode client-side (HEIC, SVG, DOCX, XLSX, PPTX, ODT/ODS/ODP, CSV/TSV, MD, TXT, JSON, RTF, ICS)
  const controller = new AbortController();
  aborter = controller;

  if (kind === "heic") {
    // Try native Safari/iOS decoding first; fall back to embedded JPEG preview scan.
    stage.innerHTML = `<div class="fp-loading"><span class="spinner"></span><span>${esc(say("Laster bilde…", "Loading image…"))}</span></div>`;
    const probe = new Image();
    probe.alt = file.name;
    probe.onload = () => {
      if (aborter !== controller) return;
      zoomBtn.hidden = false;
      stage.innerHTML = `<div class="fp-img-wrap"></div>`;
      stage.querySelector(".fp-img-wrap").append(probe);
    };
    probe.onerror = async () => {
      if (aborter !== controller) return;
      try {
        const bytes = await fetchBuffer(urls.inline, controller.signal);
        if (aborter !== controller) return;
        const jpg = extractEmbeddedJpeg(bytes);
        if (jpg) {
          const src = makeBlobUrl(jpg, "image/jpeg");
          zoomBtn.hidden = false;
          stage.innerHTML = `<div class="fp-heic-note">${esc(say("Forhåndsvisning fra HEIC-filen. Last ned for full oppløsning.", "Preview extracted from HEIC file. Download for full resolution."))}</div>
            <div class="fp-img-wrap"><img src="${esc(src)}" alt="${esc(file.name)}"></div>`;
          return;
        }
      } catch {
        if (controller.signal.aborted) return;
      }
      stage.innerHTML = fallbackHtml(
        file,
        urls,
        say("Denne nettleseren kan ikke vise HEIC-bilder direkte. Last ned eller åpne på iPhone/Safari.", "This browser cannot decode HEIC images directly. Download or open in Safari.")
      );
    };
    probe.src = urls.inline;
    return;
  }

  stage.innerHTML = `<div class="fp-loading"><span class="spinner"></span><span>${esc(say("Laster forhåndsvisning…", "Loading preview…"))}</span></div>`;

  try {
    const bytes = await fetchBuffer(urls.inline, controller.signal);
    if (aborter !== controller) return;
    const utf8 = new TextDecoder("utf-8", { fatal: false });

    if (kind === "svg") {
      const src = makeBlobUrl(bytes, "image/svg+xml");
      zoomBtn.hidden = false;
      stage.innerHTML = `<div class="fp-img-wrap"><img src="${esc(src)}" alt="${esc(file.name)}"></div>`;
      return;
    }

    if (kind === "docx") {
      const html = await decodeDocx(bytes, makeBlobUrl);
      if (aborter !== controller) return;
      stage.innerHTML = `<article class="fp-paper">${html || `<p class="fp-empty">${esc(say("Tomt dokument.", "Empty document."))}</p>`}</article>`;
      return;
    }

    if (kind === "xlsx") {
      const sheets = await decodeXlsx(bytes);
      if (aborter !== controller) return;
      stage.innerHTML = sheetsHtml(sheets);
      return;
    }

    if (kind === "pptx") {
      const slides = await decodePptx(bytes, makeBlobUrl);
      if (aborter !== controller) return;
      stage.innerHTML = slidesHtml(slides);
      return;
    }

    if (kind === "odt" || kind === "ods" || kind === "odp") {
      const doc = await decodeOpenDoc(bytes, kind);
      if (aborter !== controller) return;
      if (doc.type === "sheets") stage.innerHTML = sheetsHtml(doc.sheets);
      else if (doc.type === "slides") stage.innerHTML = slidesHtml(doc.slides);
      else stage.innerHTML = `<article class="fp-paper">${doc.html || `<p class="fp-empty">${esc(say("Tomt dokument.", "Empty document."))}</p>`}</article>`;
      return;
    }

    const text = utf8.decode(bytes);
    if (kind === "csv" || kind === "tsv") {
      const rows = parseDelimited(text, kind === "tsv");
      stage.innerHTML = `<div class="fp-sheets">${tableHtml(rows)}</div>`;
      return;
    }

    if (kind === "md") {
      stage.innerHTML = `<article class="fp-paper">${renderMarkdown(text)}</article>`;
      return;
    }

    if (kind === "rtf") {
      const plain = extractRtfText(text);
      stage.innerHTML = `<article class="fp-paper"><pre class="fp-pre-prose">${esc(plain)}</pre></article>`;
      return;
    }

    if (kind === "ics") {
      const evs = parseIcs(text);
      if (evs.length) {
        stage.innerHTML = `<div class="fp-slides">${evs.map((ev) => `<article class="fp-slide">
          <h3>${esc(ev.SUMMARY || say("Hendelse", "Event"))}</h3>
          ${ev.DTSTART ? `<p><strong>${esc(say("Start", "Start"))}:</strong> ${esc(ev.DTSTART)}</p>` : ""}
          ${ev.DTEND ? `<p><strong>${esc(say("Slutt", "End"))}:</strong> ${esc(ev.DTEND)}</p>` : ""}
          ${ev.LOCATION ? `<p><strong>${esc(say("Sted", "Location"))}:</strong> ${esc(ev.LOCATION)}</p>` : ""}
          ${ev.DESCRIPTION ? `<p class="fp-ics-desc">${esc(ev.DESCRIPTION)}</p>` : ""}
        </article>`).join("")}</div>`;
        return;
      }
    }

    if (kind === "json") {
      let pretty = text;
      try {
        pretty = JSON.stringify(JSON.parse(text), null, 2);
      } catch {
        // Show raw text if invalid JSON.
      }
      stage.innerHTML = `<article class="fp-paper"><pre class="fp-code">${esc(pretty)}</pre></article>`;
      return;
    }

    // Plain text / XML / log
    stage.innerHTML = `<article class="fp-paper"><pre class="fp-pre-prose">${esc(text)}</pre></article>`;
  } catch (err) {
    if (controller.signal.aborted) return;
    console.warn("file-preview: failed", file.name, err);
    stage.innerHTML = fallbackHtml(
      file,
      urls,
      say("Kunne ikke forhåndsvise filen. Du kan fortsatt laste den ned.", "Could not preview this file. You can still download it.")
    );
  }
}

/** Open the preview modal for `file`, optionally within a sibling `list`. */
export function openFilePreview(file, { list = null, index = 0 } = {}) {
  if (!file) return;
  const d = ensureDialog();
  files = Array.isArray(list) && list.length ? list : [file];
  idx = Math.min(Math.max(0, index), files.length - 1);
  if (!d.open) d.showModal();
  renderCurrent();
}

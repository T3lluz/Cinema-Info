#!/usr/bin/env node
/**
 * Builds public/data/kulturhus.json: Buen kulturhus's stage programme
 * (concerts, revues, Barnebuen, ...) for the "Buen Info" view.
 *
 * Sources, all public:
 *   - https://www.buenkulturhus.no/programoversikt: one div.item per
 *     production, with its first date and a ticket link that is either a
 *     DX event (checkout.ebillett.no/202/events/<id>/...), a DX order
 *     (.../events/culture?ordre_nr=<n>) or the production's own page.
 *   - /forestilling/<slug>: every showing (date, time, hall, its own DX
 *     link), category, duration, price, text, gallery and videos.
 *   - checkout.ebillett.no/202/events/culture?ordre_nr=<n>: the DX events
 *     that make up an order. Used to find showings the detail page does
 *     not link.
 *   - api.dx.no/v3/partners/202/events/<id>: real times, room layout and
 *     sold / reserved / available / capacity, same as the cinema feed.
 *
 * Nothing is guessed: a value the sources do not give is null (or an
 * empty list). Showings without a DX event are kept with id null.
 *
 * Node built-ins only. Run: node scripts/fetch-kulturhus.mjs
 */

import { readFileSync, writeFileSync, mkdirSync, existsSync, renameSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const SITE = "https://www.buenkulturhus.no";
export const LISTING_URL = `${SITE}/programoversikt`;
export const PARTNER_ID = "202";
const DX_EVENT_URL = (id) => `https://api.dx.no/v3/partners/${PARTNER_ID}/events/${id}`;
const ORDER_URL = (n) =>
  `https://checkout.ebillett.no/${PARTNER_ID}/events/culture?ordre_nr=${encodeURIComponent(n)}`;
const PURCHASE_URL = (id) => `https://checkout.ebillett.no/${PARTNER_ID}/events/${id}/purchase`;

/** Past showings stay in the snapshot this long, like the cinema history. */
const KEEP_DAYS = 120;
/** Past showings this recent get their DX counts refreshed. */
const VERIFY_DAYS = 14;
/** DX copes with a few at once; Buen's own site rate-limits, so go gently. */
const CONCURRENCY = 4;
const SITE_CONCURRENCY = 2;
const RETRIES = 4;
const TIMEOUT_MS = 20000;
const UA = "Cinema-Info/1.0 (+https://github.com/T3lluz/Cinema-Info)";

const __dirname = dirname(fileURLToPath(import.meta.url));
export const OUT = join(__dirname, "..", "public", "data", "kulturhus.json");

// ---------------------------------------------------------------- network

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * GET with retries for timeouts, resets, 5xx and 429. Any other HTTP
 * error is thrown at once with .status so callers can tell "gone" from
 * "flaky".
 */
async function get(url, { accept, referer, as }) {
  let lastErr;
  let wait = 0;
  for (let attempt = 0; attempt < RETRIES; attempt++) {
    if (attempt) await sleep(wait || 500 * 2 ** (attempt - 1));
    wait = 0;
    let res;
    try {
      res = await fetch(url, {
        cache: "no-store",
        redirect: "follow",
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: {
          Accept: accept,
          "User-Agent": UA,
          ...(referer ? { Referer: referer } : {}),
        },
      });
    } catch (err) {
      lastErr = new Error(`${url} → ${err.name === "TimeoutError" ? "timeout" : err.message}`);
      continue;
    }
    if (res.ok) return as === "json" ? res.json() : res.text();
    const err = new Error(`${url} → ${res.status}`);
    err.status = res.status;
    if (res.status < 500 && res.status !== 429) throw err;
    if (res.status === 429) {
      // Buen's Apache rate-limits bursts. Respect Retry-After when given.
      const after = Number(res.headers.get("retry-after"));
      wait = Number.isFinite(after) && after > 0 ? Math.min(after, 30) * 1000 : 3000 * 2 ** attempt;
    }
    lastErr = err;
  }
  throw lastErr;
}

const defaultFetchText = (url) => get(url, { accept: "text/html", as: "text" });
const defaultFetchJson = (url) =>
  get(url, {
    accept: "application/json",
    referer: "https://checkout.ebillett.no/",
    as: "json",
  });

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

// ------------------------------------------------------------ html helpers

const NAMED_ENTITIES = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ",
  aring: "å", Aring: "Å", oslash: "ø", Oslash: "Ø", aelig: "æ", AElig: "Æ",
  auml: "ä", Auml: "Ä", ouml: "ö", Ouml: "Ö", uuml: "ü", Uuml: "Ü",
  eacute: "é", Eacute: "É", egrave: "è", aacute: "á", oacute: "ó",
  ndash: "–", mdash: "—", hellip: "…", laquo: "«", raquo: "»",
  lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", bull: "•", middot: "·",
  shy: "", copy: "©", reg: "®", trade: "™", euro: "€", deg: "°",
};

export function decodeEntities(s) {
  return String(s ?? "").replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (m, code) => {
    if (code[0] === "#") {
      const n = code[1] === "x" || code[1] === "X" ? parseInt(code.slice(2), 16) : Number(code.slice(1));
      return Number.isFinite(n) && n > 0 ? String.fromCodePoint(n) : m;
    }
    return code in NAMED_ENTITIES ? NAMED_ENTITIES[code] : m;
  });
}

/** Inline text: tags dropped, entities decoded, whitespace collapsed. */
export function inlineText(html) {
  return decodeEntities(String(html ?? "").replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

/** Block text: paragraphs and <br> kept as line breaks. */
export function plainText(html) {
  const text = decodeEntities(
    String(html ?? "")
      .replace(/<!--[\s\S]*?-->/g, "")
      .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, "")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(p|div|h[1-6]|li|tr|table|ul|ol)>/gi, "\n\n")
      .replace(/<li\b[^>]*>/gi, "• ")
      .replace(/<[^>]*>/g, "")
  );
  return text
    .split("\n")
    .map((line) => line.replace(/[ \t ]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function absoluteUrl(href, base = SITE) {
  if (!href) return null;
  const h = decodeEntities(String(href).trim());
  if (!h || h === "#" || /^(javascript|mailto|tel):/i.test(h)) return null;
  try {
    return new URL(h, base).href;
  } catch {
    return null;
  }
}

const attr = (tag, name) => {
  const m = String(tag).match(new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`, "i"));
  return m ? decodeEntities(m[1]) : null;
};

/**
 * The inner HTML of the element that opens at `start` (index of "<div"),
 * found by counting nested divs. Regex alone cannot do this for the
 * nested layouts on these pages.
 */
function divInner(html, start) {
  const open = html.indexOf(">", start);
  if (open < 0) return "";
  const re = /<\/?div\b[^>]*>/gi;
  re.lastIndex = open + 1;
  let depth = 1;
  let m;
  while ((m = re.exec(html))) {
    depth += m[0][1] === "/" ? -1 : 1;
    if (depth === 0) return html.slice(open + 1, m.index);
  }
  return html.slice(open + 1);
}

/** Inner HTML of every div whose class list contains all `classes`. */
function divsByClass(html, ...classes) {
  const out = [];
  const re = /<div\b[^>]*\bclass\s*=\s*"([^"]*)"[^>]*>/gi;
  let m;
  while ((m = re.exec(html))) {
    const list = m[1].split(/\s+/);
    if (classes.every((c) => list.includes(c))) out.push(divInner(html, m.index));
  }
  return out;
}

const firstDiv = (html, ...classes) => divsByClass(html, ...classes)[0] ?? null;

// --------------------------------------------------------- ticket links

/**
 * What a ticket link points at. DX event ids and order numbers are only
 * read from checkout.ebillett.no links for Buen (partner 202).
 */
export function parseTicketLink(href) {
  const url = absoluteUrl(href);
  if (!url) return { kind: "none", url: null };
  const ev = url.match(/^https?:\/\/checkout\.ebillett\.no\/(\d+)\/events\/(\d+)(?:[/?#]|$)/i);
  if (ev && ev[1] === PARTNER_ID) return { kind: "event", url, eventId: ev[2] };
  const order = url.match(/^https?:\/\/checkout\.ebillett\.no\/(\d+)\/events\/culture\?(?:[^#]*&)?ordre_nr=(\d+)/i);
  if (order && order[1] === PARTNER_ID) return { kind: "order", url, orderId: order[2] };
  if (/^https?:\/\/(www\.)?buenkulturhus\.no\/forestilling\//i.test(url)) return { kind: "page", url };
  return { kind: "other", url };
}

// ------------------------------------------------------------ dates

const OSLO_PARTS = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/Oslo",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/** { date: 'YYYY-MM-DD', time: 'HH:mm' } on the Oslo wall clock. */
export function osloParts(date) {
  const p = Object.fromEntries(OSLO_PARTS.formatToParts(date).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}

export function addDays(dayKey, days) {
  const [y, m, d] = dayKey.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  t.setUTCDate(t.getUTCDate() + days);
  return t.toISOString().slice(0, 10);
}

/**
 * Detail pages carry each showing's day as the epoch of Oslo midnight
 * (data-dato) and its start as seconds into that day (data-tid, empty
 * when no time is set). The visible text has no year, so these are what
 * we read.
 */
export function showingDateTime(datoAttr, tidAttr) {
  const epoch = Number(datoAttr);
  if (!datoAttr || !Number.isFinite(epoch) || epoch <= 0) return { date: null, time: null };
  // Midnight Oslo is 22:00 or 23:00 UTC the day before. Reading the
  // epoch plus an hour on the Oslo clock lands safely on the right day.
  const date = osloParts(new Date((epoch + 3600) * 1000)).date;
  const tid = String(tidAttr ?? "").trim();
  const secs = tid === "" ? NaN : Number(tid);
  if (!Number.isFinite(secs) || secs < 0 || secs >= 86400) return { date, time: null };
  const hh = String(Math.floor(secs / 3600)).padStart(2, "0");
  const mm = String(Math.floor((secs % 3600) / 60)).padStart(2, "0");
  return { date, time: `${hh}:${mm}` };
}

const NO_MONTHS = {
  jan: 1, feb: 2, mar: 3, apr: 4, mai: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, okt: 10, nov: 11, des: 12,
};

/**
 * The listing's date line: "12. des. 2026" or "5. mar. - 7. mar. 2027".
 * Only used when a detail page cannot be read.
 */
export function parseListingDate(text) {
  const t = inlineText(text).toLowerCase();
  const re = /(\d{1,2})\.\s*([a-zæøå]{3})[a-zæøå]*\.?(?:\s*(\d{4}))?/g;
  const found = [...t.matchAll(re)]
    .map((m) => ({ d: Number(m[1]), mo: NO_MONTHS[m[2]], y: m[3] ? Number(m[3]) : null }))
    .filter((x) => x.mo);
  if (!found.length) return { start: null, end: null };
  const year = found.findLast((x) => x.y)?.y ?? null;
  if (!year) return { start: null, end: null };
  const key = (x, y) => `${y}-${String(x.mo).padStart(2, "0")}-${String(x.d).padStart(2, "0")}`;
  const last = found[found.length - 1];
  const first = found[0];
  // "28. des. - 2. jan. 2027": the start is in the year before.
  const firstYear = first.y ?? (first.mo > last.mo ? year - 1 : year);
  return { start: key(first, firstYear), end: found.length > 1 ? key(last, last.y ?? year) : null };
}

/** DX "2027-03-05 19:00:00" is already Oslo wall clock. */
function splitDxTime(value) {
  const m = String(value ?? "").match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}):(\d{2})/);
  return m ? { date: m[1], time: `${m[2]}:${m[3]}` } : null;
}

// ------------------------------------------------------------ listing

/** One entry per production on /programoversikt, deduped by slug. */
export function parseListing(html) {
  const items = [];
  const seen = new Set();
  const re = /<div\b[^>]*\bclass\s*=\s*"item\b([^"]*)"[^>]*>/gi;
  let m;
  while ((m = re.exec(html))) {
    const inner = divInner(html, m.index);
    const titleLink = inner.match(/<h2[^>]*>\s*<a\b([^>]*)>([\s\S]*?)<\/a>/i);
    const url = absoluteUrl(titleLink ? attr(titleLink[1], "href") : null);
    const slug = url?.match(/\/forestilling\/([^/?#]+)/)?.[1] ?? null;
    if (!slug || seen.has(slug)) continue;
    seen.add(slug);

    const img = inner.match(/<img\b[^>]*>/i);
    const dateText = inlineText(inner.match(/class="forside-tidspunkt"[^>]*>([\s\S]*?)<\/p>/i)?.[1] ?? "");
    const ticketTag = inner.match(/<a\b[^>]*class="[^"]*\bbillettknapp\b[^"]*"[^>]*>/i)?.[0];
    const ticket = parseTicketLink(ticketTag ? attr(ticketTag, "href") : null);
    items.push({
      slug,
      url,
      title: inlineText(titleLink[2]),
      thumbnail: absoluteUrl(img ? attr(img[0], "src") : null),
      // The item's classes are month names plus the filter tags the
      // listing offers (konsert, barn, ...).
      tags: [...new Set(m[1].trim().split(/\s+/).filter(Boolean))],
      dateText: dateText || null,
      ticket,
    });
  }
  return items;
}

// ------------------------------------------------------------ detail page

function parseFacts(html) {
  const facts = {};
  const box = firstDiv(html, "arrangementsymbolcontainer") ?? "";
  for (const p of box.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)) {
    const m = p[1].match(/<strong>\s*([^<]+?)\s*:?\s*<\/strong>\s*(?:<br\s*\/?>)?([\s\S]*)$/i);
    if (!m) continue;
    const value = inlineText(m[2]);
    if (value) facts[inlineText(m[1]).replace(/:$/, "").toLowerCase()] = value;
  }
  return facts;
}

const FILE_EXT = /\.(pdf|docx?|xlsx?|pptx?|odt|ods|txt|rtf|zip|csv)(?:[?#]|$)/i;

/** Document links (programmes, riders, maps) found in the given HTML. */
export function extractFiles(html, base) {
  const files = [];
  const seen = new Set();
  for (const a of String(html ?? "").matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const url = absoluteUrl(attr(a[1], "href"), base);
    if (!url || !FILE_EXT.test(new URL(url).pathname) || seen.has(url)) continue;
    seen.add(url);
    const fromPath = decodeURIComponent(new URL(url).pathname.split("/").pop() || "");
    files.push({ name: inlineText(a[2]) || fromPath || url, url });
  }
  return files;
}

/** "Arrangør: X" in a fact box, the notes or the text. Null if absent. */
function findOrganizer(facts, texts) {
  for (const key of ["arrangør", "arrangører", "arrangor", "presentert av"]) {
    if (facts[key]) return facts[key];
  }
  for (const t of texts) {
    const m = String(t ?? "").match(/(?:^|\n)\s*Arrangør(?:er)?\s*:\s*([^\n]+)/i);
    if (m) return m[1].trim();
  }
  return null;
}

export function parseDetail(html, pageUrl) {
  const metaImage = html.match(/<meta\b[^>]*property="og:image"[^>]*>/i)?.[0];
  const heroBox = firstDiv(html, "arrangementbilde-skjerm") ?? "";
  const heroImg = heroBox.match(/<img\b[^>]*>/i)?.[0];
  const image = absoluteUrl(heroImg ? attr(heroImg, "src") : null, pageUrl)
    ?? absoluteUrl(metaImage ? attr(metaImage, "content") : null, pageUrl);

  const colourBox = firstDiv(html, "arrangement-fargeboks") ?? "";
  const title = inlineText(colourBox.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1] ?? "") || null;

  const itemTags = [...colourBox.matchAll(/<div\b[^>]*\bclass="listeitem\b[^"]*"[^>]*>/gi)];
  const showings = itemTags.map((tag) => {
    const inner = divInner(colourBox, tag.index);
    const { date, time } = showingDateTime(attr(tag[0], "data-dato"), attr(tag[0], "data-tid"));
    const place = inner.match(/class="skjermstrek"[^>]*>[\s\S]*?<\/span>([\s\S]*?)<\/div>/i)?.[1];
    const button = firstDiv(inner, "arrangement-billettknapp") ?? "";
    const link = button.match(/<a\b([^>]*)>([\s\S]*?)<\/a>/i);
    // "Klubbscene | U18 | Unnumerert sitteplass": room first, then notes.
    const [hall, ...hallNotes] = inlineText(place ?? "").split(/\s+\|\s+/).filter(Boolean);
    return {
      date,
      time,
      hall: hall ?? null,
      hallNotes,
      ticket: parseTicketLink(link ? attr(link[1], "href") : null),
      ticketLabel: link ? inlineText(link[2]) || null : null,
    };
  });

  const facts = parseFacts(colourBox);

  const textBox = firstDiv(html, "hoyrespalte") ?? "";
  const lead = inlineText(textBox.match(/<p\b[^>]*class="ingress"[^>]*>([\s\S]*?)<\/p>/i)?.[1] ?? "") || null;
  const description = plainText(textBox) || null;

  const side = firstDiv(html, "venstrespalte") ?? "";
  const notes = [];
  for (const m of side.matchAll(/<h2\b[^>]*class="ekstrafaktatittel"[^>]*>([\s\S]*?)<\/h2>\s*<div\b[^>]*class="faktainnhold"[^>]*>/gi)) {
    const heading = inlineText(m[1]).replace(/:$/, "");
    const text = plainText(divInner(side, m.index + m[0].lastIndexOf("<div")));
    if (text) notes.push({ title: heading || null, text });
  }

  const reviews = [];
  for (const row of side.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const quote = inlineText(row[1].match(/<em\b[^>]*>([\s\S]*?)<\/em>/i)?.[1] ?? "");
    if (!quote) continue;
    const source = inlineText(row[1].match(/class="anmkilde"[^>]*>([\s\S]*?)<\/span>/i)?.[1] ?? "")
      .replace(/^[–—-]\s*/, "");
    const dice = row[1].match(/terning_(\d)\b/i)?.[1];
    reviews.push({ quote, source: source || null, rating: dice ? Number(dice) : null });
  }

  const gallery = [...side.matchAll(/<div\b[^>]*class="fotogalleri"[^>]*>([\s\S]*?)<\/ul>/gi)].map((x) => x[1]).join("");
  const images = [];
  for (const a of gallery.matchAll(/<a\b([^>]*)>/gi)) {
    const url = absoluteUrl(attr(a[1], "href"), pageUrl);
    if (url && !images.includes(url)) images.push(url);
  }
  const videoBox = side.match(/<div\b[^>]*class="fotogalleri videogalleri"[^>]*>([\s\S]*?)<\/ul>/i)?.[1] ?? "";
  const videos = [];
  for (const a of videoBox.matchAll(/<a\b([^>]*)>/gi)) {
    const url = absoluteUrl(attr(a[1], "href"), pageUrl);
    if (url && !videos.includes(url)) videos.push(url);
  }

  const files = extractFiles(textBox + side, pageUrl);
  const organizer = findOrganizer(facts, [description, ...notes.map((n) => n.text)]);

  const categories = facts.kategori
    ? [...new Set(facts.kategori.split("|").map((c) => c.trim()).filter(Boolean))]
    : [];

  return {
    title,
    image,
    showings,
    categories,
    duration: facts.varighet ?? null,
    price: facts.billettpris ?? null,
    organizer,
    lead,
    description,
    notes,
    reviews,
    images,
    videos,
    files,
  };
}

// ------------------------------------------------------- order pages

/** DX event ids on a checkout.ebillett.no culture?ordre_nr page. */
export function parseOrderPage(html) {
  const ids = [];
  const re = new RegExp(`/${PARTNER_ID}/events/(\\d+)/purchase`, "g");
  for (const m of String(html ?? "").matchAll(re)) if (!ids.includes(m[1])) ids.push(m[1]);
  return ids;
}

// ------------------------------------------------------------ DX

/** The DX fields we keep. Anything missing stays null. */
export function readDxEvent(event) {
  const sale = event?.ticketSale ?? {};
  const num = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
  const begin = splitDxTime(event?.begin);
  const end = splitDxTime(event?.end);
  return {
    dxTitle: event?.title ? String(event.title).trim() : null,
    begin,
    end,
    layout: event?.location || event?.locationName || null,
    sold: num(sale.sold),
    reserved: num(sale.reserved),
    available: num(sale.available),
    capacity: num(sale.capacity),
    saleStatus: sale.status?.statusText ?? null,
    hasTicketSale: typeof event?.hasTicketSale === "boolean" ? event.hasTicketSale : null,
    freeSeating: typeof event?.freeSeating === "boolean" ? event.freeSeating : null,
    ageRating: event?.ageRating ?? event?.age ?? null,
    orderId: event?.orderId ? String(event.orderId) : null,
  };
}

// ------------------------------------------------------------ build

export const showKey = (s) => (s.id ? `dx:${s.id}` : `page:${s.slug}|${s.date ?? ""}|${s.time ?? ""}`);

function baseShow(prod, detail) {
  return {
    id: null,
    slug: prod.slug,
    title: detail?.title || prod.title,
    date: null,
    time: null,
    endTime: null,
    endDate: null,
    dxEnd: null,
    hall: null,
    hallNotes: [],
    layout: null,
    categories: detail?.categories?.length ? detail.categories : [],
    tags: prod.tags,
    image: detail?.image ?? prod.thumbnail ?? null,
    thumbnail: prod.thumbnail ?? null,
    images: detail?.images ?? [],
    videos: detail?.videos ?? [],
    lead: detail?.lead ?? null,
    description: detail?.description ?? null,
    notes: detail?.notes ?? [],
    reviews: detail?.reviews ?? [],
    organizer: detail?.organizer ?? null,
    price: detail?.price ?? null,
    duration: detail?.duration ?? null,
    url: prod.url,
    ticketUrl: null,
    ticketLabel: null,
    free: false,
    files: detail?.files ?? [],
    orderId: prod.ticket.kind === "order" ? prod.ticket.orderId : null,
    dxTitle: null,
    saleStatus: null,
    hasTicketSale: null,
    freeSeating: null,
    ageRating: null,
    sold: null,
    reserved: null,
    available: null,
    capacity: null,
    dateText: prod.dateText,
    showingsOnPage: detail?.showings?.length ?? null,
    dxStatus: "none",
    stale: false,
  };
}

/**
 * Whether a DX end on a later day means the event runs over several days.
 * DX also has same-evening concerts ending "the next day" at a later clock
 * time (a typo in the end date). Only an end clock time before the start
 * time forces a multi-day reading; dxEnd keeps the raw value either way.
 */
export function spansDays(begin, end) {
  if (!begin || !end || end.date <= begin.date) return false;
  return end.time < begin.time;
}

/** Puts DX's own figures on a show. DX times are the ticketed truth. */
function applyDx(show, dx) {
  const out = { ...show, dxStatus: "ok", dxTitle: dx.dxTitle, saleStatus: dx.saleStatus };
  if (dx.begin) {
    out.date = dx.begin.date;
    out.time = dx.begin.time;
  }
  if (dx.end) {
    out.endTime = dx.end.time;
    out.endDate = spansDays(dx.begin, dx.end) ? dx.end.date : null;
    out.dxEnd = `${dx.end.date} ${dx.end.time}`;
  }
  if (dx.layout) out.layout = dx.layout;
  for (const k of ["sold", "reserved", "available", "capacity"]) out[k] = dx[k];
  if (!out.orderId && dx.orderId) out.orderId = dx.orderId;
  out.hasTicketSale = dx.hasTicketSale;
  out.freeSeating = dx.freeSeating;
  out.ageRating = dx.ageRating;
  return out;
}

/**
 * The full run. Network and clock come in as arguments so tests can
 * drive every branch without the internet.
 */
export async function buildSnapshot({
  fetchText = defaultFetchText,
  fetchJson = defaultFetchJson,
  previous = null,
  now = new Date(),
  log = console,
} = {}) {
  const listingHtml = await fetchText(LISTING_URL);
  const productions = parseListing(listingHtml);
  if (!productions.length) {
    throw new Error("Buen kulturhus listing had no items. Keeping the old snapshot.");
  }

  const prevShows = Array.isArray(previous?.shows) ? previous.shows : [];
  const prevBySlug = new Map();
  for (const s of prevShows) {
    if (!s?.slug) continue;
    if (!prevBySlug.has(s.slug)) prevBySlug.set(s.slug, []);
    prevBySlug.get(s.slug).push(s);
  }
  const prevById = new Map(prevShows.filter((s) => s?.id).map((s) => [String(s.id), s]));

  const details = await mapLimit(productions, SITE_CONCURRENCY, async (prod) => {
    try {
      return parseDetail(await fetchText(prod.url), prod.url);
    } catch (err) {
      log.warn?.(`Detail ${prod.slug} failed: ${err.message}`);
      return null;
    }
  });

  const orderIds = [...new Set(productions.filter((p) => p.ticket.kind === "order").map((p) => p.ticket.orderId))];
  const orders = new Map();
  await mapLimit(orderIds, CONCURRENCY, async (n) => {
    try {
      orders.set(n, parseOrderPage(await fetchText(ORDER_URL(n))));
    } catch (err) {
      log.warn?.(`Order ${n} failed: ${err.message}`);
    }
  });

  // Showings per production, before DX.
  const drafts = [];
  productions.forEach((prod, i) => {
    const detail = details[i];

    if (!detail) {
      // Page unreadable: keep what the last good run knew about this
      // production, or fall back to what the listing itself says.
      const old = prevBySlug.get(prod.slug);
      if (old?.length) {
        for (const s of old) drafts.push({ show: { ...s, stale: true }, prod, fromPrev: true });
        return;
      }
      const show = baseShow(prod, null);
      const { start } = parseListingDate(prod.dateText ?? "");
      show.date = start;
      show.stale = true;
      if (prod.ticket.kind === "event") show.id = prod.ticket.eventId;
      if (prod.ticket.kind === "event" || prod.ticket.kind === "order") show.ticketUrl = prod.ticket.url;
      drafts.push({ show, prod, placeholder: true });
      return;
    }

    const showings = detail.showings.length ? detail.showings : [{ date: null, time: null, hall: null, ticket: { kind: "none" } }];
    const unlinked = showings.filter((s) => s.ticket.kind !== "event");
    for (const sh of showings) {
      const show = baseShow(prod, detail);
      show.date = sh.date;
      show.time = sh.time;
      show.hall = sh.hall;
      show.hallNotes = sh.hallNotes ?? [];
      show.ticketLabel = sh.ticketLabel ?? null;
      show.free = /^gratis$/i.test(sh.ticketLabel ?? "");
      if (sh.ticket.kind === "event") {
        show.id = sh.ticket.eventId;
        show.ticketUrl = sh.ticket.url;
      } else if (sh.ticket.kind === "order") {
        show.orderId = sh.ticket.orderId;
        show.ticketUrl = sh.ticket.url;
      } else if (prod.ticket.kind === "event" && showings.length === 1) {
        // One showing, and the listing names its event.
        show.id = prod.ticket.eventId;
        show.ticketUrl = prod.ticket.url;
      } else if (prod.ticket.kind === "order") {
        show.ticketUrl = prod.ticket.url;
      } else if (sh.ticket.kind === "other") {
        show.ticketUrl = sh.ticket.url;
      }
      drafts.push({ show, prod, unlinked: unlinked.includes(sh) });
    }
  });

  // Fetch DX for every known event id, plus order events not yet seen.
  const dxCache = new Map();
  const loadDx = async (id) => {
    if (dxCache.has(id)) return dxCache.get(id);
    let result;
    try {
      result = { ok: true, dx: readDxEvent(await fetchJson(DX_EVENT_URL(id))) };
    } catch (err) {
      result = { ok: false, gone: err.status === 404 || err.status === 410, error: err.message };
      if (!result.gone) log.warn?.(`DX event ${id} failed: ${err.message}`);
    }
    dxCache.set(id, result);
    return result;
  };

  const linkedIds = new Set(drafts.map((d) => d.show.id).filter(Boolean));
  const orderExtra = [];
  for (const prod of productions) {
    if (prod.ticket.kind !== "order") continue;
    for (const id of orders.get(prod.ticket.orderId) ?? []) {
      if (!linkedIds.has(id)) orderExtra.push({ id, prod });
    }
  }
  await mapLimit(
    [...linkedIds, ...orderExtra.map((x) => x.id)],
    CONCURRENCY,
    loadDx
  );

  // Order events the detail page did not link: match them to an
  // unlinked showing of that production by date and time, else add them
  // as showings of their own. They are real ticketed showings.
  for (const { id, prod } of orderExtra) {
    const res = dxCache.get(id);
    if (!res?.ok || !res.dx.begin) continue;
    const match = drafts.find(
      (d) => d.prod === prod && d.unlinked && !d.show.id &&
        d.show.date === res.dx.begin.date && (d.show.time == null || d.show.time === res.dx.begin.time)
    );
    if (match) {
      match.show.id = id;
      match.show.ticketUrl = PURCHASE_URL(id);
      continue;
    }
    const i = productions.indexOf(prod);
    const show = baseShow(prod, details[i]);
    show.id = id;
    show.ticketUrl = PURCHASE_URL(id);
    show.hall = null;
    drafts.push({ show, prod });
  }

  // A listing-only placeholder is dropped once the order page has given
  // that production real showings.
  const withEvents = new Set(drafts.filter((d) => d.show.id).map((d) => d.prod));
  const kept = drafts.filter((d) => !(d.placeholder && !d.show.id && withEvents.has(d.prod)));

  const today = osloParts(now).date;
  const fresh = kept.map(({ show }) => {
    if (!show.id) return show;
    const res = dxCache.get(String(show.id));
    if (res?.ok) return applyDx(show, res.dx);
    const prev = prevById.get(String(show.id));
    const kept = {
      ...show,
      dxStatus: res?.gone ? "gone" : "error",
    };
    // A failed lookup keeps the last known figures rather than blanking them.
    if (!res?.gone && prev) {
      for (const k of ["endTime", "endDate", "dxEnd", "layout", "sold", "reserved", "available", "capacity", "dxTitle", "saleStatus"]) {
        if (kept[k] == null && prev[k] != null) kept[k] = prev[k];
      }
      kept.stale = true;
    }
    return kept;
  });

  // Dedupe: one entry per DX event, one per unlinked page showing.
  const byKey = new Map();
  for (const s of fresh) {
    const k = showKey(s);
    if (!byKey.has(k) || (byKey.get(k).stale && !s.stale)) byKey.set(k, s);
  }

  // History: Buen drops a production once it has played. Keep past
  // showings from the last snapshot (check-ins need their DX ids), and
  // refresh the recent ones. Showings after today that left the listing
  // were pulled or moved, so they go.
  const keepFrom = addDays(today, -KEEP_DAYS);
  const verifyFrom = addDays(today, -VERIFY_DAYS);
  const history = [];
  for (const prev of prevShows) {
    // Today counts as history: Buen may drop a show once it has started.
    if (!prev?.date || prev.date > today || prev.date < keepFrom) continue;
    if (byKey.has(showKey(prev))) continue;
    history.push(prev);
  }
  const recheck = history.filter((s) => s.id && s.date >= verifyFrom);
  await mapLimit(recheck.map((s) => String(s.id)), CONCURRENCY, loadDx);
  for (const prev of history) {
    let s = { ...prev, stale: false };
    const res = prev.id ? dxCache.get(String(prev.id)) : null;
    if (res?.ok) s = applyDx(s, res.dx);
    else if (res?.gone) s.dxStatus = "gone";
    byKey.set(showKey(s), s);
  }

  const shows = [...byKey.values()].sort(
    (a, b) =>
      String(a.date ?? "9999").localeCompare(String(b.date ?? "9999")) ||
      String(a.time ?? "99").localeCompare(String(b.time ?? "99")) ||
      a.slug.localeCompare(b.slug)
  );

  return {
    updatedAt: now.toISOString(),
    venue: "Buen kulturhus",
    source: LISTING_URL,
    productions: productions.length,
    shows,
  };
}

// ------------------------------------------------------------ main

export function loadPrevious(path = OUT) {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

async function main() {
  const previous = loadPrevious();
  const snap = await buildSnapshot({ previous });
  mkdirSync(dirname(OUT), { recursive: true });
  const tmp = `${OUT}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(snap, null, 2)}\n`);
  renameSync(tmp, OUT);

  const s = snap.shows;
  const withId = s.filter((x) => x.id).length;
  const ok = s.filter((x) => x.dxStatus === "ok").length;
  const stale = s.filter((x) => x.stale).length;
  console.log(
    `Wrote ${s.length} showings from ${snap.productions} productions ` +
      `(${withId} with a DX event, ${ok} with live counts, ${stale} stale) to ${OUT}`
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err.message || err);
    process.exit(1);
  });
}

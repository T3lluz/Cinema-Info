/**
 * The Kulturhus event sheet: what opens when a show in the programme is
 * chosen. It uses the film sheet's shell (`.sheet` in styles.css), so it
 * slides up on a phone, can be dragged shut, and becomes a centred dialog
 * on a wide screen, with the same timing as Kino.
 *
 * kulturhus.js owns history and the URL. Every close the visitor starts
 * (X, backdrop, Escape, drag) calls the `onBack` given to
 * setupCultureSheet; the page then calls closeCultureSheet(). A drag
 * starts its slide-out first, so that later call finds it already leaving.
 */
import {
  S,
  seatState,
  WIDE_MQ,
  t,
  icon,
  locale,
  formatPct,
  weekdayShort,
  escapeHtml as esc,
  reducedMotion,
} from "./core.js?v=dev";
import { paint, forgetPaint, SEG_IND, syncSegs, hapticTick } from "./ui.js?v=dev";
import { osloDay, extractSchedule, siblingShowsOnDay, otherShowDates } from "./culture-program.js?v=dev";
import { renderSeatChart, loadSeatChart } from "./seats.js?v=dev";
import { openFilePreview, fileUrls } from "./file-preview.js?v=dev";
import { fileExt, isBrowserThumbImage, formatBytes } from "./file-formats.js?v=dev";

const OPEN_MS = 480;
const HERO_WAIT_MS = 160;
const SEAT_REFRESH_MS = 12000;
const FLICK = 0.5;
const COMMIT_FRAC = 0.22;

let root = null;
let panel = null;
let body = null;
let onBackCb = () => {};
let onSelectShowCb = null;
let current = null;
let currentMode = "";
let opener = null;
let closeTimer = 0;
let inertTimer = 0;
let inerted = [];
/** Which folds are open. Staff sections are remembered across shows,
 * the seat map per show. */
const folds = new Map();

const say = (nb, en) => (S.lang === "en" ? en : nb);
const wait = ms => new Promise(r => setTimeout(r, ms));
const hosted = () => Boolean(globalThis.window?.CINEMA_INFO_BRIDGE?.access);
const clock = value => (typeof value === "string" ? value.slice(11, 16) : "");
const safe = url => (/^https:\/\//i.test(url || "") ? esc(url) : "");
const cap = str => (str ? str[0].toUpperCase() + str.slice(1) : "");
const num = n => (n == null ? "" : new Intl.NumberFormat(locale()).format(n));

function dateText(date) {
  if (!date) return say("Dato kommer", "Date TBA");
  const label = cap(
    new Intl.DateTimeFormat(locale(), { weekday: "long", day: "numeric", month: "long" }).format(
      new Date(date + "T12:00")
    )
  );
  const today = osloDay();
  if (date === today) {
    return S.lang === "en" ? `Today, ${label}` : `I dag, ${label.toLowerCase()}`;
  }
  return date.slice(0, 4) === today.slice(0, 4) ? label : label + " " + date.slice(0, 4);
}

function shortDateChip(date) {
  if (!date) return "?";
  const [, m, d] = date.split("-").map(Number);
  return `${weekdayShort(date)} ${d}.${m}`;
}

function endDayOf(s) {
  const end = s.end instanceof Date ? s.end : s.end ? new Date(s.end) : null;
  return end && !Number.isNaN(+end) ? end.toLocaleDateString("sv-SE", { timeZone: "Europe/Oslo" }) : "";
}

function times(s) {
  const endDay = endDayOf(s);
  const end = s.endTime && ((endDay && endDay !== s.date ? dateText(endDay) + " " : "") + s.endTime);
  return [s.time || say("Tid kommer", "Time TBA"), end].filter(Boolean).join("–");
}

function onNow(s, now = Date.now()) {
  const start = s.start instanceof Date ? +s.start : Date.parse(s.start);
  const end = s.end instanceof Date ? +s.end : Date.parse(s.end);
  return Boolean(s.time) && start <= now && end > now;
}

function isFinished(s, now = Date.now()) {
  const end = s.end instanceof Date ? +s.end : s.end ? Date.parse(s.end) : NaN;
  return Boolean(s.time) && Number.isFinite(end) && end <= now;
}

export function hasSeatMap(s) {
  return Boolean(hosted() && s.eventId && s.sold != null && s.dxStatus !== "gone");
}

/* —— Content ——————————————————————————————————————————————————————— */

function hero(s) {
  const image = safe(s.image) || safe(s.thumbnail);
  const chips = [
    s.draft ? `<span class="cs-chip is-draft">${say("Utkast", "Draft")}</span>` : "",
    onNow(s) ? `<span class="cs-chip is-live"><i aria-hidden="true"></i>${say("Pågår", "Live")}</span>` : "",
    !onNow(s) && isFinished(s) ? `<span class="cs-chip is-done">${say("Ferdig", "Done")}</span>` : "",
  ].join("");
  const place = [s.hall, s.categories?.join(", ") || s.kind].filter(Boolean).join(" · ");
  return `<header class="cs-hero${image ? "" : " no-image"}">
    ${image ? `<img class="cs-hero-img" src="${image}" alt="" decoding="async" fetchpriority="high">` : ""}
    <div class="cs-hero-copy">
      ${chips ? `<div class="cs-chips">${chips}</div>` : ""}
      <p class="cs-when">${icon("clock", "icon icon-sm")}<span>${esc(dateText(s.date))} · ${esc(times(s))}</span></p>
      <h2 class="cs-title" id="cultureSheetTitle">${esc(s.title)}</h2>
      ${place ? `<p class="cs-place">${icon("pin", "icon icon-sm")}<span>${esc(place)}</span></p>` : ""}
    </div>
  </header>
  ${s.draft ? `<p class="cs-draft">${say("Utkast i DX. Ikke bekreftet.", "Draft in DX. Unconfirmed.")}</p>` : ""}`;
}

/** Switch between multiple performances of the same production on the same day. */
function showtimeSwitcher(s) {
  const siblings = siblingShowsOnDay(s, S.state?.shows);
  if (siblings.length < 2) return "";
  const buttons = siblings.map(sh => {
    const active = String(sh.key) === String(s.key);
    const live = onNow(sh);
    const sub = sh.sold != null
      ? `${num(sh.sold)}${sh.capacity ? `/${num(sh.capacity)}` : ""}`
      : sh.free ? say("Gratis", "Free") : "";
    return `<button type="button" class="seg-btn cs-sw-btn${live ? " is-live" : ""}" role="tab" aria-selected="${active}" data-cs-pick="${esc(sh.key)}">
      <span class="cs-sw-time">${live ? `<i class="cs-sw-dot" aria-hidden="true"></i>` : ""}${esc(sh.time || say("Tid kommer", "TBA"))}</span>
      ${sub ? `<span class="cs-sw-sub">${esc(sub)}</span>` : ""}
    </button>`;
  }).join("");
  return `<div class="cs-switch-bar">
    <span class="cs-switch-label">${say("Forestillinger denne dagen", "Showings this day")}</span>
    <div class="seg cs-show-switch" role="tablist" aria-label="${esc(say("Velg forestilling", "Choose showing"))}">${SEG_IND}${buttons}</div>
  </div>`;
}

/** Jump to other dates where the same production plays. */
function otherDatesBar(s) {
  const others = otherShowDates(s, S.state?.shows);
  if (!others.length) return "";
  const chips = others.map(({ date, shows, primary }) => {
    const count = shows.length > 1 ? ` · ${shows.length}×` : shows[0]?.time ? ` · ${shows[0].time}` : "";
    return `<button type="button" class="cs-date-chip" data-cs-pick="${esc(primary.key)}">
      <span>${esc(shortDateChip(date))}</span><small>${esc(count)}</small>
    </button>`;
  }).join("");
  return `<section class="cs-section cs-other-dates">
    <h3 class="cs-eyebrow">${icon("calendarRange", "icon icon-sm")}${say("Flere datoer", "Other dates")}</h3>
    <div class="cs-date-list">${chips}</div>
  </section>`;
}

/** Sold, held, free and inside, with a bar that splits sold into inside. */
export function salesHtml(s) {
  if (s.sold == null) {
    return s.mode === "stage" && !s.free
      ? `<p class="cs-muted">${say("Salgstall er ikke tilgjengelige.", "Sales figures unavailable.")}</p>`
      : "";
  }
  const capacity = Number(s.capacity) || 0;
  const left = capacity && s.reserved != null ? Math.max(0, capacity - s.sold - s.reserved) : s.available;
  const pct = n => (capacity ? Math.min(100, Math.max(0, (Number(n) || 0) / capacity * 100)) : 0);
  const inside = Math.min(Number(s.scanned) || 0, s.sold);
  const cell = (n, label, cls) =>
    n == null ? "" : `<div class="cs-stat ${cls}"><strong>${num(n)}</strong><span>${label}</span></div>`;
  return `<div class="cs-sold">
      <strong class="cs-sold-n">${num(s.sold)}</strong>
      <span class="cs-sold-of">${capacity ? say("av ", "of ") + num(capacity) + " " : ""}${say("solgt", "sold")}</span>
      ${capacity ? `<span class="cs-sold-pct">${formatPct(pct(s.sold))}</span>` : ""}
    </div>
    ${capacity ? `<div class="cs-bar" role="img" aria-label="${esc(say(`${s.sold} av ${capacity} solgt`, `${s.sold} of ${capacity} sold`))}">
      <i class="is-in" style="width:${pct(inside)}%"></i><i class="is-sold" style="width:${pct(s.sold - inside)}%"></i><i class="is-held" style="width:${pct(s.reserved)}%"></i>
    </div>` : ""}
    <div class="cs-stats">
      ${cell(s.reserved, say("Reservert", "Reserved"), "is-held")}
      ${cell(left, say("Ledig", "Available"), "is-free")}
      ${cell(s.scanned, say("Inne", "Inside"), "is-in")}
    </div>`;
}

function fold(key, title, inner, { open = true, meta = "", iconName = "" } = {}) {
  const isOpen = folds.has(key) ? folds.get(key) : open;
  return `<details class="cs-fold" data-fold="${esc(key)}"${isOpen ? " open" : ""}>
    <summary>${iconName ? icon(iconName, "icon cs-fold-icon") : ""}<span class="cs-fold-title">${title}</span>${
      meta ? `<span class="cs-fold-meta">${meta}</span>` : ""
    }${icon("chevronDown", "icon icon-sm cs-fold-chev")}</summary>
    <div class="cs-fold-body">${inner}</div>
  </details>`;
}

// Use the venue's actual price text. Some listings supply a checkout
// address in the price field, and "free" can still require a ticket.
function priceInfo(s) {
  const url = safe(s.ticketUrl) || safe(s.price);
  const text = String(s.price ?? "").trim();
  const value = s.free ? say("Gratis", "Free") : /^https?:\/\//i.test(text) ? "" : text;
  if (!value && !url) return "";
  const label = value || say("Se priser", "Check prices");
  const content = url
    ? `<a href="${url}" target="_blank" rel="noopener noreferrer">${esc(label)}${icon("external", "icon icon-xs")}</a>`
    : esc(label);
  return fact("banknote", say("Billettpris", "Ticket price"), content, {wide:label.length > 26});
}

function fact(symbol, label, content, {wide = false} = {}) {
  if (!content) return "";
  return `<div class="cs-fact cs-fact-${symbol}${wide ? " is-wide" : ""}">
    <dt><span class="cs-symbol">${icon(symbol)}</span>${label}</dt><dd>${content}</dd>
  </div>`;
}

function visitorFacts(s) {
  const notes = s.hallNotes || [];
  const age = [s.ageRating, ...notes.filter(n => /^U\d+$/i.test(n))].filter(Boolean);
  const seating = notes.filter(n => !age.includes(n));
  if (!seating.length && s.freeSeating) seating.push(say("Unummererte plasser", "Unnumbered seats"));
  const html = priceInfo(s) +
    fact("timer", say("Varighet", "Duration"), esc(s.duration || "")) +
    fact("shield", say("Alder", "Age"), esc(age.join(" · "))) +
    fact("seats", say("Plasser", "Seating"), esc(seating.join(" · ")));
  return html ? `<dl class="cs-facts cs-visitor">${html}</dl>` : "";
}

function productionFacts(s) {
  const room = s.locationBegin && s.locationEnd &&
    (+new Date(s.locationBegin) !== +s.start || +new Date(s.locationEnd) !== +s.end)
    ? [at(s.locationBegin, s), at(s.locationEnd, s)].join(" – ") : "";
  const layout = s.layout !== s.hall ? s.layout : "";
  const html =
    fact("calendarRange", say("Sal reservert", "Room booked"), esc(room)) +
    fact("seats", say("Saloppsett", "Room layout"), esc(layout || "")) +
    fact("users", say("Forventet publikum", "Expected audience"), s.expected > 0 ? num(s.expected) : "") +
    fact("microphone", say("Utøvere", "Performers"), s.performers > 0 ? num(s.performers) : "") +
    fact("user", say("Vår kontakt", "Our contact"), esc(s.ourContact || "")) +
    fact("user", say("Arrangør", "Organiser"), esc(s.organizer || ""), {wide:true});
  return html ? `<dl class="cs-facts cs-production">${html}</dl>` : "";
}

function shortcuts(s) {
  const jump = (key, symbol, label, count = "") =>
    `<button type="button" data-cs-jump="${key}">${icon(symbol, "icon icon-sm")}${label}${count ? `<b>${count}</b>` : ""}</button>`;
  const rows = timeline(s);
  const planCount = rows.filter(r => r.fromPlan).length;
  const actions = [
    hasSeatMap(s) && !s.freeSeating && jump("chart", "seats", say("Salkart", "Seats")),
    rows.length && jump("timeline", "timeline", planCount ? say("Kjøreplan", "Schedule") : say("Ressurser", "Resources"), planCount || s.bookings?.length || ""),
    (s.note?.trim() || s.orderNote?.trim()) && jump("notes", "chat", say("Notater", "Notes")),
    s.files?.length && jump("files", "clip", say("Filer", "Files"), s.files.length),
  ].filter(Boolean);
  return actions.length ? `<nav class="cs-shortcuts" aria-label="${say("Gå til", "Jump to")}">${actions.join("")}</nav>` : "";
}

function at(value, s) {
  if (!value) return "";
  const day = value.slice(0, 10);
  return (day && day !== s.date ? dateText(day) + " " : "") + clock(value);
}

/** Room booking, extracted kjøreplan, show times and resources in time order. */
export function timeline(s) {
  const ms = v => (v instanceof Date ? +v : Date.parse(v || ""));
  const tz = typeof s.begin === "string" && /[+-]\d{2}:\d{2}|Z$/.test(s.begin) ? s.begin.slice(19) : "";
  const planMs = time => (s.date && time ? Date.parse(`${s.date}T${time}:00${tz}`) : NaN);

  const plan = s.schedule ?? extractSchedule(s);
  const slot = s.locationBegin && s.locationEnd &&
    (ms(s.begin) !== ms(s.locationBegin) || ms(s.end) !== ms(s.locationEnd));
  const rows = [
    ...plan.map(item => ({
      t: planMs(item.time),
      when: item.when,
      text: item.label,
      note: item.note,
      kind: item.kind,
      fromPlan: true,
    })),
    ...(s.bookings || []).map(b => ({
      t: ms(b.begin),
      when: [at(b.begin, s), at(b.end, s)].filter(Boolean).join(" – "),
      text: [b.amount > 1 ? b.amount + " ×" : "", b.text].filter(Boolean).join(" "),
      note: b.note,
      kind: "res",
    })),
  ];
  if (!rows.length && !slot) return [];
  if (slot) {
    rows.push({ t: ms(s.locationBegin), when: at(s.locationBegin, s), text: say("Salen booket", "Room booked"), kind: "room" });
    rows.push({ t: ms(s.locationEnd), when: at(s.locationEnd, s), text: say("Salen ledig", "Room free"), kind: "room" });
  }
  const hasShowStart = plan.some(i => i.time === s.time && (i.kind === "show" || i.kind === "plan"));
  const hasShowEnd = plan.some(i => (i.time === s.endTime || i.endTime === s.endTime) && (i.kind === "show" || i.kind === "out"));
  if (s.begin && s.time && !hasShowStart) {
    rows.push({ t: ms(s.begin), when: s.time, text: say("Showstart", "Show starts"), kind: "show" });
  }
  if (s.end && s.endTime && !hasShowEnd) {
    const endDay = endDayOf(s);
    rows.push({
      t: ms(s.end),
      when: (endDay && endDay !== s.date ? dateText(endDay) + " " : "") + s.endTime,
      text: say("Slutt", "End"),
      kind: "show",
    });
  }
  const order = { room: 0, tech: 1, doors: 2, show: 3, plan: 4, out: 5, res: 6 };
  const key = r => (Number.isFinite(r.t) ? r.t : Infinity);
  return rows.sort((a, b) => key(a) - key(b) || (order[a.kind] ?? 9) - (order[b.kind] ?? 9));
}

function staff(s) {
  const out = [];
  const rows = timeline(s);
  if (rows.length) {
    const planCount = rows.filter(r => r.fromPlan).length;
    const resCount = rows.filter(r => r.kind === "res").length;
    const title = planCount
      ? (resCount ? say("Kjøreplan og ressurser", "Schedule & resources") : say("Kjøreplan", "Schedule"))
      : say("Booking og ressurser", "Booking and resources");
    const meta = String(planCount || resCount || "");
    out.push(fold("timeline", title,
      `<ol class="cs-timeline">${rows.map(r => `<li class="is-${r.kind}">
        <time>${esc(r.when)}</time><span>${esc(r.text)}${r.note ? `<small>${esc(r.note)}</small>` : ""}</span>
      </li>`).join("")}</ol>`, { iconName: "timeline", meta }));
  }

  const note = (title, text) => (text?.trim() ? `<div class="cs-memo"><h4>${title}</h4><p>${esc(text)}</p></div>` : "");
  const notes = note(say("Arrangementsnotat", "Event notes"), s.note) +
    (s.orderNote !== s.note ? note(say("Ordrenotat", "Order notes"), s.orderNote) : "");
  if (notes) out.push(fold("notes", say("Notater", "Notes"), notes, { iconName: "chat" }));

  const files = (s.files || []).map((f, i) => {
    const urls = fileUrls(f);
    if (!urls.download) return "";
    const ext = (fileExt(f.name) || say("Fil", "File")).toUpperCase();
    const meta = [f.description, formatBytes(f.size)].filter(Boolean).join(" · ");
    const thumb = !urls.external && urls.inline && isBrowserThumbImage(f.name, f.mime)
      ? `<span class="ku-type cs-file-badge ku-has-thumb" data-ext="${esc(ext)}"><img class="ku-thumb" src="${esc(urls.inline)}" alt="" loading="lazy" decoding="async"><span class="ku-ext-fallback">${esc(ext)}</span></span>`
      : `<span class="ku-type cs-file-badge" data-ext="${esc(ext)}">${esc(ext)}</span>`;
    const dlLabel = say("Last ned", "Download") + " " + f.name;
    return `<div class="cs-file-row">
      <button type="button" class="cs-file-main" data-cs-file="${i}">
        ${thumb}
        <span class="cs-file-copy"><b>${esc(f.name)}</b>${meta ? `<small>${esc(meta)}</small>` : ""}</span>
      </button>
      <a class="cs-file-dl" href="${esc(urls.download)}" ${urls.external ? 'target="_blank" rel="noopener noreferrer"' : "download"} title="${esc(dlLabel)}" aria-label="${esc(dlLabel)}">
        ${icon("download", "icon icon-sm")}
      </a>
    </div>`;
  }).join("");

  if (files) out.push(fold("files", say("Vedlegg", "Files"), `<div class="cs-files">${files}</div>`, { meta: String(s.files.length), iconName: "clip" }));
  const facts = productionFacts(s);
  return out.length || facts ? `<section class="cs-section cs-staff">
    <h3 class="cs-eyebrow">${icon("shield", "icon icon-sm")}${say("For ansatte", "For staff")}</h3>
    ${facts}${out.join("")}</section>` : "";
}

function about(s) {
  const text = s.description || s.lead;
  if (!text && !s.notes?.length && !s.reviews?.length) return "";
  return `<section class="cs-section">${fold("about", say("Om arrangementet", "About the event"),
    `${text ? `<p class="cs-prose">${esc(text)}</p>` : ""}
    ${(s.notes || []).map(n => `<h4>${esc(n.title)}</h4><p class="cs-prose">${esc(n.text)}</p>`).join("")}
    ${(s.reviews || []).map(r => `<blockquote class="cs-review">${esc(r.quote)}<cite>${esc(r.source)}</cite></blockquote>`).join("")}`,
    { open: false, iconName: "info" })}</section>`;
}

function gallery(s) {
  const photos = (s.images || []).filter(safe);
  if (!photos.length) return "";
  return `<section class="cs-section"><h3 class="cs-eyebrow">${icon("photo", "icon icon-sm")}${say("Bilder", "Photos")}</h3>
    <div class="cs-gallery">${photos.map((url, i) => `<a href="${safe(url)}" data-cs-photo="${i}" target="_blank" rel="noopener noreferrer" aria-label="${esc(say("Bilde", "Photo") + " " + (i + 1))}">
      <img src="${safe(url)}" alt="" loading="lazy" decoding="async"></a>`).join("")}</div></section>`;
}

function links(s) {
  const link = (url, name, cls = "") => safe(url)
    ? `<a class="btn${cls}" href="${safe(url)}" target="_blank" rel="noopener noreferrer">${esc(name)}${icon("external", "icon icon-sm")}</a>` : "";
  const html = link(s.url, "Buen Kulturhus") +
    (s.videos || []).map(url => link(url, "Video")).join("") +
    (s.eventId ? link("https://app.dx.no/partners/202/culture/events/" + encodeURIComponent(s.eventId), "DX #" + s.eventId) : "");
  return html ? `<section class="cs-section"><h3 class="cs-eyebrow">${icon("link", "icon icon-sm")}${say("Lenker","Links")}</h3>
    <div class="cs-links">${html}</div></section>` : "";
}

function seatFold(s) {
  if (!hasSeatMap(s)) return "";
  const hide = s.freeSeating && s.scanned != null;
  const key = "chart:" + s.key;
  const isOpen = folds.has(key) ? folds.get(key) : !s.freeSeating && currentMode !== "files";
  return `<details class="cs-fold cs-chart" id="cultureSheetChart" data-fold="${esc(key)}"${isOpen ? " open" : ""}${hide ? " hidden" : ""}>
    <summary>${icon("seats", "icon cs-fold-icon")}<span class="cs-fold-title">${
      s.freeSeating ? say("Unummererte plasser", "Unnumbered seats") : say("Salkart og innslipp", "Seat map and admissions")
    }</span>${icon("chevronDown", "icon icon-sm cs-fold-chev")}</summary>
    <div class="cs-fold-body"><div class="seat-wrap" data-seat-show="${esc(s.id)}">${renderSeatChart(s)}</div></div>
  </details>`;
}

/** The sheet's content for one show. Pure apart from the fold memory. */
export function cultureSheetHtml(s) {
  const sales = salesHtml(s);
  const facts = visitorFacts(s);
  const tickets = sales || hasSeatMap(s);
  const heading = tickets ? say("Billetter og innslipp", "Tickets and admission") : say("Praktisk info", "Visitor information");
  return `${hero(s)}${showtimeSwitcher(s)}${shortcuts(s)}
    ${facts || tickets ? `<section class="cs-section cs-tickets">
      <h3 class="cs-eyebrow">${icon(tickets ? "ticket" : "info", "icon icon-sm")}${heading}</h3>
      <div class="cs-card">${facts}
        ${sales ? `<div id="cultureSheetSales">${sales}</div>` : ""}
      </div>${seatFold(s)}</section>` : ""}
    ${staff(s)}${about(s)}${otherDatesBar(s)}${gallery(s)}${links(s)}`;
}

/* —— Seat chart ———————————————————————————————————————————————————— */

async function updateChart(force = false) {
  const previous = current;
  if (!previous || !hasSeatMap(previous) || !isCultureSheetOpen()) return;
  await loadSeatChart(previous, { force });
  // A calendar refresh may have replaced the show while its seats loaded.
  const s = current;
  if (s?.key !== previous.key || !isCultureSheetOpen()) return;
  const chart = seatState.charts.get(String(s.eventId));
  if (chart?.status === "ready" || chart?.status === "empty") {
    s.scanned = chart.scanned;
    if (chart.at >= (+new Date(S.state?.updatedAt || 0) || 0)) {
      s.sold = chart.sold;
      s.reserved = chart.reserved;
      if (s.capacity) s.available = Math.max(0, s.capacity - s.sold - s.reserved);
    }
  }
  const sales = body.querySelector("#cultureSheetSales");
  if (sales) paint(sales, salesHtml(s), {animate:false});
  const host = body.querySelector(".cs-chart .seat-wrap");
  if (host) paint(host, renderSeatChart(s), {animate:false});
  const chartFold = body.querySelector("#cultureSheetChart");
  if (chartFold && s.freeSeating && s.scanned != null) chartFold.hidden = true;
}

/** Ask the seat chart for fresh figures now (the page's refresh button). */
export function refreshCultureSheetSeats(force = true) {
  return updateChart(force);
}

/* —— Open and close ———————————————————————————————————————————————— */

export function isCultureSheetOpen() {
  return Boolean(current) && root && !root.hidden && !root.classList.contains("is-leaving");
}

function heroReady() {
  const imgs = [...body.querySelectorAll(".cs-hero img")];
  return Promise.race([Promise.allSettled(imgs.map(img => img.decode?.())), wait(HERO_WAIT_MS)]);
}

/**
 * Open the sheet for `show`, or redraw it. `preserve` keeps the scroll
 * position when it is the same show (a data refresh). `mode` is the
 * list's tab; the Files tab starts with the seat map folded.
 */
export function showCultureSheet(show, { preserve = false, mode = currentMode } = {}) {
  if (!root) return;
  if (!show) {
    closeCultureSheet();
    return;
  }
  const wasOpen = isCultureSheetOpen();
  // Chosen again while sliding out: stop the slide from emptying it.
  if (!wasOpen) clearTimeout(closeTimer);
  const same = wasOpen && current?.key === show.key;
  const sameDaySibling =
    wasOpen &&
    !same &&
    current &&
    siblingShowsOnDay(current, S.state?.shows).some(sh => String(sh.key) === String(show.key));
  const scroll = (same || sameDaySibling) && preserve ? body.scrollTop : sameDaySibling ? body.scrollTop : 0;
  current = show;
  currentMode = mode || "";
  if (hasSeatMap(show)) seatState.open.add(show.id);
  labels();
  if (!same && !sameDaySibling) {
    forgetPaint(body);
    body.replaceChildren();
  }
  paint(body, cultureSheetHtml(show), { animate: false });
  body.scrollTop = scroll;
  requestAnimationFrame(() => syncSegs(body));
  if (!wasOpen) {
    if (!(opener && root.classList.contains("is-leaving"))) {
      opener = document.activeElement instanceof HTMLElement && !root.contains(document.activeElement)
        ? document.activeElement : null;
    }
    const token = show;
    heroReady().then(() => {
      if (current === token) {
        reveal();
        requestAnimationFrame(() => syncSegs(body));
        updateChart();
      }
    });
  } else if (!same && !sameDaySibling) {
    panel.focus({ preventScroll: true });
  }
  if (wasOpen) updateChart();
}

function reveal() {
  clearTimeout(closeTimer);
  root.classList.remove("is-leaving");
  root.style.removeProperty("--sheet-drag");
  root.style.removeProperty("--sheet-leave-ms");
  document.documentElement.classList.add("sheet-open", "culture-sheet-open");
  clearTimeout(inertTimer);
  inertTimer = setTimeout(setInert, reducedMotion() ? 0 : OPEN_MS);
  if (!root.hidden && root.classList.contains("is-open")) return;
  root.hidden = false;
  if (reducedMotion()) root.classList.add("is-open");
  else {
    void root.offsetWidth;
    requestAnimationFrame(() => root.classList.add("is-open"));
  }
  requestAnimationFrame(() => root.querySelector(".sheet-close")?.focus({ preventScroll: true }));
}

/** Everything but the sheet, dialogs and toasts stops taking focus and taps. */
function setInert() {
  if (!isCultureSheetOpen()) return;
  for (const el of document.body.children) {
    if (el === root || el.inert || /^(DIALOG|SCRIPT|STYLE|TEMPLATE|LINK)$/.test(el.tagName) || el.classList.contains("toasts")) continue;
    el.inert = true;
    inerted.push(el);
  }
}
function clearInert() {
  clearTimeout(inertTimer);
  for (const el of inerted) el.inert = false;
  inerted = [];
}

/** Slide the sheet out. Safe to call when it is closed or already leaving. */
export function closeCultureSheet({ fromY = 0, velocity = 0 } = {}) {
  if (root?.hidden) {
    current = null;
    body.replaceChildren();
    return;
  }
  if (!root || root.classList.contains("is-leaving")) return;
  clearInert();
  document.documentElement.classList.remove("sheet-open", "culture-sheet-open");
  const finish = () => {
    root.hidden = true;
    root.classList.remove("is-open", "is-leaving", "is-dragging");
    root.style.removeProperty("--sheet-drag");
    root.style.removeProperty("--sheet-leave-ms");
    body.replaceChildren();
    current = null;
    const back = opener;
    opener = null;
    if (back?.isConnected) back.focus({ preventScroll: true });
  };
  if (reducedMotion() || !root.classList.contains("is-open")) {
    finish();
    return;
  }
  const height = panel.offsetHeight || 600;
  const remain = Math.max(80, height - Math.max(0, fromY));
  const ms = Math.round(Math.min(320, Math.max(160, remain / Math.max(1.4, velocity * 2.2))));
  root.style.setProperty("--sheet-leave-ms", `${ms}ms`);
  root.classList.remove("is-dragging");
  void root.offsetWidth;
  root.classList.remove("is-open");
  root.classList.add("is-leaving");
  clearTimeout(closeTimer);
  closeTimer = setTimeout(finish, ms + 40);
}

/* —— Wiring ———————————————————————————————————————————————————————— */

function labels() {
  const close = t("sheetClose");
  for (const b of root.querySelectorAll("[data-cs-close]")) b.setAttribute("aria-label", close);
}

function focusables() {
  return [...panel.querySelectorAll('a[href], button:not([disabled]), summary, select, input, [tabindex]:not([tabindex="-1"])')]
    .filter(el => !el.closest("[hidden]") && !el.closest("details:not([open]) > .cs-fold-body") && el.getClientRects().length);
}

export function setupCultureSheet(onBack, onSelectShow) {
  if (root) return;
  onBackCb = typeof onBack === "function" ? onBack : () => {};
  onSelectShowCb = typeof onSelectShow === "function" ? onSelectShow : null;
  root = document.createElement("div");
  root.id = "cultureSheet";
  root.className = "sheet culture-sheet";
  root.hidden = true;
  root.innerHTML = `<button type="button" class="sheet-backdrop" data-cs-close tabindex="-1"></button>
    <div class="sheet-panel cs-panel" role="dialog" aria-modal="true" aria-labelledby="cultureSheetTitle" tabindex="-1">
      <div class="sheet-grab" aria-hidden="true"><span></span></div>
      <button type="button" class="sheet-close" data-cs-close>${icon("close", "icon")}</button>
      <div id="cultureSheetBody" class="sheet-body cs-body"></div>
    </div>`;
  document.body.append(root);
  panel = root.querySelector(".sheet-panel");
  body = root.querySelector(".cs-body");
  labels();

  root.addEventListener("click", e => {
    if (e.target.closest("[data-cs-close]") && isCultureSheetOpen()) onBackCb();
    const pick = e.target.closest("[data-cs-pick]");
    if (pick && S.state?.shows) {
      const targetKey = pick.dataset.csPick;
      const next = S.state.shows.find(s => String(s.key) === String(targetKey));
      if (next && String(next.key) !== String(current?.key)) {
        hapticTick("light");
        if (onSelectShowCb) onSelectShowCb(next);
        else showCultureSheet(next, { preserve: false, mode: currentMode });
      }
      return;
    }
    const fileBtn = e.target.closest("[data-cs-file]");
    if (fileBtn && current?.files) {
      const idx = Number(fileBtn.dataset.csFile);
      const file = current.files[idx];
      if (file) openFilePreview(file, { list: current.files, index: idx });
      return;
    }
    const photoLink = e.target.closest("[data-cs-photo]");
    if (photoLink && current?.images && !e.metaKey && !e.ctrlKey && !e.shiftKey) {
      const photos = current.images.filter(u => /^https:\/\//i.test(u || ""));
      const idx = Number(photoLink.dataset.csPhoto);
      if (photos[idx]) {
        e.preventDefault();
        const list = photos.map((url, i) => ({
          name: `${current.title} (${i + 1}).jpg`,
          url,
          mime: "image/jpeg",
        }));
        openFilePreview(list[idx], { list, index: idx });
        return;
      }
    }
    const jump = e.target.closest("[data-cs-jump]")?.dataset.csJump;
    if (!jump) return;
    const section = jump === "chart" ? body.querySelector(".cs-chart") : body.querySelector(`[data-fold="${jump}"]`);
    if (!section) return;
    section.open = true;
    section.querySelector("summary").focus({preventScroll:true});
    const top = section.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop - 42;
    body.scrollTo({top, behavior:reducedMotion() ? "auto" : "smooth"});
  });
  // toggle does not bubble.
  body.addEventListener("toggle", e => {
    const key = e.target.dataset?.fold;
    if (!key) return;
    folds.set(key, e.target.open);
    if (key.startsWith("chart:") && e.target.open) updateChart();
  }, true);
  body.addEventListener("error", e => {
    if (e.target instanceof HTMLImageElement) {
      if (e.target.classList.contains("ku-thumb")) {
        e.target.closest(".ku-type")?.classList.remove("ku-has-thumb");
        e.target.remove();
        return;
      }
      const link = e.target.closest(".cs-gallery a");
      if (link) link.remove();
      else if (e.target.classList.contains("cs-hero-img")) {
        e.target.remove();
        body.querySelector(".cs-hero")?.classList.add("no-image");
      } else e.target.hidden = true;
    }
  }, true);

  document.addEventListener("keydown", e => {
    if (!isCultureSheetOpen() || document.querySelector("dialog[open]")) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopImmediatePropagation();
      onBackCb();
    } else if (e.key === "Tab") {
      const list = focusables();
      if (!list.length) return;
      const first = list[0];
      const last = list[list.length - 1];
      const inside = panel.contains(document.activeElement);
      if (e.shiftKey && (!inside || document.activeElement === first || document.activeElement === panel)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (!inside || document.activeElement === last)) {
        e.preventDefault();
        first.focus();
      }
    }
  });

  setInterval(() => { if (!document.hidden) updateChart(); }, SEAT_REFRESH_MS);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) updateChart(); });
  setupDrag();
}

/** Same gesture as the film sheet: the handle always drags, the body only
 * when it is scrolled to the top. */
function setupDrag() {
  let mode = "idle";
  let pointerId = null;
  let fromHandle = false;
  let startX = 0;
  let startY = 0;
  let lastY = 0;
  let lastT = 0;
  let vy = 0;
  let curY = 0;
  const setDrag = y => root.style.setProperty("--sheet-drag", `${y}px`);

  const release = (e, cancelled) => {
    if (e.pointerId !== pointerId) return;
    const wasDrag = mode === "drag";
    const handle = fromHandle;
    pointerId = null;
    mode = "idle";
    fromHandle = false;
    if (!wasDrag || !isCultureSheetOpen()) return;
    const need = (panel.offsetHeight || 1) * (handle ? COMMIT_FRAC * 0.6 : COMMIT_FRAC);
    if (!cancelled && vy > -FLICK && (vy > FLICK || curY > need)) {
      if (S.hapticsOn) navigator.vibrate?.(12);
      closeCultureSheet({ fromY: curY, velocity: vy });
      onBackCb();
      return;
    }
    root.classList.remove("is-dragging");
    void panel.offsetWidth;
    setDrag(0);
  };

  panel.addEventListener("pointerdown", e => {
    if (!isCultureSheetOpen() || WIDE_MQ.matches) return;
    if (!e.isPrimary || pointerId !== null || e.pointerType === "mouse") return;
    if (e.target.closest("a, button, input, textarea, select, .seat-wrap, .cs-gallery")) return;
    pointerId = e.pointerId;
    fromHandle = Boolean(e.target.closest(".sheet-grab"));
    startX = e.clientX;
    startY = lastY = e.clientY;
    lastT = e.timeStamp;
    vy = 0;
    curY = 0;
    mode = "pending";
  });

  panel.addEventListener("pointermove", e => {
    if (e.pointerId !== pointerId || (mode !== "pending" && mode !== "drag")) return;
    const dx = e.clientX - startX;
    const dy = e.clientY - startY;
    if (mode === "pending") {
      if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy)) { mode = "ignore"; return; }
      if (dy < 8) { if (dy < -8) mode = "ignore"; return; }
      if (!fromHandle && body.scrollTop > 1) { mode = "ignore"; return; }
      mode = "drag";
      startY = lastY = e.clientY;
      lastT = e.timeStamp;
      root.classList.add("is-dragging");
      try { panel.setPointerCapture(pointerId); } catch { /* best effort */ }
    }
    const raw = e.clientY - startY;
    curY = raw > 0 ? raw : raw * 0.15;
    const dt = e.timeStamp - lastT;
    if (dt > 0) vy = dt < 64 ? ((e.clientY - lastY) / dt) * 0.6 + vy * 0.4 : (e.clientY - lastY) / dt;
    lastY = e.clientY;
    lastT = e.timeStamp;
    setDrag(curY);
  });

  panel.addEventListener("touchmove", e => {
    if (mode === "drag") { e.preventDefault(); return; }
    if (mode !== "pending") return;
    const touch = e.touches[0];
    if (touch && touch.clientY - startY > 0 && (fromHandle || body.scrollTop <= 1)) e.preventDefault();
  }, { passive: false });

  panel.addEventListener("pointerup", e => release(e, false));
  panel.addEventListener("pointercancel", e => release(e, true));
}

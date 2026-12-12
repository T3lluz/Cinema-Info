/** Kulturhus views share Kino's card, search, day strip and segmented controls. */
import {
  S, els, t, icon, escapeHtml as esc, formatCount, formatDayLabel, relativeDayLabel,
  locale, capitalize, weekdayShort, reducedMotion, dayKeyDate,
} from "./core.js?v=dev";
import { paint, patchList, emptyState, viewHead, SEG_IND, syncSegs } from "./ui.js?v=dev";
import { daySpans, osloDay, extractSchedule } from "./culture-program.js?v=dev";
import { openFilePreview, fileUrls } from "./file-preview.js?v=dev";
import { fileExt, isBrowserThumbImage, formatBytes } from "./file-formats.js?v=dev";

const $ = id => document.getElementById(id);
export const say = (nb, en) => S.lang === "en" ? en : nb;
const clock = iso => iso?.slice(11, 16);
const room = s => s.hall?.replace(/^Storsal\b.*/i, "Storsalen").replace(/^Klubbscene.*/i, "Klubbscenen") || "";
function timeRange(s) {
  if (!s.time) return say("Tid kommer", "Time TBA");
  if (!s.endTime) return s.time;
  const later = s.endDate && s.endDate > s.date;
  const date = later ? Number(s.endDate.slice(8)) + "." + Number(s.endDate.slice(5,7)) + ". " : "";
  return s.time + " – " + date + s.endTime;
}
const modes = () => ({
  stage: say("På scenen", "Shows"),
  other: say("Bookinger", "Bookings"),
  draft: say("Utkast", "Drafts"),
  all: say("Alle", "All"),
});
let mode = "stage";

function dateLabel(day) {
  if (!day) return say("Dato kommer", "Date TBA");
  const year = day.slice(0, 4);
  return formatDayLabel(day) + (year === osloDay().slice(0, 4) ? "" : " " + year);
}

function nowLabel(s) {
  if (!s.time) return "";
  if (s.end && s.end <= Date.now()) return say("Ferdig", "Finished");
  if (s.start <= Date.now() && s.end) return say("Nå", "Now");
  return "";
}

function osloNowMin() {
  const time = new Date().toLocaleTimeString("nb-NO", {hour:"2-digit",minute:"2-digit",timeZone:"Europe/Oslo"});
  return parseInt(time, 10) * 60 + Number(time.slice(-2));
}

function scheduleBreakdown(spans, day, nowMin) {
  const withPlan = spans.filter(sp => sp.schedule?.length);
  if (!withPlan.length) return "";
  const isToday = day === osloDay();
  const multi = spans.length > 1;
  const groups = withPlan.map(({show: s, schedule}) => {
    const nextIdx = isToday ? schedule.findIndex(item => (item.end ?? item.start) >= nowMin) : -1;
    const rows = schedule.map((item, idx) => {
      const isNow = isToday && item.end != null && nowMin >= item.start && nowMin < item.end;
      const isNext = isToday && !isNow && idx === nextIdx;
      const isPast = isToday && nextIdx >= 0 && idx < nextIdx;
      const cls = [
        `is-${item.kind}`,
        isNow ? "is-now" : "",
        isNext ? "is-next" : "",
        isPast ? "is-past" : "",
      ].filter(Boolean).join(" ");
      return `<li class="${cls}">
        <time>${esc(item.when)}</time>
        <span class="ku-plan-dot" aria-hidden="true"></span>
        <span class="ku-plan-text">${esc(item.label)}${item.note ? `<small>${esc(item.note)}</small>` : ""}</span>
      </li>`;
    }).join("");
    return `<button type="button" class="ku-plan-group" data-event="${esc(s.key)}" aria-haspopup="dialog">
      ${multi ? `<span class="ku-plan-head"><b>${esc(s.title)}</b>${room(s) ? `<span>${esc(room(s))}</span>` : ""}</span>` : ""}
      <ol class="ku-plan-list">${rows}</ol>
    </button>`;
  }).join("");
  return `<div class="ku-plan">
    <p class="ku-plan-title">${icon("clock", "icon icon-xs")}${say("Kjøreplan", "Schedule")}</p>
    ${groups}
  </div>`;
}

function timeline(shows, day) {
  const spans = daySpans(shows, day);
  if (!spans.length) return "";
  const lo = Math.floor(Math.min(...spans.map(s => s.from)) / 60);
  const hi = Math.max(lo + 1, Math.ceil(Math.max(...spans.map(s => s.to)) / 60));
  const pct = m => 100 * (m / 60 - lo) / (hi - lo);
  const block = (a, b) => `left:${pct(a)}%;width:${Math.max(0, pct(b) - pct(a))}%`;
  const label = hour => String(hour).padStart(2, "0");
  const step = Math.ceil((hi - lo) / 6);
  let axis = "";
  for (let h = lo; h < hi; h += step) {
    if (h > lo && hi - h < step * .7) continue;
    axis += `<i style="left:${pct(h * 60)}%">${label(h)}</i>`;
  }
  const lines = spans.map(({show:s, from, to, start, end, schedule}) => {
    const title = [room(s), s.title, timeRange(s)].filter(Boolean).join(" · ");
    const dots = (schedule || [])
      .filter(item => item.start >= lo * 60 && item.start <= hi * 60)
      .map(item => `<span class="ku-tick is-${item.kind}" style="left:${pct(item.start)}%" title="${esc(item.when + " " + item.label)}"></span>`)
      .join("");
    const spanLabel = from < start || to > (end ?? start)
      ? `${String(Math.floor(from / 60)).padStart(2, "0")}:${String(from % 60).padStart(2, "0")}–${String(Math.floor(to / 60)).padStart(2, "0")}:${String(to % 60).padStart(2, "0")}`
      : s.time;
    return `<button class="ku-lane" data-event="${esc(s.key)}" data-kind="${s.mode}" title="${esc(title)}" aria-label="${esc(title)}">
      <span class="ku-lane-label"><b>${esc(room(s) || s.title)}</b>${esc(spanLabel)}</span>
      <span class="ku-track" aria-hidden="true"><i style="${block(from, to)}"></i>
        <b style="${block(start, end ?? start)}"></b>${dots}</span>
    </button>`;
  }).join("");
  const nowMin = osloNowMin();
  const now = pct(nowMin);
  const marker = day === osloDay() && now >= 0 && now <= 100 ?
    `<span class="ku-now" aria-hidden="true"><i style="left:${now}%"></i></span>` : "";
  const booked = spans.some(s => s.from < s.start || s.to > (s.end ?? s.start));
  const hasDoors = spans.some(s => s.schedule?.some(i => i.kind === "doors"));
  const legendItems = [];
  if (booked) legendItems.push(`<span class="ku-leg-room">${say("Sal / rigg", "Room / prep")}</span>`);
  if (hasDoors) legendItems.push(`<span class="ku-leg-doors">${say("Innslipp", "Doors")}</span>`);
  return `<div class="ku-timeline"><div class="ku-lanes">${lines}${marker}</div>
    <div class="ku-axis" aria-hidden="true">${axis}<i style="left:100%">${label(hi)}</i></div>
    ${legendItems.length ? `<p class="ku-legend">${legendItems.join("")}</p>` : ""}
    ${scheduleBreakdown(spans, day, nowMin)}
  </div>`;
}

function ticketSales(s) {
  if (s.sold == null) return s.free ? `<span class="pill pill-ok">${say("Gratis","Free")}</span>` : "";
  const width = n => Math.min(100, 100 * (n || 0) / s.capacity);
  const available = s.capacity && s.reserved != null ? Math.max(0, s.capacity - s.sold - s.reserved) : s.available;
  return `<span class="ku-sales">
    <span class="ku-figures">
      <span><strong data-count="${s.sold}">${formatCount(s.sold)}</strong>${s.capacity ? ` / ${formatCount(s.capacity)}` : ""} ${say("solgt","sold")}</span>
      ${available != null ? `<span>${formatCount(available)} ${say("ledige","available")}</span>` : ""}
    </span>
    ${s.capacity > 0 ? `<span class="ku-meter" aria-hidden="true"><i style="width:${width(s.sold)}%"></i><i style="width:${width(s.reserved)}%"></i></span>` : ""}
    ${s.reserved ? `<span class="ku-reserved">${formatCount(s.reserved)} ${say("reservert","reserved")}</span>` : ""}
  </span>`;
}

function eventCard(s, dayView = false) {
  const img = /^https:\/\//i.test(s.image) ? s.image : "";
  const flag = s.mode === "draft" ? say("Utkast", "Draft") : nowLabel(s);
  const schedule = s.schedule ?? extractSchedule(s);
  const doors = schedule.find(i => i.kind === "doors");
  const markers = [];
  if (schedule.length) markers.push(`${icon("clock")}${schedule.length} ${schedule.length === 1 ? say("tid","time") : say("tider","times")}`);
  if (s.files.length) markers.push(`${icon("download")}${s.files.length} ${s.files.length === 1 ? say("fil","file") : say("filer","files")}`);
  if (s.note || s.orderNote) markers.push(`${icon("info")}${say("Notat","Note")}`);
  if (s.bookings.length) markers.push(`${icon("users")}${s.bookings.length} ${say("ressurser","resources")}`);
  const booked = s.locationBegin && s.locationEnd && (clock(s.locationBegin) !== s.time || clock(s.locationEnd) !== s.endTime);
  const title = `<span class="ku-title">${esc(s.title)}</span>`;
  const day = dayView && s.date === S.selectedDay ? "" : `<span class="ku-date">${s.date ? esc(weekdayShort(s.date) + " " + Number(s.date.slice(-2))) : "?"}</span>`;
  const time = `<span class="ku-when">${day}<b>${esc(timeRange(s))}</b>
    ${doors ? `<span class="ku-doors-pill">${say("Innslipp","Doors")} ${esc(doors.time)}</span>` : ""}
    ${flag ? `<span class="pill ${s.mode === "draft" ? "pill-warn" : s.end > Date.now() ? "pill-ok" : ""}">${flag}</span>` : ""}
  </span>`;
  return `<button class="ku-event card${img ? " has-art" : ""}" data-event="${esc(s.key)}" data-kind="${s.mode}" aria-haspopup="dialog">
    ${img ? `<span class="ku-art"><img src="${esc(img)}" alt="" ${dayView ? "" : 'loading="lazy"'} decoding="async"></span>` : ""}
    <span class="ku-body">
      ${time}${title}
      <span class="ku-room">${esc([room(s), ...(s.hallNotes || [])].filter(Boolean).join(" · "))}</span>
      ${booked ? `<span class="ku-booked">${say("Sal reservert","Room reserved")} ${esc(clock(s.locationBegin))} – ${esc(clock(s.locationEnd))}</span>` : ""}
      ${ticketSales(s)}
      <span class="ku-footer">${markers.map(m => `<span>${m}</span>`).join("")}
        <span class="ku-more">${say("Detaljer", "Details")} ${icon("chevronRight")}</span>
      </span>
    </span>
  </button>`;
}

export function renderDay(days) {
  const day = S.selectedDay;
  const shows = days.get(day) || [];
  const sales = shows.filter(s => s.mode !== "draft" && s.sold != null);
  const sold = sales.reduce((n, s) => n + s.sold, 0);
  const summary = `<section class="card day-card${day === osloDay() ? " is-today" : ""}">
    <div class="day-head">
      <div class="day-heading"><p class="eyebrow">${esc(relativeDayLabel(day))}</p><h1 class="day-title">${esc(dateLabel(day))}</h1></div>
      ${sales.length ? `<div class="ku-sold"><strong data-count="${sold}">${formatCount(sold)}</strong>${say("solgt","sold")}</div>` : ""}
    </div>${timeline(shows, day)}
  </section>`;
  const next = [...days.keys()].find(d => d > day);
  const empty = `<div class="ku-empty">${emptyState("day",say("Ingen arrangementer denne dagen","No events this day"))}
    ${next ? `<button class="btn" data-next="${next}">${say("Neste","Next")} · ${esc(dateLabel(next))} ${icon("chevronRight")}</button>` : ""}</div>`;
  patchList(els.dayPage, [
    {key:"summary", html:summary},
    {key:"cards", html:`<div class="day-shows ku-day">${shows.length ? shows.map(s => eventCard(s, true)).join("") : empty}</div>`},
  ], {animate:false});
}

function match(s, q) {
  return !q || [s.title, s.kind, s.hall, s.layout, s.organizer, s.eventId, s.date, s.time,
    s.categories?.join(" "), s.note, s.orderNote, ...s.bookings.flatMap(b => [b.text,b.note]),
    ...s.files.map(f => f.name)].join(" ").toLocaleLowerCase().includes(q);
}

export function updateFilters(shows) {
  const months = [...new Set(shows.map(s => s.date?.slice(0,7)).filter(Boolean))];
  const halls = [...new Set(shows.map(room).filter(Boolean))].sort((a,b) => a.localeCompare(b,"nb"));
  const option = (v,label) => `<option value="${esc(v)}">${esc(label)}</option>`;
  const fill = (id, html) => {
    const el = $(id);
    const previous = el.value;
    paint(el, html, {animate:false});
    if ([...el.options].some(o => o.value === previous)) el.value = previous;
  };
  fill("period", option("",say("Alle datoer","All dates")) + option("today",t("today")) +
    months.map(m => option(m,monthLabel(m))).join(""));
  fill("hall", option("",say("Alle saler","All rooms")) + halls.map(h => option(h,h)).join(""));
}

const monthLabel = month => month ? capitalize(dayKeyDate(month + "-01").toLocaleDateString(locale(), {month:"long",year:"numeric"})) : say("Dato kommer","Date TBA");

function renderProgram(shows) {
  const q = $("query").value.trim().toLocaleLowerCase();
  const month = $("period").value;
  const hall = $("hall").value;
  const date = month === "today" ? osloDay() : month;
  const rows = shows.filter(s => (mode === "all" || s.mode === mode) && (!hall || room(s) === hall) &&
    (!date || (s.date <= date + (month === "today" ? "" : "-31") && (s.endDate || s.date) >= date)) && match(s, q));
  const count = rows.length;
  const label = count === 1 ? say("arrangement","event") : say("arrangementer","events");
  paint($("programHead"),viewHead(say("Program","Programme"), `${count} ${label}`));
  const items = [];
  let group;
  for (const s of rows) {
    const month = s.date?.slice(0, 7) || "";
    if (month !== group) {
      group = month;
      items.push({key:"month-" + group, html:`<h2 class="ku-month">${esc(monthLabel(group))}</h2>`});
    }
    items.push({key:String(s.key), html:eventCard(s)});
  }
  if (!count) items.push({key:"empty", html:`<div class="ku-empty">${emptyState("search",say("Ingen treff","No matches"))}
    <button class="btn" data-reset>${say("Vis hele programmet","Show all events")}</button></div>`});
  patchList($("list"), items, {animate:false});
  $("searchClear").hidden = !$("query").value;
  for (const b of $("modes").querySelectorAll("button")) {
    b.setAttribute("aria-checked", String(b.dataset.mode === mode));
    b.tabIndex = b.dataset.mode === mode ? 0 : -1;
  }
  syncSegs($("view-program"));
}

function fileBadge(f, urls) {
  const ext = (fileExt(f.name) || say("Fil", "File")).toUpperCase();
  if (!urls.external && urls.inline && isBrowserThumbImage(f.name, f.mime)) {
    return `<span class="ku-type ku-has-thumb" data-ext="${esc(ext)}">
      <img class="ku-thumb" src="${esc(urls.inline)}" alt="" loading="lazy" decoding="async">
      <span class="ku-ext-fallback">${esc(ext)}</span>
    </span>`;
  }
  return `<span class="ku-type" data-ext="${esc(ext)}">${esc(ext)}</span>`;
}

function fileRow(f, showKey, fileIdx) {
  const urls = fileUrls(f);
  if (!urls.download) return "";
  const meta = [f.description, formatBytes(f.size)].filter(Boolean).join(" · ");
  const dlLabel = say("Last ned", "Download") + " " + f.name;
  return `<div class="ku-file-row">
    <button type="button" class="ku-file-main" data-preview-event="${esc(showKey)}" data-preview-idx="${fileIdx}">
      ${fileBadge(f, urls)}
      <span class="ku-file-copy">
        <span class="ku-file-name">${esc(f.name)}</span>
        ${meta ? `<small>${esc(meta)}</small>` : ""}
      </span>
    </button>
    <a class="ku-file-dl" href="${esc(urls.download)}" ${urls.external ? 'target="_blank" rel="noopener noreferrer"' : "download"} title="${esc(dlLabel)}" aria-label="${esc(dlLabel)}">
      ${icon("download", "icon icon-sm")}
    </a>
  </div>`;
}

function renderFiles(shows) {
  const q = $("fileQuery").value.trim().toLocaleLowerCase();
  const groups = [];
  let count = 0;
  for (const s of shows) {
    if (!s.files.length) continue;
    const whole = [s.title,s.date,s.hall].join(" ").toLocaleLowerCase().includes(q);
    const matches = s.files
      .map((f, i) => ({ f, i }))
      .filter(({ f }) => whole || [f.name,f.description].join(" ").toLocaleLowerCase().includes(q));
    if (!matches.length) continue;
    count += matches.length;
    groups.push({key:String(s.key), html:`<section class="ku-files card">
      <button class="ku-origin" data-event="${esc(s.key)}" aria-haspopup="dialog">
        <span><small>${esc(dateLabel(s.date))} · ${esc(s.time || "")}</small>${esc(s.title)}</span>${icon("chevronRight")}
      </button>${matches.map(({ f, i }) => fileRow(f, s.key, i)).join("")}</section>`});
  }
  paint($("filesHead"),viewHead(say("Filer","Files"), `${count} ${count === 1 ? say("fil","file") : say("filer","files")}`));
  if (!count) groups.push({key:"empty",html:emptyState("download",q ? say("Ingen treff","No matches") : say("Ingen vedlegg i programmet","No attachments in the programme"))});
  patchList($("fileList"),groups,{animate:false});
  $("fileClear").hidden = !$("fileQuery").value;
}

export function renderCollection() {
  if (!S.state) return;
  if (S.activeTab === "program") renderProgram(S.state.shows);
  if (S.activeTab === "files") renderFiles(S.state.shows);
}

export function localizeViews() {
  document.querySelector('[data-tab="program"] .tab-label').textContent = say("Program","Programme");
  document.querySelector('[data-tab="files"] .tab-label').textContent = say("Filer","Files");
  $("modes").setAttribute("aria-label", say("Type arrangement","Event type"));
  $("modes").innerHTML = SEG_IND + Object.entries(modes()).map(([key,label]) =>
    `<button class="seg-btn" type="button" role="radio" data-mode="${key}">${label}</button>`).join("");
  for (const [id, label] of Object.entries({
    query: say("Søk i program, notater og filer","Search events, notes and files"),
    fileQuery: say("Søk i filer og arrangementer","Search files and events"),
    period: say("Dato","Date"), hall:say("Sal","Room"),
  })) {
    $(id).setAttribute("aria-label", label);
    if ($(id).tagName === "INPUT") $(id).placeholder = label;
  }
}

export function setupCollections() {
  const choose = button => {
    if (!button || mode === button.dataset.mode) return;
    mode = button.dataset.mode;
    renderCollection();
    if (!reducedMotion()) $("list").animate?.([{opacity:.35,transform:"translateY(8px)"}, {opacity:1,transform:"none"}], {duration:240,easing:"ease-out"});
  };
  $("modes").onclick = e => choose(e.target.closest("[data-mode]"));
  $("modes").onkeydown = e => {
    const buttons = [...$("modes").querySelectorAll("button")];
    const i = buttons.indexOf(e.target);
    if (i < 0 || !["ArrowLeft","ArrowRight"].includes(e.key)) return;
    e.preventDefault();
    const next = buttons[(i + (e.key === "ArrowRight" ? 1 : -1) + buttons.length) % buttons.length];
    choose(next);
    next.focus();
  };
  $("list").onclick = e => {
    if (!e.target.closest("[data-reset]")) return;
    $("period").value = $("hall").value = $("query").value = "";
    mode = "all";
    renderCollection();
  };
  $("fileList").onclick = e => {
    const btn = e.target.closest("[data-preview-event]");
    if (!btn || !S.state) return;
    const show = S.state.shows.find(s => String(s.key) === btn.dataset.previewEvent);
    const fileIdx = Number(btn.dataset.previewIdx);
    const file = show?.files?.[fileIdx];
    if (file) openFilePreview(file, { list: show.files, index: fileIdx });
  };
  $("fileList").addEventListener("error", e => {
    if (e.target instanceof HTMLImageElement && e.target.classList.contains("ku-thumb")) {
      e.target.closest(".ku-type")?.classList.remove("ku-has-thumb");
      e.target.remove();
    }
  }, true);
  $("period").onchange = $("hall").onchange = renderCollection;
  for (const [id,clear] of [["query","searchClear"],["fileQuery","fileClear"]]) {
    $(id).oninput = renderCollection;
    $(clear).onclick = () => {
      $(id).value = "";
      renderCollection();
      $(id).focus();
    };
  }
}

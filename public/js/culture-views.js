/** Kulturhus views share Kino's card, search, day strip and segmented controls. */
import {
  S, els, t, icon, escapeHtml as esc, formatCount, formatPct, formatDayLabel, relativeDayLabel,
  locale, capitalize, weekdayShort, reducedMotion, dayKeyDate,
} from "./core.js?v=dev";
import { paint, patchList, emptyState, viewHead, SEG_IND, syncSegs, imageAvailable } from "./ui.js?v=dev";
import {
  dayTimelineLanes, groupDayShows, groupFileShows, normRoomName, osloDay,
} from "./culture-program.js?v=dev";
import { openFilePreview, fileUrls } from "./file-preview.js?v=dev";
import { fileExt, isBrowserThumbImage, formatBytes } from "./file-formats.js?v=dev";

const $ = id => document.getElementById(id);
export const say = (nb, en) => S.lang === "en" ? en : nb;
const clock = iso => iso?.slice(11, 16);
const room = s => normRoomName(s);

function timeRange(s) {
  if (!s.time) return say("Tid kommer", "Time TBA");
  if (!s.endTime) return s.time;
  const later = s.endDate && s.endDate > s.date;
  const date = later ? Number(s.endDate.slice(8)) + "." + Number(s.endDate.slice(5, 7)) + ". " : "";
  return s.time + "–" + date + s.endTime;
}

const modes = () => ({
  stage: say("På scenen", "Shows"),
  other: say("Bookinger", "Bookings"),
  draft: say("Utkast", "Drafts"),
  all: say("Alle", "All"),
});
let mode = "stage";

export function restoreMode(value) {
  if (Object.hasOwn(modes(), value)) mode = value;
}

function dateLabel(day) {
  if (!day) return say("Dato kommer", "Date TBA");
  const year = day.slice(0, 4);
  return formatDayLabel(day) + (year === osloDay().slice(0, 4) ? "" : " " + year);
}

function shortDate(day) {
  if (!day) return "?";
  const [, m, d] = day.split("-").map(Number);
  return `${weekdayShort(day)} ${d}.${m}`;
}

export function showStatus(s, now = Date.now()) {
  if (!s?.time) return "upcoming";
  const start = s.start instanceof Date ? +s.start : Date.parse(s.start);
  const end = s.end instanceof Date ? +s.end : s.end ? Date.parse(s.end) : NaN;
  if (Number.isFinite(end) && end <= now) return "done";
  if (Number.isFinite(start) && start <= now && (Number.isFinite(end) ? end > now : s.date === osloDay())) return "live";
  if (Number.isFinite(start) && start > now && start - now <= 45 * 60_000) return "soon";
  return "upcoming";
}

function groupStatus(group, now = Date.now()) {
  if (group.mode === "draft") return "draft";
  const statuses = group.shows.map(s => showStatus(s, now));
  if (statuses.includes("live")) return "live";
  if (statuses.includes("soon")) return "soon";
  if (statuses.length && statuses.every(st => st === "done")) return "done";
  return "upcoming";
}

/** True when a day has timed events and every one of them has ended. */
export function dayIsDone(shows, now = Date.now()) {
  const timed = (shows || []).filter(s => s.time && s.end);
  return timed.length > 0 && timed.every(s => showStatus(s, now) === "done");
}

function statusBadge(st, modeVal) {
  if (modeVal === "draft") return `<span class="chip chip-soon">${say("Utkast", "Draft")}</span>`;
  if (st === "live") return `<span class="chip chip-live"><span class="pulse" aria-hidden="true"></span>${say("Pågår", "Live")}</span>`;
  if (st === "soon") return `<span class="chip chip-soon">${say("Snart", "Soon")}</span>`;
  if (st === "done") return `<span class="chip chip-done">${say("Ferdig", "Done")}</span>`;
  return "";
}

function availabilityFlag(s) {
  if (s.sold == null || !s.capacity) return "";
  const avail = s.reserved != null ? Math.max(0, s.capacity - s.sold - s.reserved) : s.available;
  if (avail === 0) return `<span class="ku-flag is-out">${t("soldOut")}</span>`;
  if (avail != null && avail > 0 && avail <= 15) return `<span class="ku-flag is-few">${esc(t("fewLeft", { n: avail }))}</span>`;
  return "";
}

function osloNowMin() {
  const time = new Date().toLocaleTimeString("nb-NO", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Oslo" });
  return parseInt(time, 10) * 60 + Number(time.slice(-2));
}

function fmtMin(m) {
  const clamped = ((m % 1440) + 1440) % 1440;
  return String(Math.floor(clamped / 60)).padStart(2, "0") + ":" + String(clamped % 60).padStart(2, "0");
}

function scheduleBreakdown(lanes, day, nowMin) {
  const withPlan = lanes.filter(lane => lane.schedule?.length);
  if (!withPlan.length) return "";
  const isToday = day === osloDay();
  const multi = lanes.length > 1;
  const groups = withPlan.map(({ show: s, schedule }) => {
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
      const tag = isNow
        ? `<span class="ku-plan-badge is-now">${say("Nå", "Now")}</span>`
        : isNext
          ? `<span class="ku-plan-badge is-next">${say("Neste", "Next")}</span>`
          : "";
      return `<li class="${cls}">
        <time>${esc(item.when)}</time>
        <span class="ku-plan-dot" aria-hidden="true"></span>
        <span class="ku-plan-text">${esc(item.label)}${item.note ? `<small>${esc(item.note)}</small>` : ""}${tag}</span>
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
  const now = Date.now();
  const lanes = dayTimelineLanes(shows, day, now);
  if (!lanes.length) return "";
  const lo = Math.floor(Math.min(...lanes.map(s => s.from)) / 60);
  const hi = Math.max(lo + 1, Math.ceil(Math.max(...lanes.map(s => s.to)) / 60));
  const spanMin = (hi - lo) * 60;
  const pct = m => 100 * (m - lo * 60) / spanMin;
  const blockStyle = (a, b) => `left:${pct(a).toFixed(3)}%;width:${Math.max(1.2, pct(b) - pct(a)).toFixed(3)}%`;
  const label = hour => String(hour).padStart(2, "0");
  const step = Math.ceil((hi - lo) / 6);
  let axis = "";
  let grid = "";
  for (let h = lo; h <= hi; h++) {
    const left = pct(h * 60).toFixed(3);
    grid += `<i style="left:${left}%"></i>`;
    if (h === hi || ((h - lo) % step === 0 && (h === lo || hi - h >= step * 0.65))) {
      const edge = h === lo ? " is-first" : h === hi ? " is-last" : "";
      axis += `<i class="${edge.trim()}" style="left:${left}%">${label(h)}</i>`;
    }
  }

  const nowMin = osloNowMin();
  const nowPct = pct(nowMin);
  const showNow = day === osloDay() && nowPct >= 0 && nowPct <= 100;

  const rows = lanes.map(({ group, show: s, blocks, from, to, schedule }) => {
    const hall = room(s);
    const timesSummary = blocks.length > 1
      ? blocks.map(b => b.show.time).join(" · ")
      : timeRange(s);
    const roomSpan = from < blocks[0].start || to > blocks[blocks.length - 1].end
      ? `${fmtMin(from)}–${fmtMin(to)}`
      : "";
    const dots = (schedule || [])
      .filter(item => item.start >= lo * 60 && item.start <= hi * 60)
      .map(item => `<span class="ku-tick is-${item.kind}" style="left:${pct(item.start).toFixed(3)}%" title="${esc(item.when + " " + item.label)}"></span>`)
      .join("");

    const bars = blocks.map(b => {
      const st = showStatus(b.show, now);
      const widthPct = Math.max(1.6, pct(b.end) - pct(b.start));
      const tip = [hall, b.show.title, timeRange(b.show)].filter(Boolean).join(" · ");
      const showLabel = widthPct >= 11 ? `<span class="ku-bar-time">${esc(b.show.time)}</span>` : "";
      return `<button type="button" class="ku-bar is-${st}" data-event="${esc(b.show.key)}" data-kind="${b.show.mode}" style="${blockStyle(b.start, b.end)}" title="${esc(tip)}" aria-label="${esc(tip)}">${showLabel}</button>`;
    }).join("");

    return `<div class="ku-lane" data-kind="${s.mode}">
      <button type="button" class="ku-lane-head" data-event="${esc(s.key)}" aria-haspopup="dialog">
        ${hall ? `<span class="ku-lane-hall">${esc(hall)}</span>` : ""}
        <span class="ku-lane-title">${esc(group.title)}</span>
        <span class="ku-lane-when">${esc(timesSummary)}${roomSpan ? ` <small>(${esc(roomSpan)})</small>` : ""}</span>
      </button>
      <div class="ku-track">
        <span class="ku-grid" aria-hidden="true">${grid}</span>
        ${from < to ? `<span class="ku-room-bar" style="${blockStyle(from, to)}" aria-hidden="true"></span>` : ""}
        ${bars}
        ${dots}
        ${showNow ? `<span class="ku-now-line" style="left:${nowPct.toFixed(3)}%" aria-hidden="true"></span>` : ""}
      </div>
    </div>`;
  }).join("");

  const nowEdge = nowPct < 7 ? " is-start" : nowPct > 93 ? " is-end" : "";
  const nowPill = showNow
    ? `<span class="ku-now-pill${nowEdge}" style="left:${nowPct.toFixed(3)}%">${fmtMin(nowMin)}</span>`
    : "";

  const booked = lanes.some(l => l.from < l.start || l.to > l.end);
  const hasDoors = lanes.some(l => l.schedule?.some(i => i.kind === "doors"));
  const legendItems = [];
  if (booked) legendItems.push(`<span class="ku-leg-room">${say("Sal / rigg", "Room / prep")}</span>`);
  if (hasDoors) legendItems.push(`<span class="ku-leg-doors">${say("Innslipp", "Doors")}</span>`);

  return `<div class="ku-timeline">
    <div class="ku-lanes">${rows}</div>
    <div class="ku-axis" aria-hidden="true">${axis}${nowPill}</div>
    ${legendItems.length ? `<p class="ku-legend">${legendItems.join("")}</p>` : ""}
    ${scheduleBreakdown(lanes, day, nowMin)}
  </div>`;
}

function ticketSales(s) {
  if (s.sold == null) return s.free ? `<span class="pill pill-ok">${say("Gratis", "Free")}</span>` : "";
  const cap = Number(s.capacity) || 0;
  const width = n => (cap > 0 ? Math.min(100, 100 * (n || 0) / cap) : 0);
  const available = cap && s.reserved != null ? Math.max(0, cap - s.sold - s.reserved) : s.available;
  const pct = cap > 0 ? Math.round((s.sold / cap) * 100) : null;
  const flag = availabilityFlag(s);
  return `<div class="ku-sales">
    <div class="ku-figures">
      <span class="ku-sold-line">
        <strong data-count="${s.sold}">${formatCount(s.sold)}</strong>${cap ? `<span class="ku-of"> / ${formatCount(cap)}</span>` : ""} <span class="ku-unit">${say("solgt", "sold")}</span>
      </span>
      <span class="ku-figures-end">
        ${flag || (available != null ? `<span class="ku-avail">${formatCount(available)} ${say("ledige", "left")}</span>` : "")}
        ${pct != null ? `<span class="ku-pct">${formatPct(pct)}</span>` : ""}
      </span>
    </div>
    ${cap > 0 ? `<span class="ku-meter" aria-hidden="true"><i style="width:${width(s.sold)}%"></i><i style="width:${width(s.reserved)}%"></i></span>` : ""}
    ${s.reserved ? `<span class="ku-reserved">${formatCount(s.reserved)} ${say("reservert", "reserved")}</span>` : ""}
  </div>`;
}

function slotRow(s, now) {
  const st = showStatus(s, now);
  const cap = Number(s.capacity) || 0;
  const avail = cap && s.reserved != null ? Math.max(0, cap - s.sold - s.reserved) : s.available;
  const soldPct = cap > 0 && s.sold != null ? Math.min(100, 100 * s.sold / cap) : 0;
  const resPct = cap > 0 && s.reserved != null ? Math.min(100 - soldPct, 100 * s.reserved / cap) : 0;
  const flag = availabilityFlag(s);
  const badge = st === "live" || st === "soon" || st === "done" ? statusBadge(st, s.mode) : "";
  const figures = s.sold != null
    ? `<span class="ku-slot-nums">
        <strong data-count="${s.sold}">${formatCount(s.sold)}</strong>${cap ? `<span>/${formatCount(cap)}</span>` : ""}
        ${flag || (avail != null ? `<small>${formatCount(avail)} ${say("ledige", "left")}</small>` : "")}
      </span>`
    : s.free
      ? `<span class="ku-slot-nums"><small>${say("Gratis", "Free")}</small></span>`
      : "";
  const meter = cap > 0 && s.sold != null
    ? `<span class="ku-meter ku-slot-meter" aria-hidden="true"><i style="width:${soldPct}%"></i><i style="width:${resPct}%"></i></span>`
    : "";
  return `<button type="button" class="ku-slot is-${st}" data-event="${esc(s.key)}" aria-haspopup="dialog">
    <span class="ku-slot-top">
      <span class="ku-slot-time"><b>${esc(s.time || say("Tid kommer", "Time TBA"))}</b>${s.endTime ? `<span>–${esc(s.endTime)}</span>` : ""}</span>
      ${badge}
      ${figures}
      ${icon("chevronRight", "icon icon-sm ku-slot-chev")}
    </span>
    ${meter}
  </button>`;
}

function eventCard(group, dayView = false, now = Date.now(), eager = false) {
  const s = group.primary;
  const img = /^https:\/\//i.test(s.image) && imageAvailable(s.image) ? s.image : "";
  const st = groupStatus(group, now);
  const doors = group.schedule.find(i => i.kind === "doors");
  const markers = [];
  if (group.schedule.length) {
    markers.push(`${icon("clock")}${group.schedule.length} ${group.schedule.length === 1 ? say("tid", "time") : say("tider", "times")}`);
  }
  if (group.files.length) {
    markers.push(`${icon("clip")}${group.files.length} ${group.files.length === 1 ? say("fil", "file") : say("filer", "files")}`);
  }
  if (group.hasNote) markers.push(`${icon("chat")}${say("Notat", "Note")}`);
  if (group.bookings.length) {
    markers.push(`${icon("users")}${group.bookings.length} ${group.bookings.length === 1 ? say("ressurs", "resource") : say("ressurser", "resources")}`);
  }

  const firstStart = group.shows[0]?.time;
  const lastEnd = group.shows[group.shows.length - 1]?.endTime;
  const booked = group.locationBegin && group.locationEnd &&
    (clock(group.locationBegin) !== firstStart || clock(group.locationEnd) !== lastEnd);

  const dayBadge = dayView && group.date === S.selectedDay
    ? ""
    : `<span class="ku-date">${esc(shortDate(group.date))}</span>`;

  const roomText = [room(s), ...(s.hallNotes || [])].filter(Boolean).join(" · ");
  const cardCls = [
    "card",
    "ku-event",
    `is-${st}`,
    img ? "has-art" : "",
    group.isMulti ? "is-multi" : "",
  ].filter(Boolean).join(" ");

  const art = img
    ? `<button type="button" class="ku-art" data-event="${esc(s.key)}" aria-label="${esc(s.title)}" tabindex="-1">
        <img src="${esc(img)}" alt="" ${eager ? 'fetchpriority="high"' : 'loading="lazy"'} decoding="async">
      </button>`
    : "";

  const headerMeta = group.isMulti
    ? `<span class="ku-when">
        ${dayBadge}
        <span class="ku-multi-pill">${group.shows.length} ${say("forestillinger", "showings")}</span>
        ${doors ? `<span class="ku-doors-pill">${say("Innslipp", "Doors")} ${esc(doors.time)}</span>` : ""}
        ${statusBadge(st, group.mode)}
      </span>`
    : `<span class="ku-when">
        ${dayBadge}
        <b>${esc(timeRange(s))}</b>
        ${doors ? `<span class="ku-doors-pill">${say("Innslipp", "Doors")} ${esc(doors.time)}</span>` : ""}
        ${statusBadge(st, group.mode)}
      </span>`;

  const salesBlock = !group.isMulti ? ticketSales(s) : "";
  const multiSlots = group.isMulti
    ? `<div class="ku-slots">
        ${group.shows.map(sh => slotRow(sh, now)).join("")}
        ${group.sold != null ? `<button type="button" class="ku-slots-total" data-event="${esc(s.key)}" aria-haspopup="dialog">
          <span>${say("Totalt denne dagen", "Day total")}</span>
          <strong><span data-count="${group.sold}">${formatCount(group.sold)}</span>${group.capacity ? ` / ${formatCount(group.capacity)}` : ""} ${say("solgt", "sold")}</strong>
        </button>` : ""}
      </div>`
    : "";

  return `<article class="${cardCls}" data-kind="${group.mode}">
    ${art}
    <div class="ku-body">
      <button type="button" class="ku-card-head" data-event="${esc(s.key)}" aria-haspopup="dialog">
        ${headerMeta}
        <h3 class="ku-title">${esc(group.title)}</h3>
        ${roomText ? `<span class="ku-room">${esc(roomText)}</span>` : ""}
        ${booked ? `<span class="ku-booked">${icon("calendarRange", "icon icon-xs")}${say("Sal reservert", "Room booked")} ${esc(clock(group.locationBegin))}–${esc(clock(group.locationEnd))}</span>` : ""}
        ${salesBlock}
      </button>
      ${multiSlots}
      <button type="button" class="ku-footer" data-event="${esc(s.key)}" aria-haspopup="dialog">
        ${markers.map(m => `<span>${m}</span>`).join("")}
        <span class="ku-more">${say("Detaljer", "Details")} ${icon("chevronRight", "icon icon-xs")}</span>
      </button>
    </div>
  </article>`;
}

export function renderDay(days) {
  const day = S.selectedDay;
  const shows = days.get(day) || [];
  const now = Date.now();
  const groups = groupDayShows(shows, now);
  const sales = shows.filter(s => s.mode !== "draft" && s.sold != null);
  const sold = sales.reduce((n, s) => n + s.sold, 0);
  const totalShowings = shows.length;
  const isDone = dayIsDone(shows, now);
  const isLive = shows.some(s => showStatus(s, now) === "live");

  const statusPill = isDone
    ? `<span class="pill pill-done">${icon("check", "icon icon-xs")}${say("Ferdig", "Done")}</span>`
    : isLive
      ? `<span class="pill pill-ok"><span class="dot"></span>${say("Pågår", "Live")}</span>`
      : totalShowings > 0
        ? `<span class="pill">${totalShowings === 1 ? say("1 hendelse", "1 event") : say(`${totalShowings} hendelser`, `${totalShowings} events`)}</span>`
        : "";

  const summary = `<section class="card day-card${day === osloDay() ? " is-today" : ""}">
    <div class="day-head">
      <div class="day-heading">
        <p class="eyebrow">${esc(relativeDayLabel(day))}</p>
        <h1 class="day-title">${esc(dateLabel(day))}</h1>
      </div>
      <div class="day-side">
        ${sales.length ? `<div class="ku-sold"><strong data-count="${sold}">${formatCount(sold)}</strong><span>${say("solgt", "sold")}</span></div>` : ""}
        ${statusPill}
      </div>
    </div>${timeline(shows, day)}
  </section>`;

  const next = [...days.keys()].find(d => d > day && days.get(d).length);
  const empty = S.state.partial ? `<div class="card skeleton-card is-short" aria-hidden="true"><i></i><i></i></div>` : `<div class="ku-empty">${emptyState("day", say("Ingen arrangementer denne dagen", "No events this day"))}
    ${next ? `<button type="button" class="btn" data-next="${next}">${say("Neste", "Next")}: ${esc(dateLabel(next))} ${icon("chevronRight", "icon icon-sm")}</button>` : ""}</div>`;

  const dayListCls = `day-shows ku-day${groups.length === 1 ? " is-single" : ""}`;
  patchList(els.cultureDay, [
    { key: "summary", html: summary },
    { key: "cards", html: `<div class="${dayListCls}">${groups.length ? groups.map((g, i) => eventCard(g, true, now, i === 0)).join("") : empty}</div>` },
  ], { animate: false });
}

// Notes and bookings can be long. Index each event once per programme.
const searchText = new WeakMap();
function match(s, terms) {
  if (!terms.length) return true;
  if (!searchText.has(s)) {
    searchText.set(s, [s.title, s.kind, s.hall, s.layout, s.organizer, s.eventId, s.date, s.time,
      s.categories?.join(" "), s.note, s.orderNote, ...s.bookings.flatMap(b => [b.text, b.note]),
      ...s.files.flatMap(f => [f.name, f.description])].join(" ").toLocaleLowerCase());
  }
  return terms.every(term => searchText.get(s).includes(term));
}

export function updateFilters(shows) {
  const months = [...new Set(shows.map(s => s.date?.slice(0, 7)).filter(Boolean))];
  const halls = [...new Set(shows.map(room).filter(Boolean))].sort((a, b) => a.localeCompare(b, "nb"));
  const option = (v, label) => `<option value="${esc(v)}">${esc(label)}</option>`;
  const fill = (id, html) => {
    const el = $(id);
    const previous = el.value;
    paint(el, html, { animate: false });
    if ([...el.options].some(o => o.value === previous)) el.value = previous;
  };
  fill("period", option("", say("Alle datoer", "All dates")) + option("today", t("today")) +
    months.map(m => option(m, monthLabel(m))).join(""));
  fill("hall", option("", say("Alle saler", "All rooms")) + halls.map(h => option(h, h)).join(""));
}

const monthLabel = month => month
  ? capitalize(dayKeyDate(month + "-01").toLocaleDateString(locale(), { month: "long", year: "numeric" }))
  : say("Dato kommer", "Date TBA");

function renderProgram(shows) {
  const terms = $("query").value.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const month = $("period").value;
  const hall = $("hall").value;
  const date = month === "today" ? osloDay() : month;
  const rows = shows.filter(s => (mode === "all" || s.mode === mode) && (!hall || room(s) === hall) &&
    (!date || (s.date <= date + (month === "today" ? "" : "-31") && (s.endDate || s.date) >= date)) && match(s, terms));

  const now = Date.now();
  const groups = groupDayShows(rows, now);
  const showCount = rows.length;
  const dayCount = new Set(groups.map(g => g.date)).size;
  const sub = showCount === groups.length
    ? `${showCount} ${showCount === 1 ? say("arrangement", "event") : say("arrangementer", "events")}`
    : `${dayCount} ${dayCount === 1 ? say("dag", "day") : say("dager", "days")} · ${showCount} ${say("forestillinger", "showings")}`;
  const reset = month || hall || terms.length
    ? `<button type="button" class="btn btn-sm" data-reset>${say("Nullstill", "Reset")}</button>` : "";
  paint($("programHead"), viewHead(say("Program", "Programme"), sub, reset));

  const byMonth = new Map();
  for (const g of groups) {
    const m = g.date?.slice(0, 7) || "";
    if (!byMonth.has(m)) byMonth.set(m, []);
    byMonth.get(m).push(g);
  }

  const items = [];
  for (const [m, list] of byMonth) {
    const totalInMonth = list.reduce((n, g) => n + g.shows.length, 0);
    items.push({
      key: "month-" + m,
      html: `<div class="ku-month"><h2>${esc(monthLabel(m))}</h2><span>${totalInMonth}</span></div>`,
    });
    for (const g of list) {
      items.push({ key: String(g.key), html: eventCard(g, false, now) });
    }
  }
  if (!groups.length) {
    items.push({
      key: "empty",
      html: `<div class="ku-empty">${emptyState("search", say("Ingen treff", "No matches"))}
        <button type="button" class="btn" data-reset>${say("Vis hele programmet", "Show all events")}</button></div>`,
    });
  }
  patchList($("list"), items, { animate: false });
  $("programClear").hidden = !$("query").value;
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

function fileRow(entry, groupIdx, fileIdx) {
  const f = entry.file;
  const urls = fileUrls(f);
  if (!urls.download) return "";
  const meta = [f.description, formatBytes(f.size)].filter(Boolean).join(" · ");
  const dlLabel = say("Last ned", "Download") + " " + f.name;
  return `<div class="ku-file-row">
    <button type="button" class="ku-file-main" data-preview-group="${groupIdx}" data-preview-idx="${fileIdx}">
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

function fileGroupDates(shows) {
  const uniqueDates = [...new Set(shows.map(s => s.date).filter(Boolean))];
  if (uniqueDates.length === 1) {
    const times = [...new Set(shows.map(s => s.time).filter(Boolean))];
    return [dateLabel(uniqueDates[0]), times.join(", ")].filter(Boolean).join(" · ");
  }
  if (uniqueDates.length > 1) {
    return `${shortDate(uniqueDates[0])} – ${shortDate(uniqueDates[uniqueDates.length - 1])} · ${shows.length} ${say("forestillinger", "showings")}`;
  }
  return say("Dato kommer", "Date TBA");
}

let renderedFileGroups = [];
let fileSource, fileGroups;

function renderFiles(shows) {
  const q = $("fileQuery").value.trim().toLocaleLowerCase();
  if (fileSource !== shows) {
    fileSource = shows;
    fileGroups = groupFileShows(shows);
  }
  const items = [];
  renderedFileGroups = [];
  let count = 0;

  for (const grp of fileGroups) {
    const s = grp.primary;
    const whole = !q || grp.shows.some(sh => [sh.title, sh.date, sh.hall].join(" ").toLocaleLowerCase().includes(q));
    const matches = grp.files.filter(entry =>
      whole || [entry.file.name, entry.file.description].join(" ").toLocaleLowerCase().includes(q)
    );
    if (!matches.length) continue;
    const gIdx = renderedFileGroups.length;
    renderedFileGroups.push(matches.map(m => m.file));
    count += matches.length;
    items.push({
      key: String(grp.key),
      html: `<section class="ku-files card">
        <button type="button" class="ku-origin" data-event="${esc(s.key)}" aria-haspopup="dialog">
          <span><small>${esc(fileGroupDates(grp.shows))}</small>${esc(s.title)}</span>
          ${icon("chevronRight", "icon icon-sm")}
        </button>
        ${matches.map((entry, i) => fileRow(entry, gIdx, i)).join("")}
      </section>`,
    });
  }
  paint($("filesHead"), viewHead(say("Filer", "Files"), `${count} ${count === 1 ? say("fil", "file") : say("filer", "files")}`));
  if (!count) {
    items.push({
      key: "empty",
      html: S.state.partial ? `<div role="status">${esc(t("statusLoading"))}</div>` : emptyState("download", q ? say("Ingen treff", "No matches") : say("Ingen vedlegg i programmet", "No attachments in the programme")),
    });
  }
  patchList($("fileList"), items, { animate: false });
  $("fileClear").hidden = !$("fileQuery").value;
}

export function renderCollection() {
  if (!S.state) return;
  if (S.activeTab === "program") renderProgram(S.state.shows);
  if (S.activeTab === "files") renderFiles(S.state.shows);
}

export function localizeViews() {
  document.querySelector('.tab[data-tab="program"] .tab-label').textContent = say("Program", "Programme");
  document.querySelector('.tab[data-tab="files"] .tab-label').textContent = say("Filer", "Files");
  $("modes").setAttribute("aria-label", say("Type arrangement", "Event type"));
  $("modes").innerHTML = SEG_IND + Object.entries(modes()).map(([key, label]) =>
    `<button class="seg-btn" type="button" role="radio" data-mode="${key}">${label}</button>`).join("");
  for (const [id, label] of Object.entries({
    query: say("Søk i program, notater og filer", "Search events, notes and files"),
    fileQuery: say("Søk i filer og arrangementer", "Search files and events"),
    period: say("Dato", "Date"),
    hall: say("Sal", "Room"),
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
    if (!reducedMotion()) {
      $("list").animate?.([{ opacity: 0.35, transform: "translateY(8px)" }, { opacity: 1, transform: "none" }], { duration: 240, easing: "ease-out" });
    }
  };
  $("modes").onclick = e => choose(e.target.closest("[data-mode]"));
  $("modes").onkeydown = e => {
    const buttons = [...$("modes").querySelectorAll("button")];
    const i = buttons.indexOf(e.target);
    if (i < 0 || !["ArrowLeft", "ArrowRight"].includes(e.key)) return;
    e.preventDefault();
    const next = buttons[(i + (e.key === "ArrowRight" ? 1 : -1) + buttons.length) % buttons.length];
    choose(next);
    next.focus();
  };
  $("view-program").onclick = e => {
    if (!e.target.closest("[data-reset]")) return;
    $("period").value = $("hall").value = $("query").value = "";
    if (e.target.closest("#list")) mode = "all";
    renderCollection();
    $("query").focus({ preventScroll: true });
  };
  $("fileList").onclick = e => {
    const btn = e.target.closest("[data-preview-group]");
    if (!btn) return;
    const list = renderedFileGroups[Number(btn.dataset.previewGroup)];
    const fileIdx = Number(btn.dataset.previewIdx);
    const file = list?.[fileIdx];
    if (file) openFilePreview(file, { list, index: fileIdx });
  };
  $("fileList").addEventListener("error", e => {
    if (e.target instanceof HTMLImageElement && e.target.classList.contains("ku-thumb")) {
      e.target.closest(".ku-type")?.classList.remove("ku-has-thumb");
      e.target.remove();
    }
  }, true);
  $("period").onchange = $("hall").onchange = renderCollection;
  for (const [id, clear] of [["query", "programClear"], ["fileQuery", "fileClear"]]) {
    $(id).oninput = renderCollection;
    $(clear).onclick = () => {
      $(id).value = "";
      renderCollection();
      $(id).focus();
    };
  }
}

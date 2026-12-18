/** Kulturhus programme, collections and event history inside the shared app. */
import { S, culture, els, hooks, reducedMotion, t, escapeHtml } from "./core.js?v=dev";
import { activateTab, lastInput, renderStatus } from "./shell.js?v=dev";
import { syncSegs, hapticTick, patchList } from "./ui.js?v=dev";
import { buildDayStrip, setSelectedDay } from "./day-strip.js?v=dev";
import { renderSettings } from "./settings.js?v=dev";
import { program, calendarDays, osloDay } from "./culture-program.js?v=dev";
import {
  say, renderDay, dayIsDone, localizeViews, renderCollection, setupCollections, updateFilters, restoreMode,
} from "./culture-views.js?v=dev";
import {
  setupCultureSheet, showCultureSheet, closeCultureSheet, isCultureSheetOpen, refreshCultureSheetSeats,
} from "./culture-sheet.js?v=dev";

const $ = id => document.getElementById(id);
const hosted = Boolean(window.CINEMA_INFO_BRIDGE?.access);
export const tabs = ["day", "program", "files", "settings"];
let listings, calendar, days, loading, lastStrip, stripDay;
let notices = [];
let nextFetch = 0;
const active = () => !S.leaving && S.venue === "kulturhus";
export { isCultureSheetOpen, refreshCultureSheetSeats, closeCultureSheet };

export function draw() {
  if (!active()) return;
  if (culture.activeTab === "settings") renderSettings();
  else if (!culture.state) {
    const host = { day: els.cultureDay, program: $("list"), files: $("fileList") }[culture.activeTab];
    if (culture.status.kind === "error") {
      patchList(host, [{ key:"retry", html:`<div class="empty is-error">
        <button type="button" class="btn btn-primary" data-action="retry">${escapeHtml(t("retry"))}</button></div>` }]);
    } else {
      patchList(host, [{ key:"loading", html:'<div class="card skeleton-card is-short" aria-hidden="true"><i></i><i></i></div>' }]);
    }
  }
  else if (culture.activeTab === "day") renderDay(days);
  else renderCollection();
  if (culture.state) hooks.painted();
}

export function setTab(tab, options) {
  activateTab(tab, options, () => selectDay(osloDay()));
}

function markDoneDays() {
  if (!days || !els.dayTabs) return;
  const now = Date.now();
  for (const chip of els.dayTabs.querySelectorAll(".day-chip")) {
    chip.classList.toggle("is-done", dayIsDone(days.get(chip.dataset.day), now));
  }
}

function updateStrip() {
  const counts = new Map([...days].map(([date, shows]) => [date, shows.length]));
  const signature = S.lang + osloDay() + JSON.stringify([...counts]);
  if (signature !== lastStrip || !els.dayTabs.firstChild) {
    lastStrip = signature;
    stripDay = osloDay();
    buildDayStrip([...days.keys()], counts, osloDay());
  }
  markDoneDays();
}

export function selectDay(day = osloDay()) {
  if (!days?.has(day)) return false;
  const direction = day > culture.selectedDay ? 1 : -1;
  if (!setSelectedDay(day)) return false;
  draw();
  window.scrollTo(0, 0);
  if (!reducedMotion()) {
    els.cultureDay.getAnimations?.().forEach(a => a.cancel());
    els.cultureDay.animate?.([
      {opacity:.65, transform:`translateX(${direction * 20}px)`}, {opacity:1, transform:"none"},
    ], {duration:220, easing:"cubic-bezier(.22,1,.36,1)"});
  }
  return true;
}

export function stepDay(dir) {
  if (!days) return;
  const dates = [...days.keys()];
  return selectDay(dates[dates.indexOf(culture.selectedDay) + dir]);
}

function setupDays() {
  els.dayTabs.addEventListener("click", e => {
    const day = e.target.closest("[data-day]")?.dataset.day;
    if (active() && day) selectDay(day);
  });
  els.jumpTodayBtn.addEventListener("click", () => { if (active()) selectDay(); });
  let start;
  els.cultureDay.addEventListener("touchstart", e => {
    if (e.touches.length !== 1 || e.target.closest?.(".ku-track, .day-strip, .sheet, input, select")) {
      start = null;
      return;
    }
    start = e.touches[0];
  }, {passive:true});
  els.cultureDay.addEventListener("touchcancel", () => { start = null; }, {passive:true});
  els.cultureDay.addEventListener("touchend", e => {
    if (!active() || !start || e.touches.length) return;
    const dx = e.changedTouches[0].clientX - start.clientX;
    const dy = e.changedTouches[0].clientY - start.clientY;
    start = null;
    if (Math.abs(dx) > Math.max(52, Math.abs(dy) * 1.6) && stepDay(dx < 0 ? 1 : -1)) hapticTick("medium");
  }, {passive:true});
  window.addEventListener("resize", () => { if (active()) syncSegs(); });
}

// Entry links work on a fresh page as well as after a browser Back/Forward.
export function syncSheet(preserve = false) {
  if (!active()) return;
  const event = location.hash && culture.state?.shows.find(s => "#" + encodeURIComponent(s.key) === location.hash);
  if (event) showCultureSheet(event, {preserve, mode:culture.activeTab});
  else closeCultureSheet();
}

function setupDetails() {
  setupCultureSheet(
    () => {
      if (history.state?.event) history.back();
      else {
        history.replaceState(null, "", location.pathname + location.search);
        closeCultureSheet();
      }
    },
    (next) => {
      history.replaceState({ event: next.key }, "", "#" + encodeURIComponent(next.key));
      showCultureSheet(next, { preserve: false, mode: culture.activeTab });
    }
  );
  window.addEventListener("popstate", () => syncSheet());
  els.app.addEventListener("click", e => {
    if (!active()) return;
    const button = e.target.closest("[data-event]");
    if (button) {
      history.pushState({event:button.dataset.event}, "", "#" + encodeURIComponent(button.dataset.event));
      syncSheet();
    }
    const next = e.target.closest("[data-next]");
    if (next) selectDay(next.dataset.next);
  });
  els.app.addEventListener("error", e => {
    if (e.target instanceof HTMLImageElement && e.target.closest(".ku-art")) {
      const art = e.target.closest(".ku-art");
      art.hidden = true;
      art.closest(".ku-event")?.classList.remove("has-art");
    }
  }, true);
}

function merge(partial = false) {
  const shows = program(listings?.shows || [], calendar?.shows || []);
  const nextDays = calendarDays(shows);
  // A saved booking may exist only in the staff calendar. Don't reset
  // its day or show an empty list of files while that request is pending.
  if (partial && (culture.activeTab === "files" || (culture.selectedDay && !nextDays.has(culture.selectedDay)))) return;
  culture.state = {shows, partial, updatedAt:calendar?.updatedAt || listings?.updatedAt};
  days = nextDays;
  if (active()) {
    prepare();
    draw();
    syncSheet(true);
  }
}

let filtered;
export function prepare() {
  renderNotice();
  if (!days) return;
  updateStrip();
  if (filtered !== culture.state.shows) {
    filtered = culture.state.shows;
    updateFilters(filtered);
  }
}

async function read(path) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const res = await fetch(new URL(path, import.meta.url), {signal:controller.signal, cache:path.includes("/api/") ? "no-store" : "default"});
    if (res.status === 401 || res.status === 403) {
      hooks.accessDenied();
      return null;
    }
    if (!res.ok) return null;
    const data = await res.json();
    return Array.isArray(data.shows) ? data : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function renderNotice() {
  $("notice").hidden = notices.length === 0;
  $("notice").textContent = notices.map(pair => say(...pair)).join(" ");
}

async function fetchProgramme() {
  culture.busy++;
  if (active()) renderStatus();
  try {
    const dx = hosted ? read("../api/kulturhus") : null;
    const snapshot = await read("../data/kulturhus.json");
    if (snapshot) {
      listings = snapshot;
      if (!culture.state && hosted && !location.hash) merge(true);
    }
    const live = await dx;
    if (live) calendar = live;
    notices = [];
    // Both failing at once is the connection or a server restart, not Buen or DX.
    const unreachable = !snapshot && (!hosted || !live);
    if (unreachable) notices.push(["Fikk ikke kontakt med serveren. Prøver igjen om litt.", "Couldn't reach the server. Trying again shortly."]);
    else if (!snapshot) notices.push(["Kunne ikke hente programmet fra Buen.","Couldn't load the venue listings."]);
    if (!unreachable && hosted && (!live || live.stale)) notices.push(["DX svarte ikke. Salgstall og interninfo kan være utdaterte.", "DX unavailable. Sales and staff details may be outdated."]);
    // A failed fetch tries again soon instead of waiting for the next round.
    nextFetch = Date.now() + (!snapshot || (hosted && !live) ? 15000 : 100000);
    if (!hosted) notices.push(["Lokal kopi. Åpne Buen Info på serveren for interninfo og salkart.", "Local copy. Open the hosted app for staff information and seat maps."]);
    if (live && !live.stale) culture.lastLiveAt = Date.now();
    culture.status = {
      kind: live && !live.stale ? "live" : listings || calendar ? "snapshot" : "error",
      at: calendar?.updatedAt || listings?.updatedAt,
    };
    if (listings || calendar) merge();
    else if (active()) { renderNotice(); draw(); }
  } finally {
    culture.busy--;
    if (active()) renderStatus();
  }
}

export function refresh() {
  loading ||= fetchProgramme().finally(() => { loading = null; });
  return loading;
}

export function languageChanged() {
  localizeViews();
  filtered = lastStrip = null;
  if (active()) {
    prepare();
    draw();
    syncSheet(true);
  }
}

// Keep the current search and scroll in this history entry across a quiet update.
export function saveView() {
  const view = { y: window.scrollY, tab: culture.activeTab, at: Date.now(), day: culture.selectedDay,
    mode: $("modes").querySelector('[aria-checked="true"]')?.dataset.mode };
  for (const id of ["query", "fileQuery", "period", "hall"]) view[id] = $(id).value;
  try { history.replaceState({ ...history.state, view }, ""); } catch { /* embedded browser */ }
}

function restoreView(view, started) {
  if (!view || lastInput > started || culture.activeTab !== view.tab || !culture.state) return;
  for (const id of ["query", "fileQuery", "period", "hall"]) $(id).value = view[id] || "";
  restoreMode(view.mode);
  draw();
  window.scrollTo(0, view.y);
}

export function setup(prefs) {
  const recent = at => Date.now() - Number(at) < 30 * 60_000;
  const resume = active() && recent(history.state?.view?.at) ? history.state.view : null;
  if (history.state?.view) history.replaceState({ ...history.state, view: null }, "");
  culture.activeTab = tabs.includes(resume?.tab) ? resume.tab : (tabs.includes(prefs.kulturhusTab) ? prefs.kulturhusTab : "day");
  culture.selectedDay = resume?.day || (recent(prefs.kulturhusDayAt) ? prefs.kulturhusDay : "");
  localizeViews();
  setupDetails();
  setupDays();
  setupCollections();
  if (resume) {
    const started = Date.now();
    refresh().then(() => { if (active()) restoreView(resume, started); });
  }
  setInterval(() => {
    if (!active() || document.hidden || !days) return;
    if (stripDay !== osloDay()) return merge();
    if (culture.activeTab === "day") {
      markDoneDays();
      renderDay(days);
    }
  }, 15000);
  setInterval(() => { if (active() && !document.hidden) refreshIfDue(); }, 5000);
}

export function refreshIfDue() {
  if (Date.now() >= nextFetch || (culture.status.kind === "offline" && navigator.onLine !== false)) return refresh();
}

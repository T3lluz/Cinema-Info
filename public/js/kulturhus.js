import {
  S, els, hooks, DARK_MQ, APP_VERSION, loadPrefs, reducedMotion, t,
} from "./core.js?v=dev";
import {
  activateTab, workerBuild, setupTabs, renderStatus, setupStatus, applyTheme, applyLanguage,
  setupPullToRefresh, setupAppbarShadow, applyWakeLock, installState, promptInstall, setupInstall,
} from "./shell.js?v=dev";
import {
  setupHaptics, setupMotion, setupTapRescue, setupHScroll, syncSegs, hapticTick, toast,
} from "./ui.js?v=dev";
import { buildDayStrip, setSelectedDay, moveDayIndicator, centerSelectedChip } from "./day-strip.js?v=dev";
import { armRipple, playRipple } from "./ripple.js?v=dev";
import { setupSeatCharts } from "./seats.js?v=dev";
import { initPageSwitch, pageAccessIsOpen, arrivedFromVenueSwitch } from "./page-access.js?v=dev";
import { captureBootNoticeState, initReleases } from "./releases.js?v=dev";
import { renderSettings, setupSettings } from "./settings.js?v=dev";
import { program, calendarDays, osloDay } from "./culture-program.js?v=dev";
import {
  say, renderDay, dayIsDone, localizeViews, renderCollection, setupCollections, updateFilters,
} from "./culture-views.js?v=dev";
import {
  setupCultureSheet, showCultureSheet, closeCultureSheet, isCultureSheetOpen, refreshCultureSheetSeats,
} from "./culture-sheet.js?v=dev";

const $ = id => document.getElementById(id);
const hosted = Boolean(window.CINEMA_INFO_BRIDGE?.access);
const tabs = ["day", "program", "files", "settings"];
let listings, calendar, days, loading, lastStrip, retryTimer;
let notices = [];
let revoked = false;

function draw() {
  if (S.activeTab === "settings") renderSettings();
  else if (S.state && S.activeTab === "day") renderDay(days);
  else renderCollection();
}

function setTab(tab, options) {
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
  const signature = S.lang + JSON.stringify([...counts]);
  if (signature !== lastStrip) {
    lastStrip = signature;
    buildDayStrip([...days.keys()], counts, osloDay());
  }
  markDoneDays();
}

function selectDay(day) {
  if (!days?.has(day)) return false;
  const direction = day > S.selectedDay ? 1 : -1;
  if (!setSelectedDay(day)) return false;
  draw();
  window.scrollTo(0, 0);
  if (!reducedMotion()) {
    els.dayPage.animate?.([
      {opacity:.25, transform:`translateX(${direction * 48}px)`}, {opacity:1, transform:"none"},
    ], {duration:300, easing:"cubic-bezier(.22,1,.36,1)"});
  }
  return true;
}

function stepDay(dir) {
  if (!days) return;
  const dates = [...days.keys()];
  return selectDay(dates[dates.indexOf(S.selectedDay) + dir]);
}

function setupDays() {
  els.dayTabs.onclick = e => selectDay(e.target.closest("[data-day]")?.dataset.day);
  els.jumpTodayBtn.onclick = () => selectDay(osloDay());
  els.dayTabs.addEventListener("wheel", e => {
    if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
    e.preventDefault();
    els.dayTabs.scrollLeft += e.deltaY;
  }, {passive:false});
  let start;
  els.pager.addEventListener("touchstart", e => {
    if (e.touches.length !== 1 || e.target.closest?.(".ku-track, .day-strip, .sheet, input, select")) {
      start = null;
      return;
    }
    start = e.touches[0];
  }, {passive:true});
  els.pager.addEventListener("touchend", e => {
    if (!start || e.touches.length) return;
    const dx = e.changedTouches[0].clientX - start.clientX;
    const dy = e.changedTouches[0].clientY - start.clientY;
    start = null;
    if (Math.abs(dx) > Math.max(52, Math.abs(dy) * 1.6) && stepDay(dx < 0 ? 1 : -1)) hapticTick();
  }, {passive:true});
  document.addEventListener("keydown", e => {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || isCultureSheetOpen() ||
        pageAccessIsOpen() || document.querySelector("dialog[open]") || e.target.closest("input,select,textarea")) return;
    if (/^[1-4]$/.test(e.key)) setTab(tabs[+e.key - 1]);
    else if (e.key === "t" || e.key === "T") {
      if (S.activeTab !== "day") setTab("day");
      selectDay(osloDay());
    } else if (e.key === "r" || e.key === "R") {
      playRipple();
      refresh();
    } else if (e.key === "/") {
      e.preventDefault();
      if (!["program","files"].includes(S.activeTab)) setTab("program");
      $(S.activeTab === "program" ? "query" : "fileQuery").focus();
    } else if (S.activeTab === "day" && ["ArrowLeft","ArrowRight"].includes(e.key)) {
      e.preventDefault();
      stepDay(e.key === "ArrowRight" ? 1 : -1);
      if (els.dayTabs.contains(e.target)) els.dayTabs.querySelector('[aria-selected="true"]')?.focus({preventScroll:true});
    }
  });
  window.addEventListener("resize", () => {
    syncSegs();
    if (S.activeTab !== "day") return;
    moveDayIndicator({instant:true});
    centerSelectedChip("auto");
  });
}

// Entry links work on a fresh page as well as after a browser Back/Forward.
function syncSheet(preserve = false) {
  const event = location.hash && S.state?.shows.find(s => "#" + encodeURIComponent(s.key) === location.hash);
  if (event) showCultureSheet(event, {preserve, mode:S.activeTab});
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
      showCultureSheet(next, { preserve: false, mode: S.activeTab });
    }
  );
  window.addEventListener("popstate", () => syncSheet());
  els.app.addEventListener("click", e => {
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

function merge() {
  if (revoked) return;
  const shows = program(listings?.shows || [], calendar?.shows || []);
  S.state = {shows, updatedAt:calendar?.updatedAt || listings?.updatedAt};
  days = calendarDays(shows);
  updateStrip();
  updateFilters(shows);
  draw();
  syncSheet(true);
}

async function read(path) {
  try {
    const res = await fetch(path, {cache:"no-store",signal:AbortSignal.timeout(20000)});
    if (res.status === 401 || res.status === 403) {
      revoked = true;
      document.body.replaceChildren();
      location.replace("../");
    }
    if (!res.ok) return null;
    const data = await res.json();
    return Array.isArray(data.shows) ? data : null;
  } catch {
    return null;
  }
}

function renderNotice() {
  $("notice").hidden = notices.length === 0;
  $("notice").textContent = notices.map(pair => say(...pair)).join(" ");
}

async function fetchProgramme() {
  S.busy++;
  renderStatus();
  try {
    const dx = hosted ? read("../api/kulturhus") : null;
    const snapshot = await read("../data/kulturhus.json");
    if (snapshot) {
      listings = snapshot;
      if (!S.state && hosted && !location.hash) merge();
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
    clearTimeout(retryTimer);
    if (!snapshot || (hosted && !live)) retryTimer = setTimeout(() => { if (!document.hidden) refresh(); }, 15000);
    if (!hosted) notices.push(["Lokal kopi. Åpne Buen Info på serveren for interninfo og salkart.", "Local copy. Open the hosted app for staff information and seat maps."]);
    if (revoked) return;
    renderNotice();
    if (live && !live.stale) S.lastLiveAt = Date.now();
    S.status = {
      kind: live && !live.stale ? "live" : listings || calendar ? "snapshot" : "error",
      at: calendar?.updatedAt || listings?.updatedAt,
    };
    merge();
  } finally {
    S.busy--;
    if (!revoked) renderStatus();
  }
}

function refresh() {
  loading ||= fetchProgramme().finally(() => { loading = null; });
  return loading;
}

function languageChanged() {
  applyLanguage();
  localizeViews();
  renderNotice();
  if (S.state) {
    updateStrip();
    updateFilters(S.state.shows);
    draw();
    syncSheet(true);
  }
}

function setupUpdates() {
  if (!hosted || !navigator.serviceWorker) return;
  const worker = navigator.serviceWorker;
  const registration = worker.register("../sw.js").catch(() => null);
  let outdated = false;
  const check = async (manual = false) => {
    const reg = await registration;
    if (!reg || navigator.onLine === false) return "unavailable";
    try {
      await reg.update();
      if (reg.installing || reg.waiting) return "pending";
      if (!reg.active) return "unavailable";
      const version = await workerBuild(reg.active);
      if (!version) return "unavailable";
      outdated = version !== APP_VERSION;
      if (outdated && (manual || document.hidden) && !isCultureSheetOpen() && !document.querySelector("dialog[open]")) {
        location.reload();
        return "updating";
      }
      return outdated ? "pending" : "current";
    } catch {
      return "unavailable";
    }
  };
  hooks.checkUpdate = () => check(true);
  worker.addEventListener("controllerchange", () => check());
  document.addEventListener("visibilitychange", () => { if (document.hidden && outdated) check(); });
  setInterval(() => { if (!document.hidden) check(); }, 600000);
}

function boot() {
  captureBootNoticeState();
  for (const id of ["app","appbar","statusBtn","statusText","dayDock","dayBar","dayTabs","jumpTodayBtn",
    "pager","dayPage","tabbar","settingsContent","toasts"]) els[id] = $(id);
  els.tabIndicator = document.querySelector(".tab-indicator");
  els.views = Object.fromEntries(tabs.map(tab => [tab,$("view-" + tab)]));
  const prefs = loadPrefs();
  Object.assign(S, {
    venue:"kulturhus", activeTab:tabs.includes(prefs.kulturhusTab) ? prefs.kulturhusTab : "day",
    lang:prefs.lang === "en" ? "en" : "nb",
    theme:["dark","light"].includes(prefs.theme) ? prefs.theme : "system",
    showSeatNumbers:prefs.showSeatNumbers !== false, hapticsOn:prefs.haptics !== false,
    keepAwake:prefs.keepAwake === true, rippleOn:prefs.ripple !== false,
  });
  Object.assign(hooks, {
    render:draw, renderStatus, setTab, applyTheme, languageChanged, applyWakeLock, installState,
    install:promptInstall, seatNumbersChanged:() => syncSheet(true),
  });
  applyTheme(S.theme, {silent:true});
  DARK_MQ.addEventListener?.("change", () => { if (S.theme === "system") applyTheme("system"); });
  languageChanged();
  setupHaptics();
  setupTapRescue();
  setupMotion();
  setupHScroll();
  setupSeatCharts();
  setupSettings();
  setupDetails();
  setupDays();
  setupCollections();
  setupTabs(refresh);
  setupStatus(async () => {
    playRipple();
    await refresh();
    refreshCultureSheetSeats();
  });
  setupPullToRefresh(refresh, isCultureSheetOpen);
  setupInstall();
  setupUpdates();
  initPageSwitch();
  setupAppbarShadow();
  setTab(S.activeTab, {initial:true});
  applyWakeLock();
  armRipple(refresh(), {intro:!location.hash && !arrivedFromVenueSwitch()});
  initReleases();
  // Lightweight 15s clock tick keeps the now-line, live badges and schedule highlight current.
  setInterval(() => {
    if (document.hidden || !S.state) return;
    markDoneDays();
    if (S.activeTab === "day") renderDay(days);
  }, 15000);
  setInterval(() => { if (!document.hidden) refresh(); }, 100000);
  window.addEventListener("offline", () => {
    S.status.kind = "offline";
    renderStatus();
    toast(t("offlineToast"));
  });
  window.addEventListener("online", refresh);
  document.addEventListener("visibilitychange", () => {
    applyWakeLock();
    if (!document.hidden) refresh();
  });
  window.addEventListener("pageshow", e => { if (e.persisted) location.reload(); });
}
boot();

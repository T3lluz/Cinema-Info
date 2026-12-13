import {
  S, els, t, icon, escapeHtml, formatDayLabel, weekdayShort, todayKey, dayKeyDate, months, savePrefs, reducedMotion,
} from "./core.js?v=dev";
import { syncHScroll, slideTo } from "./ui.js?v=dev";

/** Build the strip of day chips. Called when the programme changes. */
export function buildDayStrip(days, counts, today = todayKey()) {
  const strip = els.dayTabs;
  if (!strip || !S.state?.shows) return;
  strip.dataset.today = days.includes(today) ? today : "";

  if (!S.selectedDay || !days.includes(S.selectedDay)) {
    S.selectedDay = days.includes(today)
      ? today
      : days.find((d) => d >= today) || days[days.length - 1] || today;
  }

  let lastMonth = -1;
  const chips = days.map((day) => {
    const date = dayKeyDate(day);
    const month = date.getMonth();
    const marker =
      month !== lastMonth
        ? `<span class="day-month" aria-hidden="true">${escapeHtml(months()[month].slice(0, 3))}</span>`
        : "";
    lastMonth = month;
    const n = Math.min(counts.get(day) || 0, 4);
    const cls = ["day-chip", day < today ? "is-past" : "", day === today ? "is-today" : ""]
      .filter(Boolean)
      .join(" ");
    return `${marker}<button type="button" class="${cls}" role="tab" data-day="${day}" tabindex="${day === S.selectedDay ? 0 : -1}" aria-selected="${
      day === S.selectedDay
    }" aria-label="${escapeHtml(formatDayLabel(day))}">
        <span class="dc-wd">${escapeHtml(day === today ? t("today") : weekdayShort(day))}</span>
        <span class="dc-num">${date.getDate()}</span>
        <span class="dc-dots" aria-hidden="true">${'<i></i>'.repeat(n)}</span>
        <span class="dc-check" aria-hidden="true">${icon("check", "icon")}</span>
      </button>`;
  });

  strip.innerHTML = `<div class="day-track"><span class="day-indicator" aria-hidden="true"></span>${chips.join(
    ""
  )}</div>`;
  updateJumpToday();
  requestAnimationFrame(() => {
    moveDayIndicator({ instant: true });
    centerSelectedChip("auto");
    syncHScroll(els.dayBar);
  });
}

function selectedChip() {
  return els.dayTabs?.querySelector('.day-chip[aria-selected="true"]');
}

export function moveDayIndicator({ instant = false } = {}) {
  const indicator = els.dayTabs?.querySelector(".day-indicator");
  const chip = selectedChip();
  if (!indicator || !chip || !chip.offsetWidth) return;
  slideTo(
    indicator,
    { x: chip.offsetLeft, y: chip.offsetTop, w: chip.offsetWidth, h: chip.offsetHeight },
    { instant }
  );
  indicator.classList.add("is-placed");
}

/**
 * Bring the selected day to the middle of the strip. With `ifNeeded` a
 * day already well in view (clear of the strip's edges and of "I dag")
 * stays put: the strip does not slide away from under the finger on every
 * tap or swipe, only when the day nears an edge.
 */
export function centerSelectedChip(behavior = "smooth", { ifNeeded = false } = {}) {
  const strip = els.dayTabs;
  const chip = selectedChip();
  if (!strip || !chip) return;
  if (ifNeeded) {
    const s = strip.getBoundingClientRect();
    let roomLeft = 44;
    let roomRight = 44;
    const jump = els.jumpTodayBtn;
    if (jump?.classList.contains("is-shown")) {
      const j = jump.getBoundingClientRect();
      if (jump.dataset.dir === "back") roomLeft = Math.max(roomLeft, j.right - s.left + 8);
      else roomRight = Math.max(roomRight, s.right - j.left + 8);
    }
    const x = chip.offsetLeft - strip.scrollLeft;
    if (x >= roomLeft && x + chip.offsetWidth <= strip.clientWidth - roomRight) return;
  }
  const left = chip.offsetLeft - (strip.clientWidth - chip.offsetWidth) / 2;
  strip.scrollTo({ left: Math.max(0, left), behavior: reducedMotion() ? "auto" : behavior });
}

/** A one-tap "I dag" when the selected day is not today. */
export function updateJumpToday() {
  const btn = els.jumpTodayBtn;
  if (!btn) return;
  const today = els.dayTabs?.dataset.today;
  const away = today && S.selectedDay && S.selectedDay !== today;
  // Not inert while it fades: a quick second tap must land on the fading
  // button (and do nothing), not fall through to the day under it. Once
  // faded it is visibility: hidden, which no tap reaches.
  btn.classList.toggle("is-shown", Boolean(away));
  btn.tabIndex = away ? 0 : -1;
  btn.setAttribute("aria-hidden", String(!away));
  // Only while it shows. Landing on today itself would flip it to the
  // other edge mid-fade, and it flashed there for a frame.
  if (away) btn.dataset.dir = S.selectedDay > today ? "back" : "forward";
}

/** Point the app at `day` and bring the strip along (not the page). */
export function setSelectedDay(day, { persist = true } = {}) {
  if (!day || day === S.selectedDay) return false;
  S.selectedDay = day;
  if (persist) savePrefs();
  const prev = selectedChip();
  const next = els.dayTabs?.querySelector(`.day-chip[data-day="${day}"]`);
  if (prev) {
    prev.setAttribute("aria-selected", "false");
    prev.tabIndex = -1;
  }
  if (next) {
    next.setAttribute("aria-selected", "true");
    next.tabIndex = 0;
    if (prev && document.activeElement === prev) next.focus({ preventScroll: true });
  }
  updateJumpToday();
  moveDayIndicator();
  centerSelectedChip("smooth", { ifNeeded: true });
  return true;
}

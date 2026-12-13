// DX uses Oslo time with offsets. Buen lists a local date and clock time.
const osloFormat = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Oslo" });
export const osloDay = (now = new Date()) => osloFormat.format(now);

const byTime = (a, b) =>
  (a.date || "9999").localeCompare(b.date || "9999") ||
  (a.time || "99").localeCompare(b.time || "99") ||
  a.title.localeCompare(b.title, "nb");

// DX notes can be paragraphs from the rich text editor or plain text.
export function plainNote(value) {
  return String(value || "")
    .replace(/<br\s*\/?>|<\/(?:p|div|li|tr|h[1-6])>/gi, "\n")
    .replace(/<\/t[dh]>\s*<t[dh][^>]*>/gi, "\t")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&ndash;/gi, "–")
    .replace(/&mdash;/gi, "—")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/* —— Schedule extraction from DX notes ————————————————————————————— */

const WEEKDAYS = {
  mandag: 1, man: 1, monday: 1, mon: 1,
  tirsdag: 2, tirs: 2, tir: 2, tuesday: 2, tue: 2,
  onsdag: 3, ons: 3, wednesday: 3, wed: 3,
  torsdag: 4, tors: 4, tor: 4, thursday: 4, thu: 4,
  fredag: 5, fre: 5, friday: 5, fri: 5,
  lørdag: 6, lør: 6, saturday: 6, sat: 6,
  søndag: 7, søn: 7, sunday: 7, sun: 7,
};
const MONTHS = {
  jan: 1, januar: 1, january: 1,
  feb: 2, februar: 2, february: 2,
  mar: 3, mars: 3, march: 3,
  apr: 4, april: 4,
  mai: 5, may: 5,
  jun: 6, juni: 6, june: 6,
  jul: 7, juli: 7, july: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  okt: 10, oktober: 10, oct: 10, october: 10,
  nov: 11, november: 11,
  des: 12, desember: 12, dec: 12, december: 12,
};

const WD_RE = Object.keys(WEEKDAYS).sort((a, b) => b.length - a.length).join("|");
const MO_RE = Object.keys(MONTHS).sort((a, b) => b.length - a.length).join("|");
const WD_RANGE_RE = new RegExp(`^(${WD_RE})\\s*[-–—]\\s*(${WD_RE})\\s*(?::\\s*(.*))?$`, "i");
const WD_ONE_RE = new RegExp(`^(${WD_RE})(?:\\s+\\d{1,2}\\.\\d{1,2}\\.?)?\\s*(?::\\s*(.*))?$`, "i");
const DATE_MONTH_RE = new RegExp(`^(\\d{1,2})\\.\\s*(${MO_RE})\\.?\\s*(?::\\s*(.*))?$`, "i");
const DATE_NUM_RE = /^(\d{1,2})\.(\d{1,2})(?:\.\d{2,4})?\s*:\s*(.*)$/;

const IGNORE_LINE_RE = /^(?:tid(?:spunkt)?\s+program|tlf|telefon|mobil|org\.?\s*nr|prosjekt\s*nr|konto\s*nr|faktura)/i;
const IGNORE_LABEL_RE = /^(?:tlf|telefon|mobil|org\.?\s*nr|prosjekt\s*nr|rad|sete|antall|pris|dato|sendt|oppdatert|faktura|kr|nok|uke|nr)\b/i;

function weekdayOf(isoDate) {
  if (!isoDate || !/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return null;
  const d = new Date(isoDate + "T12:00:00Z");
  return Number.isFinite(+d) ? (d.getUTCDay() || 7) : null;
}

function inWeekdayRange(wd, a, b) {
  if (wd == null) return true;
  return a <= b ? wd >= a && wd <= b : wd >= a || wd <= b;
}

function fmtMin(m) {
  const clamped = ((m % 1440) + 1440) % 1440;
  return String(Math.floor(clamped / 60)).padStart(2, "0") + ":" + String(clamped % 60).padStart(2, "0");
}

function parseClock(raw, { allow4Digit = false, allowBareHour = false, strictDot = false } = {}) {
  const s = String(raw || "").trim();
  let m = s.match(/^([01]?\d|2[0-4]):([0-5]\d)$/);
  if (m) {
    const h = +m[1], min = +m[2];
    if (h === 24 && min !== 0) return null;
    return h * 60 + min;
  }
  m = s.match(/^([01]?\d|2[0-4])\.([0-5]\d)$/);
  if (m) {
    const h = +m[1], min = +m[2];
    if (h === 24 && min !== 0) return null;
    if (strictDot && h < 6 && s.length === 4) return null;
    if (strictDot && min % 5 !== 0) return null;
    return h * 60 + min;
  }
  if (allow4Digit) {
    m = s.match(/^([01]\d|2[0-3])([0-5]\d)$/);
    if (m) {
      const num = +s;
      // Avoid mistaking calendar years (2024, 2026, 2027…) for times.
      if (num >= 2021 && num <= 2039 && num % 5 !== 0) return null;
      return +m[1] * 60 + +m[2];
    }
  }
  if (allowBareHour) {
    m = s.match(/^([01]?\d|2[0-3])$/);
    if (m) return +m[1] * 60;
  }
  return null;
}

function classifyScheduleItem(label) {
  const text = label.toLocaleLowerCase("nb");
  if (/\b(doors?|dør(?:ene|er)?|innslipp|publikum\s*inn|slipp(?:er)?\s*inn|sal(?:en)?\s*åpner|foaj[eé]\s*åpner|registrering)\b/i.test(text)) {
    return "doors";
  }
  if (/\b(curfew|get[\s-]?out|utlast|steng(?:er)?)\b/i.test(text) || /^ut\b/i.test(text)) {
    return "out";
  }
  if (/\b(get[\s-]?in|rigg(?:ing)?|opprigg|nedrigg|lydprøve|lydsjekk|soundcheck|lys(?:prøve)?|teknik\w*|tech\b|riser\w*|mixer|prøve\b|innlast|rydd(?:ing)?|rigg)\b/i.test(text) || /^inn\b/i.test(text)) {
    return "tech";
  }
  if (/\b(konsert\w*|show(?:start|et)?|forestilling\w*|akt\b|del\s*[12]|pause|intermission|velkommen|foredrag|program(?:start)?|opptreden)\b/i.test(text)) {
    return "show";
  }
  if (/\b(slutt|ferdig|avslutning)\b/i.test(text)) {
    return "out";
  }
  return "plan";
}

function cleanLabel(raw) {
  return String(raw || "")
    .replace(/^[\s,.:;–—-]+/, "")
    .replace(/[\s,;.:]+$/, "")
    .replace(/\s+/g, " ")
    .trim();
}

function parseLineItems(line, showStartMin) {
  const text = line.trim();
  if (!text || IGNORE_LINE_RE.test(text)) return [];
  if (/@/.test(text) && !/\b(?:kl\.?|doors?|innslipp|get[\s-]?in|konsert|show)\b/i.test(text)) return [];

  // 1. Time-first: "1430 Get-in lokal tech", "1530-1700 ...", "12:30-12:55, Reg...", "08:45\tAlle..."
  if (!/^\d{1,2}\.\d{1,2}\.\d{2,4}\b/.test(text)) {
    const m = text.match(
      /^(?:[-•*–]\s*)?(kl\.?\s*)?(\d{1,2}[:.]\d{2}|\d{4})(?:\s*(?:[-–—]|til)\s*(?:kl\.?\s*)?(\d{1,2}[:.]\d{2}|\d{4}))?(?:\s*[,:\-–—]\s*|\t+|\s+)(.+)$/i
    );
    if (m) {
      const hasKl = Boolean(m[1]);
      const hasRange = Boolean(m[3]);
      const start = parseClock(m[2], { allow4Digit: true, strictDot: !hasKl && !hasRange });
      const end = hasRange ? parseClock(m[3], { allow4Digit: true, strictDot: false }) : null;
      const label = cleanLabel(m[4]);
      // Guard against phone numbers ("9064 6937"), counts ("12.00 kr"), or dates ("12.06 juni").
      if (
        start != null &&
        (!hasRange || end != null) &&
        label &&
        /[a-zæøå]/i.test(label) &&
        !/^(?:kr|nok|stk|timer?|min(?:utter)?|meter|cm|mm|kg|%|jan|feb|mar|apr|mai|jun|jul|aug|sep|okt|nov|des)\b/i.test(label) &&
        !IGNORE_LABEL_RE.test(label)
      ) {
        return [{ start, end, label }];
      }
    }
  }

  // 2. Inline multi-slot line: "Inn 13.00 Show 19.00 - 21.20 Rydd 21.30 Ut 22.00"
  // Strip parenthetical exceptions like "(tor 22.00)" before scanning inline slots.
  const stripped = text.replace(/\([^)]*\)/g, " ");
  const slotRe = /(?:(?:kl\.?|fra)\s*)?(\d{1,2}[:.]\d{2})(?:\s*[-–—]\s*(?:kl\.?\s*)?(\d{1,2}[:.]\d{2}))?(?!\.\d)/gi;
  const slots = [...stripped.matchAll(slotRe)].filter(
    (s) => parseClock(s[1], { strictDot: !s[2] && !/kl|fra/i.test(s[0]) }) != null && (!s[2] || parseClock(s[2]) != null)
  );
  if (slots.length >= 2) {
    const out = [];
    let cursor = 0;
    let lastLabel = "";
    for (const s of slots) {
      const rawBefore = stripped.slice(cursor, s.index).replace(/\b(?:kl\.?|fra)\s*$/i, "");
      let label = cleanLabel(rawBefore.replace(/^\s*\+\s*/, ""));
      if (!label && /^\s*\+/.test(rawBefore) && lastLabel) label = lastLabel;
      const start = parseClock(s[1], { strictDot: false });
      const end = s[2] ? parseClock(s[2], { strictDot: false }) : null;
      if (start != null && label && /[a-zæøå]/i.test(label) && !IGNORE_LABEL_RE.test(label)) {
        out.push({ start, end, label });
        lastLabel = label;
      }
      cursor = s.index + s[0].length;
    }
    if (out.length >= 2) return out;
  }

  // 3. Label-first with "kl." or ":": "Sirkus A: kl.1450-1550", "Get in for koret kl. 16", "Innslipp: 19:30"
  const lm = text.match(
    /^(?:[-•*–]\s*)?(.+?)\s*(?:(:)\s*(kl\.?\s*)?|\b(kl\.?|klokka|klokken)\s*)(\d{1,2}[:.]\d{2}|\d{4}|\d{1,2})(?:\s*(?:[-–—]|til)\s*(?:kl\.?\s*)?(\d{1,2}[:.]\d{2}|\d{4}|\d{1,2}))?(?:\s*[.,]?\s*)$/i
  );
  if (lm) {
    const hasKl = Boolean(lm[3] || lm[4]);
    const hasRange = Boolean(lm[6]);
    const label = cleanLabel(lm[1]);
    const start = parseClock(lm[5], {
      allow4Digit: hasKl || hasRange,
      allowBareHour: hasKl,
      strictDot: !hasKl && !hasRange,
    });
    const end = hasRange ? parseClock(lm[6], { allow4Digit: true, allowBareHour: hasKl }) : null;
    if (
      start != null &&
      (!hasRange || end != null) &&
      label &&
      /[a-zæøå]/i.test(label) &&
      !IGNORE_LABEL_RE.test(label) &&
      !/\b(?:tlf|telefon|mobil|org\.?\s*nr|prosjekt|dato|sendt|pris)\b/i.test(label)
    ) {
      return [{ start, end, label }];
    }
  }

  // 4. Relative offset: "Get-in 2 timer før showstart", "Innslipp minimum 15 minutter før showstart."
  if (showStartMin != null) {
    const rm = text.match(
      /^(?:[-•*–]\s*)?(.+?)\s+(?:(?:ca\.?|min(?:imum)?\.?|senest|tidligst)\s+)*(\d+(?:[.,]\d+)?)\s*(timer?|t\b|minutter?|min\.?)\s+(før|etter)\s+(?:showstart|konsertstart|forestilling(?:en|sstart)?|show(?:et)?|konsert(?:en)?|start)\b/i
    );
    if (rm) {
      const label = cleanLabel(rm[1]);
      const amount = Number(rm[2].replace(",", "."));
      const isHour = /^t/i.test(rm[3]);
      const dir = rm[4].toLocaleLowerCase("nb") === "etter" ? 1 : -1;
      const offset = Math.round(amount * (isHour ? 60 : 1));
      const start = showStartMin + dir * offset;
      if (label && /[a-zæøå]/i.test(label) && Number.isFinite(start) && start >= 0 && start <= 1440) {
        const hint = `${rm[2]} ${isHour ? "t" : "min"} ${dir < 0 ? "før" : "etter"}`;
        return [{ start, end: null, label, note: hint, relative: true }];
      }
    }
  }

  return [];
}

/**
 * Extract structured schedule times (kjøreplan, doors, get-in, soundcheck,
 * show, curfew) from DX event and order notes. Filters weekday- and date-scoped
 * multi-day notes to the show's own date when possible.
 */
export function extractSchedule(show) {
  if (!show) return [];
  const wd = weekdayOf(show.date);
  const showMonth = show.date ? Number(show.date.slice(5, 7)) : null;
  const showDom = show.date ? Number(show.date.slice(8, 10)) : null;
  const showStartMin = show.time && /^\d{2}:\d{2}/.test(show.time)
    ? +show.time.slice(0, 2) * 60 + +show.time.slice(3, 5)
    : null;

  const sources = [show.note, show.orderNote !== show.note ? show.orderNote : ""].filter(Boolean);
  const found = [];
  const seen = new Set();

  for (const raw of sources) {
    const text = plainNote(raw);
    if (!text) continue;
    let active = true;
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;

      // Weekday range header or inline prefix ("Mandag – Torsdag: ...")
      const wdr = line.match(WD_RANGE_RE);
      if (wdr) {
        const a = WEEKDAYS[wdr[1].toLocaleLowerCase("nb")];
        const b = WEEKDAYS[wdr[2].toLocaleLowerCase("nb")];
        const matches = inWeekdayRange(wd, a, b);
        const rest = (wdr[3] || "").trim();
        if (!rest) {
          active = matches;
          continue;
        }
        if (matches) {
          for (const item of parseLineItems(rest, showStartMin)) addItem(item);
        }
        continue;
      }

      // Single weekday header or inline prefix ("Fredag: ...")
      const wdo = line.match(WD_ONE_RE);
      if (wdo) {
        const dayNum = WEEKDAYS[wdo[1].toLocaleLowerCase("nb")];
        const matches = wd == null || wd === dayNum;
        const rest = (wdo[2] || "").trim();
        if (!rest) {
          active = matches;
          continue;
        }
        if (matches) {
          for (const item of parseLineItems(rest, showStartMin)) addItem(item);
        }
        continue;
      }

      // Date prefix ("4. juni: ..." or "12.12: ...")
      const dm = line.match(DATE_MONTH_RE);
      if (dm) {
        const dom = +dm[1];
        const mo = MONTHS[dm[2].toLocaleLowerCase("nb")];
        const matches = showDom == null || (dom === showDom && mo === showMonth);
        const rest = (dm[3] || "").trim();
        if (!rest) {
          active = matches;
          continue;
        }
        if (matches) {
          for (const item of parseLineItems(rest, showStartMin)) addItem(item);
        }
        continue;
      }
      const dn = line.match(DATE_NUM_RE);
      if (dn) {
        const dom = +dn[1];
        const mo = +dn[2];
        if (dom >= 1 && dom <= 31 && mo >= 1 && mo <= 12) {
          const matches = showDom == null || (dom === showDom && mo === showMonth);
          const rest = (dn[3] || "").trim();
          if (!rest) {
            active = matches;
            continue;
          }
          if (matches) {
            for (const item of parseLineItems(rest, showStartMin)) addItem(item);
          }
          continue;
        }
      }

      if (!active) continue;
      for (const item of parseLineItems(line, showStartMin)) addItem(item);
    }
  }

  function addItem(item) {
    const start = item.start;
    const end = item.end != null && item.end !== start ? item.end : null;
    const key = `${start}|${end ?? ""}|${item.label.toLocaleLowerCase("nb")}`;
    if (seen.has(key)) return;
    seen.add(key);
    const time = fmtMin(start);
    const endTime = end != null ? fmtMin(end) : "";
    found.push({
      start,
      end,
      time,
      endTime,
      when: endTime ? `${time}–${endTime}` : time,
      label: item.label,
      kind: classifyScheduleItem(item.label),
      note: item.note || "",
      relative: Boolean(item.relative),
    });
  }

  return found.sort((a, b) => a.start - b.start || (a.end ?? a.start) - (b.end ?? b.start));
}

// Keep the venue's copy and images. Prefer current DX times and ticket counts.
// A production number alone can refer to many performances or room bookings.
export function program(listings, calendar, today = osloDay()) {
  const dx = new Map(calendar.map(s => [String(s.id), s]));
  const result = [];
  function add(venue, event) {
    const id = event?.id || venue?.id;
    const date = event?.begin.slice(0, 10) || venue?.date;
    const endDate = event?.end?.slice(0,10) || venue?.endDate || date;
    const roomEnd = event?.locationEnd?.slice(0,10);
    if (date && date < today && endDate < today && (!roomEnd || roomEnd < today)) return;
    const time = event?.begin.slice(11, 16) || venue?.time;
    const endTime = event?.end?.slice(11, 16) || venue?.endTime;
    const layout = event?.layout || venue?.layout;
    const hall = venue?.hall || layout || "";
    const sold = event?.sold ?? venue?.sold;
    const reserved = event?.reserved ?? venue?.reserved;
    const capacity = event?.capacity ?? venue?.capacity;
    const available = [sold, reserved, capacity].every(Number.isFinite)
      ? Math.max(0, capacity - sold - reserved) : venue?.available;
    const key = id || [venue.slug, date, time].join("_");
    const mode = event?.draft ? "draft" : venue || event?.webListing || sold != null ? "stage" : "other";
    const files = [...(venue?.files || []), ...(event?.files || [])];
    const note = plainNote(event?.note);
    const orderNote = plainNote(event?.orderNote);
    const show = {
      ...venue, ...event,
      note, orderNote,
      bookings: (event?.bookings || []).map(b => ({...b, note: plainNote(b.note)})),
      title: venue?.title || event.title, key, id: key,
      eventId: id, kulturhus: true, screen: layout || hall, layout, hall, date, time, endTime, endDate,
      start: event ? new Date(event.begin) : new Date(date + "T" + (time || "00:00")),
      end: event?.end ? new Date(event.end) : endTime ? new Date((venue.endDate || date) + "T" + endTime) : null,
      mode, files, sold, reserved, available, capacity,
    };
    show.schedule = extractSchedule(show);
    result.push(show);
  }
  // Reserve exact matches before looking for multi-date order matches.
  for (const item of listings) {
    if (!item.id) continue;
    add(item, dx.get(String(item.id)));
    dx.delete(String(item.id));
  }
  for (const item of listings) {
    if (item.id) continue;
    const matches = item.orderId ? [...dx.values()].filter(s =>
      !s.draft && String(s.orderId) === String(item.orderId) &&
      s.begin.startsWith(item.date) && (!item.time || s.begin.slice(11, 16) === item.time)
    ) : [];
    const event = matches.length === 1 ? matches[0] : null;
    add(item, event);
    if (event) dx.delete(String(event.id));
  }
  for (const event of dx.values()) add(null, event);
  return result.sort(byTime);
}

// Keep a multi-day rental on every day it occupies a room. The programme
// and file search still contain only one entry per event.
export function calendarDays(shows, today = osloDay()) {
  const days = new Map([[today, []]]);
  for (const s of shows) {
    if (!s.date) continue;
    // A room released at exactly midnight adds no work to the next day.
    const end = [s.locationEnd, s.endTime && (s.endDate || s.date) + "T" + s.endTime].filter(Boolean).sort().pop();
    const last = end?.slice(0,10) || s.date;
    let day = s.date > today ? s.date : today;
    // An open-ended booking would otherwise fill the strip for months.
    let left = 62;
    while ((day === s.date || day <= last) && left-- > 0) {
      if (day !== s.date && day === last && end?.slice(11,16) === "00:00") break;
      if (!days.has(day)) days.set(day, []);
      days.get(day).push(s);
      const next = new Date(day + "T00:00Z");
      if (!Number.isFinite(+next)) break;
      next.setUTCDate(next.getUTCDate() + 1);
      day = next.toISOString().slice(0, 10);
    }
  }
  return new Map([...days].sort(([a], [b]) => a.localeCompare(b)));
}

// One lane per event so that two performances sharing the same room
// reservation are both legible. Clip overnight spans to the selected day.
export function daySpans(shows, day) {
  const minute = (date, time) => {
    if (!date || !time) return null;
    if (date !== day) return date < day ? 0 : 1440;
    return +time.slice(0, 2) * 60 + +time.slice(3, 5);
  };
  const roomTime = iso => minute(iso?.slice(0, 10), iso?.slice(11, 16));
  return shows.flatMap(show => {
    const start = minute(show.date, show.time);
    if (start == null) return [];
    const end = minute(show.endDate || show.date, show.endTime);
    const schedule = show.date === day ? (show.schedule ?? extractSchedule(show)) : [];
    const planStart = schedule.length ? Math.min(...schedule.map(i => i.start)) : null;
    const planEnd = schedule.length ? Math.max(...schedule.map(i => i.end ?? i.start)) : null;
    const from = Math.min(roomTime(show.locationBegin) ?? start, planStart ?? start, start);
    const to = Math.max(roomTime(show.locationEnd) ?? 0, planEnd ?? 0, end ?? start);
    return [{show, from, to, start, end, schedule}];
  });
}

/* —— Combining same-day performances of the same production ———————— */

export function normRoomName(show) {
  return (show?.hall || show?.layout || "")
    .replace(/^Storsal\b.*/i, "Storsalen")
    .replace(/^Klubbscene.*/i, "Klubbscenen")
    .trim();
}

function normTitle(title) {
  return String(title || "").trim().replace(/\s+/g, " ").toLocaleLowerCase("nb");
}

/** Stable identity for a production across multiple performances. */
export function productionKey(show) {
  if (!show) return "";
  if (show.slug) return "slug:" + String(show.slug).trim().toLowerCase();
  const title = normTitle(show.title);
  if (show.orderId) return `order:${show.orderId}:${title}`;
  return `title:${title}|${normRoomName(show).toLocaleLowerCase("nb")}`;
}

/** Deduplicate attachments across multiple showings of one production. */
export function dedupeFiles(shows) {
  const out = [];
  const seen = new Set();
  for (const show of shows) {
    for (let i = 0; i < (show.files || []).length; i++) {
      const file = show.files[i];
      if (!file) continue;
      // DX order attachments share the same trailing file id across events (e.g. "92880/42" vs "92881/42").
      const fileId = typeof file.key === "string" ? file.key.split("/").pop() : "";
      const sig = fileId
        ? `dx:${fileId}`
        : file.url
          ? `url:${file.url}`
          : `name:${String(file.name || "").trim().toLocaleLowerCase("nb")}|${file.size ?? ""}`;
      if (seen.has(sig)) continue;
      seen.add(sig);
      out.push({ file, show, showKey: String(show.key), fileIdx: i });
    }
  }
  return out;
}

/** Merge and deduplicate extracted kjøreplan rows across sibling showings. */
export function mergeSchedules(shows, day = null) {
  const out = [];
  const seen = new Set();
  for (const show of shows) {
    if (day && show.date !== day) continue;
    const list = show.schedule ?? extractSchedule(show);
    for (const item of list) {
      const sig = `${item.start}|${item.end ?? ""}|${item.label.toLocaleLowerCase("nb")}`;
      if (seen.has(sig)) continue;
      seen.add(sig);
      out.push(item);
    }
  }
  return out.sort((a, b) => a.start - b.start || (a.end ?? a.start) - (b.end ?? b.start));
}

function dedupeBookings(shows) {
  const out = [];
  const seen = new Set();
  for (const show of shows) {
    for (const b of show.bookings || []) {
      const sig = `${b.begin || ""}|${b.end || ""}|${b.text || ""}|${b.amount || 1}`;
      if (seen.has(sig)) continue;
      seen.add(sig);
      out.push(b);
    }
  }
  return out;
}

function pickPrimary(shows, now) {
  const live = shows.find(s => s.time && s.start <= now && s.end && s.end > now);
  if (live) return live;
  const upcoming = shows.find(s => !s.end || s.end > now);
  return upcoming || shows[0];
}

function sumField(shows, field) {
  const vals = shows.map(s => s[field]).filter(Number.isFinite);
  return vals.length ? vals.reduce((a, b) => a + b, 0) : null;
}

/**
 * Group multiple performances of the same production on the same day into
 * a single balanced entry so cards, timelines and lists never repeat artwork,
 * room details, schedules, notes or files twice.
 */
export function groupDayShows(shows, now = Date.now()) {
  const buckets = new Map();
  for (const show of shows) {
    const groupId = `${show.date || ""}|${show.mode || ""}|${productionKey(show)}`;
    let list = buckets.get(groupId);
    if (!list) {
      list = [];
      buckets.set(groupId, list);
    }
    list.push(show);
  }
  const groups = [];
  for (const [groupId, list] of buckets) {
    const sorted = [...list].sort(byTime);
    const primary = pickPrimary(sorted, now);
    const sold = sumField(sorted, "sold");
    const capacity = sumField(sorted, "capacity");
    const reserved = sumField(sorted, "reserved");
    const available = sorted.some(s => Number.isFinite(s.available) || (Number.isFinite(s.capacity) && Number.isFinite(s.sold)))
      ? sorted.reduce((sum, s) => {
          if (Number.isFinite(s.capacity) && Number.isFinite(s.sold)) {
            return sum + Math.max(0, s.capacity - s.sold - (Number.isFinite(s.reserved) ? s.reserved : 0));
          }
          return sum + (Number.isFinite(s.available) ? s.available : 0);
        }, 0)
      : null;
    const locBegins = sorted.map(s => s.locationBegin).filter(Boolean).sort();
    const locEnds = sorted.map(s => s.locationEnd).filter(Boolean).sort();
    groups.push({
      key: sorted.length === 1 ? String(sorted[0].key) : `grp:${groupId}`,
      date: primary.date,
      mode: primary.mode,
      title: primary.title,
      primary,
      shows: sorted,
      isMulti: sorted.length > 1,
      sold,
      capacity,
      reserved,
      available,
      schedule: mergeSchedules(sorted),
      files: dedupeFiles(sorted),
      bookings: dedupeBookings(sorted),
      locationBegin: locBegins[0] || null,
      locationEnd: locEnds[locEnds.length - 1] || null,
      hasNote: sorted.some(s => Boolean(s.note || s.orderNote)),
    });
  }
  return groups;
}

/**
 * Combined timeline lanes for a day: multiple performances of the same
 * production sit as separate clickable blocks on one room lane, with one
 * merged room reservation span and one deduplicated kjøreplan.
 */
export function dayTimelineLanes(shows, day, now = Date.now()) {
  const minute = (date, time) => {
    if (!date || !time) return null;
    if (date !== day) return date < day ? 0 : 1440;
    return +time.slice(0, 2) * 60 + +time.slice(3, 5);
  };
  const roomTime = iso => minute(iso?.slice(0, 10), iso?.slice(11, 16));
  const groups = groupDayShows(shows, now);
  const lanes = [];
  for (const group of groups) {
    const blocks = [];
    for (const show of group.shows) {
      const start = minute(show.date, show.time);
      if (start == null) continue;
      const end = minute(show.endDate || show.date, show.endTime);
      blocks.push({ show, start, end: end ?? start });
    }
    if (!blocks.length) continue;
    const schedule = mergeSchedules(group.shows, day);
    const planStart = schedule.length ? Math.min(...schedule.map(i => i.start)) : null;
    const planEnd = schedule.length ? Math.max(...schedule.map(i => i.end ?? i.start)) : null;
    const blockStart = Math.min(...blocks.map(b => b.start));
    const blockEnd = Math.max(...blocks.map(b => b.end));
    const roomFrom = roomTime(group.locationBegin);
    const roomTo = roomTime(group.locationEnd);
    const from = Math.min(roomFrom ?? blockStart, planStart ?? blockStart, blockStart);
    const to = Math.max(roomTo ?? 0, planEnd ?? 0, blockEnd);
    lanes.push({
      group,
      show: group.primary,
      blocks,
      from,
      to,
      start: blockStart,
      end: blockEnd,
      schedule,
    });
  }
  return lanes;
}

/** All performances of the same production on the same day as `show`. */
export function siblingShowsOnDay(show, allShows) {
  if (!show || !Array.isArray(allShows)) return show ? [show] : [];
  const pk = productionKey(show);
  const list = allShows.filter(
    s => s.date === show.date && s.mode === show.mode && productionKey(s) === pk
  );
  return list.length ? list.sort(byTime) : [show];
}

/** Other dates (one representative showing per date) for the same production. */
export function otherShowDates(show, allShows) {
  if (!show || !Array.isArray(allShows)) return [];
  const pk = productionKey(show);
  const byDate = new Map();
  for (const s of allShows) {
    if (!s.date || s.date === show.date || s.mode !== show.mode) continue;
    if (productionKey(s) !== pk) continue;
    let bucket = byDate.get(s.date);
    if (!bucket) {
      bucket = [];
      byDate.set(s.date, bucket);
    }
    bucket.push(s);
  }
  return [...byDate.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, list]) => {
      const sorted = list.sort(byTime);
      return { date, shows: sorted, primary: sorted[0] };
    });
}

/**
 * Group shows with files by production (preferring orderId, then slug/title)
 * so order-level attachments shared by multiple performances appear once.
 */
export function groupFileShows(shows) {
  const buckets = new Map();
  for (const show of shows) {
    if (!show.files?.length) continue;
    const key = show.orderId
      ? `order:${show.orderId}`
      : productionKey(show);
    let list = buckets.get(key);
    if (!list) {
      list = [];
      buckets.set(key, list);
    }
    list.push(show);
  }
  const groups = [];
  for (const [key, list] of buckets) {
    const sorted = [...list].sort(byTime);
    const files = dedupeFiles(sorted);
    if (!files.length) continue;
    groups.push({
      key,
      primary: sorted[0],
      shows: sorted,
      files,
    });
  }
  return groups;
}

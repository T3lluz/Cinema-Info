// DX uses Oslo time with offsets. Buen lists a local date and clock time.
const osloFormat = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Oslo" });
export const osloDay = (now = new Date()) => osloFormat.format(now);

const byTime = (a, b) =>
  (a.date || "9999").localeCompare(b.date || "9999") ||
  (a.time || "99").localeCompare(b.time || "99") ||
  a.title.localeCompare(b.title, "nb");

// DX notes can be paragraphs from the rich text editor or plain text.
export function plainNote(value) {
  return String(value || "").replace(/<br\s*\/?>|<\/p>/gi, "\n").replace(/<p\b[^>]*>/gi, "")
    .replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&").trim();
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
    result.push({
      ...venue, ...event,
      note: plainNote(event?.note), orderNote: plainNote(event?.orderNote),
      bookings: (event?.bookings || []).map(b => ({...b, note: plainNote(b.note)})),
      title: venue?.title || event.title, key, id: key,
      eventId: id, kulturhus: true, screen: layout || hall, layout, hall, date, time, endTime, endDate,
      start: event ? new Date(event.begin) : new Date(date + "T" + (time || "00:00")),
      end: event?.end ? new Date(event.end) : endTime ? new Date((venue.endDate || date) + "T" + endTime) : null,
      mode, files, sold, reserved, available, capacity,
    });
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
    const from = Math.min(roomTime(show.locationBegin) ?? start, start);
    const to = Math.max(roomTime(show.locationEnd) ?? 0, end ?? start);
    return [{show, from, to, start, end}];
  });
}

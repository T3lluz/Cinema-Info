// Private DX calendar. Only the venue's public listings belong in public/data.
// Keep order data in memory, projecting just what the team needs on shift.
import {
  readCultureFile,
  readCulturePage,
} from "../supabase/functions/dx-web-login/index.ts";
import { osloDayKey } from "./live.ts";

type Booking = {
  id: number;
  eventId?: number;
  amount?: number;
  text?: string;
  note?: string;
  begin?: string;
  end?: string;
};
type Attachment = {
  id: number;
  url: string;
  name: string;
  description?: string;
};
type List<T> = T[] | Record<string, T>;
type Event = {
  id: number;
  partnerId: number;
  cinema: boolean;
  title: string;
  typeText?: string;
  orderId?: number;
  locationName: string;
  begin: string;
  end: string;
  locationBegin?: string;
  locationEnd?: string;
  note?: string;
  draft?: boolean;
  numPerformers?: number;
  numUsers?: number;
  ticketSales?: List<
    {
      capacity: number;
      sold: number;
      reserved: number;
      freeSeating: boolean;
      webListing: boolean;
    }
  >;
  resourceBookings?: List<Booking>;
  order?: {
    note?: string;
    attachments?: List<Attachment>;
    resourceBookings?: List<Booking>;
  };
};

function staffShow(event: Event, downloads: Map<string, Attachment>) {
  const id = String(event.id);
  // DX sends sparse collections as objects, contiguous ones as arrays.
  const sales = Object.values(event.ticketSales || {});
  const total = (key: "sold" | "reserved" | "capacity") =>
    sales.length && sales.every((s) => Number.isFinite(s[key]))
      ? sales.reduce((n, s) => n + s[key], 0)
      : null;
  const bookings = new Map<number, Booking>();
  for (
    const b of [
      ...Object.values(event.order?.resourceBookings || {}),
      ...Object.values(event.resourceBookings || {}),
    ]
  ) {
    if (!b.eventId || b.eventId === event.id) bookings.set(b.id, b);
  }
  const files = [];
  for (const file of Object.values(event.order?.attachments || {})) {
    if (!/^\/storage\/file\/\d+$/.test(file.url)) continue;
    const key = id + "/" + file.id;
    downloads.set(key, file);
    files.push({ name: file.name, description: file.description, key });
  }
  return {
    id,
    orderId: event.orderId,
    title: event.title,
    kind: event.typeText,
    begin: event.begin,
    end: event.end,
    layout: event.locationName,
    locationBegin: event.locationBegin,
    locationEnd: event.locationEnd,
    draft: !!event.draft,
    webListing: sales.some((s) => s.webListing),
    sold: total("sold"),
    capacity: total("capacity"),
    reserved: total("reserved"),
    freeSeating: sales.length > 0 && sales.every((s) => s.freeSeating),
    note: event.note,
    orderNote: event.order?.note,
    files,
    performers: event.numPerformers,
    expected: event.numUsers,
    bookings: [...bookings.values()].map((
      { text, amount, note, begin, end },
    ) => ({ text, amount, note, begin, end })),
  };
}

export async function readCalendar(today: string, read = readCulturePage) {
  const downloads = new Map<string, Attachment>();
  const events = new Map<number, ReturnType<typeof staffShow>>();
  // DX sorts by start time and offers no date filter. Walk backwards from
  // the final page until we are 60 days before today in Oslo.
  const first = await read(1);
  const last = Number(first.lastPage);
  if (!Number.isSafeInteger(last) || last < 1) {
    throw new Error("Invalid DX pagination");
  }
  const lookback = new Date(Date.parse(today + "T00:00Z") - 60 * 86_400_000)
    .toISOString().slice(0, 10);
  for (let page = last; page > 0; page--) {
    const batch = page === 1 ? first : await read(page);
    if (!Array.isArray(batch.data)) throw new Error("Invalid DX calendar");
    let earlier = false;
    for (const event of batch.data as Event[]) {
      if (
        event.cinema !== false || Number(event.partnerId) !== 202 ||
        !event.begin
      ) continue;
      // Stop only well before today: a long booking that began weeks ago
      // can still hold a room now.
      if (event.begin.slice(0, 10) < lookback) earlier = true;
      if (
        (event.locationEnd || event.end || event.begin).slice(0, 10) < today
      ) continue;
      events.set(event.id, staffShow(event, downloads));
    }
    if (earlier) break;
  }
  return { downloads, shows: [...events.values()], updatedAt: Date.now() };
}

type Calendar = Awaited<ReturnType<typeof readCalendar>>;
let calendar: Calendar | undefined;
let loading: Promise<Calendar | undefined> | undefined;
let retryAt = 0;

export function isCultureEvent(id: string) {
  return calendar?.shows.some((s) => s.id === id) || false;
}

export async function cultureRoute(route: string) {
  const headers = {
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
    "Cross-Origin-Resource-Policy": "same-origin",
  };
  if (!calendar || Date.now() - calendar.updatedAt > 90_000) {
    if (Date.now() >= retryAt) {
      loading ??= readCalendar(osloDayKey())
        .then((next) => {
          calendar = next;
          retryAt = 0;
          return next;
        })
        .catch((err) => {
          console.warn("kulturhus: DX calendar failed", err);
          retryAt = Date.now() + 30_000;
          return calendar;
        })
        .finally(() => {
          loading = undefined;
        });
      // A read takes seconds. Only the first one waits; later requests get
      // the last calendar while the next one loads.
      if (!calendar) await loading;
    }
  }
  if (!calendar) {
    return new Response("DX unavailable", { status: 503, headers });
  }
  if (route === "kulturhus") {
    return Response.json({
      shows: calendar.shows,
      updatedAt: calendar.updatedAt,
      stale: retryAt > Date.now(),
    }, { headers });
  }
  const key = route.match(/^kulturhus\/files\/(\d+\/\d+)$/)?.[1];
  const file = key && calendar.downloads.get(key);
  if (!file || Date.now() - calendar.updatedAt > 300_000) {
    return new Response(null, { status: 404, headers });
  }
  const result = await readCultureFile(file.url);
  if (!result.ok || result.headers.get("content-type")?.includes("text/html")) {
    await result.body?.cancel();
    return new Response("DX file unavailable", { status: 502, headers });
  }
  const name = encodeURIComponent(file.name).replaceAll("'", "%27");
  return new Response(result.body, {
    headers: {
      ...headers,
      "Content-Type": "application/octet-stream",
      "Content-Disposition": `attachment; filename*=UTF-8''${name}`,
    },
  });
}

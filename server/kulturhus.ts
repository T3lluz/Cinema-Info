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
type AttachmentRevision = {
  mime?: string;
  size?: number;
};
type Attachment = {
  id: number;
  url: string;
  name: string;
  description?: string;
  mime?: string;
  size?: number;
  revisions?: List<AttachmentRevision>;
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
    ourContactName?: string;
    attachments?: List<Attachment>;
    resourceBookings?: List<Booking>;
  };
};

const INLINE_MIME: Record<string, string> = {
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  bmp: "image/bmp",
  ico: "image/x-icon",
  heic: "image/heic",
  heif: "image/heif",
  svg: "image/svg+xml",
  txt: "text/plain; charset=utf-8",
  log: "text/plain; charset=utf-8",
  md: "text/plain; charset=utf-8",
  markdown: "text/plain; charset=utf-8",
  csv: "text/csv; charset=utf-8",
  tsv: "text/tab-separated-values; charset=utf-8",
  json: "application/json; charset=utf-8",
  xml: "text/plain; charset=utf-8",
  rtf: "application/rtf",
  ics: "text/calendar; charset=utf-8",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  ogg: "audio/ogg",
  m4a: "audio/mp4",
  aac: "audio/aac",
  flac: "audio/flac",
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  odt: "application/vnd.oasis.opendocument.text",
  ods: "application/vnd.oasis.opendocument.spreadsheet",
  odp: "application/vnd.oasis.opendocument.presentation",
};

/** Safe MIME type for inline previews. Never serves HTML or scripts inline. */
export function safePreviewMime(name: string, upstream?: string | null): string | null {
  const ext = name.match(/\.([a-z0-9]{1,8})$/i)?.[1]?.toLowerCase() || "";
  if (ext && INLINE_MIME[ext]) return INLINE_MIME[ext];
  const clean = (upstream || "").split(";")[0].trim().toLowerCase();
  if (!clean) return null;
  if (clean === "application/pdf" || clean === "application/rtf" || clean === "application/json") {
    return clean;
  }
  if (/^(image|audio|video)\/[a-z0-9.+-]+$/.test(clean)) return clean;
  if (clean === "text/plain" || clean === "text/csv" || clean === "text/tab-separated-values") {
    return `${clean}; charset=utf-8`;
  }
  return null;
}

function fileMeta(file: Attachment) {
  const revs = Object.values(file.revisions || {});
  const latest = revs[revs.length - 1];
  const mime = file.mime || latest?.mime || undefined;
  const size = Number.isFinite(file.size) ? file.size : Number.isFinite(latest?.size) ? latest?.size : undefined;
  return { mime, size };
}

function bookingTouchesEvent(b: Booking, eventStartDay: string, eventEndDay: string) {
  if (!b.begin) return true;
  const bStart = b.begin.slice(0, 10);
  const bEnd = (b.end || b.begin).slice(0, 10);
  return bStart <= eventEndDay && bEnd >= eventStartDay;
}

function staffShow(event: Event, downloads: Map<string, Attachment>) {
  const id = String(event.id);
  const eventStartDay = (event.locationBegin || event.begin).slice(0, 10);
  const eventEndDay = (event.locationEnd || event.end || event.begin).slice(0, 10);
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
    if (b.eventId === event.id || (!b.eventId && bookingTouchesEvent(b, eventStartDay, eventEndDay))) {
      bookings.set(b.id, b);
    }
  }
  const files = [];
  for (const file of Object.values(event.order?.attachments || {})) {
    if (!/^\/storage\/file\/\d+$/.test(file.url)) continue;
    const key = id + "/" + file.id;
    downloads.set(key, file);
    const { mime, size } = fileMeta(file);
    files.push({
      name: file.name,
      description: file.description,
      key,
      ...(mime ? { mime } : {}),
      ...(size ? { size } : {}),
    });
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
    ourContact: event.order?.ourContactName || undefined,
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

type CachedFile = {
  bytes: Uint8Array;
  upstreamType: string | null;
  at: number;
};
const FILE_CACHE_MAX_ITEM = 8 * 1024 * 1024;
const FILE_CACHE_MAX_TOTAL = 24 * 1024 * 1024;
const FILE_CACHE_TTL_MS = 300_000;
const fileCache = new Map<string, CachedFile>();
let fileCacheBytes = 0;

function readCachedFile(url: string): CachedFile | null {
  const entry = fileCache.get(url);
  if (!entry) return null;
  if (Date.now() - entry.at > FILE_CACHE_TTL_MS) {
    fileCache.delete(url);
    fileCacheBytes -= entry.bytes.byteLength;
    return null;
  }
  // Refresh LRU order.
  fileCache.delete(url);
  fileCache.set(url, entry);
  return entry;
}

function storeCachedFile(url: string, bytes: Uint8Array, upstreamType: string | null) {
  if (bytes.byteLength > FILE_CACHE_MAX_ITEM) return;
  const prev = fileCache.get(url);
  if (prev) {
    fileCache.delete(url);
    fileCacheBytes -= prev.bytes.byteLength;
  }
  while (fileCacheBytes + bytes.byteLength > FILE_CACHE_MAX_TOTAL && fileCache.size > 0) {
    const oldest = fileCache.keys().next().value;
    if (!oldest) break;
    const dropped = fileCache.get(oldest)!;
    fileCache.delete(oldest);
    fileCacheBytes -= dropped.bytes.byteLength;
  }
  fileCache.set(url, { bytes, upstreamType, at: Date.now() });
  fileCacheBytes += bytes.byteLength;
}

function fileResponse(
  body: BodyInit | null,
  file: Attachment,
  upstreamType: string | null,
  inline: boolean,
  baseHeaders: Record<string, string>,
  length?: number,
) {
  const name = encodeURIComponent(file.name).replaceAll("'", "%27");
  const previewMime = inline ? safePreviewMime(file.name, upstreamType) : null;
  const outHeaders: Record<string, string> = {
    ...baseHeaders,
    "Content-Type": previewMime || "application/octet-stream",
    "Content-Disposition": `${previewMime ? "inline" : "attachment"}; filename*=UTF-8''${name}`,
  };
  if (previewMime) {
    outHeaders["Cache-Control"] = "private, max-age=300";
    outHeaders["X-Frame-Options"] = "SAMEORIGIN";
    if (previewMime === "image/svg+xml") {
      outHeaders["Content-Security-Policy"] = "default-src 'none'; style-src 'unsafe-inline'; sandbox";
    }
  }
  if (length != null && Number.isFinite(length) && length >= 0) {
    outHeaders["Content-Length"] = String(length);
  }
  return new Response(body, { headers: outHeaders });
}

export async function cultureRoute(route: string, opts: { inline?: boolean } = {}) {
  const inline = Boolean(opts.inline);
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
  const cached = readCachedFile(file.url);
  if (cached) {
    return fileResponse(cached.bytes as unknown as BodyInit, file, cached.upstreamType, inline, headers, cached.bytes.byteLength);
  }
  const result = await readCultureFile(file.url);
  const upstreamType = result.headers.get("content-type");
  if (!result.ok || upstreamType?.includes("text/html")) {
    await result.body?.cancel();
    return new Response("DX file unavailable", { status: 502, headers });
  }
  const contentLength = Number(result.headers.get("content-length") || "0");
  // Stream large files directly; buffer small/medium files into the bounded cache.
  if (contentLength > 0 && contentLength <= FILE_CACHE_MAX_ITEM) {
    const bytes = new Uint8Array(await result.arrayBuffer());
    storeCachedFile(file.url, bytes, upstreamType);
    return fileResponse(bytes as unknown as BodyInit, file, upstreamType, inline, headers, bytes.byteLength);
  }
  return fileResponse(result.body, file, upstreamType, inline, headers, contentLength > 0 ? contentLength : undefined);
}

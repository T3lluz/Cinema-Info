/**
 * The two pages of Buen Info, and who may see what on them.
 *
 *   kino       the root of /CinemaInfo/: the cinema schedule, data/program.json
 *   kulturhus  /CinemaInfo/kulturhus/, with data/kulturhus.json
 *
 * Accounts are let into one page or both (server/access.ts). This module
 * answers the questions the server asks on every request: which page a
 * file belongs to, which page a DX event belongs to, and what part of the
 * live feed a set of pages may read.
 *
 * Events: program.json lists kino showings with `eventId`; kulturhus.json
 * lists shows whose `id` is the DX event id as a string, or null for a
 * show DX does not sell. Every id seen in either file is remembered in
 * data/event-pages.json, so a showing that has dropped out of the snapshot
 * still belongs to its page. Older unknown ids grant no access.
 */

import { isCultureEvent } from "./kulturhus.ts";

export const PAGES = ["kino", "kulturhus"] as const;
export type Page = typeof PAGES[number];

export const PAGE_NAMES: Record<Page, string> = {
  kino: "Buen Kino",
  kulturhus: "Buen Kulturhus",
};

/** Accounts made before there were two pages had Kino. */
export const LEGACY_PAGES: Page[] = ["kino"];

/** Known pages, each once, in the fixed order. */
export function cleanPages(value: unknown): Page[] {
  const list = Array.isArray(value) ? value.map((v) => String(v).toLowerCase()) : [];
  return PAGES.filter((p) => list.includes(p));
}

export function pageNames(pages: readonly Page[]) {
  return pages.map((p) => PAGE_NAMES[p]).join(" + ");
}

export function hasAll(pages: readonly Page[]) {
  return PAGES.every((p) => pages.includes(p));
}

/* —— Files ———————————————————————————————————————————————————————— */

/**
 * Which page a file under public/ belongs to. "shared" is code and style
 * both pages load (js/, css/); it holds no schedule or staff data, but
 * still needs an account with at least one page. Anything not named is
 * the Kino app, so a new file is shut to Kulturhus-only accounts until
 * someone decides otherwise.
 */
export function pageOfPath(rel: string): Page | "shared" {
  const r = rel.toLowerCase().replace(/^\/+/, "");
  if (r === "kulturhus" || r.startsWith("kulturhus/")) return "kulturhus";
  if (r.startsWith("data/kulturhus")) return "kulturhus";
  if (r.startsWith("js/") || r.startsWith("css/")) return "shared";
  return "kino";
}

/** The page a navigation lands on when the one asked for is shut. */
export function homeOf(pages: readonly Page[]): Page | null {
  return pages[0] || null;
}

/** Where a page lives, from /CinemaInfo/. */
export function pagePath(page: Page) {
  return page === "kino" ? "" : `${page}/`;
}

export type StaticDecision =
  | { do: "serve" }
  | { do: "gate" }
  | { do: "shut" }
  | { do: "redirect"; to: Page }
  | { do: "forbidden"; page: Page };

/**
 * What a static request gets, for someone who is let in with `pages`
 * (none when signed out or waiting). `open` files and bypassing requests
 * are handled before this is asked.
 */
export function decideStatic(
  rel: string,
  pages: readonly Page[],
  navigation: boolean,
): StaticDecision {
  if (!pages.length) return navigation ? { do: "gate" } : { do: "shut" };
  const page = pageOfPath(rel);
  if (page === "shared" || pages.includes(page)) return { do: "serve" };
  if (!navigation) return { do: "forbidden", page };
  // The app's own address (an installed app opens it) goes where they can be.
  // Anything else shows the sign-in page, which offers to ask for the page.
  const isHome = page === "kino" && /^(index\.html)?$/i.test(rel);
  const home = homeOf(pages);
  if (isHome && home) return { do: "redirect", to: home };
  return { do: "gate" };
}

/* —— Events ——————————————————————————————————————————————————————— */

let siteDir = "";
let dataDir = "";
/** eventId → the pages that list it. */
const owners = new Map<string, Set<Page>>();
const mtimes: Record<string, number> = {};
let readAt = 0;
let reading: Promise<void> | null = null;

const SOURCES: Array<{ file: string; page: Page; ids: (show: Record<string, unknown>) => unknown[] }> = [
  { file: "data/program.json", page: "kino", ids: (s) => [s.eventId] },
  { file: "data/kulturhus.json", page: "kulturhus", ids: (s) => [s.id, s.eventId] },
];

export async function startPages(opts: { siteDir: string; dataDir: string }) {
  siteDir = opts.siteDir;
  dataDir = opts.dataDir;
  owners.clear();
  for (const k of Object.keys(mtimes)) delete mtimes[k];
  readAt = 0;
  try {
    const raw = JSON.parse(await Deno.readTextFile(`${dataDir}/event-pages.json`));
    for (const [id, list] of Object.entries(raw as Record<string, unknown>)) {
      const pages = cleanPages(list);
      if (/^\d+$/.test(id) && pages.length) owners.set(id, new Set(pages));
    }
  } catch {
    // First start: filled from the programmes below.
  }
  await refreshEvents(true);
  console.log(`pages: ${owners.size} DX events known`);
}

/** Re-reads a programme whose file changed; at most every 20 s unless forced. */
export function refreshEvents(force = false): Promise<void> {
  if (!siteDir) return Promise.resolve();
  if (!force && Date.now() - readAt < 20_000) return reading || Promise.resolve();
  if (reading) return reading;
  readAt = Date.now();
  reading = (async () => {
    let changed = false;
    for (const src of SOURCES) {
      const path = `${siteDir}/${src.file}`;
      let mtime = 0;
      try {
        mtime = (await Deno.stat(path)).mtime?.getTime() || 1;
      } catch {
        continue;
      }
      if (mtimes[src.file] === mtime) continue;
      try {
        const raw = JSON.parse(await Deno.readTextFile(path));
        for (const show of Array.isArray(raw?.shows) ? raw.shows : []) {
          for (const value of src.ids(show || {})) {
            const id = value == null ? "" : String(value).trim();
            if (!/^\d+$/.test(id)) continue;
            const set = owners.get(id) || new Set<Page>();
            if (!set.has(src.page)) {
              set.add(src.page);
              owners.set(id, set);
              changed = true;
            }
          }
        }
        mtimes[src.file] = mtime;
      } catch (err) {
        console.warn(`pages: ${src.file} unreadable`, err);
      }
    }
    if (changed) await saveOwners();
  })().finally(() => {
    reading = null;
  });
  return reading;
}

async function saveOwners() {
  if (!dataDir) return;
  const body: Record<string, Page[]> = {};
  for (const [id, set] of owners) body[id] = PAGES.filter((p) => set.has(p));
  const tmp = `${dataDir}/event-pages.json.tmp`;
  try {
    await Deno.writeTextFile(tmp, JSON.stringify(body));
    await Deno.rename(tmp, `${dataDir}/event-pages.json`);
  } catch (err) {
    console.warn("pages: could not save event-pages.json", err);
  }
}

/** Unknown ids grant no access. DX also lists internal bookings absent from the public snapshot. */
export function eventPages(eventId: string): Page[] {
  if (isCultureEvent(String(eventId))) return ["kulturhus"];
  const set = owners.get(String(eventId));
  return set ? PAGES.filter((p) => set.has(p)) : [];
}

export function eventAllowed(eventId: unknown, pages: readonly Page[]) {
  const id = String(eventId ?? "");
  if (!/^\d+$/.test(id)) return false;
  return eventPages(id).some((p) => pages.includes(p));
}

/**
 * A bridge request (seats, scanned, status) cut down to the events `pages`
 * may read. Returns null when nothing in it is allowed.
 */
export function limitDxBody(
  body: Record<string, unknown>,
  pages: readonly Page[],
): Record<string, unknown> | null {
  if (body.partnerId != null && String(body.partnerId) !== "202") return null;
  if (!pages.length) return null;
  const out = { ...body };
  if ("eventId" in body && !eventAllowed(body.eventId, pages)) return null;
  if (Array.isArray(body.eventIds)) {
    const ids = body.eventIds.filter((id) => eventAllowed(id, pages));
    if (!ids.length) return null;
    out.eventIds = ids;
  } else if ("eventIds" in body) {
    return null;
  }
  return out;
}

type Snapshot = {
  program: string;
  events: Record<string, unknown>;
  seats: Record<string, unknown>;
  scanned: Record<string, unknown>;
  layouts: Record<string, unknown>;
};

/** The live feed with only the events `pages` may read, and their halls. */
export function limitLive<T extends Snapshot>(snap: T, pages: readonly Page[]): T {
  if (hasAll(pages)) return snap;
  const keep = <V>(rec: Record<string, V>) =>
    Object.fromEntries(Object.entries(rec).filter(([id]) => eventAllowed(id, pages)));
  const seats = keep(snap.seats);
  const halls = new Set<string>();
  for (const s of Object.values(seats)) {
    const loc = (s as { locationId?: unknown })?.locationId;
    if (loc != null) halls.add(String(loc));
  }
  const layouts = Object.fromEntries(
    Object.entries(snap.layouts).filter(([key]) => halls.has(key.split(":").slice(1).join(":"))),
  );
  return { ...snap, events: keep(snap.events), seats, scanned: keep(snap.scanned), layouts };
}

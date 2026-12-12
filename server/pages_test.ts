// deno test --allow-read --allow-write --allow-env server/
import { assertEquals } from "jsr:@std/assert@1";
import {
  cleanPages,
  decideStatic,
  eventPages,
  limitDxBody,
  limitLive,
  pageOfPath,
  startPages,
} from "./pages.ts";

const quiet = { sanitizeOps: false, sanitizeResources: false };

Deno.test("files belong to a page, code is shared", () => {
  assertEquals(pageOfPath(""), "kino");
  assertEquals(pageOfPath("index.html"), "kino");
  assertEquals(pageOfPath("data/program.json"), "kino");
  assertEquals(pageOfPath("posters/x.jpg"), "kino");
  assertEquals(pageOfPath("kulturhus"), "kulturhus");
  assertEquals(pageOfPath("kulturhus/"), "kulturhus");
  assertEquals(pageOfPath("Kulturhus/files/rider.pdf"), "kulturhus");
  assertEquals(pageOfPath("data/kulturhus.json"), "kulturhus");
  assertEquals(pageOfPath("js/page-access.js"), "shared");
  assertEquals(pageOfPath("css/styles.css"), "shared");
  // A look-alike outside the folder is not Kulturhus.
  assertEquals(pageOfPath("kulturhusx.html"), "kino");
});

Deno.test("cleanPages keeps known pages once, in order", () => {
  assertEquals(cleanPages(["kulturhus", "KINO", "kino", "other"]), ["kino", "kulturhus"]);
  assertEquals(cleanPages("kino"), []);
  assertEquals(cleanPages(undefined), []);
});

Deno.test("static decisions per account", () => {
  // Signed out or waiting.
  assertEquals(decideStatic("", [], true), { do: "gate" });
  assertEquals(decideStatic("data/program.json", [], false), { do: "shut" });
  // Kino only, as every account from before.
  assertEquals(decideStatic("", ["kino"], true), { do: "serve" });
  assertEquals(decideStatic("kulturhus/", ["kino"], true), { do: "gate" });
  assertEquals(decideStatic("data/kulturhus.json", ["kino"], false), { do: "forbidden", page: "kulturhus" });
  assertEquals(decideStatic("kulturhus/files/a.pdf", ["kino"], false), { do: "forbidden", page: "kulturhus" });
  // Kulturhus only: the Kino address sends them home, Kino data stays shut.
  assertEquals(decideStatic("", ["kulturhus"], true), { do: "redirect", to: "kulturhus" });
  assertEquals(decideStatic("index.html", ["kulturhus"], true), { do: "redirect", to: "kulturhus" });
  assertEquals(decideStatic("data/program.json", ["kulturhus"], false), { do: "forbidden", page: "kino" });
  assertEquals(decideStatic("data/program.json", ["kulturhus"], true), { do: "gate" });
  assertEquals(decideStatic("js/core.js", ["kulturhus"], false), { do: "serve" });
  assertEquals(decideStatic("kulturhus/index.html", ["kulturhus"], true), { do: "serve" });
  // Both.
  assertEquals(decideStatic("data/kulturhus.json", ["kino", "kulturhus"], false), { do: "serve" });
});

async function site(program: unknown, kulturhus: unknown) {
  const root = await Deno.makeTempDir({ prefix: "buen-pages-" });
  await Deno.mkdir(`${root}/site/data`, { recursive: true });
  await Deno.mkdir(`${root}/data`);
  await Deno.writeTextFile(`${root}/site/data/program.json`, JSON.stringify(program));
  if (kulturhus) await Deno.writeTextFile(`${root}/site/data/kulturhus.json`, JSON.stringify(kulturhus));
  return { siteDir: `${root}/site`, dataDir: `${root}/data` };
}

Deno.test({
  name: "events belong to the programme that lists them, and stay remembered",
  ...quiet,
  fn: async () => {
    const dirs = await site(
      { shows: [{ eventId: "111" }, { eventId: "112" }] },
      { shows: [{ id: "222" }, { id: null }, { id: "223" }] },
    );
    await startPages(dirs);
    assertEquals(eventPages("111"), ["kino"]);
    assertEquals(eventPages("222"), ["kulturhus"]);
    // Never listed anywhere: nobody's (see the report on legacy history).
    assertEquals(eventPages("999"), []);

    // 222 drops out of the snapshot; a restart still knows it.
    await Deno.writeTextFile(`${dirs.siteDir}/data/kulturhus.json`, JSON.stringify({ shows: [{ id: "223" }] }));
    await startPages(dirs);
    assertEquals(eventPages("222"), ["kulturhus"]);
  },
});

Deno.test({
  name: "DX requests are cut to the account's events",
  ...quiet,
  fn: async () => {
    await startPages(await site({ shows: [{ eventId: "111" }] }, { shows: [{ id: "222" }] }));
    const kino = ["kino" as const];
    const kh = ["kulturhus" as const];
    assertEquals(limitDxBody({ action: "seats", eventId: "111" }, kh), null);
    assertEquals(limitDxBody({ action: "seats", eventId: "222" }, kh), { action: "seats", eventId: "222" });
    assertEquals(limitDxBody({ action: "seats", eventId: "222" }, kino), null);
    assertEquals(limitDxBody({ action: "seats", eventId: "../x" }, kino), null);
    assertEquals(
      limitDxBody({ action: "scanned", eventIds: ["111", "222", "999"] }, kino),
      { action: "scanned", eventIds: ["111"] },
    );
    assertEquals(limitDxBody({ action: "scanned", eventIds: ["111"] }, kh), null);
    assertEquals(limitDxBody({ action: "scanned", eventIds: "111" }, kh), null);
    // The debug pass-through is held to the same events.
    assertEquals(limitDxBody({ debug: true, action: "seats", eventId: "111" }, kh), null);
    // No events in it: a session check.
    assertEquals(limitDxBody({ action: "status" }, kh), { action: "status" });
    assertEquals(limitDxBody({ action: "seats", eventId: "111" }, []), null);
    const both = { action: "scanned", eventIds: ["111", "222"] };
    assertEquals(limitDxBody(both, ["kino", "kulturhus"]), both);
  },
});

Deno.test({
  name: "the live feed only carries the account's events and halls",
  ...quiet,
  fn: async () => {
    await startPages(await site({ shows: [{ eventId: "111" }] }, { shows: [{ id: "222" }] }));
    const snap: {
      program: string;
      events: Record<string, unknown>;
      seats: Record<string, unknown>;
      scanned: Record<string, unknown>;
      layouts: Record<string, unknown>;
    } = {
      program: "x",
      events: { "111": { sold: 1 }, "222": { sold: 2 } },
      seats: { "111": { locationId: 5 }, "222": { locationId: 9 } },
      scanned: { "111": { scanned: 1, sold: 1 }, "222": { scanned: 2, sold: 2 } },
      layouts: { "202:5": "kino hall", "202:9": "big hall" },
    };
    const kh = limitLive(snap, ["kulturhus"]);
    assertEquals(Object.keys(kh.events), ["222"]);
    assertEquals(Object.keys(kh.seats), ["222"]);
    assertEquals(Object.keys(kh.scanned), ["222"]);
    assertEquals(kh.layouts, { "202:9": "big hall" });
    const kino = limitLive(snap, ["kino"]);
    assertEquals(Object.keys(kino.events), ["111"]);
    assertEquals(kino.layouts, { "202:5": "kino hall" });
    assertEquals(limitLive(snap, ["kino", "kulturhus"]), snap);
  },
});

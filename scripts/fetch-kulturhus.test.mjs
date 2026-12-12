// Offline tests for scripts/fetch-kulturhus.mjs.
// Run: node --test scripts/
// The HTML below copies the structure of buenkulturhus.no as of Dec 2026.

import test from "node:test";
import assert from "node:assert/strict";
import {
  LISTING_URL,
  addDays,
  buildSnapshot,
  decodeEntities,
  extractFiles,
  parseDetail,
  parseListing,
  parseListingDate,
  parseOrderPage,
  parseTicketLink,
  plainText,
  readDxEvent,
  showingDateTime,
  spansDays,
} from "./fetch-kulturhus.mjs";

const SITE = "https://www.buenkulturhus.no";

// ------------------------------------------------------------ fixtures

function listingItem({ slug, title, date, ticket, classes = "desember konsert" }) {
  return `
    <div class="item ${classes}">
      <a class="focuspoint focusthumb" href="${SITE}/forestilling/${slug}"><img src="${SITE}/bilder/forestillingsbilde/_thumbnail/${slug}.jpg" alt=""></a>
      <div class="thumbfarge">
        <div class="tittelogtid">
          <h2><a href="${SITE}/forestilling/${slug}">${title}</a></h2>
          <p class="forside-tidspunkt"><strong>${date}</strong></p>
        </div> <!-- tittelogtid slutt -->
        <a href="${ticket}" class="billettknapp" target="_blank">Kjøp billetter</a>
      </div>
    </div>`;
}

const listingPage = (items) =>
  `<html><body><div class="programliste">${items.join("\n")}</div></body></html>`;

// 2027-03-05 00:00 Oslo (CET) and 2027-03-06 00:00 Oslo.
const MAR5 = 1804201200;
const MAR6 = 1804287600;
// 2027-08-15 00:00 Oslo (CEST).
const AUG15 = 1818280800;

function showing({ dato, tid, hall, href = "#", label = "Kjøp billetter" }) {
  const place = hall
    ? `<span class="mobilbreak"><br></span><span class="skjermstrek"> - </span>${hall}`
    : `<span class="mobilbreak"><br></span>`;
  return `
    <div class="listeitem" data-dato="${dato}" data-tid="${tid}">
      <div class="arrangement-tidogsted">
        <strong><span class="dagnavn-skjerm">Fredag</span> kl. 19.00</strong>${place}
      </div>
      <div class="arrangement-billettknapp">
        <a href="${href}" target="blank">${label}</a>
      </div>
    </div> <!-- listeitem slutt -->`;
}

function detailPage({
  slug,
  title,
  showings,
  facts = { Kategori: "Familie | Revy | Ungdom", Varighet: "2 timer m/pause", Billettpris: "Ordinær 350,-  Barn 280,- inkl. avg." },
  body = "<p>Velkommen til &aring;rets revy.</p>",
  side = "",
  gallery = [`${SITE}/bilder/forestillingsbilde/_fullskjerm/${slug}.jpg`],
  videos = [],
}) {
  const factHtml = Object.entries(facts)
    .map(([k, v]) => `<div class="x clearfix"><img src="/-/img/infosymbol.png" alt=""><p><strong>${k}:</strong><br>${v}</p></div>`)
    .join("\n");
  return `<html><head>
  <meta property="og:image" content="${SITE}/bilder/forestillingsbilde/_hovedbilde/${slug}.jpg" />
  </head><body>
  <div class="fullwrapper arrangement">
    <div class="arrangementbildewrapper">
      <div class="arrangementbilde-skjerm">
        <div class="focuspoint focushoved arrangement-hovedbilde"><img src="${SITE}/bilder/forestillingsbilde/_hovedbilde/${slug}.jpg" alt=""></div>
      </div>
      <div class="arrangement-fargeboks">
        <h1>${title}</h1>
        <div class="listeutlisting clearfix">${showings.join("\n")}</div> <!-- listeutlisting slutt -->
        <div class="arrangementsymbolcontainer">${factHtml}</div>
      </div>
    </div>
    <div class="arrangement-tekstwrapper">
      <div class="arrangement-tekstcontainer clearfix">
        <div class="hoyrespalte arrangementspalter tekstmal">
          <p class="ingress">Ingress for ${title}</p>
          ${body}
        </div> <!-- hoyrespalte slutt -->
        <div class="venstrespalte arrangementspalter">
          ${side}
          <div class="ekstrafaktatopplinje"></div>
          <h2 class="ekstrafaktatittel">Bilder:</h2>
          <div class="fotogalleri">
            <ul class="clearfix">
              ${gallery.map((g) => `<li class="gjennomsiktig"><a href="${g}" class="lightbox"><img src="${g.replace("_fullskjerm", "_thumbnail")}"></a></li>`).join("")}
            </ul>
          </div>
          <div class="fotogalleri videogalleri">
            <ul class="clearfix">
              ${videos.map((v) => `<li><a href="${v}" class="lightbox videothumb"><img src="x.jpg"></a></li>`).join("")}
            </ul>
          </div>
        </div> <!-- venstrespalte slutt -->
      </div>
    </div>
  </div></body></html>`;
}

function orderPage(ids) {
  const rows = ids
    .map(
      (id) => `<tr class="show-line"><td class="date">fr. 05 mar.</td><td class="time">19:00</td>
      <td class="link "><a href="#" onclick="MyWindow=window.open ('/202/events/${id}/purchase','MyWindow'); return false;">Kjøp Billett</a></td></tr>`
    )
    .join("");
  return `<table class="ShowTable"><tr class="show-line"><td class="date"></td></tr>${rows}</table>`;
}

function dxEvent(id, begin, end, sale = { sold: 10, reserved: 1, capacity: 100, available: 89 }) {
  return {
    id: Number(id),
    title: `DX ${id}`,
    partnerId: 202,
    orderId: 0,
    freeSeating: false,
    hasTicketSale: true,
    location: "Storsal Standard- Am",
    locationName: "Storsal Standard- Am",
    begin,
    end,
    ticketSale: { ...sale, status: { statusText: "plenty available", statusId: 4 } },
    ageRating: null,
    age: null,
  };
}

/** A fake web: url → string | object | Error | number (HTTP status). */
function fakeNet(routes) {
  const calls = [];
  const resolve = (url) => {
    calls.push(url);
    if (!(url in routes)) {
      const err = new Error(`${url} → 404`);
      err.status = 404;
      throw err;
    }
    const v = routes[url];
    if (typeof v === "number") {
      const err = new Error(`${url} → ${v}`);
      err.status = v;
      throw err;
    }
    if (v instanceof Error) throw v;
    return v;
  };
  return {
    calls,
    fetchText: async (url) => resolve(url),
    fetchJson: async (url) => resolve(url),
  };
}

const quiet = { warn() {}, log() {} };
const DX = (id) => `https://api.dx.no/v3/partners/202/events/${id}`;
const ORDER = (n) => `https://checkout.ebillett.no/202/events/culture?ordre_nr=${n}`;

/** Three productions: one DX event, one DX order (two days), one free. */
function standardWeb() {
  return {
    [LISTING_URL]: listingPage([
      listingItem({ slug: "konsert", title: "Julekonsert", date: "12. des. 2026", ticket: "https://checkout.ebillett.no/202/events/90657/purchase" }),
      listingItem({ slug: "revy", title: "Revyen", date: "5. mar. - 6. mar. 2027", ticket: "https://checkout.ebillett.no/202/events/culture?ordre_nr=5110" }),
      listingItem({ slug: "bok", title: "Boklansering", date: "21. des. 2026", ticket: `${SITE}/forestilling/bok` }),
      // Same production twice: must only count once.
      listingItem({ slug: "bok", title: "Boklansering", date: "21. des. 2026", ticket: `${SITE}/forestilling/bok` }),
    ]),
    [`${SITE}/forestilling/konsert`]: detailPage({
      slug: "konsert",
      title: "Julekonsert",
      facts: { Kategori: "Konsert", Varighet: "Ca 1,5t u pause", Billettpris: "Kr 520,- / kr 425,-" },
      showings: [showing({ dato: 1797116400, tid: 72000, hall: "Storsalen", href: "https://checkout.ebillett.no/202/events/90657/purchase" })],
    }),
    [`${SITE}/forestilling/revy`]: detailPage({
      slug: "revy",
      title: "Revyen",
      showings: [
        showing({ dato: MAR5, tid: 68400, hall: "Storsalen", href: "https://checkout.ebillett.no/202/events/93961/purchase" }),
        // The page forgot this showing's link; the order page has it.
        showing({ dato: MAR6, tid: 54000, hall: "Storsalen", href: "#" }),
      ],
    }),
    [`${SITE}/forestilling/bok`]: detailPage({
      slug: "bok",
      title: "Boklansering",
      facts: { Kategori: "Boklansering", Varighet: "1 time og 30 minutter" },
      showings: [showing({ dato: 1797807600, tid: 61200, hall: "Elvesalen", href: "#", label: "Gratis" })],
    }),
    [ORDER(5110)]: orderPage(["93961", "93965"]),
    [DX(90657)]: dxEvent(90657, "2026-12-12 20:00:00", "2026-12-12 21:30:00", { sold: 174, reserved: 0, capacity: 356, available: 182 }),
    [DX(93961)]: dxEvent(93961, "2027-03-05 19:00:00", "2027-03-05 21:00:00"),
    [DX(93965)]: dxEvent(93965, "2027-03-06 15:00:00", "2027-03-06 17:00:00"),
  };
}

const NOW = new Date("2026-12-12T12:00:00Z");

// ------------------------------------------------------------ helpers

test("decodeEntities and plainText turn Buen's HTML into readable text", () => {
  assert.equal(decodeEntities("&aring;rets &Oslash;l &amp; &#229; &#xE5; &bogus;"), "årets Øl & å å &bogus;");
  assert.equal(
    plainText("<p>Linje&nbsp;1<br>Linje 2</p>\n<p>&nbsp;</p><p>Avsnitt   2</p><!-- x --><script>bad()</script>"),
    "Linje 1\nLinje 2\n\nAvsnitt 2"
  );
});

test("parseTicketLink tells events, orders and pages apart", () => {
  assert.deepEqual(parseTicketLink("https://checkout.ebillett.no/202/events/91242/purchase/setup"), {
    kind: "event",
    url: "https://checkout.ebillett.no/202/events/91242/purchase/setup",
    eventId: "91242",
  });
  assert.equal(parseTicketLink("https://checkout.ebillett.no/202/events/culture?ordre_nr=6148").orderId, "6148");
  assert.equal(parseTicketLink("https://checkout.ebillett.no/202/events/culture?foo=1&ordre_nr=7").orderId, "7");
  assert.equal(parseTicketLink(`${SITE}/forestilling/barnebuen`).kind, "page");
  assert.equal(parseTicketLink("https://checkout.ebillett.no/999/events/1/purchase").kind, "other");
  assert.equal(parseTicketLink("#").kind, "none");
  assert.equal(parseTicketLink(null).kind, "none");
});

test("showingDateTime reads Oslo midnight epochs in winter and summer", () => {
  assert.deepEqual(showingDateTime(MAR5, 68400), { date: "2027-03-05", time: "19:00" });
  assert.deepEqual(showingDateTime(AUG15, 46800), { date: "2027-08-15", time: "13:00" });
  // Barnebuen "tba": a day but no time.
  assert.deepEqual(showingDateTime(1801954800, ""), { date: "2027-02-07", time: null });
  assert.deepEqual(showingDateTime("", ""), { date: null, time: null });
});

test("parseListingDate handles one day, ranges and year changes", () => {
  assert.deepEqual(parseListingDate("12. des. 2026"), { start: "2026-12-12", end: null });
  assert.deepEqual(parseListingDate("5. mar. - 7. mar. 2027"), { start: "2027-03-05", end: "2027-03-07" });
  assert.deepEqual(parseListingDate("28. des. - 2. jan. 2027"), { start: "2026-12-28", end: "2027-01-02" });
  assert.deepEqual(parseListingDate("22. mai. 2027"), { start: "2027-05-22", end: null });
  assert.deepEqual(parseListingDate("snart"), { start: null, end: null });
});

test("spansDays only trusts multi-day DX ends that need it", () => {
  // Buenlan: Friday 18:00 to Sunday 11:00.
  assert.equal(spansDays({ date: "2027-01-15", time: "18:00" }, { date: "2027-01-17", time: "11:00" }), true);
  // Concert "ending" next day at 20:30 after a 19:00 start: a DX typo.
  assert.equal(spansDays({ date: "2027-06-04", time: "19:00" }, { date: "2027-06-05", time: "20:30" }), false);
  assert.equal(spansDays({ date: "2027-06-04", time: "19:00" }, { date: "2027-06-04", time: "20:30" }), false);
});

test("addDays crosses month and year", () => {
  assert.equal(addDays("2026-12-30", 3), "2027-01-02");
  assert.equal(addDays("2027-03-01", -1), "2027-02-28");
});

// ------------------------------------------------------------ parsers

test("parseListing reads every item once with its ticket link", () => {
  const items = parseListing(standardWeb()[LISTING_URL]);
  assert.equal(items.length, 3);
  assert.deepEqual(items.map((i) => i.slug), ["konsert", "revy", "bok"]);
  assert.equal(items[0].ticket.eventId, "90657");
  assert.equal(items[1].ticket.orderId, "5110");
  assert.equal(items[2].ticket.kind, "page");
  assert.equal(items[1].dateText, "5. mar. - 6. mar. 2027");
  assert.deepEqual(items[0].tags, ["desember", "konsert"]);
  assert.equal(items[0].thumbnail, `${SITE}/bilder/forestillingsbilde/_thumbnail/konsert.jpg`);
});

test("parseDetail reads showings, facts, text, gallery, notes, reviews, files and organiser", () => {
  const side = `
    <div class="ekstrafaktatopplinje"></div>
    <h2 class="ekstrafaktatittel">Barnebuen:</h2>
    <div class="faktainnhold"><p><strong>Kulturelle opplevelser</strong> for alle barn.</p></div>
    <h2 class="ekstrafaktatittel">Pressen mener:</h2>
    <table class="anmeldelseitems"><tr>
      <td class="forsterad"><img src="/-/img/terning_5.png"></td>
      <td class="forsterad"><a href="#"><em>«Flott.»</em><br><span class="anmkilde">– Aftenbladet</span></a></td>
    </tr></table>`;
  const html = detailPage({
    slug: "revy",
    title: "Revyen &amp; venner",
    body: `<p>Tekst med <a href="/filer/program%20revy.pdf">Programmet</a> og <a href="https://example.com/x">lenke</a>.</p>
           <p>Arrangør: Mandal Musikkforening</p>`,
    side,
    showings: [
      showing({ dato: MAR5, tid: 68400, hall: "Storsalen", href: "https://checkout.ebillett.no/202/events/93961/purchase" }),
      showing({ dato: MAR6, tid: "", hall: "", href: "#", label: "Gratis" }),
      showing({ dato: MAR6, tid: 68400, hall: "Klubbscene | U18 | Unnumerert sitteplass", href: "#" }),
    ],
    gallery: [`${SITE}/bilder/a.jpg`, `${SITE}/bilder/b.jpg`, `${SITE}/bilder/a.jpg`],
    videos: ["https://www.youtube.com/watch?v=abc"],
  });
  const d = parseDetail(html, `${SITE}/forestilling/revy`);
  assert.equal(d.title, "Revyen & venner");
  assert.equal(d.image, `${SITE}/bilder/forestillingsbilde/_hovedbilde/revy.jpg`);
  assert.equal(d.showings.length, 3);
  assert.equal(d.showings[2].hall, "Klubbscene");
  assert.deepEqual(d.showings[2].hallNotes, ["U18", "Unnumerert sitteplass"]);
  assert.deepEqual(d.showings[0].hallNotes, []);
  assert.deepEqual(
    { date: d.showings[0].date, time: d.showings[0].time, hall: d.showings[0].hall, id: d.showings[0].ticket.eventId },
    { date: "2027-03-05", time: "19:00", hall: "Storsalen", id: "93961" }
  );
  assert.deepEqual(
    { date: d.showings[1].date, time: d.showings[1].time, hall: d.showings[1].hall, kind: d.showings[1].ticket.kind, label: d.showings[1].ticketLabel },
    { date: "2027-03-06", time: null, hall: null, kind: "none", label: "Gratis" }
  );
  assert.deepEqual(d.categories, ["Familie", "Revy", "Ungdom"]);
  assert.equal(d.duration, "2 timer m/pause");
  assert.equal(d.price, "Ordinær 350,- Barn 280,- inkl. avg.");
  assert.equal(d.lead, "Ingress for Revyen & venner");
  assert.match(d.description, /^Ingress for Revyen & venner\n\nTekst med Programmet og lenke\.\n\nArrangør: Mandal Musikkforening$/);
  assert.equal(d.organizer, "Mandal Musikkforening");
  assert.deepEqual(d.files, [{ name: "Programmet", url: `${SITE}/filer/program%20revy.pdf` }]);
  assert.deepEqual(d.images, [`${SITE}/bilder/a.jpg`, `${SITE}/bilder/b.jpg`]);
  assert.deepEqual(d.videos, ["https://www.youtube.com/watch?v=abc"]);
  assert.deepEqual(d.notes, [{ title: "Barnebuen", text: "Kulturelle opplevelser for alle barn." }]);
  assert.deepEqual(d.reviews, [{ quote: "«Flott.»", source: "Aftenbladet", rating: 5 }]);
});

test("parseDetail leaves missing facts null instead of guessing", () => {
  const d = parseDetail(
    detailPage({ slug: "x", title: "X", facts: { Kategori: "Barn" }, showings: [], gallery: [] }),
    `${SITE}/forestilling/x`
  );
  assert.equal(d.duration, null);
  assert.equal(d.price, null);
  assert.equal(d.organizer, null);
  assert.deepEqual(d.files, []);
  assert.deepEqual(d.images, []);
  assert.deepEqual(d.showings, []);
});

test("extractFiles names files by link text, else by file name", () => {
  const files = extractFiles(`<a href="/filer/kart.pdf"><img src="x"></a><a href="/filer/kart.pdf">dup</a><a href="/side">side</a>`, SITE);
  assert.deepEqual(files, [{ name: "kart.pdf", url: `${SITE}/filer/kart.pdf` }]);
});

test("parseOrderPage lists each DX event once and skips template rows", () => {
  assert.deepEqual(parseOrderPage(orderPage(["1", "2", "1"])), ["1", "2"]);
  assert.deepEqual(parseOrderPage(orderPage([])), []);
});

test("readDxEvent keeps zero counts and nulls missing ones", () => {
  const dx = readDxEvent(dxEvent(1, "2027-01-15 18:00:00", "2027-01-17 11:00:00", { sold: 0, reserved: 0, capacity: 80 }));
  assert.equal(dx.sold, 0);
  assert.equal(dx.capacity, 80);
  assert.equal(dx.available, null);
  assert.equal(dx.orderId, null);
  assert.deepEqual(dx.begin, { date: "2027-01-15", time: "18:00" });
});

// ------------------------------------------------------------ whole run

test("buildSnapshot joins listing, pages, order and DX into the agreed shape", async () => {
  const net = fakeNet(standardWeb());
  const snap = await buildSnapshot({ ...net, now: NOW, log: quiet });

  assert.equal(snap.updatedAt, NOW.toISOString());
  assert.equal(snap.productions, 3);
  assert.deepEqual(
    snap.shows.map((s) => [s.id, s.slug, s.date, s.time]),
    [
      ["90657", "konsert", "2026-12-12", "20:00"],
      [null, "bok", "2026-12-21", "17:00"],
      ["93961", "revy", "2027-03-05", "19:00"],
      ["93965", "revy", "2027-03-06", "15:00"],
    ]
  );

  const [konsert, bok, revy1, revy2] = snap.shows;
  for (const s of snap.shows) {
    for (const k of ["id", "slug", "title", "date", "time", "endTime", "hall", "layout", "categories", "image", "images", "description", "organizer", "price", "duration", "url", "ticketUrl", "files", "sold", "reserved", "available", "capacity"]) {
      assert.ok(k in s, `${s.slug} lacks ${k}`);
    }
    assert.match(s.url, /^https:\/\/www\.buenkulturhus\.no\/forestilling\//);
    assert.match(s.image, /^https:\/\//);
  }

  assert.equal(konsert.endTime, "21:30");
  assert.equal(konsert.hall, "Storsalen");
  assert.equal(konsert.layout, "Storsal Standard- Am");
  assert.deepEqual([konsert.sold, konsert.reserved, konsert.available, konsert.capacity], [174, 0, 182, 356]);
  assert.equal(konsert.price, "Kr 520,- / kr 425,-");
  assert.equal(konsert.orderId, null);
  assert.equal(konsert.dxStatus, "ok");

  // Unlinked free event: kept, nothing invented.
  assert.equal(bok.free, true);
  assert.equal(bok.ticketUrl, null);
  assert.equal(bok.price, null);
  assert.deepEqual([bok.sold, bok.capacity, bok.endTime, bok.layout], [null, null, null, null]);
  assert.equal(bok.dxStatus, "none");

  // Order: the page's link and the order page's extra event.
  assert.equal(revy1.orderId, "5110");
  assert.equal(revy2.orderId, "5110");
  assert.equal(revy2.ticketUrl, "https://checkout.ebillett.no/202/events/93965/purchase");
  assert.equal(revy2.hall, "Storsalen");
  // DX time wins over the page's 15:00 placeholder; both agree here.
  assert.equal(revy2.endTime, "17:00");
  assert.deepEqual(revy2.categories, ["Familie", "Revy", "Ungdom"]);
});

test("a DX event linked twice ends up once", async () => {
  const web = standardWeb();
  web[`${SITE}/forestilling/konsert`] = detailPage({
    slug: "konsert",
    title: "Julekonsert",
    showings: [
      showing({ dato: 1797116400, tid: 72000, hall: "Storsalen", href: "https://checkout.ebillett.no/202/events/90657/purchase" }),
      showing({ dato: 1797116400, tid: 72000, hall: "Storsalen", href: "https://checkout.ebillett.no/202/events/90657/purchase" }),
    ],
  });
  const snap = await buildSnapshot({ ...fakeNet(web), now: NOW, log: quiet });
  assert.equal(snap.shows.filter((s) => s.id === "90657").length, 1);
});

test("an empty or broken listing throws so the old snapshot stays", async () => {
  await assert.rejects(
    buildSnapshot({ ...fakeNet({ [LISTING_URL]: "<html>maintenance</html>" }), now: NOW, log: quiet }),
    /no items/
  );
  await assert.rejects(buildSnapshot({ ...fakeNet({ [LISTING_URL]: 503 }), now: NOW, log: quiet }), /503/);
});

test("a failed detail page reuses the last snapshot's showings, marked stale", async () => {
  const good = await buildSnapshot({ ...fakeNet(standardWeb()), now: NOW, log: quiet });
  const web = standardWeb();
  web[`${SITE}/forestilling/revy`] = 429;
  const snap = await buildSnapshot({ ...fakeNet(web), previous: good, now: NOW, log: quiet });
  const revy = snap.shows.filter((s) => s.slug === "revy");
  assert.deepEqual(revy.map((s) => s.id), ["93961", "93965"]);
  assert.ok(revy.every((s) => s.stale));
  assert.equal(revy[0].description, good.shows.find((s) => s.id === "93961").description);
  // Counts are still refreshed from DX.
  assert.equal(revy[0].dxStatus, "ok");
});

test("a failed detail page with no history falls back to the listing", async () => {
  const web = standardWeb();
  web[`${SITE}/forestilling/konsert`] = 500;
  web[`${SITE}/forestilling/revy`] = 500;
  const snap = await buildSnapshot({ ...fakeNet(web), now: NOW, log: quiet });

  const konsert = snap.shows.filter((s) => s.slug === "konsert");
  assert.equal(konsert.length, 1);
  assert.equal(konsert[0].id, "90657");
  assert.equal(konsert[0].time, "20:00"); // from DX
  assert.equal(konsert[0].stale, true);
  assert.equal(konsert[0].description, null);
  assert.equal(konsert[0].hall, null);

  // Order production: the placeholder gives way to the order's events.
  const revy = snap.shows.filter((s) => s.slug === "revy");
  assert.deepEqual(revy.map((s) => s.id), ["93961", "93965"]);
});

test("a DX outage keeps the last known counts, a deleted event says so", async () => {
  const good = await buildSnapshot({ ...fakeNet(standardWeb()), now: NOW, log: quiet });
  const web = standardWeb();
  web[DX(90657)] = new Error("timeout");
  web[DX(93961)] = 404;
  const snap = await buildSnapshot({ ...fakeNet(web), previous: good, now: NOW, log: quiet });

  const konsert = snap.shows.find((s) => s.id === "90657");
  assert.equal(konsert.dxStatus, "error");
  assert.equal(konsert.sold, 174);
  assert.equal(konsert.stale, true);

  const gone = snap.shows.find((s) => s.id === "93961");
  assert.equal(gone.dxStatus, "gone");
  assert.equal(gone.sold, null);
});

test("history keeps past showings, drops pulled future ones and old ones", async () => {
  const previous = {
    updatedAt: "2026-12-01T00:00:00.000Z",
    shows: [
      { id: "80000", slug: "gammel", title: "Spilt i går", date: "2026-12-11", time: "19:00", sold: 50 },
      { id: "81000", slug: "idag", title: "Startet i dag", date: "2026-12-12", time: "11:00", sold: 9 },
      { id: "70000", slug: "eldgammel", title: "For lenge siden", date: "2026-07-01", time: "19:00", sold: 5 },
      { id: null, slug: "fri", title: "Gratis forrige uke", date: "2026-12-05", time: "12:00" },
      { id: "99999", slug: "avlyst", title: "Tatt av programmet", date: "2027-01-10", time: "19:00" },
    ],
  };
  const web = standardWeb();
  web[DX(80000)] = dxEvent(80000, "2026-12-11 19:00:00", "2026-12-11 21:00:00", { sold: 61, reserved: 0, capacity: 100, available: 39 });
  const snap = await buildSnapshot({ ...fakeNet(web), previous, now: NOW, log: quiet });
  const slugs = snap.shows.map((s) => s.slug);

  assert.ok(slugs.includes("gammel"));
  assert.ok(slugs.includes("idag"));
  assert.ok(slugs.includes("fri"));
  assert.ok(!slugs.includes("eldgammel"));
  assert.ok(!slugs.includes("avlyst"));
  // Yesterday's show got fresh counts from DX.
  assert.equal(snap.shows.find((s) => s.id === "80000").sold, 61);
});

test("a multi-day DX event gets an endDate", async () => {
  const web = standardWeb();
  web[DX(90657)] = dxEvent(90657, "2026-12-12 18:00:00", "2026-12-14 11:00:00");
  const snap = await buildSnapshot({ ...fakeNet(web), now: NOW, log: quiet });
  const s = snap.shows.find((x) => x.id === "90657");
  assert.equal(s.endTime, "11:00");
  assert.equal(s.endDate, "2026-12-14");
  assert.equal(s.dxEnd, "2026-12-14 11:00");
});

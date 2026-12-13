import test from "node:test";
import assert from "node:assert/strict";
import {
  program, osloDay, calendarDays, daySpans, extractSchedule,
  groupDayShows, dayTimelineLanes, groupFileShows, siblingShowsOnDay, otherShowDates,
} from "../public/js/culture-program.js";

const listing = {id: "1", title: "Concert", image: "poster.jpg", sold: 20, date: "2026-12-30", time: "16:00"};
const event = {id: "1", title: "DX", begin: "2026-12-30T16:30:00+01:00", note:"<p>Check lights</p>", sold: 0, capacity: 110, reserved: 6};

test("an exact match keeps the venue image and applies updated times and zero sales", () => {
  const rows = program([listing], [event], listing.date);
  assert.equal(rows.length, 1);
  const [s] = rows;
  assert.equal(s.title, "Concert");
  assert.equal(s.image, listing.image);
  assert.equal(s.time, "16:30");
  assert.equal(s.sold, 0);
  assert.equal(s.available, 104);
  assert.equal(s.note, "Check lights");
});
test("keep unlinked listings, drafts and private bookings separate", () => {
  const free = {...listing, id: null, slug: "free", sold: null, free: true};
  const draft = {...event, draft: true};
  const booking = {...event, id: "2", sold: null};
  const rows = program([free], [draft, booking], listing.date);
  assert.deepEqual(rows.map(r => r.mode).sort(), ["draft", "other", "stage"]);
  assert.equal(rows[0].sold, null);
});
test("a shared order only matches a unique date and time", () => {
  const page = {...listing, id: null, orderId: "8", time: "16:30"};
  const booking = {...event, orderId: 8};
  assert.equal(program([page], [booking], listing.date).length, 1);
  assert.equal(program([page], [booking,{...booking, id:"2"}], listing.date).length, 3);
});
test("the programme follows midnight in Norway and keeps overnight shows", () => {
  const day = osloDay(new Date("2026-12-30T23:30:00Z"));
  assert.equal(day, "2026-12-31");
  assert.equal(program([listing], [], day).length, 0);
  assert.equal(program([listing], [{...event,end:"2026-12-31T01:00:00+01:00"}], day).length, 1);
});

test("two performances in one room keep separate stage times and the full reservation", () => {
  const room = {
    ...event,
    end: "2026-12-30T17:30:00+01:00",
    locationBegin: "2026-12-30T08:00:00+01:00",
    locationEnd: "2026-12-30T21:00:00+01:00",
  };
  const shows = program([], [
    room,
    {...room, id:"2", begin:"2026-12-30T18:00:00+01:00", end:"2026-12-30T19:00:00+01:00"},
  ], listing.date);
  const spans = daySpans(shows, listing.date);
  assert.deepEqual(spans.map(s => [s.from, s.start, s.end, s.to]), [
    [480, 990, 1050, 1260],
    [480, 1080, 1140, 1260],
  ]);
});

test("an overnight booking appears on both days and is clipped to each day", () => {
  const shows = program([], [{...event,end:"2026-12-31T01:00:00+01:00"}], listing.date);
  const days = calendarDays(shows, listing.date);
  assert.deepEqual([...days.keys()], [listing.date, "2026-12-31"]);
  assert.equal(daySpans(shows, listing.date)[0].end, 1440);
  assert.equal(daySpans(shows, "2026-12-31")[0].start, 0);
  assert.equal(daySpans(shows, "2026-12-31")[0].end, 60);
  assert.equal(days.get("2026-12-31")[0], shows[0]);
});

test("a midnight finish adds no extra date, and today stays selectable with no events", () => {
  const shows = program([], [{...event, end:"2026-12-31T00:00:00+01:00"}], listing.date);
  const days = calendarDays(shows, "2026-12-29");
  assert.deepEqual([...days.keys()], ["2026-12-29",listing.date]);
  assert.deepEqual(days.get("2026-12-29"), []);
});

test("undated times stay on cards without inventing a slot at midnight", () => {
  const shows = program([{...listing,time:null}], [], listing.date);
  assert.equal(calendarDays(shows, listing.date).get(listing.date).length, 1);
  assert.deepEqual(daySpans(shows, listing.date), []);
});

test("extractSchedule parses 4-digit kjøreplan notes and expands daySpans", () => {
  const note = [
    "Husets:  Benjamin Hinderaker",
    "Vert Lene",
    "",
    "Kjøreplan (sendt Inger Lise 3.12)",
    "1430 Get-in lokal tech",
    "1530 Get-in artist",
    "1530-1700 Artists teknikere og lokal tech bygger risere sammen",
    "1700-1800 Lydprøve",
    "1800 Middag/fri",
    "1930 Doors",
    "2000 Konsert",
    "2130 Konsert slutt",
    "2230 Curfew",
  ].join("\n");
  const shows = program([], [{
    ...event,
    begin: "2026-12-12T20:00:00+01:00",
    end: "2026-12-12T21:30:00+01:00",
    note,
  }], "2026-12-12");
  const [show] = shows;
  assert.deepEqual(show.schedule.map(i => [i.when, i.kind, i.label]), [
    ["14:30", "tech", "Get-in lokal tech"],
    ["15:30", "tech", "Get-in artist"],
    ["15:30–17:00", "tech", "Artists teknikere og lokal tech bygger risere sammen"],
    ["17:00–18:00", "tech", "Lydprøve"],
    ["18:00", "plan", "Middag/fri"],
    ["19:30", "doors", "Doors"],
    ["20:00", "show", "Konsert"],
    ["21:30", "show", "Konsert slutt"],
    ["22:30", "out", "Curfew"],
  ]);
  const [span] = daySpans(shows, "2026-12-12");
  assert.equal(span.from, 14 * 60 + 30);
  assert.equal(span.start, 20 * 60);
  assert.equal(span.end, 21 * 60 + 30);
  assert.equal(span.to, 22 * 60 + 30);
});

test("extractSchedule parses dots, colons, ranges, tabs, kl. labels and relative times", () => {
  const dot = extractSchedule({
    date: "2026-12-12",
    time: "13:00",
    note: "11.00 Get in Buen kulturhus\n12.00 Lydprøve\n13.00 Show 45min\n15.30 Get out",
  });
  assert.deepEqual(dot.map(i => [i.when, i.kind]), [
    ["11:00", "tech"], ["12:00", "tech"], ["13:00", "show"], ["15:30", "out"],
  ]);

  const colon = extractSchedule({
    date: "2026-12-12",
    time: "13:00",
    note: "12:30-12:55, Registrering og noe enkelt å spise\n13:15 – 14:15 korte leverandørpresentasjoner\nTid\tProgram\n08:45\tAlle guider ankommer",
  });
  assert.deepEqual(colon.map(i => [i.when, i.label]), [
    ["08:45", "Alle guider ankommer"],
    ["12:30–12:55", "Registrering og noe enkelt å spise"],
    ["13:15–14:15", "korte leverandørpresentasjoner"],
  ]);

  const labelFirst = extractSchedule({
    date: "2026-12-12",
    time: "19:00",
    note: "Sirkus A: kl.1450-1550\nGet in for koret kl. 16\nLydsjekk kl. 16.30-18.00\nKonsert 1 kl 19.00-20.30",
  });
  assert.deepEqual(labelFirst.map(i => [i.when, i.label]), [
    ["14:50–15:50", "Sirkus A"],
    ["16:00", "Get in for koret"],
    ["16:30–18:00", "Lydsjekk"],
    ["19:00–20:30", "Konsert 1"],
  ]);

  const relative = extractSchedule({
    date: "2026-12-12",
    time: "19:00",
    note: "Get-in 2 timer før showstart\nLydsjekk minimum 30 min før showstart.\nInnslipp minimum 15 minutter før showstart.",
  });
  assert.deepEqual(relative.map(i => [i.when, i.kind, i.label]), [
    ["17:00", "tech", "Get-in"],
    ["18:30", "tech", "Lydsjekk"],
    ["18:45", "doors", "Innslipp"],
  ]);
});

test("extractSchedule filters weekday-scoped multi-day lines and ignores non-times", () => {
  const multiNote = [
    "Mandag – Torsdag: Inn fra 15.00 Rydd 21.00 Ut 21.30(tor 22.00)",
    "Fredag: Inn 13.00 Show 19.00 - 21.20 Rydd 21.30 Ut 22.00",
    "Lørdag: Inn 11.00 Show 15.00 - 17.20 + 18.00 - 20.20 Rydd kl 20.30 Ut 21.00",
    "Kontakt: 922 03 785 / +4791731960",
    "org.nr. 937090056 PROSJEKTNR: 21691137",
    "Dato: 18.11.26 · Rad 12, sete 10 · 40 stk · Fredelig Jul 2026",
  ].join("\n");

  // 2026-12-11 is Friday, 2026-12-12 is Saturday
  const fri = extractSchedule({ date: "2026-12-11", time: "19:00", note: multiNote });
  assert.deepEqual(fri.map(i => [i.when, i.label]), [
    ["13:00", "Inn"],
    ["19:00–21:20", "Show"],
    ["21:30", "Rydd"],
    ["22:00", "Ut"],
  ]);

  const sat = extractSchedule({ date: "2026-12-12", time: "15:00", note: multiNote });
  assert.deepEqual(sat.map(i => [i.when, i.label]), [
    ["11:00", "Inn"],
    ["15:00–17:20", "Show"],
    ["18:00–20:20", "Show"],
    ["20:30", "Rydd"],
    ["21:00", "Ut"],
  ]);
});

test("groupDayShows combines multiple same-day performances and deduplicates schedule and files", () => {
  const sharedNote = "14:00 Lydprøve\n15:30 Innslipp\n16:00 Show 1\n18:00 Show 2";
  const a = {
    id: "92880", slug: "danseglede", orderId: "6148", title: "Danseglede: La vie en rose",
    hall: "Storsalen", date: "2026-12-13", time: "16:00", endTime: "17:00",
    sold: 347, reserved: 0, capacity: 356,
  };
  const b = {
    ...a, id: "92881", time: "18:00", endTime: "19:00", sold: 337, reserved: 6, capacity: 356,
  };
  const dxA = {
    id: "92880", orderId: 6148, title: "Danseglede", begin: "2026-12-13T16:00:00+01:00", end: "2026-12-13T17:00:00+01:00",
    locationBegin: "2026-12-13T11:00:00+01:00", locationEnd: "2026-12-13T21:00:00+01:00",
    sold: 347, reserved: 0, capacity: 356, note: sharedNote,
    files: [{ name: "Rider.pdf", key: "92880/77", size: 12000 }],
  };
  const dxB = {
    ...dxA, id: "92881", begin: "2026-12-13T18:00:00+01:00", end: "2026-12-13T19:00:00+01:00",
    sold: 337, reserved: 6,
    files: [{ name: "Rider.pdf", key: "92881/77", size: 12000 }],
  };
  const other = {
    id: "93000", slug: "other-show", title: "Jazzkveld", hall: "Klubbscene",
    date: "2026-12-13", time: "20:00", endTime: "21:30", sold: 40, capacity: 120,
  };
  const shows = program([a, b, other], [dxA, dxB], "2026-12-13");
  const groups = groupDayShows(shows, Date.parse("2026-12-13T17:15:00+01:00"));
  assert.equal(groups.length, 2);
  const dance = groups[0];
  assert.equal(dance.isMulti, true);
  assert.equal(dance.shows.length, 2);
  // At 17:15, 16:00 has finished so primary picks the upcoming 18:00 showing.
  assert.equal(dance.primary.id, "92881");
  assert.equal(dance.sold, 684);
  assert.equal(dance.reserved, 6);
  assert.equal(dance.capacity, 712);
  assert.equal(dance.available, 22);
  assert.equal(dance.files.length, 1);
  assert.equal(dance.schedule.length, 4);

  // Timeline puts both blocks on ONE lane.
  const lanes = dayTimelineLanes(shows, "2026-12-13", Date.parse("2026-12-13T17:15:00+01:00"));
  assert.equal(lanes.length, 2);
  assert.equal(lanes[0].blocks.length, 2);
  assert.deepEqual(lanes[0].blocks.map(bl => [bl.start, bl.end]), [[960, 1020], [1080, 1140]]);
  assert.equal(lanes[0].from, 660);
  assert.equal(lanes[0].to, 1260);
  assert.equal(lanes[0].schedule.length, 4);

  // File groups deduplicate order attachments across performances.
  const fileGroups = groupFileShows(shows);
  assert.equal(fileGroups.length, 1);
  assert.equal(fileGroups[0].files.length, 1);
  assert.equal(fileGroups[0].shows.length, 2);

  // Siblings & other dates.
  const nextDay = { ...a, id: "92882", date: "2026-12-14", time: "17:00", endTime: "18:00" };
  const all = program([a, b, nextDay, other], [dxA, dxB], "2026-12-13");
  assert.equal(siblingShowsOnDay(all[0], all).length, 2);
  assert.deepEqual(otherShowDates(all[0], all).map(d => d.date), ["2026-12-14"]);
});

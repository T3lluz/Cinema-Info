import test from "node:test";
import assert from "node:assert/strict";
import { program, osloDay, calendarDays, daySpans } from "../public/js/culture-program.js";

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

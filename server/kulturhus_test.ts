import { assert, assertEquals } from "jsr:@std/assert@1";
import { readCalendar, safePreviewMime } from "./kulturhus.ts";

Deno.test("calendar keeps staff details and only serves files from the venue's orders", async () => {
  const event = {
    id: 50,
    partnerId: 202,
    cinema: false,
    title: "Concert",
    begin: "2027-01-02T19:00:00+01:00",
    ticketSales: [{ sold: 12, reserved: 4, capacity: 30 }],
    order: {
      accountNumber: "never send",
      note: "Check lights",
      attachments: {
        6: { id: 7, name: "List.pdf", url: "/storage/file/123" },
        8: { id: 9, name: "Unknown", url: "https://other.test/" },
      },
      resourceBookings: [{ id: 1, eventId: 50, text: "Mic", price: 100 }, {
        id: 2,
        eventId: 51,
      }],
    },
    resourceBookings: [{ id: 1, eventId: 50, text: "Mic", price: 100 }],
  };
  const pages: number[] = [];
  const result = await readCalendar("2027-01-01", async (page) => {
    pages.push(page);
    const past = { ...event, begin: "2026-10-01", id: 15 };
    return {
      lastPage: 4,
      data: page === 4
        ? [event, { ...event, id: 51, cinema: true }, {
          ...event,
          id: 52,
          partnerId: 203,
        }]
        : [past],
    };
  });
  assertEquals(pages, [1, 4, 3]);
  assertEquals(result.shows.length, 1);
  const [show] = result.shows;
  assertEquals(show.sold, 12);
  assertEquals(show.orderNote, "Check lights");
  assertEquals(show.bookings.length, 1);
  assertEquals(show.files.map((f) => f.key), ["50/7"]);
  assertEquals(result.downloads.size, 1);
  assert(
    !/accountNumber|storage\/file|price|never send/.test(JSON.stringify(show)),
  );
});

Deno.test("a room booking without a ticket sale has unknown counts", async () => {
  const result = await readCalendar(
    "2027-01-01",
    async () => ({
      lastPage: 1,
      data: [
        {
          id: 1,
          cinema: false,
          partnerId: 202,
          begin: "2027-01-01",
          draft: true,
        },
      ],
    }),
  );
  assertEquals(result.shows[0].draft, true);
  assertEquals(result.shows[0].sold, null);
});

Deno.test("safePreviewMime allows safe previews and refuses HTML or scripts", () => {
  assertEquals(safePreviewMime("Rider.pdf"), "application/pdf");
  assertEquals(safePreviewMime("Kjøreplan.PNG"), "image/png");
  assertEquals(safePreviewMime("IMG_0429.heic"), "image/heic");
  assertEquals(
    safePreviewMime("Rider.docx"),
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  );
  assertEquals(safePreviewMime("notes.txt"), "text/plain; charset=utf-8");
  assertEquals(safePreviewMime("page.html", "text/html"), null);
  assertEquals(safePreviewMime("app.js", "application/javascript"), null);
  assertEquals(safePreviewMime("unknown.bin", "application/octet-stream"), null);
});

Deno.test("order-level bookings only attach to events on matching dates", async () => {
  const result = await readCalendar(
    "2027-01-01",
    async () => ({
      lastPage: 1,
      data: [{
        id: 70,
        partnerId: 202,
        cinema: false,
        title: "Multi-day",
        begin: "2027-01-05T19:00:00+01:00",
        end: "2027-01-05T21:00:00+01:00",
        order: {
          ourContactName: "Lene",
          resourceBookings: [
            { id: 1, text: "Same day", begin: "2027-01-05T14:00:00+01:00", end: "2027-01-05T22:00:00+01:00" },
            { id: 2, text: "Other day", begin: "2027-01-08T14:00:00+01:00", end: "2027-01-08T22:00:00+01:00" },
          ],
        },
      }],
    }),
  );
  assertEquals(result.shows[0].ourContact, "Lene");
  assertEquals(result.shows[0].bookings.map((b) => b.text), ["Same day"]);
});

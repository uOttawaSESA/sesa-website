import { createTestDb, publicCaller, SEED_EVENT_IDS } from "@repo/api/test/helpers";
import { events, eventsI18n } from "@repo/db/schema";
import { and, eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";

const t = await createTestDb();
afterAll(() => t.close());
const caller = publicCaller(t.db);

describe("event.getAll", () => {
    it("returns events in the requested locale", async () => {
        for (const locale of ["en", "fr"] as const) {
            const [expected] = await t.db
                .select()
                .from(eventsI18n)
                .where(
                    and(eq(eventsI18n.eventId, SEED_EVENT_IDS.live), eq(eventsI18n.locale, locale)),
                );
            const event = (await caller.event.getAll({ locale })).find(
                e => e.id === SEED_EVENT_IDS.live,
            );
            expect(event?.title).toBe(expected?.title);
            expect(event?.description).toBe(expected?.description);
        }
    });

    it("returns each event once", async () => {
        const ids = (await caller.event.getAll({ locale: "en" })).map(e => e.id);
        expect(new Set(ids).size).toBe(ids.length);
    });

    it("sorts by start time, newest first", async () => {
        const rows = await caller.event.getAll({ locale: "en" });
        const times = rows.map(e => e.startTime.getTime());
        expect(times.length).toBeGreaterThan(1);
        expect(times).toEqual(times.toSorted((a, b) => b - a));
    });

    it("leaves out events with no translation for the locale", async () => {
        const [event] = await t.db
            .insert(events)
            .values({
                startTime: new Date("2026-01-01T17:00:00Z"),
                endTime: new Date("2026-01-01T18:00:00Z"),
                announceAt: new Date("2025-12-01T00:00:00Z"),
                type: "social",
                location: "CRX C140",
                imageUrl: "",
                detailsUrl: "https://example.com/event",
            })
            .returning();
        if (!event) throw new Error("insert returned nothing");
        await t.db.insert(eventsI18n).values({
            eventId: event.id,
            locale: "en",
            title: "English only",
            description: "",
            imageAlt: "",
        });

        const ids = async (locale: "en" | "fr") =>
            (await caller.event.getAll({ locale })).map(e => e.id);
        await expect(ids("en")).resolves.toContain(event.id);
        await expect(ids("fr")).resolves.not.toContain(event.id);
    });
});

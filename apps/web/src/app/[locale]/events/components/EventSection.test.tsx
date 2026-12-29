import type { LocalizedEvent } from "@repo/db/types";
import { screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type ApiMocks, renderPage } from "@/test/render";
import en from "../../../../../i18n/en.json";
import EventSection from "./EventSection";

const t = en.events;

/** Noon in Toronto */
const NOW = new Date("2026-03-10T16:00:00Z");
const HOUR = 60 * 60 * 1000;

// Faking timers too would stall user events and queries
beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"], now: NOW }));
afterEach(() => void vi.useRealTimers());

const event = (title: string, hoursFromNow: number, type = "workshop"): LocalizedEvent => ({
    id: title,
    title,
    type,
    startTime: new Date(NOW.getTime() + hoursFromNow * HOUR),
    endTime: new Date(NOW.getTime() + (hoursFromNow + 1) * HOUR),
    createdAt: NOW,
    updatedAt: NOW,
    description: "Description",
    location: "STEM 117",
    imageUrl: "/event.png",
    imageAlt: "",
    detailsUrl: "https://example.com",
    registrationUrl: null,
});

const renderEvents = (events: LocalizedEvent[]) =>
    renderPage(<EventSection />, { api: { event: { getAll: () => events } } });

/** The titles of the events on the current page */
const shown = () => screen.queryAllByRole("heading", { level: 3 }).map(h => h.textContent);

type User = ReturnType<typeof renderPage>["user"];
const pickTime = (user: User, name: string) => user.click(screen.getByRole("button", { name }));
const pickType = async (user: User, name: string) => {
    await user.click(screen.getByRole("combobox"));
    await user.click(await screen.findByRole("option", { name }));
};
const nextPage = (user: User) =>
    user.click(screen.getByRole("link", { name: en.resources.pagination_aria_next }));

describe("EventSection", () => {
    describe("states", () => {
        it("shows an error when events fail to load", async () => {
            renderPage(<EventSection />, {
                api: {
                    event: {
                        getAll: () => {
                            throw new Error("Database is down");
                        },
                    },
                },
            });
            expect(await screen.findByText(t.query_state.error)).toBeVisible();
        });

        it("shows a message when there are no events", async () => {
            renderEvents([]);
            expect(await screen.findByText(t.query_state.no_results)).toBeVisible();
        });
    });

    it("requests events in the current locale", async () => {
        const getAll = vi.fn<NonNullable<NonNullable<ApiMocks["event"]>["getAll"]>>(() => []);
        renderPage(<EventSection />, { locale: "fr", api: { event: { getAll } } });
        await vi.waitFor(() =>
            expect(getAll).toHaveBeenCalledWith(expect.objectContaining({ locale: "fr" })),
        );
    });

    describe("filters", () => {
        // Few enough to fit on one page. "Today" includes events earlier and later in the day
        const events = [
            event("Next week", 7 * 24, "social"),
            event("Tonight", 6),
            event("This morning", -3, "social"),
        ];

        it("filters by time", async () => {
            const { user } = renderEvents(events);
            await screen.findByText("Next week");

            await pickTime(user, t.time_filter_past);
            expect(shown()).toEqual(["This morning"]);
            await pickTime(user, t.time_filter_today);
            expect(shown()).toEqual(["Tonight", "This morning"]);
            await pickTime(user, t.time_filter_upcoming);
            expect(shown()).toEqual(["Next week", "Tonight"]);
            await pickTime(user, t.time_filter_all);
            expect(shown()).toEqual(["Next week", "Tonight", "This morning"]);
        });

        it("filters by type", async () => {
            const { user } = renderEvents(events);
            await screen.findByText("Next week");

            await pickType(user, t.event_type.social);
            expect(shown()).toEqual(["Next week", "This morning"]);
            await pickType(user, t.event_type.all);
            expect(shown()).toEqual(["Next week", "Tonight", "This morning"]);
        });
    });

    describe("pagination", () => {
        const events = Array.from({ length: 7 }, (_, i) => event(`Event ${i + 1}`, 100 - i));

        it("splits events across pages", async () => {
            const { user } = renderEvents(events);
            await screen.findByText("Event 1");
            const seen = shown();
            expect(seen.length).toBeLessThan(events.length);

            while (seen.length < events.length) {
                await nextPage(user);
                expect(shown()).not.toEqual([]);
                seen.push(...shown());
            }
            expect(seen).toEqual(events.map(e => e.title));
        });

        it("goes back to the first page when a filter changes", async () => {
            const { user } = renderEvents(events);
            await screen.findByText("Event 1");
            const firstPage = shown();

            await nextPage(user);
            expect(shown()).not.toEqual(firstPage);
            await pickTime(user, t.time_filter_upcoming);
            expect(shown()).toEqual(firstPage);

            await nextPage(user);
            expect(shown()).not.toEqual(firstPage);
            await pickType(user, t.event_type.workshop);
            expect(shown()).toEqual(firstPage);
        });
    });
});

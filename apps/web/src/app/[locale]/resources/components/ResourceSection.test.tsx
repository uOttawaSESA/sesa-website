import { screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderPage } from "@/test/render";
import type { RouterInputs, RouterOutputs } from "@/trpc/react";
import en from "../../../../../i18n/en.json";
import ResourceSection from "./ResourceSection";

const t = en.resources;

type CursorPageInput = RouterInputs["resource"]["getCursorPage"];
type CursorPage = RouterOutputs["resource"]["getCursorPage"];

const resource = (title: string): CursorPage["data"][number] => ({
    id: title,
    title,
    source: "https://example.com",
    tier: "S",
    locale: ["en"],
    accessibility: [],
    category: "academic",
    course: "CSI 2110",
    pricing: "free",
    format: "website",
    createdAt: new Date(0),
    updatedAt: new Date(0),
    deletedAt: null,
});

const getCursorPage = vi.fn<(input: CursorPageInput) => CursorPage | Promise<CursorPage>>();
beforeEach(() => {
    getCursorPage.mockReset();
    getCursorPage.mockReturnValue({
        data: [resource("Algorithms")],
        prevCursor: null,
        nextCursor: null,
    });
});

/** Render the page at the given query string and wait for the first results */
const renderResources = async (search = "") => {
    const page = renderPage(<ResourceSection />, {
        search,
        api: {
            resource: { getCursorPage, getUniqueCourses: () => ["SEG 2105", "CSI 2110"] },
        },
    });
    await screen.findByText("Algorithms");
    return page;
};
type User = Awaited<ReturnType<typeof renderResources>>["user"];

/** The latest request, with only the filters that are set */
const lastRequest = () => {
    const input = getCursorPage.mock.lastCall?.[0];
    const filters = Object.entries(input?.filters ?? {}).filter(([, value]) => value != null);
    return { ...input, filters: Object.fromEntries(filters) };
};

const openFilters = (user: User) =>
    user.click(screen.getByRole("button", { name: new RegExp(`^${t.filter_label}`) }));
/** Open the dropdown currently showing `current` and pick `option` */
const pick = async (user: User, current: string, option: string) => {
    const dropdown = screen.getAllByRole("combobox").find(c => c.textContent?.includes(current));
    if (!dropdown) throw new Error(`No dropdown shows "${current}"`);
    await user.click(dropdown);
    await user.click(await screen.findByRole("option", { name: option }));
};

const CC = "closed captions [cc]";
const SCREEN_READER = "screen reader compatible";

describe("ResourceSection", () => {
    it("reads filters, sort and search from the URL", async () => {
        const { user } = await renderResources(
            "?course=CSI+2110&category=academic&format=video&locale=fr&tier=A&sort=tier_desc&search=graphs",
        );
        expect(lastRequest()).toMatchObject({
            search: "graphs",
            filters: {
                course: "CSI 2110",
                category: "academic",
                format: "video",
                locale: "fr",
                tier: 1,
            },
            sort: "tier_desc",
        });

        expect(screen.getByRole("textbox")).toHaveValue("graphs");
        await openFilters(user);
        const values = screen.getAllByRole("combobox").map(c => c.textContent);
        expect(values).toEqual(
            expect.arrayContaining([
                "CSI 2110",
                t.filter_academic,
                t.filter_video,
                t.filter_french,
                t.filter_tier_a,
            ]),
        );
    });

    it("ignores an invalid tier in the URL", async () => {
        await renderResources("?tier=Z");
        expect(lastRequest().filters).toEqual({});
    });

    it.each([
        [t.filter_placeholder_course, "SEG 2105", { course: "SEG 2105" }, { course: "SEG 2105" }],
        [
            t.filter_placeholder_category,
            t.filter_career,
            { category: "career" },
            { category: "career" },
        ],
        [t.filter_placeholder_format, t.filter_blog, { format: "blog" }, { format: "blog" }],
        [t.filter_placeholder_language, t.filter_french, { locale: "fr" }, { locale: "fr" }],
        // The URL has the letter, the request has the number
        [t.filter_placeholder_tier, t.filter_tier_s, { tier: "S" }, { tier: 0 }],
    ])("%s updates the URL and the results", async (placeholder, option, params, filters) => {
        const { user, searchParams } = await renderResources();
        await openFilters(user);
        await pick(user, placeholder, option);

        await waitFor(() => expect(searchParams()).toMatchObject(params));
        await waitFor(() => expect(lastRequest().filters).toEqual(filters));
    });

    it("keeps the sort in the URL", async () => {
        const { user, searchParams } = await renderResources("?format=video");
        await user.click(screen.getByRole("button", { name: new RegExp(t.sort_label) }));
        await pick(user, t.sort_created_desc, t.sort_alphabetical_asc);

        await waitFor(() =>
            expect(searchParams()).toEqual({ format: "video", sort: "alphabetical_asc" }),
        );
        await waitFor(() =>
            expect(lastRequest()).toMatchObject({
                filters: { format: "video" },
                sort: "alphabetical_asc",
            }),
        );
    });

    it("keeps the search in the URL, waiting until typing stops", async () => {
        const { user, searchParams } = await renderResources();
        await user.type(screen.getByRole("textbox"), "graphs");
        await waitFor(() => expect(searchParams()).toMatchObject({ search: "graphs" }));
        await waitFor(() => expect(lastRequest().search).toBe("graphs"));
        // Not one request per letter
        expect(getCursorPage.mock.calls.length).toBeLessThan("graphs".length);

        await user.clear(screen.getByRole("textbox"));
        await waitFor(() => expect(searchParams()).not.toHaveProperty("search"));
    });

    it("clears every filter but keeps the search", async () => {
        const { user, searchParams } = await renderResources(
            "?search=graphs&format=video&tier=A&locale=fr",
        );
        await user.click(screen.getByRole("button", { name: t.clear_filters }));

        await waitFor(() => expect(searchParams()).toEqual({ search: "graphs" }));
        await waitFor(() => expect(lastRequest().filters).toEqual({}));
    });

    it("clears the accessibility filter while the menu is open", async () => {
        const { user, searchParams } = await renderResources(
            `?format=video&accessibility=${encodeURIComponent(CC)}`,
        );
        await openFilters(user);
        await user.click(screen.getByText(t.clear_filters));
        await waitFor(() => expect(searchParams()).toEqual({}));
    });

    describe.each([
        ["desktop", 1024],
        ["mobile", 500],
    ])("accessibility filter on %s", (_, width) => {
        beforeEach(() => void vi.stubGlobal("innerWidth", width));
        afterEach(() => void vi.unstubAllGlobals());

        /** Toggle an option. The dropdown stays open between calls */
        const toggle = async (user: User, name: string) =>
            user.click(await screen.findByRole("option", { name: new RegExp(`^${name}`) }));
        const openAccessibility = async (user: User) => {
            await openFilters(user);
            await user.click(screen.getByRole("combobox", { name: /^Multi-select/ }));
        };

        it("updates the URL and the results", async () => {
            const { user, searchParams } = await renderResources("?format=video");
            await openAccessibility(user);

            await toggle(user, t.filter_accessibility_cc);
            await waitFor(() =>
                expect(searchParams()).toMatchObject({ format: "video", accessibility: CC }),
            );
            await waitFor(() =>
                expect(lastRequest().filters).toEqual({ format: "video", accessibility: [CC] }),
            );

            await toggle(user, t.filter_accessibility_cc);
            await waitFor(() => expect(searchParams()).not.toHaveProperty("accessibility"));
            await waitFor(() => expect(lastRequest().filters).toEqual({ format: "video" }));
        });

        it("adds to the options in the URL", async () => {
            const { user } = await renderResources(`?accessibility=${encodeURIComponent(CC)}`);
            expect(lastRequest().filters).toEqual({ accessibility: [CC] });

            await openAccessibility(user);
            await toggle(user, t.filter_accessibility_screenreader);
            await waitFor(() =>
                expect(lastRequest().filters.accessibility).toEqual(
                    expect.arrayContaining([CC, SCREEN_READER]),
                ),
            );
        });
    });

    it("filters by a card's course when its badge is clicked", async () => {
        const { user, searchParams } = await renderResources("?format=website");
        await user.click(screen.getByText("CSI 2110"));
        await waitFor(() =>
            expect(searchParams()).toEqual({ format: "website", course: "CSI 2110" }),
        );
    });

    it("loads more with the cursor from the previous page", async () => {
        const cursor = { id: "00000000-0000-4000-8000-000000000001", value: "2026-01-01" };
        getCursorPage.mockImplementation(input =>
            input.cursor
                ? { data: [resource("Compilers")], prevCursor: input.cursor, nextCursor: null }
                : { data: [resource("Algorithms")], prevCursor: null, nextCursor: cursor },
        );
        const { user } = await renderResources();
        await user.click(screen.getByRole("button", { name: t.load_more }));

        expect(await screen.findByText("Compilers")).toBeVisible();
        expect(screen.getByText("Algorithms")).toBeVisible();
        expect(lastRequest().cursor).toEqual(cursor);
        expect(screen.queryByRole("button", { name: t.load_more })).not.toBeInTheDocument();
    });

    it("shows a message when nothing matches", async () => {
        getCursorPage.mockReturnValue({ data: [], prevCursor: null, nextCursor: null });
        renderPage(<ResourceSection />, {
            api: { resource: { getCursorPage, getUniqueCourses: () => [] } },
        });
        expect(await screen.findByText(t.query_state.no_results)).toBeVisible();
    });

    it("shows an error when resources fail to load", async () => {
        getCursorPage.mockRejectedValue(new Error("Database is down"));
        renderPage(<ResourceSection />, {
            api: { resource: { getCursorPage, getUniqueCourses: () => [] } },
        });
        expect(await screen.findByText(t.query_state.error, { exact: false })).toBeVisible();
    });
});

import type { ResourceFilters, ResourceSorts } from "@repo/api/routers/resource";
import { createTestDb, publicCaller, SEED_RESOURCES } from "@repo/api/test/helpers";
import { resources } from "@repo/db/schema";
import type { MappedResource, NewResource } from "@repo/db/types";
import { type SQL, sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";

const t = await createTestDb();
afterAll(() => t.close());
const caller = publicCaller(t.db);

/** Enough resources to fill several pages, whatever the page size */
const SEVERAL_PAGES = 40;

/**
 * Insert resources with defaults for the fields a test doesn't care about. `category` is required:
 * tests give their rows one of their own and filter by it, so they only see those rows
 */
const insertResources = (
    rows: Array<
        Partial<Omit<NewResource, "createdAt" | "updatedAt">> & {
            category: string;
            createdAt?: Date | SQL;
            updatedAt?: Date | SQL;
        }
    >,
) =>
    t.db
        .insert(resources)
        .values(
            rows.map((row, i) => ({
                title: `Resource ${i}`,
                source: "https://example.com",
                tier: 0,
                locale: ["en"],
                accessibility: [],
                course: null,
                pricing: "free",
                format: "website",
                ...row,
            })),
        )
        .returning();

const titles = (rows: MappedResource[]) => rows.map(r => r.title);

/** Follow the cursor until it runs out, returning each page */
const allCursorPages = async (sort: ResourceSorts, filters: ResourceFilters) => {
    const pages: MappedResource[][] = [];
    let cursor: Awaited<ReturnType<typeof caller.resource.getCursorPage>>["nextCursor"] = null;
    do {
        const page = await caller.resource.getCursorPage({ cursor, search: null, filters, sort });
        pages.push(page.data);
        cursor = page.nextCursor;
        // A broken cursor could repeat pages forever
        if (pages.length > SEVERAL_PAGES) throw new Error("Pagination did not end");
    } while (cursor);
    return pages;
};

describe("resource.get", () => {
    it("returns the resource with its tier as a letter", async () => {
        const { id, title } = SEED_RESOURCES.video;
        await expect(caller.resource.get({ id })).resolves.toMatchObject({ id, title, tier: "A" });
    });

    it("returns nothing for an unknown id", async () => {
        await expect(
            caller.resource.get({ id: "00000000-0000-4000-8000-000000000000" }),
        ).resolves.toBeFalsy();
    });
});

describe("resource.getAll", () => {
    it("returns resources in every language with tiers as letters", async () => {
        const rows = await caller.resource.getAll({ locale: "en" });
        const { textbook, video, website } = SEED_RESOURCES;
        for (const [{ id }, tier] of [
            [textbook, "S"],
            [video, "A"],
            [website, "B"],
        ] as const)
            expect(rows.find(r => r.id === id)).toMatchObject({ tier });
    });
});

describe("filters and search", async () => {
    const category = "test-filters";
    await insertResources([
        {
            category,
            title: "Algebra notes",
            course: "MAT 1341",
            format: "textbook",
            tier: 0,
            locale: ["en"],
            accessibility: ["screen reader compatible"],
        },
        {
            category,
            title: "Vidéo d'algèbre",
            course: "MAT 1741",
            format: "video",
            tier: 1,
            locale: ["fr"],
            accessibility: ["closed captions [cc]"],
        },
        {
            category,
            title: "Compilers",
            course: "CSI 3120",
            format: "video",
            tier: 2,
            locale: ["en", "fr"],
            accessibility: ["closed captions [cc]", "screen reader compatible"],
        },
        { category, title: "Interview prep", format: "blog", tier: 2 },
    ]);

    const cases: Array<{
        name: string;
        filters?: ResourceFilters;
        search?: string;
        expected: string[];
    }> = [
        {
            name: "category",
            expected: ["Algebra notes", "Compilers", "Interview prep", "Vidéo d'algèbre"],
        },
        { name: "course", filters: { course: "CSI 3120" }, expected: ["Compilers"] },
        {
            name: "format",
            filters: { format: "video" },
            expected: ["Compilers", "Vidéo d'algèbre"],
        },
        { name: "tier", filters: { tier: 2 }, expected: ["Compilers", "Interview prep"] },
        // S tier is 0, so it must not be treated as "no filter"
        { name: "S tier", filters: { tier: 0 }, expected: ["Algebra notes"] },
        { name: "locale", filters: { locale: "fr" }, expected: ["Compilers", "Vidéo d'algèbre"] },
        {
            name: "one accessibility feature",
            filters: { accessibility: ["closed captions [cc]"] },
            expected: ["Compilers", "Vidéo d'algèbre"],
        },
        {
            name: "every accessibility feature given",
            filters: { accessibility: ["closed captions [cc]", "screen reader compatible"] },
            expected: ["Compilers"],
        },
        {
            name: "an empty accessibility list (no filter)",
            filters: { accessibility: [] },
            expected: ["Algebra notes", "Compilers", "Interview prep", "Vidéo d'algèbre"],
        },
        {
            name: "several filters together",
            filters: { format: "video", locale: "en" },
            expected: ["Compilers"],
        },
        { name: "search by title, ignoring case", search: "ALGEBRA", expected: ["Algebra notes"] },
        {
            name: "search by course",
            search: "mat 1",
            expected: ["Algebra notes", "Vidéo d'algèbre"],
        },
        {
            name: "search and a filter together",
            search: "mat 1",
            filters: { format: "video" },
            expected: ["Vidéo d'algèbre"],
        },
        { name: "search with no matches", search: "no such resource", expected: [] },
    ];

    it.each(cases)("filters by $name", async ({ filters, search = null, expected }) => {
        const input = {
            search,
            filters: { category, ...filters },
            sort: "alphabetical_asc",
        } as const;

        const cursorPage = await caller.resource.getCursorPage(input);
        const offsetPage = await caller.resource.getOffsetPage({ ...input, page: 1, pageSize: 50 });
        const count = await caller.resource.getCount(input);

        expect(titles(cursorPage.data).toSorted()).toEqual(expected.toSorted());
        expect(titles(offsetPage).toSorted()).toEqual(expected.toSorted());
        // The driver returns bigint counts as strings in production
        expect(Number(count)).toBe(expected.length);
    });
});

describe("sorting and pagination", async () => {
    const category = "test-sorting";
    const day = (n: number) => new Date(Date.UTC(2026, 0, n + 1));

    // Each value repeats many times, so pages start and end in the middle of ties
    await insertResources(
        Array.from({ length: SEVERAL_PAGES }, (_, i) => ({
            category,
            title: `Title ${String.fromCharCode(65 + (i % 2))}`,
            tier: i % 3,
            createdAt: day(i % 4),
            updatedAt: day(i % 5),
        })),
    );

    /** What each sort orders by, as a value that compares with `<`, and its direction */
    const sorts: Record<ResourceSorts, [key: (r: MappedResource) => number | string, 1 | -1]> = {
        created_asc: [r => r.createdAt.getTime(), 1],
        created_desc: [r => r.createdAt.getTime(), -1],
        updated_asc: [r => r.updatedAt.getTime(), 1],
        updated_desc: [r => r.updatedAt.getTime(), -1],
        // "Ascending" is worst to best
        tier_asc: [r => "SABCDEF".indexOf(r.tier), -1],
        tier_desc: [r => "SABCDEF".indexOf(r.tier), 1],
        alphabetical_asc: [r => r.title, 1],
        alphabetical_desc: [r => r.title, -1],
    };

    describe.each(Object.keys(sorts) as ResourceSorts[])("%s", sort => {
        const [key, direction] = sorts[sort];

        /** Ties may come in any order, as long as nothing is skipped or repeated */
        const expectSortedAndComplete = (rows: MappedResource[]) => {
            expect(new Set(rows.map(r => r.id)).size).toBe(SEVERAL_PAGES);
            expect(rows).toHaveLength(SEVERAL_PAGES);
            const keys = rows.map(key);
            expect(keys).toEqual(
                keys.toSorted((a, b) => (a === b ? 0 : a < b ? -direction : direction)),
            );
        };

        it("visits every resource once, in order, with cursors", async () => {
            const pages = await allCursorPages(sort, { category });
            expect(pages.length).toBeGreaterThan(1);
            expectSortedAndComplete(pages.flat());
        });

        it("visits every resource once, in order, with offsets", async () => {
            const pageSize = SEVERAL_PAGES / 4;
            const pages = await Promise.all(
                [1, 2, 3, 4].map(page =>
                    caller.resource.getOffsetPage({
                        page,
                        pageSize,
                        search: null,
                        filters: { category },
                        sort,
                    }),
                ),
            );
            expectSortedAndComplete(pages.flat());
        });
    });

    it.each([
        "created_asc",
        "created_desc",
        "updated_asc",
        "updated_desc",
    ] as const)("%s keeps dates less than a millisecond apart in order", async sort => {
        const category = `test-microseconds-${sort}`;
        // Set in SQL: a JS date (and PGlite's clock) only has milliseconds
        const at = (i: number) =>
            sql`'2026-01-01T00:00:00Z'::timestamptz + ${i} * interval '1 microsecond'`;
        const inserted = await insertResources(
            Array.from({ length: SEVERAL_PAGES }, (_, i) => ({
                category,
                title: `${i}`,
                createdAt: at(i),
                updatedAt: at(i),
            })),
        );

        const rows = (await allCursorPages(sort, { category })).flat();
        const expected = inserted.map(r => r.title);
        expect(titles(rows)).toEqual(sort.endsWith("asc") ? expected : expected.reverse());
    });

    it("ends after a page that is exactly full", async () => {
        const input = { search: null, sort: "created_desc" } as const;
        const { data: fullPage } = await caller.resource.getCursorPage({
            ...input,
            filters: { category },
        });

        const full = "test-full-page";
        await insertResources(fullPage.map(() => ({ category: full })));
        const page = await caller.resource.getCursorPage({ ...input, filters: { category: full } });
        expect(page.data).toHaveLength(fullPage.length);
        expect(page.nextCursor).toBeFalsy();
    });
});

describe("resource.getCount", () => {
    it("counts everything when given no input", async () => {
        const rows = await caller.resource.getAll({ locale: "en" });
        await expect(caller.resource.getCount().then(Number)).resolves.toBe(rows.length);
    });
});

describe("resource.getUniqueCourses", () => {
    it("lists each course once, leaving out resources without one", async () => {
        await insertResources([
            { category: "test-courses", course: "SEG 2105" },
            { category: "test-courses", course: "SEG 2105" },
            { category: "test-courses", course: null },
        ]);

        const courses = await caller.resource.getUniqueCourses();
        expect(courses.filter(c => c === "SEG 2105")).toHaveLength(1);
        expect(courses).toContain(SEED_RESOURCES.textbook.course);
        expect(courses).not.toContain(null);
    });
});

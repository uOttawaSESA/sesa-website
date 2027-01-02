import {
    createSupabaseFileStorage,
    fakeFileStorage,
    planUpload,
    UPLOAD_KINDS,
    UPLOAD_RULES,
    type UploadRequest,
} from "@repo/api/admin/services/storage";
import { afterEach, describe, expect, it, vi } from "vitest";

const MB = 1024 * 1024;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/;

const photo = (overrides: Partial<UploadRequest> = {}): UploadRequest => ({
    kind: "member-photo",
    contentType: "image/png",
    size: 1000,
    ...overrides,
});

describe("planUpload validation", () => {
    it.each([
        ["member-photo", "image/jpeg", "team_images"],
        ["member-photo", "image/png", "team_images"],
        ["member-photo", "image/webp", "team_images"],
        ["event-image", "image/jpeg", "events_images"],
        ["event-image", "image/png", "events_images"],
        ["event-image", "image/webp", "events_images"],
        ["resource-file", "application/pdf", "resource_files"],
    ] as const)("accepts %s as %s into %s", (kind, contentType, bucket) => {
        expect(planUpload({ kind, contentType, size: 1000 }).bucket).toBe(bucket);
    });

    it.each([
        ["member-photo", "image/svg+xml"],
        ["member-photo", "image/gif"],
        ["member-photo", "application/pdf"],
        ["event-image", "image/svg+xml"],
        ["event-image", "text/html"],
        ["resource-file", "image/png"],
        ["resource-file", "application/octet-stream"],
        ["resource-file", ""],
        // Inherited object keys must not count as allowed types.
        ["resource-file", "constructor"],
        ["member-photo", "__proto__"],
    ] as const)("rejects %s as %s", (kind, contentType) => {
        expect(() => planUpload({ kind, contentType, size: 1000 })).toThrow(
            expect.objectContaining({ code: "BAD_REQUEST" }),
        );
    });

    it("ignores case and surrounding spaces in the content type", () => {
        expect(planUpload(photo({ contentType: "  IMAGE/PNG " })).path).toMatch(/\.png$/);
    });

    it.each(UPLOAD_KINDS)("allows exactly the size cap for %s, and rejects one byte more", kind => {
        const { maxBytes, types } = UPLOAD_RULES[kind];
        const contentType = Object.keys(types)[0] as string;
        expect(() => planUpload({ kind, contentType, size: maxBytes })).not.toThrow();
        expect(() => planUpload({ kind, contentType, size: maxBytes + 1 })).toThrow(
            expect.objectContaining({ code: "BAD_REQUEST" }),
        );
    });

    it("caps images at 5 MB and PDFs at 20 MB", () => {
        expect(UPLOAD_RULES["member-photo"].maxBytes).toBe(5 * MB);
        expect(UPLOAD_RULES["event-image"].maxBytes).toBe(5 * MB);
        expect(UPLOAD_RULES["resource-file"].maxBytes).toBe(20 * MB);
    });

    it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])("rejects a size of %s", size => {
        expect(() => planUpload(photo({ size }))).toThrow(
            expect.objectContaining({ code: "BAD_REQUEST" }),
        );
    });
});

describe("planUpload paths", () => {
    it.each([
        ["member-photo", "image/jpeg", "jpg"],
        ["event-image", "image/webp", "webp"],
        ["resource-file", "application/pdf", "pdf"],
    ] as const)("builds %s paths as <kind>/<uuid>.<ext>", (kind, contentType, ext) => {
        const { path } = planUpload({ kind, contentType, size: 1000 });
        expect(path).toMatch(new RegExp(`^${kind}/${UUID.source}\\.${ext}$`));
    });

    it("gives every upload a new path", () => {
        const paths = new Set(Array.from({ length: 50 }, () => planUpload(photo()).path));
        expect(paths.size).toBe(50);
    });

    it("never puts client input into the path", () => {
        // Extra fields a client might try to sneak in are ignored, and the content type only picks
        // an extension from the allow-list.
        const sneaky = {
            ...photo({ contentType: "IMAGE/PNG" }),
            name: "../../team_images/existing.png",
            path: "../../evil",
        } as UploadRequest;
        const { bucket, path } = planUpload(sneaky);

        expect(bucket).toBe("team_images");
        expect(path).toMatch(new RegExp(`^member-photo/${UUID.source}\\.png$`));
        expect(path).not.toContain("..");
        expect(path).not.toContain("evil");
        expect(path).not.toContain("IMAGE");
    });
});

describe("createSupabaseFileStorage", () => {
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    const storage = createSupabaseFileStorage({
        // A trailing slash must not produce `//storage`.
        url: "https://project.supabase.co/",
        serviceRoleKey: "service-key",
    });

    it("asks Supabase for a signed URL and returns the upload and public URLs", async () => {
        const fetchMock = vi.fn(async (url: string | URL | Request) => {
            const path = String(url).replace("https://project.supabase.co/storage/v1", "");
            return Response.json({ url: `${path}?token=abc` });
        });
        vi.stubGlobal("fetch", fetchMock);

        const upload = await storage.createUpload({
            kind: "resource-file",
            contentType: "application/pdf",
            size: 1000,
        });

        expect(fetchMock).toHaveBeenCalledOnce();
        const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
        expect(url).toMatch(
            new RegExp(
                `^https://project\\.supabase\\.co/storage/v1/object/upload/sign/resource_files/resource-file/${UUID.source}\\.pdf$`,
            ),
        );
        expect(init.method).toBe("POST");
        expect(init.headers).toMatchObject({
            apikey: "service-key",
            Authorization: "Bearer service-key",
        });
        // No `x-upsert`, so the URL can't overwrite an existing file.
        expect(init.headers).not.toHaveProperty("x-upsert");

        const objectPath = url.split("/object/upload/sign/")[1];
        expect(upload).toEqual({
            uploadUrl: `https://project.supabase.co/storage/v1/object/upload/sign/${objectPath}?token=abc`,
            publicUrl: `https://project.supabase.co/storage/v1/object/public/${objectPath}`,
        });
    });

    it("rejects a disallowed upload before contacting Supabase", async () => {
        const fetchMock = vi.fn();
        vi.stubGlobal("fetch", fetchMock);

        await expect(
            storage.createUpload({ kind: "resource-file", contentType: "image/png", size: 1000 }),
        ).rejects.toMatchObject({ code: "BAD_REQUEST" });
        await expect(
            storage.createUpload({
                kind: "resource-file",
                contentType: "application/pdf",
                size: 21 * MB,
            }),
        ).rejects.toMatchObject({ code: "BAD_REQUEST" });
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it("hides Supabase's error from the client", async () => {
        vi.stubGlobal(
            "fetch",
            vi.fn(async () => new Response("bucket not found: secret detail", { status: 400 })),
        );
        vi.spyOn(console, "error").mockImplementation(() => {});

        const error = await storage.createUpload(photo()).catch((e: unknown) => e);
        expect(error).toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
        expect(String((error as Error).message)).not.toContain("secret detail");
    });

    it.each([
        ["a body without `url`", Response.json({ signedURL: "/object/upload/sign/x" })],
        ["an absolute `url`", Response.json({ url: "https://elsewhere.example/upload" })],
        ["a body that is not JSON", new Response("<html>oops</html>")],
    ])("rejects %s from Supabase", async (_, response) => {
        vi.stubGlobal(
            "fetch",
            vi.fn(async () => response),
        );
        const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});

        await expect(storage.createUpload(photo())).rejects.toMatchObject({
            code: "INTERNAL_SERVER_ERROR",
            message: "Could not create an upload URL",
        });
        expect(errorLog).toHaveBeenCalledOnce();
    });
});

describe("fakeFileStorage", () => {
    it("applies the same rules as the real storage", async () => {
        vi.spyOn(console, "info").mockImplementation(() => {});
        await expect(
            fakeFileStorage.createUpload(photo({ contentType: "image/svg+xml" })),
        ).rejects.toMatchObject({ code: "BAD_REQUEST" });
        await expect(fakeFileStorage.createUpload(photo())).resolves.toEqual({
            uploadUrl: expect.stringMatching(/^https:\/\/storage\.invalid\/upload\/team_images\//),
            publicUrl: expect.stringMatching(/^https:\/\/storage\.invalid\/public\/team_images\//),
        });
        vi.restoreAllMocks();
    });
});

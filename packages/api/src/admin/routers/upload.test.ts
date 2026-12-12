import { loadActor } from "@repo/api/admin/actor";
import { UPLOAD_ACTIONS } from "@repo/api/admin/routers/upload";
import { UPLOAD_KINDS, type UploadKind } from "@repo/api/admin/services/storage";
import { actorFor, callerAs, spyServices } from "@repo/api/admin/test/helpers";
import { createTestDb, SEED_MEMBERS } from "@repo/api/test/helpers";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const t = await createTestDb();
afterAll(() => t.close());

// The fake storage logs every call; keep the test output readable.
beforeAll(() => {
    vi.spyOn(console, "info").mockImplementation(() => {});
});

/** A valid request for each kind. */
const valid: Record<UploadKind, { kind: UploadKind; contentType: string; size: number }> = {
    "member-photo": { kind: "member-photo", contentType: "image/jpeg", size: 200_000 },
    "event-image": { kind: "event-image", contentType: "image/webp", size: 200_000 },
    "resource-file": { kind: "resource-file", contentType: "application/pdf", size: 2_000_000 },
};

describe("upload.create", () => {
    it.each(UPLOAD_KINDS)("lets a co-director upload a %s", async kind => {
        const services = spyServices();
        const caller = await callerAs(t.db, "codirectorsLead", services);

        const upload = await caller.upload.create(valid[kind]);

        expect(services.storage.createUpload).toHaveBeenCalledWith(valid[kind]);
        expect(upload.publicUrl).toMatch(new RegExp(`/${kind}/[0-9a-f-]{36}\\.\\w+$`));
        expect(upload.uploadUrl).toEqual(expect.any(String));
    });

    describe.each(UPLOAD_KINDS)("%s", kind => {
        it.each(UPLOAD_ACTIONS[kind])("is allowed with only %s", async action => {
            const member = await actorFor(t.db, "academicsMember");
            const caller = await callerAs(t.db, { ...member, grants: [action] });
            await expect(caller.upload.create(valid[kind])).resolves.toHaveProperty("publicUrl");
        });

        it("is forbidden for a member with none of its actions", async () => {
            const services = spyServices();
            const caller = await callerAs(t.db, "academicsMember", services);

            await expect(caller.upload.create(valid[kind])).rejects.toMatchObject({
                code: "FORBIDDEN",
            });
            expect(services.storage.createUpload).not.toHaveBeenCalled();
        });
    });

    it("does not let one area's action unlock another area's uploads", async () => {
        const member = await actorFor(t.db, "communicationsMember");
        const caller = await callerAs(t.db, { ...member, grants: ["event.propose"] });

        await expect(caller.upload.create(valid["event-image"])).resolves.toBeDefined();
        await expect(caller.upload.create(valid["resource-file"])).rejects.toMatchObject({
            code: "FORBIDDEN",
        });
        await expect(caller.upload.create(valid["member-photo"])).rejects.toMatchObject({
            code: "FORBIDDEN",
        });
    });

    it("rejects a signed-out request", async () => {
        const services = spyServices();
        const caller = await callerAs(t.db, null, services);

        await expect(caller.upload.create(valid["resource-file"])).rejects.toMatchObject({
            code: "UNAUTHORIZED",
        });
        expect(services.storage.createUpload).not.toHaveBeenCalled();
    });

    it("treats a retired member as signed out", async () => {
        const actor = await loadActor(t.db, SEED_MEMBERS.retired.id);
        expect(actor).toBeNull();

        const caller = await callerAs(t.db, actor);
        await expect(caller.upload.create(valid["member-photo"])).rejects.toMatchObject({
            code: "UNAUTHORIZED",
        });
    });

    it.each([
        ["an unknown kind", { kind: "avatar", contentType: "image/png", size: 10 }],
        ["a missing content type", { kind: "event-image", size: 10 }],
        ["a zero size", { kind: "event-image", contentType: "image/png", size: 0 }],
        ["a negative size", { kind: "event-image", contentType: "image/png", size: -5 }],
        ["a fractional size", { kind: "event-image", contentType: "image/png", size: 1.5 }],
        ["a disallowed type", { kind: "event-image", contentType: "image/svg+xml", size: 10 }],
        [
            "a PDF as a member photo",
            { kind: "member-photo", contentType: "application/pdf", size: 10 },
        ],
        ["an image as a resource", { kind: "resource-file", contentType: "image/png", size: 10 }],
        [
            "an oversized image",
            { kind: "event-image", contentType: "image/png", size: 5 * 1024 * 1024 + 1 },
        ],
        [
            "an oversized PDF",
            { kind: "resource-file", contentType: "application/pdf", size: 20 * 1024 * 1024 + 1 },
        ],
    ])("rejects %s with BAD_REQUEST", async (_label, input) => {
        const caller = await callerAs(t.db, "codirectorsLead");
        // biome-ignore lint/suspicious/noExplicitAny: deliberately invalid input
        await expect(caller.upload.create(input as any)).rejects.toMatchObject({
            code: "BAD_REQUEST",
        });
    });
});

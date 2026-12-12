/**
 * File uploads. Uploading publishes nothing by itself: a file only appears on the site once a
 * record pointing to its `publicUrl` is saved or approved.
 */

import { type Action, can } from "@repo/api/admin/permissions";
import { UPLOAD_KINDS, type UploadKind } from "@repo/api/admin/services/storage";
import { createTRPCRouter, protectedProcedure } from "@repo/api/admin/trpc";
import { TRPCError } from "@trpc/server";
import * as z from "zod";

/**
 * Anyone who may submit the related record may upload its file, including propose-only users. Any
 * one of the listed actions is enough.
 */
export const UPLOAD_ACTIONS: Record<UploadKind, readonly Action[]> = {
    "member-photo": ["member.create", "member.update", "member.updateSelf"],
    "event-image": ["event.create", "event.update", "event.propose"],
    "resource-file": ["resource.create", "resource.update", "resource.propose"],
};

export const createUploadInput = z.object({
    kind: z.enum(UPLOAD_KINDS),
    /** The file's MIME type, e.g. `image/png`. Checked against the allowed types for `kind`. */
    contentType: z.string().max(255),
    /** The file's size in bytes. */
    size: z.int().positive(),
});

export const uploadRouter = createTRPCRouter({
    /**
     * Validate an upload and return a one-time `uploadUrl` for the client to send the file to, and
     * the `publicUrl` to save on the record.
     */
    create: protectedProcedure.input(createUploadInput).mutation(async ({ ctx, input }) => {
        if (!UPLOAD_ACTIONS[input.kind].some(action => can(ctx.actor, action))) {
            throw new TRPCError({
                code: "FORBIDDEN",
                message: `Not allowed to upload ${input.kind}`,
            });
        }
        return ctx.storage.createUpload(input);
    }),
});

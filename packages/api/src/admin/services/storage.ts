/**
 * File uploads for member photos, event images and resource files. The admin context uses
 * `createSupabaseFileStorage` when Supabase is configured, and `fakeFileStorage` otherwise.
 *
 * Uploads use signed upload URLs: the server validates the request and asks Supabase for a one-time
 * URL, and the client sends the file straight to it.
 *
 * A signed URL does not check what is actually uploaded, so the size and type checks here only
 * cover what the client declares. The real enforcement is each bucket's own `file_size_limit` and
 * `allowed_mime_types` in Supabase, which should match `UPLOAD_RULES`.
 */

import { TRPCError } from "@trpc/server";
import * as z from "zod";

export const UPLOAD_KINDS = ["member-photo", "event-image", "resource-file"] as const;

export type UploadKind = (typeof UPLOAD_KINDS)[number];

export type UploadRequest = { kind: UploadKind; contentType: string; size: number };

export type Upload = {
    /** Where the client sends the file. */
    uploadUrl: string;
    /** Where the file is served once uploaded; this is what gets saved on the record. */
    publicUrl: string;
};

export interface FileStorage {
    /** Rejects types and sizes not allowed for `kind` with `BAD_REQUEST`. */
    createUpload(input: UploadRequest): Promise<Upload>;
}

const MB = 1024 * 1024;

/** JPEG, PNG and WebP. SVG is excluded on purpose: it can contain scripts. */
const IMAGE_TYPES = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };

/**
 * What each kind accepts and where it is stored. `types` maps each allowed content type to the
 * extension used in the object path.
 *
 * Size caps:
 * - Images: 5 MB, plenty for a web photo; matches the `team_images` and `events_images` bucket
 *   limits.
 * - PDFs: 20 MB, room for scanned course notes; matches the `resource_files` bucket limit.
 */
export const UPLOAD_RULES: Record<
    UploadKind,
    { bucket: string; maxBytes: number; types: Readonly<Record<string, string>> }
> = {
    "member-photo": { bucket: "team_images", maxBytes: 5 * MB, types: IMAGE_TYPES },
    "event-image": { bucket: "events_images", maxBytes: 5 * MB, types: IMAGE_TYPES },
    "resource-file": {
        bucket: "resource_files",
        maxBytes: 20 * MB,
        types: { "application/pdf": "pdf" },
    },
};

/** Where an upload will be stored: the bucket and the path inside it. */
export type UploadTarget = { bucket: string; path: string };

/**
 * Validate an upload request and choose where to store it. Throws `BAD_REQUEST` for a disallowed
 * type or size.
 *
 * The path is `<kind>/<random uuid>.<ext>` and is built only from the kind, a fresh UUID and an
 * extension from `UPLOAD_RULES`. Nothing the client sends (such as a filename) ends up in it, so
 * a client can neither pick nor overwrite an existing object.
 */
export const planUpload = (input: UploadRequest): UploadTarget => {
    const rule = UPLOAD_RULES[input.kind];
    const contentType = input.contentType.trim().toLowerCase();

    // `Object.hasOwn` so that inherited keys like "constructor" are never treated as allowed.
    const ext = Object.hasOwn(rule.types, contentType) ? rule.types[contentType] : undefined;
    if (ext == null) {
        throw new TRPCError({
            code: "BAD_REQUEST",
            message: `${input.kind} must be one of: ${Object.keys(rule.types).join(", ")}`,
        });
    }

    if (!Number.isSafeInteger(input.size) || input.size <= 0) {
        throw new TRPCError({
            code: "BAD_REQUEST",
            message: "File size must be a positive integer",
        });
    }
    if (input.size > rule.maxBytes) {
        throw new TRPCError({
            code: "BAD_REQUEST",
            message: `${input.kind} must be at most ${rule.maxBytes / MB} MB`,
        });
    }

    return { bucket: rule.bucket, path: `${input.kind}/${crypto.randomUUID()}.${ext}` };
};

/**
 * Supabase's answer to a signed upload URL request: a path relative to the storage API, including
 * the token. Parsed rather than asserted, so a change in its format fails clearly.
 */
const signedUploadResponse = z.object({ url: z.string().startsWith("/") });

/** Supabase storage backed by signed upload URLs. */
export const createSupabaseFileStorage = (config: {
    /** Project URL, e.g. `https://<ref>.supabase.co`. */
    url: string;
    serviceRoleKey: string;
}): FileStorage => {
    const storageUrl = `${config.url.replace(/\/+$/, "")}/storage/v1`;

    return {
        async createUpload(input) {
            const { bucket, path } = planUpload(input);

            // Without `x-upsert`, the signed URL cannot overwrite an existing object.
            const res = await fetch(`${storageUrl}/object/upload/sign/${bucket}/${path}`, {
                signal: AbortSignal.timeout(10_000),
                method: "POST",
                headers: {
                    apikey: config.serviceRoleKey,
                    Authorization: `Bearer ${config.serviceRoleKey}`,
                },
            });
            if (!res.ok) {
                // Log the details server side but don't send them to the client.
                console.error(
                    `[storage] Supabase refused a signed upload URL for ${bucket}/${path}: ${res.status} ${await res.text()}`,
                );
                throw new TRPCError({
                    code: "INTERNAL_SERVER_ERROR",
                    message: "Could not create an upload URL",
                });
            }

            const parsed = signedUploadResponse.safeParse(await res.json().catch(() => undefined));
            if (!parsed.success) {
                console.error(
                    `[storage] Unexpected signed upload URL response for ${bucket}/${path}: ${parsed.error.message}`,
                );
                throw new TRPCError({
                    code: "INTERNAL_SERVER_ERROR",
                    message: "Could not create an upload URL",
                });
            }
            const { url } = parsed.data;

            return {
                uploadUrl: `${storageUrl}${url}`,
                publicUrl: `${storageUrl}/object/public/${bucket}/${path}`,
            };
        },
    };
};

/**
 * Validates like the real storage, logs every call and returns URLs on the reserved `.invalid`
 * domain, so nothing can be uploaded.
 */
export const fakeFileStorage: FileStorage = {
    async createUpload(input) {
        console.info("[fake storage] createUpload", JSON.stringify(input));
        const { bucket, path } = planUpload(input);
        return {
            uploadUrl: `https://storage.invalid/upload/${bucket}/${path}`,
            publicUrl: `https://storage.invalid/public/${bucket}/${path}`,
        };
    },
};

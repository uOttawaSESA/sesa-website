import { createEnv } from "@t3-oss/env-core";
import { z } from "zod";

/**
 * Server-only variables for the admin panel and the admin API.
 * Auth, Discord and storage secrets go here, never in the web or db schemas.
 */
export const envAdminServer = createEnv({
    server: {
        /**
         * Development only: act as this member on every request, bypassing login. Ignored when
         * `NODE_ENV` is `production`. Must be the id of an active (not retired) member.
         */
        ADMIN_IMPERSONATE_MEMBER_ID: z.uuid().optional(),
        /**
         * Supabase project URL, e.g. `https://<ref>.supabase.co`. With `SUPABASE_SERVICE_ROLE_KEY`,
         * enables real file uploads; without both, uploads use the fake storage.
         */
        SUPABASE_URL: z.url().optional(),
        /** Service role key for Supabase storage. Full project access: server only, never logged. */
        SUPABASE_SERVICE_ROLE_KEY: z.string().optional(),
    },
    runtimeEnvStrict: {
        ADMIN_IMPERSONATE_MEMBER_ID: process.env.ADMIN_IMPERSONATE_MEMBER_ID,
        SUPABASE_URL: process.env.SUPABASE_URL,
        SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
    },
    emptyStringAsUndefined: true,
});

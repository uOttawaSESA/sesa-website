import { createEnv } from "@t3-oss/env-core";
import { z } from "zod";

const requiredInProd = <T extends z.ZodType>(schema: T) =>
    process.env.NODE_ENV === "production" ? schema : schema.optional();

/**
 * Server-only variables for the admin panel and the admin API.
 * Auth, Discord and storage secrets go here, never in the web or db schemas.
 */
export const envAdminServer = createEnv({
    server: {
        AUTH_SECRET: requiredInProd(z.string().min(32)),
        AUTH_DISCORD_ID: requiredInProd(z.string()),
        AUTH_DISCORD_SECRET: requiredInProd(z.string()),
        BETTER_AUTH_URL: requiredInProd(z.url()),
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
        AUTH_SECRET: process.env.AUTH_SECRET,
        AUTH_DISCORD_ID: process.env.AUTH_DISCORD_ID,
        AUTH_DISCORD_SECRET: process.env.AUTH_DISCORD_SECRET,
        BETTER_AUTH_URL: process.env.BETTER_AUTH_URL,
        ADMIN_IMPERSONATE_MEMBER_ID: process.env.ADMIN_IMPERSONATE_MEMBER_ID,
        SUPABASE_URL: process.env.SUPABASE_URL,
        SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
    },
    emptyStringAsUndefined: true,
});

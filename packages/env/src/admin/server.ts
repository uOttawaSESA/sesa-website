import { createEnv } from "@t3-oss/env-core";
import { z } from "zod";

/**
 * Server-only variables for the admin panel and the admin API.
 * Auth, Discord and storage secrets go here, never in the web or db schemas.
 */
export const envAdminServer = createEnv({
    server: {
        AUTH_SECRET: z.string(),
        AUTH_DISCORD_ID: z.string(),
        AUTH_DISCORD_SECRET: z.string(),
        BETTER_AUTH_URL: z.url(),
        /**
         * Development only: act as this member on every request, bypassing login. Ignored when
         * `NODE_ENV` is `production`. Must be the id of an active (not retired) member.
         */
        ADMIN_IMPERSONATE_MEMBER_ID: z.uuid().optional(),
    },
    runtimeEnvStrict: {
        AUTH_SECRET: process.env.AUTH_SECRET,
        AUTH_DISCORD_ID: process.env.AUTH_DISCORD_ID,
        AUTH_DISCORD_SECRET: process.env.AUTH_DISCORD_SECRET,
        BETTER_AUTH_URL: process.env.BETTER_AUTH_URL,
        ADMIN_IMPERSONATE_MEMBER_ID: process.env.ADMIN_IMPERSONATE_MEMBER_ID,
    },
    emptyStringAsUndefined: true,
});

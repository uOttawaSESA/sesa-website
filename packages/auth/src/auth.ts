import { db } from "@repo/db";
import { account, members, session, user, verification } from "@repo/db/schema";
import { envAdminServer } from "@repo/env/admin/server";
import { APIError, betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { nextCookies } from "better-auth/next-js";
import { eq } from "drizzle-orm";

const createSocialProviders = (): NonNullable<
    Parameters<typeof betterAuth>[0]["socialProviders"]
> => {
    if (!envAdminServer.AUTH_DISCORD_ID || !envAdminServer.AUTH_DISCORD_SECRET) {
        console.warn(
            "AUTH_DISCORD_ID and AUTH_DISCORD_SECRET must both be set in the environment.",
        );
        return {};
    }

    return {
        discord: {
            clientId: envAdminServer.AUTH_DISCORD_ID,
            clientSecret: envAdminServer.AUTH_DISCORD_SECRET,
            async mapProfileToUser(profile) {
                const memberRecord = await db
                    .select()
                    .from(members)
                    .where(eq(members.discordId, profile.id))
                    .limit(1);
                const member = memberRecord[0];
                if (!member) {
                    throw APIError.from("FORBIDDEN", {
                        code: "unauthorized_member",
                        message: "You are not authorized to access this application.",
                    });
                }

                if (member.retiredAt) {
                    throw APIError.from("FORBIDDEN", {
                        code: "forbidden_member",
                        message:
                            "You are not authorized to access this application, please contact the Co-Directors if you believe this is a mistake.",
                    });
                }

                return {};
            },
        },
    };
};

export const auth = betterAuth({
    secret: envAdminServer.AUTH_SECRET,
    baseURL: envAdminServer.BETTER_AUTH_URL,
    database: drizzleAdapter(db, {
        provider: "pg",
        schema: {
            user,
            session,
            account,
            verification,
        },
    }),
    socialProviders: createSocialProviders(),
    plugins: [nextCookies()],
});

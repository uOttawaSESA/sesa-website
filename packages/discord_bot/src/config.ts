import * as z from "zod";

const snowflake = z.string().regex(/^\d{17,20}$/);

const ConfigSchema = z.object({
    DISCORD_BOT_TOKEN: z.string().min(1),
    DISCORD_INTERNAL_GUILD_ID: snowflake,
    DISCORD_PUBLIC_GUILD_ID: snowflake,
    DISCORD_INTERNAL_EVENT_CHANNEL_ID: snowflake,
    DISCORD_PUBLIC_EVENT_CHANNEL_ID: snowflake,
    DISCORD_INTERNAL_AUDIT_CHANNEL_ID: snowflake,
    DISCORD_INTERNAL_ERROR_CHANNEL_ID: snowflake,
    DISCORD_INTERNAL_REQUIRED_ROLE_ID: snowflake,
    DISCORD_PUBLIC_REQUIRED_ROLE_ID: snowflake,
    DISCORD_INTERNAL_LEAD_ROLE_ID: snowflake,
    DISCORD_PUBLIC_LEAD_ROLE_ID: snowflake,
    DISCORD_EVENT_IMAGE_HOSTS: z
        .string()
        .min(1)
        .transform(value => value.split(",").map(host => host.trim().toLowerCase()))
        .refine(hosts => hosts.every(host => host.length > 0)),
    DISCORD_INTERNAL_CODIRECTORS_ROLE_ID: snowflake,
    DISCORD_PUBLIC_CODIRECTORS_ROLE_ID: snowflake,
    DISCORD_INTERNAL_PARTNERSHIPS_ROLE_ID: snowflake,
    DISCORD_PUBLIC_PARTNERSHIPS_ROLE_ID: snowflake,
    DISCORD_INTERNAL_LOGISTICS_ROLE_ID: snowflake,
    DISCORD_PUBLIC_LOGISTICS_ROLE_ID: snowflake,
    DISCORD_INTERNAL_COMMUNICATIONS_ROLE_ID: snowflake,
    DISCORD_PUBLIC_COMMUNICATIONS_ROLE_ID: snowflake,
    DISCORD_INTERNAL_DEVELOPMENT_ROLE_ID: snowflake,
    DISCORD_PUBLIC_DEVELOPMENT_ROLE_ID: snowflake,
    DISCORD_INTERNAL_ACADEMICS_ROLE_ID: snowflake,
    DISCORD_PUBLIC_ACADEMICS_ROLE_ID: snowflake,
    DISCORD_INTERNAL_ADVISORS_ROLE_ID: snowflake,
    DISCORD_PUBLIC_ADVISORS_ROLE_ID: snowflake,
});

export type TeamKey =
    | "codirectors"
    | "partnerships"
    | "logistics"
    | "communications"
    | "development"
    | "academics"
    | "advisors";
export type RoleKey = "lead" | "member";
export type ServerKey = "internal" | "public";

export interface ServerConfig {
    guildId: string;
    eventChannelId: string;
    auditChannelId?: string;
    errorChannelId?: string;
    requiredRoleId: string;
    leadRoleId: string;
    teamRoleIds: Record<TeamKey, string>;
}

export interface DiscordConfig {
    token: string;
    imageHosts: string[];
    servers: Record<ServerKey, ServerConfig>;
}

export class DiscordConfigurationError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "DiscordConfigurationError";
    }
}

export const nicknameLabels: Record<TeamKey, string> = {
    codirectors: "Co-Director",
    partnerships: "Partnerships",
    logistics: "Logistics",
    communications: "Comms",
    development: "Dev",
    academics: "Academic",
    advisors: "Advisor",
};

export function getDiscordConfig(
    env: Record<string, string | undefined> = process.env,
): DiscordConfig {
    const parsed = ConfigSchema.safeParse(env);
    if (!parsed.success) {
        const invalid = [...new Set(parsed.error.issues.map(issue => issue.path.join(".")))];
        throw new DiscordConfigurationError(
            `Discord configuration is invalid: ${invalid.join(", ")}`,
        );
    }

    const values = parsed.data;
    const teamRoleIds = (server: ServerKey): Record<TeamKey, string> => {
        const roleIds: Record<ServerKey, Record<TeamKey, string>> = {
            internal: {
                codirectors: values.DISCORD_INTERNAL_CODIRECTORS_ROLE_ID,
                partnerships: values.DISCORD_INTERNAL_PARTNERSHIPS_ROLE_ID,
                logistics: values.DISCORD_INTERNAL_LOGISTICS_ROLE_ID,
                communications: values.DISCORD_INTERNAL_COMMUNICATIONS_ROLE_ID,
                development: values.DISCORD_INTERNAL_DEVELOPMENT_ROLE_ID,
                academics: values.DISCORD_INTERNAL_ACADEMICS_ROLE_ID,
                advisors: values.DISCORD_INTERNAL_ADVISORS_ROLE_ID,
            },
            public: {
                codirectors: values.DISCORD_PUBLIC_CODIRECTORS_ROLE_ID,
                partnerships: values.DISCORD_PUBLIC_PARTNERSHIPS_ROLE_ID,
                logistics: values.DISCORD_PUBLIC_LOGISTICS_ROLE_ID,
                communications: values.DISCORD_PUBLIC_COMMUNICATIONS_ROLE_ID,
                development: values.DISCORD_PUBLIC_DEVELOPMENT_ROLE_ID,
                academics: values.DISCORD_PUBLIC_ACADEMICS_ROLE_ID,
                advisors: values.DISCORD_PUBLIC_ADVISORS_ROLE_ID,
            },
        };
        return roleIds[server];
    };

    return {
        token: values.DISCORD_BOT_TOKEN,
        imageHosts: values.DISCORD_EVENT_IMAGE_HOSTS,
        servers: {
            internal: {
                guildId: values.DISCORD_INTERNAL_GUILD_ID,
                eventChannelId: values.DISCORD_INTERNAL_EVENT_CHANNEL_ID,
                auditChannelId: values.DISCORD_INTERNAL_AUDIT_CHANNEL_ID,
                errorChannelId: values.DISCORD_INTERNAL_ERROR_CHANNEL_ID,
                requiredRoleId: values.DISCORD_INTERNAL_REQUIRED_ROLE_ID,
                leadRoleId: values.DISCORD_INTERNAL_LEAD_ROLE_ID,
                teamRoleIds: teamRoleIds("internal"),
            },
            public: {
                guildId: values.DISCORD_PUBLIC_GUILD_ID,
                eventChannelId: values.DISCORD_PUBLIC_EVENT_CHANNEL_ID,
                requiredRoleId: values.DISCORD_PUBLIC_REQUIRED_ROLE_ID,
                leadRoleId: values.DISCORD_PUBLIC_LEAD_ROLE_ID,
                teamRoleIds: teamRoleIds("public"),
            },
        },
    };
}

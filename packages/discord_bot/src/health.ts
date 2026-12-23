import type { REST } from "@discordjs/rest";
import { Routes } from "discord-api-types/v10";
import * as z from "zod";
import type { DiscordConfig, ServerConfig, ServerKey, TeamKey } from "./config.js";
import { getErrorMessage } from "./rest.js";

const GuildSchema = z.object({ id: z.string() });
const ChannelSchema = z.array(z.object({ id: z.string() }));
const RoleSchema = z.array(z.object({ id: z.string(), position: z.number() }));
const MemberSchema = z.object({ roles: z.array(z.string()) });
const CurrentUserSchema = z.object({ id: z.string() });

export interface ServerHealth {
    server: ServerKey;
    guildExists: boolean;
    missingChannels: string[];
    missingRoles: string[];
    botRoleTooLow: string[];
    issues: string[];
}

const teamKeys: TeamKey[] = [
    "codirectors",
    "partnerships",
    "logistics",
    "communications",
    "development",
    "academics",
    "advisors",
];

type ParsedCheck<T> = {
    data: T | null;
    issue: string | null;
};

function parseSettledResult<T>(
    result: PromiseSettledResult<unknown>,
    schema: z.ZodType<T>,
    label: string,
): ParsedCheck<T> {
    if (result.status === "rejected") {
        return {
            data: null,
            issue: `${label} lookup failed: ${getErrorMessage(result.reason)}`,
        };
    }

    const parsed = schema.safeParse(result.value);
    if (!parsed.success) {
        return {
            data: null,
            issue: `${label} response was invalid`,
        };
    }

    return { data: parsed.data, issue: null };
}

function collectIssues(...checks: Array<ParsedCheck<unknown>>): string[] {
    return checks.flatMap(check => (check.issue ? [check.issue] : []));
}

async function checkServer(
    rest: REST,
    server: ServerKey,
    config: ServerConfig,
    botId: string,
): Promise<ServerHealth> {
    const [guildResult, channelsResult, rolesResult, memberResult] = await Promise.allSettled([
        rest.get(Routes.guild(config.guildId)),
        rest.get(Routes.guildChannels(config.guildId)),
        rest.get(Routes.guildRoles(config.guildId)),
        rest.get(Routes.guildMember(config.guildId, botId)),
    ]);

    const guildCheck = parseSettledResult(guildResult, GuildSchema, "Guild");
    const channelsCheck = parseSettledResult(channelsResult, ChannelSchema, "Channel");
    const rolesCheck = parseSettledResult(rolesResult, RoleSchema, "Role");
    const memberCheck = parseSettledResult(memberResult, MemberSchema, "Bot member");

    const issues = collectIssues(guildCheck, channelsCheck, rolesCheck, memberCheck);

    const roleList = rolesCheck.data ?? [];
    const roleById = new Map(roleList.map(role => [role.id, role]));
    const channelIds = new Set((channelsCheck.data ?? []).map(channel => channel.id));

    const managedRoleIds = [
        config.requiredRoleId,
        config.leadRoleId,
        ...teamKeys.map(team => config.teamRoleIds[team]),
    ];

    const botRoleIds = new Set(memberCheck.data?.roles ?? []);
    const highestBotRolePosition = roleList.reduce(
        (max, role) => (botRoleIds.has(role.id) ? Math.max(max, role.position) : max),
        0,
    );

    const requiredChannelIds = [
        config.eventChannelId,
        config.auditChannelId,
        config.errorChannelId,
    ].filter((id): id is string => Boolean(id));

    return {
        server,
        guildExists: guildCheck.data?.id === config.guildId,
        missingChannels: requiredChannelIds.filter(id => !channelIds.has(id)),
        missingRoles: managedRoleIds.filter(id => !roleById.has(id)),
        botRoleTooLow: managedRoleIds.filter(id => {
            const role = roleById.get(id);
            return role !== undefined && role.position >= highestBotRolePosition;
        }),
        issues,
    };
}

export async function checkDiscordHealth(
    rest: REST,
    config: DiscordConfig,
): Promise<ServerHealth[]> {
    const bot = CurrentUserSchema.parse(await rest.get(Routes.user("@me")));
    const servers: ServerKey[] = ["internal", "public"];
    return Promise.all(
        servers.map(server => checkServer(rest, server, config.servers[server], bot.id)),
    );
}

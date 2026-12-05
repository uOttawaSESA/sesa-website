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
    const issues: string[] = [];
    const guild =
        guildResult.status === "fulfilled" ? GuildSchema.safeParse(guildResult.value) : null;
    const channels =
        channelsResult.status === "fulfilled"
            ? ChannelSchema.safeParse(channelsResult.value)
            : null;
    const roles =
        rolesResult.status === "fulfilled" ? RoleSchema.safeParse(rolesResult.value) : null;
    const botMember =
        memberResult.status === "fulfilled" ? MemberSchema.safeParse(memberResult.value) : null;
    if (!guild || !guild.success) {
        issues.push(
            guildResult.status === "rejected"
                ? `Guild lookup failed: ${getErrorMessage(guildResult.reason)}`
                : "Guild response was invalid",
        );
    }
    if (!channels || !channels.success) {
        issues.push(
            channelsResult.status === "rejected"
                ? `Channel lookup failed: ${getErrorMessage(channelsResult.reason)}`
                : "Channel response was invalid",
        );
    }
    if (!roles || !roles.success) {
        issues.push(
            rolesResult.status === "rejected"
                ? `Role lookup failed: ${getErrorMessage(rolesResult.reason)}`
                : "Role response was invalid",
        );
    }
    if (!botMember || !botMember.success) {
        issues.push(
            memberResult.status === "rejected"
                ? `Bot member lookup failed: ${getErrorMessage(memberResult.reason)}`
                : "Bot member response was invalid",
        );
    }

    const roleIds = new Set(roles?.success ? roles.data.map(role => role.id) : []);
    const channelIds = new Set(channels?.success ? channels.data.map(channel => channel.id) : []);
    const requiredRoles = [
        config.requiredRoleId,
        config.leadRoleId,
        ...teamKeys.map(team => config.teamRoleIds[team]),
    ];
    const botRoles =
        roles?.success && botMember?.success
            ? roles.data.filter(role => botMember.data.roles.includes(role.id))
            : [];
    const highestBotRolePosition = Math.max(0, ...botRoles.map(role => role.position));
    const managedRoleIds = [
        config.requiredRoleId,
        config.leadRoleId,
        ...teamKeys.map(team => config.teamRoleIds[team]),
    ];

    return {
        server,
        guildExists: guild?.success === true && guild.data.id === config.guildId,
        missingChannels: [config.eventChannelId, config.auditChannelId, config.errorChannelId]
            .filter((id): id is string => Boolean(id))
            .filter(id => !channelIds.has(id)),
        missingRoles: requiredRoles.filter(id => !roleIds.has(id)),
        botRoleTooLow: managedRoleIds.filter(id => {
            const role = roles?.success
                ? roles.data.find(candidate => candidate.id === id)
                : undefined;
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

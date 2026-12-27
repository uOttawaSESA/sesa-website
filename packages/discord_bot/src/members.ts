import type { REST } from "@discordjs/rest";
import type { RESTPatchAPIGuildMemberJSONBody } from "discord-api-types/v10";
import { Routes } from "discord-api-types/v10";
import * as z from "zod";
import type { DiscordConfig, RoleKey, ServerConfig, ServerKey, TeamKey } from "./config.js";
import { nicknameLabels } from "./config.js";
import { getDiscordErrorCode, getDiscordErrorStatus, getErrorMessage } from "./rest.js";
import type { Member } from "./types.js";

export interface MemberServerResult {
    server: ServerKey;
    status: "synced" | "skipped" | "failed";
    error?: string;
}

const LEAD_EXCLUDED_TEAMS: TeamKey[] = ["codirectors", "advisors"];
const MANAGED_NICKNAME_SUFFIXES = new Set(
    Object.values(nicknameLabels).flatMap(label => [
        `[${label}]`,
        `[${label} Team]`,
        `[${label} Lead]`,
    ]),
);
const GuildMemberResponseSchema = z.object({
    nick: z.string().nullable().optional(),
    roles: z.array(z.string()),
    user: z.object({
        username: z.string(),
        global_name: z.string().nullable().optional(),
    }),
});

function isLeadRole(roleKey: RoleKey, teamKey: TeamKey): boolean {
    return roleKey === "lead" && !LEAD_EXCLUDED_TEAMS.includes(teamKey);
}

function stripManagedNicknameSuffix(nickname: string | null): string | null {
    if (nickname === null) return null;

    for (const suffix of MANAGED_NICKNAME_SUFFIXES) {
        const suffixWithSpace = ` ${suffix}`;
        if (nickname.endsWith(suffixWithSpace)) {
            return nickname.slice(0, -suffixWithSpace.length) || null;
        }
    }
    return nickname;
}

function getNickname(
    member: z.infer<typeof GuildMemberResponseSchema>,
    input: Pick<Member, "teamKey" | "roleKey">,
): string {
    const currentName =
        (member.nick === undefined || member.nick === null
            ? null
            : stripManagedNicknameSuffix(member.nick)) ??
        member.user.global_name ??
        member.user.username;
    const label = nicknameLabels[input.teamKey];
    const level =
        input.teamKey === "codirectors" || input.teamKey === "advisors"
            ? ""
            : input.roleKey === "member"
              ? " Team"
              : " Lead";
    const suffix = ` [${label}${level}]`;
    const baseLimit = Math.max(0, 32 - [...suffix].length);
    return `${[...currentName].slice(0, baseLimit).join("")}${suffix}`;
}

function getDesiredRoles(currentRoles: string[], input: Member, config: ServerConfig): string[] {
    const managedRoleIds = new Set([
        config.requiredRoleId,
        ...Object.values(config.teamRoleIds),
        config.leadRoleId,
    ]);
    const roles = new Set(currentRoles.filter(roleId => !managedRoleIds.has(roleId)));
    roles.add(config.requiredRoleId);
    roles.add(config.teamRoleIds[input.teamKey]);
    if (isLeadRole(input.roleKey, input.teamKey)) roles.add(config.leadRoleId);
    return [...roles];
}

async function fetchMember(
    rest: REST,
    guildId: string,
    discordId: string,
): Promise<z.infer<typeof GuildMemberResponseSchema> | null> {
    try {
        const response = await rest.get(Routes.guildMember(guildId, discordId));
        return GuildMemberResponseSchema.parse(response);
    } catch (error) {
        if (getDiscordErrorStatus(error) === 404 && getDiscordErrorCode(error) === 10007) {
            return null;
        }
        throw error;
    }
}

async function syncInServer(
    rest: REST,
    input: Member,
    server: ServerKey,
    config: ServerConfig,
): Promise<MemberServerResult> {
    try {
        const member = await fetchMember(rest, config.guildId, input.discordId);
        if (!member) return { server, status: "skipped" };

        const roles = getDesiredRoles(member.roles, input, config);
        const nick = getNickname(member, input);
        const existingRoles = [...member.roles].sort();
        const desiredRoles = [...roles].sort();
        if (existingRoles.join(",") === desiredRoles.join(",") && member.nick === nick) {
            return { server, status: "synced" };
        }

        const body: RESTPatchAPIGuildMemberJSONBody = { roles, nick };
        await rest.patch(Routes.guildMember(config.guildId, input.discordId), { body });
        return { server, status: "synced" };
    } catch (error) {
        return { server, status: "failed", error: getErrorMessage(error) };
    }
}

async function retireInServer(
    rest: REST,
    discordId: string,
    server: ServerKey,
    config: ServerConfig,
): Promise<MemberServerResult> {
    try {
        const member = await fetchMember(rest, config.guildId, discordId);
        if (!member) return { server, status: "skipped" };

        const managedRoleIds = new Set([...Object.values(config.teamRoleIds), config.leadRoleId]);
        const roles = new Set(member.roles.filter(roleId => !managedRoleIds.has(roleId)));
        roles.add(config.requiredRoleId);
        roles.add(config.teamRoleIds.advisors);

        const nick = getNickname(member, { teamKey: "advisors", roleKey: "member" });
        const rolesUnchanged =
            roles.size === member.roles.length && member.roles.every(roleId => roles.has(roleId));
        if (member.nick === nick && rolesUnchanged) {
            return { server, status: "synced" };
        }

        const body: RESTPatchAPIGuildMemberJSONBody = { roles: [...roles], nick };
        await rest.patch(Routes.guildMember(config.guildId, discordId), { body });
        return { server, status: "synced" };
    } catch (error) {
        return { server, status: "failed", error: getErrorMessage(error) };
    }
}

async function acrossServers(
    work: (server: ServerKey, config: ServerConfig) => Promise<MemberServerResult>,
    config: DiscordConfig,
): Promise<MemberServerResult[]> {
    const servers: ServerKey[] = ["internal", "public"];
    return Promise.all(servers.map(server => work(server, config.servers[server])));
}

export function syncMember(
    rest: REST,
    input: Member,
    config: DiscordConfig,
): Promise<MemberServerResult[]> {
    return acrossServers(
        (server, serverConfig) => syncInServer(rest, input, server, serverConfig),
        config,
    );
}

export function retireMember(
    rest: REST,
    discordId: string,
    config: DiscordConfig,
): Promise<MemberServerResult[]> {
    return acrossServers(
        (server, serverConfig) => retireInServer(rest, discordId, server, serverConfig),
        config,
    );
}

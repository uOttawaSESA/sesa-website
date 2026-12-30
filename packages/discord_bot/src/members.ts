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
const MANAGED_NICKNAME_SUFFIXES = Object.values(nicknameLabels)
    .flatMap(label => [`[${label}]`, `[${label} Team]`, `[${label} Lead]`])
    .sort((a, b) => b.length - a.length);

const GuildMemberResponseSchema = z.object({
    nick: z.string().nullable().optional(),
    roles: z.array(z.string()),
    user: z.object({
        username: z.string(),
        global_name: z.string().nullable().optional(),
    }),
});

type GuildMemberResponse = z.infer<typeof GuildMemberResponseSchema>;
type MemberTarget = Pick<Member, "teamKey" | "roleKey">;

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

function getNickname(member: GuildMemberResponse, target: MemberTarget): string {
    const baseName = (
        (member.nick == null ? null : stripManagedNicknameSuffix(member.nick)) ??
        member.user.global_name ??
        member.user.username
    ).trimEnd();
    const label = nicknameLabels[target.teamKey];
    const level = LEAD_EXCLUDED_TEAMS.includes(target.teamKey)
        ? ""
        : isLeadRole(target.roleKey, target.teamKey)
          ? " Lead"
          : " Team";
    const suffix = ` [${label}${level}]`;
    const baseLimit = Math.max(0, 32 - [...suffix].length);
    return `${[...baseName].slice(0, baseLimit).join("")}${suffix}`;
}

function getDesiredRoles(
    currentRoles: readonly string[],
    target: MemberTarget,
    config: ServerConfig,
): string[] {
    const managedRoleIds = new Set([
        config.requiredRoleId,
        ...Object.values(config.teamRoleIds),
        config.leadRoleId,
    ]);
    const roles = new Set(currentRoles.filter(roleId => !managedRoleIds.has(roleId)));
    roles.add(config.requiredRoleId);
    roles.add(config.teamRoleIds[target.teamKey]);
    if (isLeadRole(target.roleKey, target.teamKey)) {
        roles.add(config.leadRoleId);
    }
    return [...roles];
}

function getRetiredRoles(currentRoles: readonly string[], config: ServerConfig): string[] {
    const managedRoleIds = new Set([...Object.values(config.teamRoleIds), config.leadRoleId]);
    const roles = new Set(currentRoles.filter(roleId => !managedRoleIds.has(roleId)));
    roles.add(config.requiredRoleId);
    roles.add(config.teamRoleIds.advisors);
    return [...roles];
}

function haveSameRoles(currentRoles: readonly string[], desiredRoles: readonly string[]): boolean {
    const currentSet = new Set(currentRoles);
    const desiredSet = new Set(desiredRoles);
    if (currentSet.size !== desiredSet.size) return false;
    for (const roleId of desiredSet) {
        if (!currentSet.has(roleId)) return false;
    }
    return true;
}

async function fetchMember(
    rest: REST,
    guildId: string,
    discordId: string,
): Promise<GuildMemberResponse | null> {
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

async function applyMemberUpdate(
    rest: REST,
    discordId: string,
    server: ServerKey,
    config: ServerConfig,
    target: MemberTarget,
    resolveRoles: (currentRoles: readonly string[], serverConfig: ServerConfig) => string[],
): Promise<MemberServerResult> {
    try {
        const member = await fetchMember(rest, config.guildId, discordId);
        if (!member) return { server, status: "skipped" };

        const roles = resolveRoles(member.roles, config);
        const nick = getNickname(member, target);
        if (haveSameRoles(member.roles, roles) && member.nick === nick) {
            return { server, status: "synced" };
        }

        const body: RESTPatchAPIGuildMemberJSONBody = { roles, nick };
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
        (server, serverConfig) =>
            applyMemberUpdate(
                rest,
                input.discordId,
                server,
                serverConfig,
                input,
                (currentRoles, cfg) => getDesiredRoles(currentRoles, input, cfg),
            ),
        config,
    );
}

export function retireMember(
    rest: REST,
    discordId: string,
    config: DiscordConfig,
): Promise<MemberServerResult[]> {
    const retiredTarget: MemberTarget = { teamKey: "advisors", roleKey: "member" };
    return acrossServers(
        (server, serverConfig) =>
            applyMemberUpdate(
                rest,
                discordId,
                server,
                serverConfig,
                retiredTarget,
                getRetiredRoles,
            ),
        config,
    );
}

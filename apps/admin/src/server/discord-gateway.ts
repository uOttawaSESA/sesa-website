import { createHash } from "node:crypto";
import type {
    DiscordAuditEntry,
    DiscordEvent,
    DiscordGateway,
    DiscordServer,
    EventDiscordIds,
    PerServerResult,
    ServerOutcome,
} from "@repo/api/admin/services/discord";
import {
    createDiscordRest,
    deleteEventPublication,
    type EventPublicationFailure,
    type EventPublicationIds,
    getDiscordConfig,
    getErrorMessage,
    type Log,
    postAuditEntry,
    publishEvent,
    reportDiscordError,
    retireMember,
    syncMember,
} from "@repo/discord-bot";

type DiscordRuntime = {
    config: ReturnType<typeof getDiscordConfig>;
    rest: ReturnType<typeof createDiscordRest>;
};

const EMPTY_EVENT_IDS: EventPublicationIds = {
    publicAnnouncementMessageId: null,
    internalAttendanceMessageId: null,
    publicScheduledEventId: null,
    internalScheduledEventId: null,
};

function getMemberOutcome(
    results: Awaited<ReturnType<typeof syncMember>>,
    server: DiscordServer,
): ServerOutcome {
    const result = results.find(item => item.server === server);
    if (!result) {
        return { status: "failed", error: `No Discord result returned for ${server}` };
    }

    switch (result.status) {
        case "synced":
            return { status: "ok" };
        case "skipped":
            return { status: "skipped", reason: "Member is not in this server" };
        case "failed":
            return { status: "failed", error: result.error ?? "Discord member sync failed" };
    }
}

function toPerServerResult(failures: EventPublicationFailure[]): PerServerResult {
    const outcomeFor = (server: DiscordServer): ServerOutcome => {
        const serverFailures = failures.filter(failure => failure.server === server);
        return serverFailures.length
            ? {
                  status: "failed",
                  error: serverFailures
                      .map(failure => `${failure.stage}: ${failure.message}`)
                      .join("\n"),
              }
            : { status: "ok" };
    };

    return { internal: outcomeFor("internal"), public: outcomeFor("public") };
}

function toPackageEvent(event: DiscordEvent) {
    return {
        eventId: event.id,
        type: event.type,
        titleEn: event.i18n.en.title,
        titleFr: event.i18n.fr.title,
        descriptionEn: event.i18n.en.description,
        descriptionFr: event.i18n.fr.description,
        location: event.location,
        registrationUrl: event.registrationUrl,
        detailsUrl: event.detailsUrl,
        startTime: event.startTime,
        endTime: event.endTime,
        imageUrl: event.imageUrl,
        ping: { type: "everyone" as const },
    };
}

function toPackageEventIds(ids: EventDiscordIds): EventPublicationIds {
    return { ...ids };
}

async function publishEventWithErrorReporting(
    runtime: DiscordRuntime,
    event: DiscordEvent,
    ids: EventPublicationIds,
    operation: string,
) {
    try {
        return await publishEvent(runtime.rest, toPackageEvent(event), runtime.config, ids);
    } catch (error) {
        await reportDiscordError(
            runtime.rest,
            runtime.config,
            `${operation}\n${getErrorMessage(error)}`,
        );
        throw error;
    }
}

function reportPartialFailure(
    runtime: DiscordRuntime,
    operation: string,
    result: PerServerResult,
): Promise<void> {
    const failures = (Object.entries(result) as [DiscordServer, ServerOutcome][]).filter(
        ([, outcome]) => outcome.status === "failed",
    );
    if (!failures.length) return Promise.resolve();

    return reportDiscordError(
        runtime.rest,
        runtime.config,
        `${operation}\n${failures
            .map(([server, outcome]) =>
                outcome.status === "failed" ? `${server}: ${outcome.error}` : "",
            )
            .join("\n")}`,
    );
}
/**
 * Create a DiscordGateway that uses the REST API to communicate with Discord. This is the production implementation.
 * @param env
 * @returns A DiscordGateway that uses the REST API to communicate with Discord.
 */
export function createDiscordRestGateway(
    env: Record<string, string | undefined> = process.env,
): DiscordGateway {
    let runtime: DiscordRuntime | undefined;
    const getRuntime = (): DiscordRuntime => {
        if (!runtime) {
            const config = getDiscordConfig(env);
            runtime = { config, rest: createDiscordRest(config.token) };
        }
        return runtime;
    };

    return {
        async syncMember(member) {
            const current = getRuntime();
            const results = await syncMember(current.rest, member, current.config);
            const outcome: PerServerResult = {
                internal: getMemberOutcome(results, "internal"),
                public: getMemberOutcome(results, "public"),
            };
            await reportPartialFailure(current, `Member sync for ${member.discordId}`, outcome);
            return outcome;
        },

        async removeMember(discordId) {
            const current = getRuntime();
            const results = await retireMember(current.rest, discordId, current.config);
            const outcome: PerServerResult = {
                internal: getMemberOutcome(results, "internal"),
                public: getMemberOutcome(results, "public"),
            };
            await reportPartialFailure(current, `Member retirement for ${discordId}`, outcome);
            return outcome;
        },

        async announceEvent(event) {
            const current = getRuntime();
            const result = await publishEventWithErrorReporting(
                current,
                event,
                EMPTY_EVENT_IDS,
                `Event ${event.id} publication failed`,
            );
            const perServer = toPerServerResult(result.failures);
            await reportPartialFailure(current, `Event ${event.id} publication`, perServer);
            return { ids: result.ids, result: perServer };
        },

        async updateEvent(ids, event) {
            const current = getRuntime();
            const result = await publishEventWithErrorReporting(
                current,
                event,
                toPackageEventIds(ids),
                `Event ${event.id} update failed`,
            );
            const perServer = toPerServerResult(result.failures);
            await reportPartialFailure(current, `Event ${event.id} update`, perServer);
            return perServer;
        },

        async deleteEvent(ids) {
            const current = getRuntime();
            const result = await deleteEventPublication(
                current.rest,
                current.config,
                toPackageEventIds(ids),
            );
            const perServer = toPerServerResult(result.failures);
            await reportPartialFailure(current, "Event deletion", perServer);
            return perServer;
        },

        async postAudit(entry: DiscordAuditEntry) {
            const current = getRuntime();
            const channelId = current.config.servers.internal.auditChannelId;
            if (!channelId) throw new Error("Internal Discord audit channel is not configured");

            const log: Log = {
                action: entry.action,
                user: entry.requesterName
                    ? `${entry.actorName} on behalf of ${entry.requesterName}`
                    : entry.actorName,
                timestamp: entry.at,
                details: {
                    entityType: entry.entityType,
                    entityId: entry.entityId,
                    entityLabel: entry.entityLabel,
                    changedFields: entry.changedFields,
                },
            };
            const nonce = createHash("sha256")
                .update(JSON.stringify(log))
                .digest("hex")
                .slice(0, 25);

            try {
                await postAuditEntry(current.rest, log, channelId, nonce);
            } catch (error) {
                await reportDiscordError(
                    current.rest,
                    current.config,
                    `Audit entry failed: ${error instanceof Error ? error.message : String(error)}`,
                );
                throw error;
            }
        },
    };
}

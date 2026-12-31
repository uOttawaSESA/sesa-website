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

function toMemberResult(results: Awaited<ReturnType<typeof syncMember>>): PerServerResult {
    return {
        internal: getMemberOutcome(results, "internal"),
        public: getMemberOutcome(results, "public"),
    };
}

function toEventResult(failures: EventPublicationFailure[]): PerServerResult {
    const outcomeFor = (server: DiscordServer): ServerOutcome => {
        const errors = failures
            .filter(failure => failure.server === server)
            .map(failure => `${failure.stage}: ${failure.message}`);

        return errors.length ? { status: "failed", error: errors.join("\n") } : { status: "ok" };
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

/** Reports thrown errors to the Discord error channel, then rethrows them. */
async function withErrorReporting<T>(
    runtime: DiscordRuntime,
    operation: string,
    work: () => Promise<T>,
): Promise<T> {
    try {
        return await work();
    } catch (error) {
        await reportDiscordError(
            runtime.rest,
            runtime.config,
            `${operation}\n${getErrorMessage(error)}`,
        );
        throw error;
    }
}

async function reportPartialFailure(
    runtime: DiscordRuntime,
    operation: string,
    result: PerServerResult,
): Promise<void> {
    const errors = Object.entries(result).flatMap(([server, outcome]) =>
        outcome.status === "failed" ? [`${server}: ${outcome.error}`] : [],
    );
    if (!errors.length) return;

    await reportDiscordError(runtime.rest, runtime.config, [operation, ...errors].join("\n"));
}

/**
 * Creates the production DiscordGateway, which uses the Discord REST API.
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

    const runMemberOperation = async (
        operation: string,
        work: (current: DiscordRuntime) => ReturnType<typeof syncMember>,
    ): Promise<PerServerResult> => {
        const current = getRuntime();
        const results = await withErrorReporting(current, operation, () => work(current));
        const result = toMemberResult(results);
        await reportPartialFailure(current, operation, result);
        return result;
    };

    const runEventPublication = async (
        operation: string,
        event: DiscordEvent,
        ids: EventPublicationIds,
    ) => {
        const current = getRuntime();
        const published = await withErrorReporting(current, operation, () =>
            publishEvent(current.rest, toPackageEvent(event), current.config, ids),
        );
        const result = toEventResult(published.failures);
        await reportPartialFailure(current, operation, result);
        return { ids: published.ids, result };
    };

    return {
        async reportError(message) {
            const current = getRuntime();
            await reportDiscordError(current.rest, current.config, message);
        },

        syncMember(member) {
            return runMemberOperation(`Member sync for ${member.discordId}`, current =>
                syncMember(current.rest, member, current.config),
            );
        },

        removeMember(discordId) {
            return runMemberOperation(`Member retirement for ${discordId}`, current =>
                retireMember(current.rest, discordId, current.config),
            );
        },

        announceEvent(event) {
            return runEventPublication(`Event ${event.id} publication`, event, EMPTY_EVENT_IDS);
        },

        updateEvent(ids: EventDiscordIds, event) {
            return runEventPublication(`Event ${event.id} update`, event, { ...ids });
        },

        async deleteEvent(ids) {
            const current = getRuntime();
            const operation = "Event deletion";
            const deleted = await withErrorReporting(current, operation, () =>
                deleteEventPublication(current.rest, current.config, { ...ids }),
            );
            const result = toEventResult(deleted.failures);
            await reportPartialFailure(current, operation, result);
            return { ids: deleted.ids, result };
        },

        async postAudit(entry: DiscordAuditEntry) {
            const current = getRuntime();

            await withErrorReporting(current, "Audit entry", async () => {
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

                await postAuditEntry(current.rest, log, channelId, nonce);
            });
        },
    };
}

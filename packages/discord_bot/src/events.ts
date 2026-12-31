import type { REST } from "@discordjs/rest";
import {
    AllowedMentionsTypes,
    GuildScheduledEventEntityType,
    GuildScheduledEventPrivacyLevel,
    MessageFlags,
    RESTJSONErrorCodes,
    type RESTPatchAPIChannelMessageJSONBody,
    type RESTPatchAPIGuildScheduledEventJSONBody,
    type RESTPostAPIChannelMessageJSONBody,
    type RESTPostAPIGuildScheduledEventJSONBody,
    Routes,
} from "discord-api-types/v10";
import type { DiscordConfig, ServerConfig, ServerKey } from "./config.js";
import { DISCORD_MAX_MESSAGE_LENGTH } from "./discord-message.js";
import { downloadEventImage, toDiscordImageDataUri } from "./image.js";
import {
    getDiscordErrorCode,
    getDiscordErrorStatus,
    getErrorMessage,
    getRetryAfter,
} from "./rest.js";
import { type Event, messageResponseSchema } from "./types.js";

export interface EventPublicationIds {
    publicAnnouncementMessageId: string | null;
    internalAttendanceMessageId: string | null;
    publicScheduledEventId: string | null;
    internalScheduledEventId: string | null;
}

export type EventPublicationField = keyof EventPublicationIds;
export type SaveEventPublication = (field: EventPublicationField, id: string) => Promise<void>;

export type EventPublicationStage = "announcement" | "scheduled event" | "attendance post";

export interface EventPublicationFailure {
    server: ServerKey;
    stage: EventPublicationStage;
    message: string;
}

export interface EventPublishResult {
    ids: EventPublicationIds;
    failures: EventPublicationFailure[];
    retryAfterMs?: number;
}
export type EventDeletionResult = EventPublishResult;

interface PublicationItem {
    field: EventPublicationField;
    server: ServerKey;
    stage: EventPublicationStage;
    create: () => Promise<string>;
    edit: (id: string) => Promise<unknown>;
}

const EMPTY_PUBLICATION: EventPublicationIds = {
    publicAnnouncementMessageId: null,
    internalAttendanceMessageId: null,
    publicScheduledEventId: null,
    internalScheduledEventId: null,
};

const SCHEDULED_EVENT_NAME_MAX_LENGTH = 100;
const SCHEDULED_EVENT_LOCATION_MAX_LENGTH = 100;
const DISCORD_EVENT_DESCRIPTION_MAX_LENGTH = 1000;
const LONGEST_SNOWFLAKE = "0".repeat(20);

function createFailureLog() {
    const failures: EventPublicationFailure[] = [];
    let retryAfterMs: number | undefined;

    return {
        record(server: ServerKey, stage: EventPublicationStage, error: unknown): void {
            failures.push({ server, stage, message: getErrorMessage(error) });
            const retryAfter = getRetryAfter(error);
            if (retryAfter !== undefined) {
                retryAfterMs = Math.max(retryAfterMs ?? 0, retryAfter);
            }
        },
        toResult(ids: EventPublicationIds): EventPublishResult {
            return { ids, failures, retryAfterMs };
        },
    };
}

/** Runs saves one at a time, in case the store cannot handle concurrent writes. */
function serializeSaves(save: SaveEventPublication): SaveEventPublication {
    let queue: Promise<unknown> = Promise.resolve();

    return (field, id) => {
        const result = queue.then(() => save(field, id));
        queue = result.catch(() => {});
        return result;
    };
}

function isMissingResource(error: unknown): boolean {
    const code = getDiscordErrorCode(error);
    return (
        code === RESTJSONErrorCodes.UnknownMessage ||
        code === RESTJSONErrorCodes.UnknownGuildScheduledEvent
    );
}

function getMessageUrl(server: ServerConfig, messageId: string): string {
    return `https://discord.com/channels/${server.guildId}/${server.eventChannelId}/${messageId}`;
}

function getTimestamp(date: Date): string {
    return `<t:${Math.floor(date.getTime() / 1000)}:F>`;
}

function getEventTypeLabel(event: Event): string {
    return event.type.charAt(0).toUpperCase() + event.type.slice(1);
}

function getDateError({ startTime, endTime }: Event): string | null {
    if (startTime.getTime() <= Date.now()) return "Event start time must be in the future";
    if (endTime <= startTime) return "Event end time must be after the start time";
    return null;
}

function getPing(event: Event): {
    content: string;
    allowed_mentions: RESTPostAPIChannelMessageJSONBody["allowed_mentions"];
} {
    if (event.ping.type === "role") {
        return {
            content: `<@&${event.ping.roleId}>`,
            allowed_mentions: { parse: [], roles: [event.ping.roleId] },
        };
    }

    return {
        content: "@everyone",
        allowed_mentions: { parse: [AllowedMentionsTypes.Everyone] },
    };
}

function getAnnouncementContent(event: Event): string {
    const registrationLine = event.registrationUrl
        ? `\n### 📝 __Register__: ${event.registrationUrl}`
        : "";

    return [
        getPing(event).content,
        "",
        `# 📣 ${getEventTypeLabel(event)}: ${event.titleEn} / ${event.titleFr}`,
        "",
        "## 📖 **Details**:",
        event.descriptionEn,
        "",
        event.descriptionFr,
        "",
        `### 📅 __When__: ${getTimestamp(event.startTime)}`,
        `### 📍 __Where__: ${event.location}${registrationLine}`,
    ].join("\n");
}

function getAttendanceContent(event: Event, announcementUrl: string): string {
    return [
        "@everyone",
        "",
        `## We're hosting a new ${getEventTypeLabel(event)}: ${event.titleEn} / ${event.titleFr}!`,
        "",
        `### When: ${getTimestamp(event.startTime)}`,
        `### Where: ${event.location}`,
        "",
        `For more information, see the announcement: ${announcementUrl}`,
        "",
        "Please React ✅ if you will be attending.",
    ].join("\n");
}

function getScheduledEventDescription(event: Event, announcementUrl: string | null): string {
    return [
        announcementUrl ? `See the event announcement: ${announcementUrl}` : "",
        event.registrationUrl ? `Registration: ${event.registrationUrl}` : "",
    ]
        .filter(Boolean)
        .join("\n");
}

function validateEvent(event: Event, publicServer: ServerConfig): EventPublicationFailure[] {
    // The real announcement URL does not exist yet, so measure with the longest possible one.
    const announcementUrl = getMessageUrl(publicServer, LONGEST_SNOWFLAKE);
    const description = getScheduledEventDescription(event, announcementUrl);
    const failures: EventPublicationFailure[] = [];
    const dateError = getDateError(event);
    if (dateError) {
        failures.push(
            { server: "public", stage: "announcement", message: dateError },
            { server: "internal", stage: "attendance post", message: dateError },
        );
    }

    const checkLength = (
        server: ServerKey,
        stage: EventPublicationStage,
        label: string,
        value: string,
        maxLength: number,
    ) => {
        if (value.length > maxLength) {
            const message = `${label} exceeds Discord's ${maxLength}-character limit (${value.length})`;
            failures.push({ server, stage, message });
        }
    };

    checkLength(
        "public",
        "announcement",
        "Announcement message",
        getAnnouncementContent(event),
        DISCORD_MAX_MESSAGE_LENGTH,
    );
    checkLength(
        "internal",
        "attendance post",
        "Attendance message",
        getAttendanceContent(event, announcementUrl),
        DISCORD_MAX_MESSAGE_LENGTH,
    );

    for (const server of ["public", "internal"] as const) {
        const stage = "scheduled event";
        checkLength(server, stage, "Event name", event.titleEn, SCHEDULED_EVENT_NAME_MAX_LENGTH);
        checkLength(
            server,
            stage,
            "Event location",
            event.location,
            SCHEDULED_EVENT_LOCATION_MAX_LENGTH,
        );
        checkLength(
            server,
            stage,
            "Event description",
            description,
            DISCORD_EVENT_DESCRIPTION_MAX_LENGTH,
        );
    }

    return failures;
}

function getAnnouncementItem(
    rest: REST,
    event: Event,
    server: ServerConfig,
    image: Awaited<ReturnType<typeof downloadEventImage>>,
    shouldPing: boolean,
): PublicationItem {
    const body = {
        content: getAnnouncementContent(event),
        flags: MessageFlags.SuppressEmbeds,
        attachments: [{ id: 0, filename: image.filename }],
    } satisfies RESTPostAPIChannelMessageJSONBody & RESTPatchAPIChannelMessageJSONBody;
    const files = [{ data: image.bytes, name: image.filename }];
    const allowed_mentions = shouldPing ? getPing(event).allowed_mentions : { parse: [] };

    return {
        field: "publicAnnouncementMessageId",
        server: "public",
        stage: "announcement",
        create: async () => {
            const response = await rest.post(Routes.channelMessages(server.eventChannelId), {
                body: { ...body, allowed_mentions },
                files,
            });
            return messageResponseSchema.parse(response).id;
        },
        edit: id =>
            rest.patch(Routes.channelMessage(server.eventChannelId, id), {
                body: {
                    ...body,
                    embeds: [],
                    allowed_mentions,
                },
                files,
            }),
    };
}

function getScheduledEventItem(
    rest: REST,
    event: Event,
    serverKey: ServerKey,
    server: ServerConfig,
    imageData: string,
    announcementUrl: string | null,
): PublicationItem {
    const body = {
        name: event.titleEn,
        description: getScheduledEventDescription(event, announcementUrl),
        privacy_level: GuildScheduledEventPrivacyLevel.GuildOnly,
        entity_type: GuildScheduledEventEntityType.External,
        entity_metadata: { location: event.location },
        scheduled_start_time: event.startTime.toISOString(),
        scheduled_end_time: event.endTime.toISOString(),
        image: imageData,
    } satisfies RESTPostAPIGuildScheduledEventJSONBody & RESTPatchAPIGuildScheduledEventJSONBody;

    return {
        field: serverKey === "public" ? "publicScheduledEventId" : "internalScheduledEventId",
        server: serverKey,
        stage: "scheduled event",
        create: async () => {
            const response = await rest.post(Routes.guildScheduledEvents(server.guildId), { body });
            return messageResponseSchema.parse(response).id;
        },
        edit: id => rest.patch(Routes.guildScheduledEvent(server.guildId, id), { body }),
    };
}

function getAttendanceItem(
    rest: REST,
    event: Event,
    server: ServerConfig,
    announcementUrl: string | null,
    shouldPing: boolean,
): PublicationItem {
    const getBody = () => {
        if (!announcementUrl) {
            throw new Error("Public announcement is unavailable; attendance post was skipped");
        }
        return {
            content: getAttendanceContent(event, announcementUrl),
            flags: MessageFlags.SuppressEmbeds,
        } as const;
    };
    const allowed_mentions = {
        parse: shouldPing ? [AllowedMentionsTypes.Everyone] : [],
    };
    return {
        field: "internalAttendanceMessageId",
        server: "internal",
        stage: "attendance post",
        create: async () => {
            const response = await rest.post(Routes.channelMessages(server.eventChannelId), {
                body: { ...getBody(), allowed_mentions },
            });
            return messageResponseSchema.parse(response).id;
        },
        edit: async id =>
            rest.patch(Routes.channelMessage(server.eventChannelId, id), {
                body: { ...getBody(), embeds: [], allowed_mentions },
            }),
    };
}

async function addReaction(
    rest: REST,
    channelId: string,
    messageId: string,
    emoji: string,
): Promise<void> {
    await rest.put(
        Routes.channelMessageOwnReaction(channelId, messageId, encodeURIComponent(emoji)),
    );
}

export async function publishEvent(
    rest: REST,
    event: Event,
    config: DiscordConfig,
    existing: EventPublicationIds = EMPTY_PUBLICATION,
    save: SaveEventPublication = async () => {},
): Promise<EventPublishResult> {
    const ids = { ...existing };
    const log = createFailureLog();
    const persist = serializeSaves(save);
    const publicServer = config.servers.public;
    const internalServer = config.servers.internal;

    const validationFailures = validateEvent(event, publicServer);
    if (validationFailures.length > 0) {
        return { ids, failures: validationFailures };
    }

    const image = await downloadEventImage(event.imageUrl, config.imageHosts);
    const imageData = toDiscordImageDataUri(image);

    /** Returns the published ID, even if saving it failed. */
    const publish = async (item: PublicationItem): Promise<string | null> => {
        const { field, server, stage } = item;
        let id = ids[field];

        try {
            if (id) {
                try {
                    await item.edit(id);
                } catch (error) {
                    if (!isMissingResource(error)) throw error;
                    ids[field] = id = null;
                }
            }
            id ??= await item.create();
            ids[field] = id;
        } catch (error) {
            log.record(server, stage, error);
            return null;
        }

        try {
            await persist(field, id);
        } catch (error) {
            log.record(server, stage, error);
        }
        return id;
    };

    const publishWithReaction = async (
        item: PublicationItem,
        channelId: string,
        emoji: string,
    ): Promise<void> => {
        const id = await publish(item);
        if (!id) return;

        try {
            await addReaction(rest, channelId, id, emoji);
        } catch (error) {
            log.record(item.server, item.stage, error);
        }
    };

    await publishWithReaction(
        getAnnouncementItem(
            rest,
            event,
            publicServer,
            image,
            !existing.publicAnnouncementMessageId,
        ),
        publicServer.eventChannelId,
        "🔥",
    );

    const announcementUrl = ids.publicAnnouncementMessageId
        ? getMessageUrl(publicServer, ids.publicAnnouncementMessageId)
        : null;

    await Promise.all([
        publish(
            getScheduledEventItem(rest, event, "public", publicServer, imageData, announcementUrl),
        ),
        publish(
            getScheduledEventItem(
                rest,
                event,
                "internal",
                internalServer,
                imageData,
                announcementUrl,
            ),
        ),
        publishWithReaction(
            getAttendanceItem(
                rest,
                event,
                internalServer,
                announcementUrl,
                !existing.internalAttendanceMessageId,
            ),
            internalServer.eventChannelId,
            "✅",
        ),
    ]);

    return log.toResult(ids);
}

export async function deleteEventPublication(
    rest: REST,
    config: DiscordConfig,
    ids: EventPublicationIds,
): Promise<EventDeletionResult> {
    const remainingIds = { ...ids };
    const log = createFailureLog();
    const { public: publicServer, internal: internalServer } = config.servers;

    const remove = async (
        field: EventPublicationField,
        server: ServerKey,
        stage: EventPublicationStage,
        getRoute: (id: string) => `/${string}`,
    ): Promise<void> => {
        const id = ids[field];
        if (!id) return;

        try {
            await rest.delete(getRoute(id));
        } catch (error) {
            if (getDiscordErrorStatus(error) !== 404) {
                log.record(server, stage, error);
                return;
            }
        }
        remainingIds[field] = null;
    };

    await Promise.all([
        remove("publicAnnouncementMessageId", "public", "announcement", id =>
            Routes.channelMessage(publicServer.eventChannelId, id),
        ),
        remove("internalAttendanceMessageId", "internal", "attendance post", id =>
            Routes.channelMessage(internalServer.eventChannelId, id),
        ),
        remove("publicScheduledEventId", "public", "scheduled event", id =>
            Routes.guildScheduledEvent(publicServer.guildId, id),
        ),
        remove("internalScheduledEventId", "internal", "scheduled event", id =>
            Routes.guildScheduledEvent(internalServer.guildId, id),
        ),
    ]);

    return log.toResult(remainingIds);
}

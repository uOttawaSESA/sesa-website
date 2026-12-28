import type { REST } from "@discordjs/rest";
import {
    AllowedMentionsTypes,
    GuildScheduledEventEntityType,
    GuildScheduledEventPrivacyLevel,
    MessageFlags,
    type RESTPatchAPIChannelMessageJSONBody,
    type RESTPatchAPIGuildScheduledEventJSONBody,
    type RESTPostAPIChannelMessageJSONBody,
    type RESTPostAPIGuildScheduledEventJSONBody,
    Routes,
} from "discord-api-types/v10";
import * as z from "zod";
import type { DiscordConfig, ServerConfig, ServerKey } from "./config.js";
import { DISCORD_MAX_MESSAGE_LENGTH } from "./discord-message.js";
import { downloadEventImage, toDiscordImageDataUri } from "./image.js";
import { getDiscordErrorStatus, getErrorMessage, getRetryAfter } from "./rest.js";
import type { Event } from "./types.js";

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

const EMPTY_PUBLICATION: EventPublicationIds = {
    publicAnnouncementMessageId: null,
    internalAttendanceMessageId: null,
    publicScheduledEventId: null,
    internalScheduledEventId: null,
};

function getTimestamp(date: Date): string {
    return `<t:${Math.floor(date.getTime() / 1000)}:F>`;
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
    const regLine = event.registrationUrl ? `\n### 📝 __Register__: ${event.registrationUrl}` : "";
    const formattedType = event.type.charAt(0).toUpperCase() + event.type.slice(1);
    return [
        `# 📣 ${formattedType}: ${event.titleEn} / ${event.titleFr}`,
        "",
        "## 📖 **Details**:",
        event.descriptionEn,
        "",
        event.descriptionFr,
        "",
        `### 📅 __When__: ${getTimestamp(event.startTime)}`,
        `### 📍 __Where__: ${event.location}${regLine}`,
    ].join("\n");
}

function getAnnouncementBody(
    event: Event,
    imageFilename: string,
    includePing: boolean,
): RESTPostAPIChannelMessageJSONBody & RESTPatchAPIChannelMessageJSONBody {
    const ping = getPing(event);
    const body = `${ping.content}\n\n${getAnnouncementContent(event)}`;

    if (body.length > DISCORD_MAX_MESSAGE_LENGTH) {
        throw new Error(
            `Announcement message exceeds Discord's ${DISCORD_MAX_MESSAGE_LENGTH}-character limit`,
        );
    }

    return {
        content: body,
        flags: MessageFlags.SuppressEmbeds,
        allowed_mentions: includePing ? ping.allowed_mentions : { parse: [] },
        attachments: [{ id: 0, filename: imageFilename }],
    };
}

function getScheduledEventBody(
    event: Event,
    imageData: string,
    announcementUrl: string | null,
): RESTPostAPIGuildScheduledEventJSONBody & RESTPatchAPIGuildScheduledEventJSONBody {
    const description = [
        announcementUrl ? `See the event announcement: ${announcementUrl}` : "",
        event.registrationUrl ? `Registration: ${event.registrationUrl}` : "",
    ]
        .filter(Boolean)
        .join("\n");

    return {
        name: event.titleEn,
        description,
        privacy_level: GuildScheduledEventPrivacyLevel.GuildOnly,
        entity_type: GuildScheduledEventEntityType.External,
        entity_metadata: { location: event.location },
        scheduled_start_time: event.startTime.toISOString(),
        scheduled_end_time: event.endTime.toISOString(),
        image: imageData,
    };
}

async function createOrEditAnnouncement(
    rest: REST,
    event: Event,
    serverConfig: ServerConfig,
    messageId: string | null,
    image: Awaited<ReturnType<typeof downloadEventImage>>,
    includePing: boolean,
): Promise<string> {
    const body = getAnnouncementBody(event, image.filename, includePing);
    const files = [{ data: image.bytes, name: image.filename }];

    if (messageId) {
        await rest.patch(Routes.channelMessage(serverConfig.eventChannelId, messageId), {
            body: { ...body, embeds: [] },
            files,
        });
        return messageId;
    }

    const response = await rest.post(Routes.channelMessages(serverConfig.eventChannelId), {
        body,
        files,
    });
    return z.object({ id: z.string() }).parse(response).id;
}

async function createOrEditScheduledEvent(
    rest: REST,
    event: Event,
    serverConfig: ServerConfig,
    eventId: string | null,
    imageData: string,
    announcementUrl: string | null,
): Promise<string> {
    const body = getScheduledEventBody(event, imageData, announcementUrl);
    if (eventId) {
        await rest.patch(Routes.guildScheduledEvent(serverConfig.guildId, eventId), { body });
        return eventId;
    }

    const response = await rest.post(Routes.guildScheduledEvents(serverConfig.guildId), { body });
    return z.object({ id: z.string() }).parse(response).id;
}

async function createOrEditAttendanceMessage(
    rest: REST,
    event: Event,
    serverConfig: ServerConfig,
    messageId: string | null,
    publicAnnouncementUrl: string,
): Promise<string> {
    const formattedType = event.type.charAt(0).toUpperCase() + event.type.slice(1);
    const content = [
        "@everyone",
        "",
        `## We're hosting a new ${formattedType}: ${event.titleEn} / ${event.titleFr}!`,
        "",
        `### When: ${getTimestamp(event.startTime)}`,
        `### Where: ${event.location}`,
        "",
        `For more information, see the announcement: ${publicAnnouncementUrl}`,
        "",
        "Please React ✅ if you will be attending.",
    ].join("\n");

    if (content.length > DISCORD_MAX_MESSAGE_LENGTH) {
        throw new Error(
            `Internal attendance message exceeds Discord's ${DISCORD_MAX_MESSAGE_LENGTH}-character limit`,
        );
    }

    if (messageId) {
        await rest.patch(Routes.channelMessage(serverConfig.eventChannelId, messageId), {
            body: {
                content,
                embeds: [],
                flags: MessageFlags.SuppressEmbeds,
                allowed_mentions: { parse: [] },
            },
        });
        return messageId;
    }

    const response = await rest.post(Routes.channelMessages(serverConfig.eventChannelId), {
        body: {
            content,
            flags: MessageFlags.SuppressEmbeds,
            allowed_mentions: { parse: [AllowedMentionsTypes.Everyone] },
        },
    });
    return z.object({ id: z.string() }).parse(response).id;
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
    const failures: EventPublicationFailure[] = [];
    let retryAfterMs: number | undefined;
    const recordFailure = (server: ServerKey, stage: EventPublicationStage, error: unknown) => {
        failures.push({ server, stage, message: getErrorMessage(error) });
        const retryAfter = getRetryAfter(error);
        if (retryAfter !== undefined) {
            retryAfterMs = Math.max(retryAfterMs ?? 0, retryAfter);
        }
    };

    const image = await downloadEventImage(event.imageUrl, config.imageHosts);
    const imageData = toDiscordImageDataUri(image);
    const publicServer = config.servers.public;
    const internalServer = config.servers.internal;

    try {
        ids.publicAnnouncementMessageId = await createOrEditAnnouncement(
            rest,
            event,
            publicServer,
            ids.publicAnnouncementMessageId,
            image,
            ids.publicAnnouncementMessageId === null,
        );
        await save("publicAnnouncementMessageId", ids.publicAnnouncementMessageId);
        await addReaction(rest, publicServer.eventChannelId, ids.publicAnnouncementMessageId, "🔥");
    } catch (error) {
        recordFailure("public", "announcement", error);
    }

    const announcementId = ids.publicAnnouncementMessageId;
    const announcementUrl = announcementId
        ? `https://discord.com/channels/${publicServer.guildId}/${publicServer.eventChannelId}/${announcementId}`
        : null;
    const tasks: {
        server: ServerKey;
        stage: EventPublicationStage;
        run: () => Promise<void>;
    }[] = [
        {
            server: "public",
            stage: "scheduled event",
            run: async () => {
                ids.publicScheduledEventId = await createOrEditScheduledEvent(
                    rest,
                    event,
                    publicServer,
                    ids.publicScheduledEventId,
                    imageData,
                    announcementUrl,
                );
                await save("publicScheduledEventId", ids.publicScheduledEventId);
            },
        },
        {
            server: "internal",
            stage: "scheduled event",
            run: async () => {
                ids.internalScheduledEventId = await createOrEditScheduledEvent(
                    rest,
                    event,
                    internalServer,
                    ids.internalScheduledEventId,
                    imageData,
                    announcementUrl,
                );
                await save("internalScheduledEventId", ids.internalScheduledEventId);
            },
        },
        {
            server: "internal",
            stage: "attendance post",
            run: async () => {
                if (!announcementId || !announcementUrl) {
                    throw new Error(
                        "Public announcement was not created; attendance post was skipped",
                    );
                }
                ids.internalAttendanceMessageId = await createOrEditAttendanceMessage(
                    rest,
                    event,
                    internalServer,
                    ids.internalAttendanceMessageId,
                    announcementUrl,
                );
                await save("internalAttendanceMessageId", ids.internalAttendanceMessageId);
                await addReaction(
                    rest,
                    internalServer.eventChannelId,
                    ids.internalAttendanceMessageId,
                    "✅",
                );
            },
        },
    ];

    const outcomes = await Promise.allSettled(tasks.map(task => task.run()));
    outcomes.forEach((outcome, index) => {
        const task = tasks[index];
        if (outcome.status === "rejected" && task) {
            recordFailure(task.server, task.stage, outcome.reason);
        }
    });

    return { ids, failures, retryAfterMs };
}

export async function deleteEventPublication(
    rest: REST,
    config: DiscordConfig,
    ids: EventPublicationIds,
): Promise<{ failures: EventPublicationFailure[]; retryAfterMs?: number }> {
    const failures: EventPublicationFailure[] = [];
    let retryAfterMs: number | undefined;
    const removals: {
        server: ServerKey;
        stage: EventPublicationStage;
        id: string | null;
        remove: (id: string) => Promise<unknown>;
    }[] = [
        {
            server: "public",
            stage: "announcement",
            id: ids.publicAnnouncementMessageId,
            remove: (id: string) =>
                rest.delete(Routes.channelMessage(config.servers.public.eventChannelId, id)),
        },
        {
            server: "internal",
            stage: "attendance post",
            id: ids.internalAttendanceMessageId,
            remove: (id: string) =>
                rest.delete(Routes.channelMessage(config.servers.internal.eventChannelId, id)),
        },
        {
            server: "public",
            stage: "scheduled event",
            id: ids.publicScheduledEventId,
            remove: (id: string) =>
                rest.delete(Routes.guildScheduledEvent(config.servers.public.guildId, id)),
        },
        {
            server: "internal",
            stage: "scheduled event",
            id: ids.internalScheduledEventId,
            remove: (id: string) =>
                rest.delete(Routes.guildScheduledEvent(config.servers.internal.guildId, id)),
        },
    ];

    await Promise.all(
        removals.map(async item => {
            if (!item.id) return;
            try {
                await item.remove(item.id);
            } catch (error) {
                if (getDiscordErrorStatus(error) !== 404) {
                    failures.push({
                        server: item.server,
                        stage: item.stage,
                        message: getErrorMessage(error),
                    });
                    const retryAfter = getRetryAfter(error);
                    if (retryAfter !== undefined) {
                        retryAfterMs = Math.max(retryAfterMs ?? 0, retryAfter);
                    }
                }
            }
        }),
    );

    return { failures, retryAfterMs };
}

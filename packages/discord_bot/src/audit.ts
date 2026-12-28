import type { REST } from "@discordjs/rest";
import { Routes } from "discord-api-types/v10";
import * as z from "zod";
import { DISCORD_MAX_MESSAGE_LENGTH, splitTextByBudget } from "./discord-message.js";
import type { Log } from "./types.js";

const messageResponseSchema = z.object({ id: z.string() });

const JSON_FENCE_OPEN = "```json";
const JSON_FENCE_CLOSE = "```";
const FENCE_OVERHEAD = JSON_FENCE_OPEN.length + JSON_FENCE_CLOSE.length + 2;

function buildAuditMessages(log: Log): string[] {
    let header = [
        `**${log.action}** by ${log.user} at ${log.timestamp.toISOString()}`,
        "",
        "Details:",
    ].join("\n");

    const maxHeaderLength = DISCORD_MAX_MESSAGE_LENGTH - FENCE_OVERHEAD - 1;
    const headerOverflowed = header.length > maxHeaderLength;
    if (headerOverflowed) {
        header = `${header.slice(0, Math.max(0, maxHeaderLength - 1))}…`;
    }

    const detailsJson = JSON.stringify(log.details ?? {}, null, 2);
    if (headerOverflowed) {
        const jsonBudget = DISCORD_MAX_MESSAGE_LENGTH - FENCE_OVERHEAD;
        const detailChunks = splitTextByBudget(detailsJson, { maxLength: jsonBudget }).map(
            part => `${JSON_FENCE_OPEN}\n${part}\n${JSON_FENCE_CLOSE}`,
        );
        return [header, ...detailChunks];
    }

    const firstDetailsBudget = DISCORD_MAX_MESSAGE_LENGTH - header.length - 1;
    const firstJsonBudget = firstDetailsBudget - FENCE_OVERHEAD;
    const subsequentJsonBudget = DISCORD_MAX_MESSAGE_LENGTH - FENCE_OVERHEAD;

    const rawChunks = splitTextByBudget(detailsJson, {
        firstMaxLength: firstJsonBudget,
        maxLength: subsequentJsonBudget,
    });

    const fencedChunks = rawChunks.map(part => `${JSON_FENCE_OPEN}\n${part}\n${JSON_FENCE_CLOSE}`);

    return fencedChunks.map((chunk, index) => (index === 0 ? `${header}\n${chunk}` : chunk));
}

export async function postAuditEntry(
    rest: REST,
    log: Log,
    channelId: string,
    nonce: string,
): Promise<string> {
    const messages = buildAuditMessages(log);

    let primaryMessageId = "";
    for (const [index, content] of messages.entries()) {
        const isFirst = index === 0;
        const response = await rest.post(Routes.channelMessages(channelId), {
            body: {
                content,
                ...(isFirst ? { nonce, enforce_nonce: true } : {}),
                allowed_mentions: { parse: [] },
            },
        });

        const parsed = messageResponseSchema.parse(response);
        if (isFirst) {
            primaryMessageId = parsed.id;
        }
    }

    return primaryMessageId;
}

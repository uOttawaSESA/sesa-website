import type { REST } from "@discordjs/rest";
import { Routes } from "discord-api-types/v10";
import * as z from "zod";
import type { Log } from "./types.js";

const DISCORD_MAX_MESSAGE_LENGTH = 2000;
const JSON_FENCE_OPEN = "```json";
const JSON_FENCE_CLOSE = "```";
const messageResponseSchema = z.object({ id: z.string() });

function splitDetails(detailsJson: string, firstChunkMaxLength: number): string[] {
    if (firstChunkMaxLength <= 0 || DISCORD_MAX_MESSAGE_LENGTH <= 0) {
        throw new Error("Audit header exceeds Discord message length limit.");
    }

    const fenceOverhead = JSON_FENCE_OPEN.length + JSON_FENCE_CLOSE.length + 2;
    const chunks: string[] = [];
    let remaining = detailsJson;
    let isFirst = true;

    while (remaining.length > 0) {
        const budget = (isFirst ? firstChunkMaxLength : DISCORD_MAX_MESSAGE_LENGTH) - fenceOverhead;
        if (budget <= 0) {
            throw new Error("Chunk budget is too small to wrap JSON details.");
        }

        if (remaining.length <= budget) {
            chunks.push(`${JSON_FENCE_OPEN}\n${remaining}\n${JSON_FENCE_CLOSE}`);
            break;
        }

        const slice = remaining.slice(0, budget);
        const lastNewline = slice.lastIndexOf("\n");
        const splitIndex = lastNewline > 0 ? lastNewline : budget;

        const part = remaining.slice(0, splitIndex);
        chunks.push(`${JSON_FENCE_OPEN}\n${part}\n${JSON_FENCE_CLOSE}`);

        remaining = remaining.slice(lastNewline > 0 ? splitIndex + 1 : splitIndex);
        isFirst = false;
    }
    return chunks;
}

export async function postAuditEntry(
    rest: REST,
    log: Log,
    channelId: string,
    nonce: string,
): Promise<string> {
    const header = [
        `**${log.action}** by ${log.user} at ${log.timestamp.toISOString()}`,
        "",
        "Details:",
    ].join("\n");

    const detailsJson = JSON.stringify(log.details ?? {}, null, 2);
    const firstDetailsBudget = DISCORD_MAX_MESSAGE_LENGTH - header.length - 1;

    const detailChunks = splitDetails(detailsJson, firstDetailsBudget);
    const messages = detailChunks.map((chunk, index) =>
        index === 0 ? `${header}\n${chunk}` : chunk,
    );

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

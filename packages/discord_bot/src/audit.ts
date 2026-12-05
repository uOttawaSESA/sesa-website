import type { REST } from "@discordjs/rest";
import { Routes } from "discord-api-types/v10";
import * as z from "zod";
import type { Log } from "./types.js";

export async function postAuditEntry(
    rest: REST,
    log: Log,
    channelId: string,
    nonce: string,
): Promise<string> {
    const content = [
        `**${log.action}** by ${log.user} at ${log.timestamp.toISOString()}`,
        "",
        "Details:",
        "```json",
        JSON.stringify(log.details ?? {}, null, 2),
        "```",
    ].join("\n");
    if (content.length > 2000) {
        throw new Error("Audit entry exceeds Discord's 2000-character message limit");
    }

    const response = await rest.post(Routes.channelMessages(channelId), {
        body: {
            content,
            nonce,
            enforce_nonce: true,
            allowed_mentions: { parse: [] },
        },
    });
    return z.object({ id: z.string() }).parse(response).id;
}

import type { REST } from "@discordjs/rest";
import { Routes } from "discord-api-types/v10";
import type { DiscordConfig } from "./config.js";

export async function reportDiscordError(
    rest: REST,
    config: DiscordConfig,
    message: string,
): Promise<void> {
    const channelId = config.servers.internal.errorChannelId;
    if (!channelId) return;

    try {
        await rest.post(Routes.channelMessages(channelId), {
            body: {
                content: `Discord integration error:\n${message}`.slice(0, 2000),
                allowed_mentions: { parse: [] },
            },
        });
    } catch (error) {
        console.error("Could not post to the Discord error channel", error);
    }
}

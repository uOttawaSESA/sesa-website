import type { REST } from "@discordjs/rest";
import { Routes } from "discord-api-types/v10";
import type { DiscordConfig } from "./config.js";
import { splitDiscordMessage } from "./discord-message.js";

export async function reportDiscordError(
    rest: REST,
    config: DiscordConfig,
    message: string,
): Promise<void> {
    const channelId = config.servers.internal.errorChannelId;
    if (!channelId) return;

    try {
        const content = `**Discord integration error:**\n${message}`;
        for (const chunk of splitDiscordMessage(content)) {
            await rest.post(Routes.channelMessages(channelId), {
                body: {
                    content: chunk,
                    allowed_mentions: { parse: [] },
                },
            });
        }
    } catch (error) {
        console.error("Could not post to the Discord error channel", error);
    }
}

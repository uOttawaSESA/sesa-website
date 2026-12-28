export const DISCORD_MAX_MESSAGE_LENGTH = 2000;

export interface SplitOptions {
    maxLength?: number;
    firstMaxLength?: number;
}

function isHighSurrogate(code: number): boolean {
    return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
    return code >= 0xdc00 && code <= 0xdfff;
}

export function splitTextByBudget(text: string, options: SplitOptions = {}): string[] {
    const maxLength = options.maxLength ?? DISCORD_MAX_MESSAGE_LENGTH;
    const firstMaxLength = options.firstMaxLength ?? maxLength;

    if (maxLength <= 0 || firstMaxLength <= 0) {
        throw new Error("Discord message budget must be positive.");
    }

    const chunks: string[] = [];
    let remaining = text;
    let isFirst = true;

    while (remaining.length > 0) {
        const limit = isFirst ? firstMaxLength : maxLength;
        if (remaining.length <= limit) {
            chunks.push(remaining);
            break;
        }

        const lastNewline = remaining.lastIndexOf("\n", limit - 1);
        let splitIndex = lastNewline > 0 ? lastNewline + 1 : limit;

        const splitsSurrogatePair =
            splitIndex < remaining.length &&
            isHighSurrogate(remaining.charCodeAt(splitIndex - 1)) &&
            isLowSurrogate(remaining.charCodeAt(splitIndex));
        if (splitsSurrogatePair) splitIndex -= 1;

        chunks.push(remaining.slice(0, splitIndex));
        remaining = remaining.slice(splitIndex);
        isFirst = false;
    }

    return chunks;
}

export function splitDiscordMessage(message: string): string[] {
    return splitTextByBudget(message, { maxLength: DISCORD_MAX_MESSAGE_LENGTH });
}

import { REST } from "@discordjs/rest";

export function createDiscordRest(token: string): REST {
    return new REST({
        version: "10",
        retries: 2,
        rejectOnRateLimit: () => true,
    }).setToken(token);
}

export function getDiscordErrorStatus(error: unknown): number | undefined {
    if (typeof error !== "object" || error === null || !("status" in error)) {
        return undefined;
    }
    return typeof error.status === "number" ? error.status : undefined;
}

export function getDiscordErrorCode(error: unknown): number | undefined {
    if (typeof error !== "object" || error === null || !("code" in error)) {
        return undefined;
    }
    return typeof error.code === "number" ? error.code : undefined;
}

export function getRetryAfter(error: unknown): number | undefined {
    if (typeof error !== "object" || error === null || !("retryAfter" in error)) {
        return undefined;
    }
    return typeof error.retryAfter === "number" ? error.retryAfter : undefined;
}

export function getErrorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

import "server-only";

import { createAdminContext } from "@repo/api/admin/trpc";
import { createDiscordRestGateway } from "./discord-gateway";

export function createAppAdminContext(headers: Headers) {
    return createAdminContext({
        headers,
        services: { discord: createDiscordRestGateway() },
    });
}

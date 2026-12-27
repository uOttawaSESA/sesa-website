import { api } from "@/trpc/server";
import { AuthStatus } from "./auth-status";
import { DiscordStatus } from "./discord-status";

export default async function Home() {
    const health = await api.health();

    return (
        <main className="min-h-screen bg-[#18181b] p-8 text-white">
            <h1 className="font-bold text-2xl">SESA Admin</h1>
            <p className="text-muted-foreground">API: {health.ok ? "ok" : "down"}</p>
            <AuthStatus />
            <DiscordStatus />
        </main>
    );
}

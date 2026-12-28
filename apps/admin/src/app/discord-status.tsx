"use client";

import { Button } from "@repo/ui/components/button";
import { useState } from "react";
import { api } from "../trpc/react";

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

export function DiscordStatus() {
    const [testResult, setTestResult] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);

    const syncMemberMutation = api.discord.syncMember.useMutation();
    const removeMemberMutation = api.discord.removeMember.useMutation();
    const testEventMutation = api.discord.newEvent.useMutation();
    const updateEventMutation = api.discord.updateEvent.useMutation();
    const deleteEventMutation = api.discord.deleteEvent.useMutation();

    const isEventTestRunning =
        testEventMutation.isPending ||
        updateEventMutation.isPending ||
        deleteEventMutation.isPending;

    const testSyncMember = async () => {
        setError(null);
        setTestResult(null);

        try {
            await syncMemberMutation.mutateAsync({
                discordId: "190594925086244864",
                name: "SomeName",
                teamKey: "academics",
                roleKey: "member",
                imageUrl: "https://example.com/avatar.png",
                email: null,
                linkedinUrl: null,
                githubUrl: null,
                portfolioUrl: null,
            });
            setTestResult("Synced member");
        } catch (err) {
            console.error("Failed to sync Discord member:", err);
            setError(err instanceof Error ? err.message : "Failed to sync Discord member");
        }
    };

    const testEvent = async () => {
        setError(null);
        setTestResult(null);

        const payload = {
            type: "workshop" as const,
            startTime: new Date(Date.now() + 24 * 60 * 60 * 1000),
            endTime: new Date(Date.now() + 26 * 60 * 60 * 1000),
            location: "STM 117",
            imageUrl:
                "https://dkfgekwffkyxixrsgaml.supabase.co/storage/v1/object/public/events_images/2025-09-16/warp.png",
            detailsUrl: "https://sesa.example/events/test",
            registrationUrl: "https://sesa.example/events/register",
            i18n: {
                en: {
                    title: "Test Workshop",
                    description: "English Description Test",
                    imageAlt: "Workshop banner",
                },
                fr: {
                    title: "Atelier de test",
                    description: "Test réel Discord depuis AuthStatus",
                    imageAlt: "Bannière de l'atelier",
                },
            },
        };

        try {
            const res = await testEventMutation.mutateAsync(payload);
            setTestResult(`Posted: ${res.ids.publicAnnouncementMessageId ?? "partial"}`);

            await sleep(10_000);

            await updateEventMutation.mutateAsync({
                ids: res.ids,
                event: {
                    ...payload,
                    id: res.eventId,
                    location: "Campus (Edited)",
                },
            });
            setTestResult("Updated after 10s");

            await sleep(10_000);

            await deleteEventMutation.mutateAsync(res.ids);
            setTestResult("Deleted after 20s");
        } catch (err) {
            setError(err instanceof Error ? err.message : "Discord test failed");
        }
    };

    const retireMember = async () => {
        setError(null);
        setTestResult(null);

        try {
            await removeMemberMutation.mutateAsync("190594925086244864");
            setTestResult("Retired member");
        } catch (err) {
            console.error("Failed to retire Discord member:", err);
            setError(err instanceof Error ? err.message : "Failed to retire Discord member");
        }
    };

    return (
        <section className="mt-6 rounded-lg border p-4">
            <h2 className="font-semibold">Discord Bot</h2>
            <div className="mt-3 flex flex-wrap gap-2">
                <Button type="button" size="sm" onClick={testEvent} disabled={isEventTestRunning}>
                    {isEventTestRunning ? "Sending..." : "Test discord event"}
                </Button>
                <Button
                    type="button"
                    size="sm"
                    onClick={testSyncMember}
                    disabled={syncMemberMutation.isPending}
                >
                    {syncMemberMutation.isPending ? "Syncing..." : "Test update role"}
                </Button>
                <Button
                    type="button"
                    size="sm"
                    onClick={retireMember}
                    disabled={removeMemberMutation.isPending}
                >
                    {removeMemberMutation.isPending ? "Retiring..." : "Retire Member"}
                </Button>
            </div>
            {testResult ? <p className="mt-2 text-green-600 text-sm">{testResult}</p> : null}
            {error ? <p className="mt-2 text-red-500 text-sm">{error}</p> : null}
        </section>
    );
}

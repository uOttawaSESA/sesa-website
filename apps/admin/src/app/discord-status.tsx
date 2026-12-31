"use client";

import { Button } from "@repo/ui/components/button";
import { useState } from "react";
import { api } from "../trpc/react";

const TEST_MEMBER_ID = "190594925086244864";
const UNKNOWN_ID = "100000000000000000";
const IMAGE_URL =
    "https://dkfgekwffkyxixrsgaml.supabase.co/storage/v1/object/public/events_images/2025-09-16/warp.png";
const HOUR = 60 * 60 * 1000;

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

interface Outcome {
    status: string;
    error?: string;
    reason?: string;
}

type PerServer = Record<"internal" | "public", Outcome>;

interface Scenario {
    label: string;
    run: () => Promise<PerServer>;
}

interface Report {
    tone: "success" | "warning" | "error";
    title: string;
    details?: string;
}

const TONE_CLASSES: Record<Report["tone"], string> = {
    success: "text-green-600",
    warning: "text-amber-600",
    error: "text-red-500",
};

function createEventPayload() {
    return {
        type: "workshop" as const,
        startTime: new Date(Date.now() + 24 * HOUR),
        endTime: new Date(Date.now() + 26 * HOUR),
        location: "STM 117",
        imageUrl: IMAGE_URL,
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
}

type EventPayload = ReturnType<typeof createEventPayload>;

function createMemberPayload(discordId: string) {
    return {
        discordId,
        name: "SomeName",
        teamKey: "academics" as const,
        roleKey: "member" as const,
        imageUrl: "https://example.com/avatar.png",
        email: null,
        linkedinUrl: null,
        githubUrl: null,
        portfolioUrl: null,
    };
}

function toReport(label: string, result: PerServer): Report {
    const outcomes = Object.values(result);
    const hasFailure = outcomes.some(outcome => outcome.status === "failed");
    const isSuccess = outcomes.every(outcome => outcome.status === "ok");

    return {
        tone: hasFailure ? "error" : isSuccess ? "success" : "warning",
        title: `${label}: returned`,
        details: JSON.stringify(result, null, 2),
    };
}

export function DiscordStatus() {
    const [report, setReport] = useState<Report | null>(null);
    const [running, setRunning] = useState<string | null>(null);

    const syncMember = api.discord.syncMember.useMutation();
    const removeMember = api.discord.removeMember.useMutation();
    const newEvent = api.discord.newEvent.useMutation();
    const updateEvent = api.discord.updateEvent.useMutation();
    const deleteEvent = api.discord.deleteEvent.useMutation();

    const runScenario = async ({ label, run }: Scenario) => {
        setRunning(label);
        setReport(null);

        try {
            setReport(toReport(label, await run()));
        } catch (error) {
            console.error(`${label} failed:`, error);
            setReport({
                tone: "error",
                title: `${label}: threw an error`,
                details: error instanceof Error ? error.message : String(error),
            });
        } finally {
            setRunning(null);
        }
    };

    const publishBrokenEvent = async (overrides: Partial<EventPayload>) => {
        const published = await newEvent.mutateAsync({ ...createEventPayload(), ...overrides });
        if (Object.values(published.ids).some(Boolean)) {
            await deleteEvent.mutateAsync(published.ids);
        }
        return published.result;
    };

    const publishWithText = (title: string, description: string) => {
        const { i18n } = createEventPayload();
        return publishBrokenEvent({
            i18n: { ...i18n, en: { ...i18n.en, title, description } },
        });
    };

    const runEventLifecycle = async () => {
        const payload = createEventPayload();
        const published = await newEvent.mutateAsync(payload);
        await sleep(10_000);

        const updated = await updateEvent.mutateAsync({
            ids: published.ids,
            event: { ...payload, id: published.eventId, location: "Campus (Edited)" },
        });
        await sleep(10_000);

        const deleted = await deleteEvent.mutateAsync(updated.ids);

        const steps = [published.result, updated.result, deleted.result];
        return (
            steps.find(step => Object.values(step).some(o => o.status === "failed")) ??
            deleted.result
        );
    };

    const happyPaths: Scenario[] = [
        { label: "Event lifecycle", run: runEventLifecycle },
        {
            label: "Sync member",
            run: () => syncMember.mutateAsync(createMemberPayload(TEST_MEMBER_ID)),
        },
        { label: "Retire member", run: () => removeMember.mutateAsync(TEST_MEMBER_ID) },
    ];

    const errorCases: Scenario[] = [
        {
            label: "Sync: unknown member",
            run: () => syncMember.mutateAsync(createMemberPayload(UNKNOWN_ID)),
        },
        {
            label: "Sync: malformed ID",
            run: () => syncMember.mutateAsync(createMemberPayload("not-an-id")),
        },
        {
            label: "Sync: empty ID",
            run: () => syncMember.mutateAsync(createMemberPayload("")),
        },
        {
            label: "Sync: invalid team",
            run: () =>
                syncMember.mutateAsync({
                    ...createMemberPayload(TEST_MEMBER_ID),
                    teamKey: "invalid" as never,
                }),
        },
        { label: "Retire: malformed ID", run: () => removeMember.mutateAsync("not-an-id") },
        {
            label: "Event: title too long",
            run: () => publishWithText("x".repeat(101), "Test"),
        },
        {
            label: "Event: description too long",
            run: () => publishWithText("Test", "x".repeat(2100)),
        },
        {
            label: "Event: location too long",
            run: () => publishBrokenEvent({ location: "x".repeat(101) }),
        },
        {
            label: "Event: blocked image host",
            run: () => publishBrokenEvent({ imageUrl: "https://example.com/image.png" }),
        },
        {
            label: "Event: missing image",
            run: () => publishBrokenEvent({ imageUrl: `${IMAGE_URL}.missing.png` }),
        },
        {
            label: "Event: past dates",
            run: () =>
                publishBrokenEvent({
                    startTime: new Date(Date.now() - 26 * HOUR),
                    endTime: new Date(Date.now() - 24 * HOUR),
                }),
        },
        {
            label: "Delete: malformed IDs",
            run: async () => {
                const deleted = await deleteEvent.mutateAsync({
                    publicAnnouncementMessageId: "not-an-id",
                    internalAttendanceMessageId: "not-an-id",
                    publicScheduledEventId: "not-an-id",
                    internalScheduledEventId: "not-an-id",
                });
                return deleted.result;
            },
        },
    ];

    const renderButtons = (scenarios: Scenario[]) => (
        <div className="mt-2 flex flex-wrap gap-2">
            {scenarios.map(scenario => (
                <Button
                    key={scenario.label}
                    type="button"
                    size="sm"
                    onClick={() => runScenario(scenario)}
                >
                    {running === scenario.label ? "Running..." : scenario.label}
                </Button>
            ))}
        </div>
    );

    return (
        <section className="mt-6 rounded-lg border p-4">
            <h2 className="font-semibold">Discord Bot</h2>

            <h3 className="mt-3 text-sm">Normal flows</h3>
            {renderButtons(happyPaths)}

            <h3 className="mt-3 text-sm">Error cases (use a test server only)</h3>
            {renderButtons(errorCases)}

            {report ? (
                <div className={`mt-3 text-sm ${TONE_CLASSES[report.tone]}`}>
                    <p>{report.title}</p>
                    <pre className="whitespace-pre-wrap break-words">{report.details}</pre>
                </div>
            ) : null}
        </section>
    );
}

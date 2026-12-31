import assert from "node:assert/strict";
import test from "node:test";
import {
    deleteEventPublication,
    downloadEventImage,
    postAuditEntry,
    publishEvent,
    reportDiscordError,
    retireMember,
    syncMember,
} from "../dist/index.js";

const serverIds = {
    internal: "100000000000000001",
    public: "100000000000000002",
};

function makeConfig() {
    const makeRoles = prefix =>
        Object.fromEntries(
            [
                "codirectors",
                "partnerships",
                "logistics",
                "communications",
                "development",
                "academics",
                "advisors",
            ].map((team, index) => [team, `${prefix}${String(index + 1).padStart(15, "0")}`]),
        );

    return {
        token: "test-token",
        imageHosts: ["images.example"],
        servers: {
            internal: {
                guildId: serverIds.internal,
                eventChannelId: "100000000000000003",
                auditChannelId: "100000000000000004",
                errorChannelId: "100000000000000005",
                requiredRoleId: "100000000000000006",
                leadRoleId: "100000000000000007",
                teamRoleIds: makeRoles("300"),
            },
            public: {
                guildId: serverIds.public,
                eventChannelId: "100000000000000008",
                requiredRoleId: "100000000000000009",
                leadRoleId: "100000000000000010",
                teamRoleIds: makeRoles("400"),
            },
        },
    };
}

test("sync sets team, lead, base role, and nickname in one PATCH per guild", async () => {
    const patches = [];
    const rest = {
        get: async () => ({
            roles: [],
            nick: null,
            user: { username: "Alex", global_name: null },
        }),
        patch: async (route, options) => patches.push({ route, body: options.body }),
    };

    const results = await syncMember(
        rest,
        {
            discordId: "100000000000000011",
            teamKey: "development",
            roleKey: "lead",
        },
        makeConfig(),
    );

    assert.deepEqual(
        results.map(result => result.status),
        ["synced", "synced"],
    );
    assert.equal(patches.length, 2);
    assert.equal(patches[0].body.nick, "Alex [Dev Lead]");
    assert.ok(patches[0].body.roles.includes("100000000000000006"));
    assert.ok(patches[0].body.roles.includes("100000000000000007"));
    assert.ok(
        patches[0].body.roles.includes(makeConfig().servers.internal.teamRoleIds.development),
    );
});

test("sync treats Discord's unknown-member response as skipped", async () => {
    const rest = {
        get: async () => {
            throw Object.assign(new Error("Unknown Member"), {
                status: 404,
                code: 10007,
            });
        },
        patch: async () => assert.fail("A missing member must not be patched"),
    };

    const results = await syncMember(
        rest,
        {
            discordId: "100000000000000011",
            teamKey: "development",
            roleKey: "member",
        },
        makeConfig(),
    );

    assert.deepEqual(
        results.map(result => result.status),
        ["skipped", "skipped"],
    );
});

test("retirement swaps team and lead roles for the advisor role", async () => {
    const config = makeConfig();
    const patches = [];
    const rest = {
        get: async route => {
            const server = route.includes(serverIds.internal) ? "internal" : "public";
            return {
                roles: [
                    config.servers[server].requiredRoleId,
                    config.servers[server].leadRoleId,
                    config.servers[server].teamRoleIds.development,
                    "100000000000000099",
                ],
                nick: "Alex [Dev Lead]",
                user: { username: "Alex", global_name: null },
            };
        },
        patch: async (route, options) => patches.push({ route, body: options.body }),
    };

    const results = await retireMember(rest, "100000000000000011", config);

    assert.deepEqual(
        results.map(result => result.status),
        ["synced", "synced"],
    );
    assert.equal(patches.length, 2);
    assert.equal(patches[0].body.nick, "Alex [Advisor]");
    assert.deepEqual(
        patches[0].body.roles.sort(),
        [
            config.servers.internal.requiredRoleId,
            config.servers.internal.teamRoleIds.advisors,
            "100000000000000099",
        ].sort(),
    );
});

test("retirement keeps a custom nickname suffix and appends the advisor suffix", async () => {
    const patches = [];
    const rest = {
        get: async () => ({
            roles: ["100000000000000099"],
            nick: "Alex [custom]",
            user: { username: "Alex", global_name: null },
        }),
        patch: async (route, options) => patches.push({ route, body: options.body }),
    };

    const results = await retireMember(rest, "100000000000000011", makeConfig());

    assert.deepEqual(
        results.map(result => result.status),
        ["synced", "synced"],
    );
    assert.equal(patches.length, 2);
    assert.equal(patches[0].body.nick, "Alex [custom] [Advisor]");
});

test("event images only download from configured hosts and supported MIME types", async () => {
    const originalFetch = globalThis.fetch;
    let fetchCount = 0;
    globalThis.fetch = async () => {
        fetchCount += 1;
        return new Response(new Uint8Array([1, 2, 3]), {
            headers: { "content-type": "image/png" },
        });
    };

    try {
        await assert.rejects(
            downloadEventImage("https://127.0.0.1/image.png", ["images.example"]),
            /not from an allowed HTTPS host/,
        );
        assert.equal(fetchCount, 0);

        const image = await downloadEventImage("https://images.example/event.png", [
            "images.example",
        ]);
        assert.equal(image.contentType, "image/png");
        assert.equal(image.filename, "event-image.png");
        assert.deepEqual([...image.bytes], [1, 2, 3]);
    } finally {
        globalThis.fetch = originalFetch;
    }
});

test("event deletion returns failures with server and stage metadata", async () => {
    const config = makeConfig();
    const ids = {
        publicAnnouncementMessageId: "100000000000000011",
        internalAttendanceMessageId: "100000000000000012",
        publicScheduledEventId: "100000000000000013",
        internalScheduledEventId: "100000000000000014",
    };
    const result = await deleteEventPublication(
        {
            delete: async route => {
                throw new Error(route);
            },
        },
        config,
        ids,
    );

    assert.deepEqual(
        result.failures.map(({ server, stage }) => ({ server, stage })),
        [
            { server: "public", stage: "announcement" },
            { server: "internal", stage: "attendance post" },
            { server: "public", stage: "scheduled event" },
            { server: "internal", stage: "scheduled event" },
        ],
    );
    assert.ok(result.failures.every(({ message }) => message.length > 0));
});

test("error reports send all content in Discord-sized messages", async () => {
    const postedContent = [];
    await reportDiscordError(
        {
            post: async (_route, options) => {
                postedContent.push(options.body.content);
            },
        },
        makeConfig(),
        "x".repeat(3000),
    );

    assert.ok(postedContent.length > 1);
    assert.ok(postedContent.every(content => content.length <= 2000));
    assert.equal(postedContent.join(""), `**Discord integration error:**\n${"x".repeat(3000)}`);
});

test("event edits update the announcement and attendance post without pinging", async () => {
    const config = makeConfig();
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () =>
        new Response(new Uint8Array([1, 2, 3]), {
            headers: { "content-type": "image/png" },
        });
    const patches = [];
    const reactions = [];
    let creates = 0;
    const rest = {
        patch: async (route, options) => patches.push({ route, body: options.body }),
        put: async route => reactions.push(route),
        post: async () => {
            creates += 1;
            return { id: "100000000000000099" };
        },
    };

    try {
        const result = await publishEvent(
            rest,
            {
                eventId: "00000000-0000-4000-8000-000000000001",
                titleEn: "Workshop",
                titleFr: "Atelier",
                descriptionEn: "English description",
                descriptionFr: "Description française",
                location: "Campus",
                startTime: new Date("2030-01-01T18:00:00Z"),
                endTime: new Date("2030-01-01T20:00:00Z"),
                imageUrl: "https://images.example/event.png",
                type: "Workshop",
                ping: { type: "everyone" },
            },
            config,
            {
                publicAnnouncementMessageId: "100000000000000011",
                internalAttendanceMessageId: "100000000000000012",
                publicScheduledEventId: "100000000000000013",
                internalScheduledEventId: "100000000000000014",
            },
        );

        assert.deepEqual(result.failures, []);
        assert.equal(creates, 0);
        assert.equal(patches.length, 4);
        assert.equal(reactions.length, 2);

        const announcement = patches.find(({ route }) => route.includes("100000000000000011"));
        const attendance = patches.find(({ route }) => route.includes("100000000000000012"));
        assert.deepEqual(announcement.body.allowed_mentions, { parse: [] });
        assert.deepEqual(attendance.body.allowed_mentions, { parse: [] });
        assert.ok(
            announcement.body.content.startsWith("@everyone\n\n# 📣 Workshop: Workshop / Atelier"),
        );
    } finally {
        globalThis.fetch = originalFetch;
    }
});

function makeAuditLog(details, overrides = {}) {
    return {
        action: overrides.action ?? "MEMBER_SYNCED",
        user: overrides.user ?? "Alex",
        timestamp: overrides.timestamp ?? new Date("2026-12-26T12:00:00.000Z"),
        details,
    };
}

function hasLoneSurrogate(str) {
    for (let i = 0; i < str.length; i += 1) {
        const code = str.charCodeAt(i);
        if (code >= 0xd800 && code <= 0xdbff) {
            const next = str.charCodeAt(i + 1);
            if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
            i += 1;
        } else if (code >= 0xdc00 && code <= 0xdfff) {
            return true;
        }
    }
    return false;
}

test("audit entry posts a single fenced message with nonce on first post", async () => {
    const calls = [];
    let nextId = 100;
    const rest = {
        post: async (route, options) => {
            calls.push({ route, body: options.body });
            return { id: String(nextId++) };
        },
    };

    const channelId = "100000000000000004";
    const primaryId = await postAuditEntry(rest, makeAuditLog({ ok: true }), channelId, "nonce-1");

    assert.equal(primaryId, "100");
    assert.equal(calls.length, 1);
    assert.ok(calls[0].route.includes(channelId));
    assert.equal(calls[0].body.nonce, "nonce-1");
    assert.equal(calls[0].body.enforce_nonce, true);
    assert.deepEqual(calls[0].body.allowed_mentions, { parse: [] });
    assert.ok(calls[0].body.content.startsWith("**MEMBER_SYNCED** by Alex"));
    assert.ok(calls[0].body.content.endsWith("\n```"));
});

test("audit entry splits oversized JSON details into <=2000-char fenced chunks", async () => {
    const posts = [];
    let nextId = 200;
    const rest = {
        post: async (_route, options) => {
            posts.push(options.body);
            return { id: String(nextId++) };
        },
    };

    const hugeDetails = Object.fromEntries(
        Array.from({ length: 120 }, (_, i) => [`field_${i}`, "value_".repeat(30)]),
    );

    const primaryId = await postAuditEntry(
        rest,
        makeAuditLog(hugeDetails),
        "100000000000000004",
        "nonce-2",
    );

    assert.equal(primaryId, "200");
    assert.ok(posts.length > 1);
    assert.ok(posts.every(post => post.content.length <= 2000));
    assert.equal(posts[0].nonce, "nonce-2");
    assert.equal(posts[0].enforce_nonce, true);

    for (const followUp of posts.slice(1)) {
        assert.equal(followUp.nonce, undefined);
        assert.equal(followUp.enforce_nonce, undefined);
        assert.ok(followUp.content.startsWith("```json\n"));
        assert.ok(followUp.content.endsWith("\n```"));
    }
});

test("audit entry does not split surrogate pairs when chunking details", async () => {
    const posts = [];
    let nextId = 300;
    const rest = {
        post: async (_route, options) => {
            posts.push(options.body.content);
            return { id: String(nextId++) };
        },
    };

    await postAuditEntry(
        rest,
        makeAuditLog({ emojiBlob: "🚒".repeat(1500) }),
        "100000000000000004",
        "nonce-3",
    );

    assert.ok(posts.length > 1);
    for (const content of posts) {
        assert.ok(content.length <= 2000);
        assert.equal(hasLoneSurrogate(content), false);
    }
});

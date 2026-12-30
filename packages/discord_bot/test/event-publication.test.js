import assert from "node:assert/strict";
import test from "node:test";
import { deleteEventPublication, publishEvent } from "../dist/index.js";

const config = {
    imageHosts: ["images.example"],
    servers: {
        public: { guildId: "100000000000000002", eventChannelId: "100000000000000008" },
        internal: { guildId: "100000000000000001", eventChannelId: "100000000000000003" },
    },
};

const event = {
    eventId: "00000000-0000-4000-8000-000000000001",
    titleEn: "Workshop",
    titleFr: "Atelier",
    descriptionEn: "English description",
    descriptionFr: "Description française",
    location: "Campus",
    startTime: new Date("2030-01-01T18:00:00Z"),
    endTime: new Date("2030-01-01T20:00:00Z"),
    imageUrl: "https://images.example/event.png",
    type: "workshop",
    ping: { type: "everyone" },
};

const existingIds = {
    publicAnnouncementMessageId: "100000000000000011",
    internalAttendanceMessageId: "100000000000000012",
    publicScheduledEventId: "100000000000000013",
    internalScheduledEventId: "100000000000000014",
};

const noIds = Object.fromEntries(Object.keys(existingIds).map(key => [key, null]));

function mockImage(t) {
    return t.mock.method(
        globalThis,
        "fetch",
        async () =>
            new Response(new Uint8Array([1, 2, 3]), {
                headers: { "content-type": "image/png" },
            }),
    );
}

function makeRest({ onPost, onPatch, onDelete } = {}) {
    const calls = { post: [], patch: [], put: [], delete: [] };
    let nextId = 500;
    return {
        calls,
        post: async (route, options) => {
            calls.post.push({ route, body: options.body });
            await onPost?.(route);
            return { id: String(nextId++) };
        },
        patch: async (route, options) => {
            calls.patch.push({ route, body: options.body });
            await onPatch?.(route);
        },
        put: async route => calls.put.push(route),
        delete: async route => {
            calls.delete.push(route);
            await onDelete?.(route);
        },
    };
}

const isScheduled = route => route.includes("scheduled-events");
const isAnnouncement = route =>
    route.includes(`/channels/${config.servers.public.eventChannelId}/`);

test("first publish creates, saves, links and reacts to every item", async t => {
    mockImage(t);
    const rest = makeRest();
    const saved = {};
    let activeSaves = 0;

    const result = await publishEvent(rest, event, config, undefined, async (field, id) => {
        assert.equal(++activeSaves, 1, "saves must not overlap");
        await new Promise(resolve => setImmediate(resolve));
        saved[field] = id;
        activeSaves -= 1;
    });

    assert.deepEqual(result.failures, []);
    assert.deepEqual(saved, result.ids);
    assert.equal(rest.calls.post.length, 4);
    assert.equal(rest.calls.put.length, 2);

    const pings = rest.calls.post.filter(({ body }) =>
        body.allowed_mentions?.parse.includes("everyone"),
    );
    assert.equal(pings.length, 2);

    const url = `https://discord.com/channels/${config.servers.public.guildId}/${config.servers.public.eventChannelId}/${result.ids.publicAnnouncementMessageId}`;
    for (const { body } of rest.calls.post.slice(1)) {
        assert.ok((body.description ?? body.content).includes(url));
    }
});

test("a failing save is reported without losing IDs or stopping publication", async t => {
    mockImage(t);
    const rest = makeRest();

    const result = await publishEvent(rest, event, config, undefined, async () => {
        throw new Error("database down");
    });

    assert.equal(rest.calls.post.length, 4);
    assert.equal(result.failures.length, 4);
    assert.ok(Object.values(result.ids).every(Boolean));
});

for (const [name, override] of Object.entries({
    announcement: { descriptionEn: "x".repeat(2000) },
    "event name": { titleEn: "x".repeat(101) },
    "event location": { location: "x".repeat(101) },
    "event description": { registrationUrl: `https://example.com/${"x".repeat(1000)}` },
})) {
    test(`an overlong ${name} sends nothing`, async t => {
        const fetchMock = mockImage(t);
        const rest = makeRest();

        const result = await publishEvent(rest, { ...event, ...override }, config);

        assert.ok(result.failures.length > 0);
        assert.equal(fetchMock.mock.callCount(), 0);
        assert.equal(rest.calls.post.length, 0);
        assert.deepEqual(result.ids, noIds);
    });
}

test("items deleted in Discord are recreated without pinging", async t => {
    mockImage(t);
    const rest = makeRest({
        onPatch: route => {
            throw Object.assign(new Error("Unknown"), {
                status: 404,
                code: isScheduled(route) ? 10070 : 10008,
            });
        },
    });

    const result = await publishEvent(rest, event, config, existingIds);

    assert.deepEqual(result.failures, []);
    assert.equal(rest.calls.post.length, 4);
    for (const [field, id] of Object.entries(result.ids)) {
        assert.notEqual(id, existingIds[field]);
    }
    for (const { body } of rest.calls.post.filter(call => !isScheduled(call.route))) {
        assert.deepEqual(body.allowed_mentions, { parse: [] });
    }
});

test("other edit errors never create duplicates", async t => {
    mockImage(t);
    const rest = makeRest({
        onPatch: () => {
            throw Object.assign(new Error("Missing Permissions"), { status: 403, code: 50013 });
        },
    });

    const result = await publishEvent(rest, event, config, existingIds);

    assert.equal(result.failures.length, 4);
    assert.equal(rest.calls.post.length, 0);
    assert.deepEqual(result.ids, existingIds);
});

test("a retry after partial failure only creates what is missing", async t => {
    mockImage(t);
    const failing = makeRest({
        onPost: route => {
            if (isScheduled(route)) throw new Error("unavailable");
        },
    });
    const first = await publishEvent(failing, event, config);
    assert.equal(first.failures.length, 2);

    const rest = makeRest();
    const second = await publishEvent(rest, event, config, first.ids);

    assert.deepEqual(second.failures, []);
    assert.equal(rest.calls.post.length, 2);
    assert.ok(rest.calls.post.every(call => isScheduled(call.route)));
    assert.equal(rest.calls.patch.length, 2);
});

test("attendance post is skipped when the announcement fails", async t => {
    mockImage(t);
    const rest = makeRest({
        onPost: route => {
            if (isAnnouncement(route)) throw new Error("no access");
        },
    });

    const result = await publishEvent(rest, event, config);

    assert.equal(result.ids.publicAnnouncementMessageId, null);
    assert.equal(result.ids.internalAttendanceMessageId, null);
    assert.ok(result.ids.publicScheduledEventId);
    assert.ok(result.ids.internalScheduledEventId);
    assert.deepEqual(
        result.failures.map(failure => failure.stage),
        ["announcement", "attendance post"],
    );
});

test("deletion keeps only the IDs that still need deleting", async () => {
    const rest = makeRest({
        onDelete: route => {
            if (isScheduled(route)) throw Object.assign(new Error("Server error"), { status: 500 });
            if (isAnnouncement(route)) throw Object.assign(new Error("Gone"), { status: 404 });
        },
    });

    const result = await deleteEventPublication(rest, config, existingIds);

    assert.equal(result.failures.length, 2);
    assert.deepEqual(result.ids, {
        ...existingIds,
        publicAnnouncementMessageId: null,
        internalAttendanceMessageId: null,
    });
});

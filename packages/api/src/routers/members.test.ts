import { createTestDb, publicCaller, SEED_MEMBERS } from "@repo/api/test/helpers";
import { roleKeyEnum, teamKeyEnum } from "@repo/db/schema";
import { afterAll, describe, expect, it } from "vitest";

const t = await createTestDb();
afterAll(() => t.close());
const caller = publicCaller(t.db);

describe("member.getAll", () => {
    it("returns active members and leaves out retired ones", async () => {
        const ids = (await caller.member.getAll()).map(m => m.id);
        expect(ids).toContain(SEED_MEMBERS.developmentLead.id);
        expect(ids).not.toContain(SEED_MEMBERS.retired.id);
    });

    it("groups teams in display order, with leads first", async () => {
        const rows = await caller.member.getAll();
        const ranks = rows.map(
            m =>
                teamKeyEnum.enumValues.indexOf(m.teamKey) * roleKeyEnum.enumValues.length +
                roleKeyEnum.enumValues.indexOf(m.roleKey),
        );
        expect(ranks).toEqual(ranks.toSorted((a, b) => a - b));
    });

    it("doesn't expose Discord ids", async () => {
        const response = JSON.stringify(await caller.member.getAll());
        for (const { discordId } of Object.values(SEED_MEMBERS))
            expect(response).not.toContain(discordId);
    });
});

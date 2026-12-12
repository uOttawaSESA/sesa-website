/** Checks that the test database behaves like the real one where admin code depends on it. */

import { createTestDb, SEED_MEMBERS } from "@repo/api/admin/test/helpers";
import { members, resources, roleKeyEnum, teamKeyEnum } from "@repo/db/schema";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";

const t = await createTestDb();
afterAll(() => t.close());

describe("test database", () => {
    it("seeds one active member per team and role", async () => {
        // Only seeded ids, so rows other tests insert don't change the count.
        const rows = await t.db
            .select({ teamKey: members.teamKey, roleKey: members.roleKey })
            .from(members)
            .where(
                and(
                    inArray(
                        members.id,
                        Object.values(SEED_MEMBERS).map(m => m.id),
                    ),
                    isNull(members.retiredAt),
                ),
            );
        expect(rows).toHaveLength(teamKeyEnum.enumValues.length * roleKeyEnum.enumValues.length);
    });

    it("supports pg_trgm, used by the resource search indexes", async () => {
        const [best] = await t.db
            .select({ title: resources.title })
            .from(resources)
            .orderBy(sql`similarity(${resources.title}, ${"algorithms"}) DESC`)
            .limit(1);
        expect(best?.title).toBe("Introduction to Algorithms");
    });

    it("bumps updatedAt on update", async () => {
        const [inserted] = await t.db
            .insert(members)
            .values({ name: "Temp", teamKey: "logistics", roleKey: "member", imageUrl: "" })
            .returning();
        if (!inserted) throw new Error("insert returned nothing");

        // now() is the transaction start time, so a later statement gets a later value.
        await new Promise(resolve => setTimeout(resolve, 5));
        const [updated] = await t.db
            .update(members)
            .set({ name: "Temp 2" })
            .where(eq(members.id, inserted.id))
            .returning();

        expect(updated?.updatedAt.getTime()).toBeGreaterThan(inserted.updatedAt.getTime());
    });

    it("gives seeded members fake Discord ids", () => {
        expect(SEED_MEMBERS.codirectorsLead.discordId).toMatch(/^\d{17,20}$/);
    });
});

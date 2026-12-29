/**
 * Helpers for testing against an in-memory database, shared by the public and admin tests. Imports
 * Vitest-only dependencies, so only for tests. Must not import admin code; admin helpers live in
 * `admin/test/helpers.ts`
 *
 * Every test in a file shares one database seeded with `@repo/db/seed`. Tests that change data
 * should create their own rows rather than mutate seeded ones, so test order doesn't matter
 */

import { createCaller } from "@repo/api";
import type { Database } from "@repo/db";
import { openPglite, type PgliteHandle } from "@repo/db/pglite";
import { seed } from "@repo/db/seed";

export { SEED_EVENT_IDS, SEED_MEMBERS, SEED_RESOURCES } from "@repo/db/seed";

/** A fresh in-memory database with every migration applied and the fixtures seeded */
export const createTestDb = async (): Promise<PgliteHandle> => {
    const handle = await openPglite();
    await seed(handle.db);
    return handle;
};

/** A caller for the public router, backed by `db` */
export const publicCaller = (db: Database): ReturnType<typeof createCaller> =>
    createCaller({ db, headers: new Headers() });

/**
 * Insert the fixture data from `src/seed.ts` into the database at `POSTGRES_URL`. Only for local
 * databases: refuses any host other than localhost. `db:local` already seeds a new database, so
 * this is for a Postgres you run yourself.
 *
 * Reads `POSTGRES_URL` from the shell, or else from `apps/admin/.env`, where the admin panel reads
 * it.
 */

import { config } from "dotenv";

config({ path: new URL("../../../apps/admin/.env", import.meta.url), quiet: true });

// Imported after loading the env file: `@repo/env/db` validates `POSTGRES_URL` on import.
const { envDb } = await import("@repo/env/db");
const { drizzle } = await import("drizzle-orm/postgres-js");
const { default: postgres } = await import("postgres");
const schema = await import("../src/schema.js");
const { seed } = await import("../src/seed.js");

const { hostname } = new URL(envDb.POSTGRES_URL);
if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(hostname)) {
    console.error(`Refusing to seed ${hostname}: db:seed only runs against a local database.`);
    process.exit(1);
}

const connection = postgres(envDb.POSTGRES_URL, { prepare: false, max: 1 });
try {
    await seed(drizzle(connection, { schema, casing: "snake_case" }));
    console.info("Seeded.");
} finally {
    await connection.end();
}

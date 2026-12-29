import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

// Event dates are shown in local time, so pin it
process.env.TZ = "America/Toronto";

export default defineConfig({
    plugins: [react()],
    resolve: {
        alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
    },
    test: {
        include: ["src/**/*.test.{ts,tsx}"],
        environment: "jsdom",
        setupFiles: ["src/test/setup.ts"],
        env: { NEXT_PUBLIC_RECAPTCHA_SITE_KEY: "fake-key" },
        // next-intl imports `next/navigation` without an extension, which Node can't resolve
        server: { deps: { inline: ["next-intl"] } },
        testTimeout: 15_000,
    },
});

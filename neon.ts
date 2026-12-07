import { defineConfig } from "@neon/config/v1";

export default defineConfig({
  // Declare your Neon services here
  preview: {
    realtime: {
      allowedOrigins: [
        "http://localhost:3000",
        "http://200.97.180.55",
        "http://200.97.180.55:3000",
        "https://200-97-180-55.sslip.io",
        "https://easyaccountindia.tech",
        "https://www.easyaccountindia.tech",
        "http://easyaccountindia.tech",
      ],
    },
  },
  auth: true,
  aiGateway: true,
  functions: {
    hello: { name: "Hello World", source: "./hello.ts" },
    ledger: { name: "SAP Ledger Engine", source: "./src/functions/ledger.ts" },
  },
  triggers: {
    nightlyml: {
      type: "schedule",
      function: "ledger",
      cron: "*/30 * * * *",
      functionPath: "/ml-nightly",
    },
  },
  buckets: {
    // "private" is the default; use "public_read" for anonymous reads
    uploads: { access: "private" },
    assets: { access: "private" },
  },
  // Branch policy: per-branch tuning
  branch: (branch) => {
    if (branch.isDefault) {
      // Default branch: no overrides, uses project defaults
      return {};
    }
    if (!branch.exists) {
      // New non-default branches: auto-expire
      // Run `neon checkout <name>` to create a new branch with these settings
      return { ttl: "7d" };
    }
    // Existing branch: no changes
    return {};
  },
});

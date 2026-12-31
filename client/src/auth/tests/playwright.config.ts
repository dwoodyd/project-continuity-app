import { defineConfig } from "@playwright/test";
import path from "node:path";

export default defineConfig({
  testDir: import.meta.dirname,
  testMatch: "**/*.spec.ts",
  workers: 1,
  retries: 0,
  timeout: 30_000,
  outputDir: "/home/ubuntu/continuary-auth-verification/frontend-test-artifacts",
  reporter: [["list"], ["json", { outputFile: "/home/ubuntu/continuary-auth-verification/frontend-tests.json" }]],
  use: {
    baseURL: "http://127.0.0.1:4318",
    browserName: "chromium",
    launchOptions: { executablePath: "/usr/bin/chromium", args: ["--no-sandbox"] },
    serviceWorkers: "block",
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
  },
  webServer: {
    command: `node ${path.join(import.meta.dirname, "serve-static.mjs")}`,
    url: "http://127.0.0.1:4318",
    reuseExistingServer: false,
    timeout: 15_000,
  },
});

import { defineConfig } from "@playwright/test";

const isCi = Boolean(process.env.CI);

export default defineConfig({
  testMatch: "*.e2e.ts",
  outputDir: "../test-results",
  fullyParallel: true,
  forbidOnly: isCi,
  retries: isCi ? 1 : 0,
  reporter: isCi ? [["list"], ["github"]] : "list",
  use: { viewport: { width: 1280, height: 800 }, trace: "retain-on-failure" },
  // See `HOST` in atelier.ts.
  projects: [
    {
      name: "chromium",
      use: { browserName: "chromium", launchOptions: { args: ["--host-resolver-rules=MAP atelier.test 127.0.0.1"] } },
    },
    {
      name: "firefox",
      use: {
        browserName: "firefox",
        launchOptions: { firefoxUserPrefs: { "network.dns.localDomains": "atelier.test" } },
      },
    },
    { name: "webkit", use: { browserName: "webkit" } },
  ],
});

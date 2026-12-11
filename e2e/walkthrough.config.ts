import { defineConfig, devices } from "@playwright/test";
import base from "./playwright.config";
import { CAMERA_VIDEO } from "./tests/barcodes";

// Temporary walkthrough of PR #155 (branch screens-pr155 only): screenshots of every step on
// the site (computer and phone) and in the app's web build, served on :8081.
export default defineConfig({
  ...base,
  testDir: "./walkthrough",
  reporter: [["list"], ["html", { open: "never" }]],
  use: { ...base.use, screenshot: "on", trace: "retain-on-failure" },
  projects: [
    {
      name: "walkthrough",
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1280, height: 860 },
        permissions: ["camera"],
        launchOptions: {
          args: [
            "--use-fake-ui-for-media-stream",
            "--use-fake-device-for-media-stream",
            `--use-file-for-fake-video-capture=${CAMERA_VIDEO}`,
          ],
        },
      },
    },
  ],
  webServer: [
    ...(Array.isArray(base.webServer) ? base.webServer : []),
    {
      command: "npx --yes serve@14 -s ../mobile/dist-web -l 8081",
      url: "http://localhost:8081",
      reuseExistingServer: false,
      timeout: 120_000,
    },
  ],
});

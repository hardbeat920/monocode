import { defineConfig } from "@playwright/test";

// Vite's default scan skips the test pages. Finding one of their dependencies
// mid-run reloads every open page, including the other worker's. Scan them at
// startup, with a fresh cache separate from `npm run dev`.
const startServer = [
  "import { createServer } from 'vite';",
  "const server = await createServer({",
  "cacheDir: 'node_modules/.vite-browser-tests',",
  "server: { host: '127.0.0.1', port: 1435 },",
  "optimizeDeps: { force: true, entries: ['*.html', 'tests/browser/*.html'] },",
  "});",
  "await server.listen();",
].join(" ");

export default defineConfig({
  testDir: "./tests/browser",
  workers:
    process.env.MONOCODE_PERFORMANCE || process.env.MARKDOWN_PERFORMANCE
      ? 1
      : 2,
  reporter: process.env.CI ? [["list"], ["github"]] : "list",
  use: {
    baseURL: "http://127.0.0.1:1435",
    viewport: { width: 1000, height: 800 },
    trace: "retain-on-failure",
  },
  projects: [
    { name: "chromium", use: { browserName: "chromium" } },
    { name: "webkit", use: { browserName: "webkit" } },
  ],
  webServer: {
    command: `node --input-type=module -e "${startServer}"`,
    url: "http://127.0.0.1:1435/tests/browser/transcript.html",
    reuseExistingServer: false,
  },
});

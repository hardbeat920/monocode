import { once } from "node:events";
import { createServer, type Server } from "node:http";
import { createReadStream, existsSync, statSync } from "node:fs";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test } from "@playwright/test";

/**
 * The browser companion the desktop serves (src-tauri/companion-dist). It is a
 * static export, so the suite serves it itself. Exported only by the packaging
 * step, so the test is skipped until it is there.
 */
const ROOT = fileURLToPath(new URL("../../src-tauri/companion-dist", import.meta.url));
const MIME: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".ttf": "font/ttf",
  ".woff2": "font/woff2",
};

let server: Server | undefined;

test.beforeAll(async () => {
  if (!existsSync(resolve(ROOT, "index.html"))) return;
  server = createServer((request, response) => {
    const pathname = decodeURIComponent(new URL(request.url ?? "/", "http://localhost").pathname);
    const file = resolve(ROOT, `.${pathname === "/" ? "/index.html" : pathname}`);
    if (!file.startsWith(ROOT + sep) || !existsSync(file) || !statSync(file).isFile()) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { "Content-Type": MIME[extname(file)] ?? "application/octet-stream" });
    createReadStream(file).pipe(response);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
});

test.afterAll(() => {
  server?.close();
});

test("the browser companion opens on its pairing screen", async ({ page }) => {
  test.skip(!server, "export src-tauri/companion-dist to test the browser companion");
  const address = server?.address();
  if (!address || typeof address === "string") throw new Error("companion server is not listening");

  // Wide enough for the phone screen the companion is drawn as.
  await page.setViewportSize({ width: 390, height: 844 });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));

  await page.goto(`http://127.0.0.1:${address.port}/`);
  await expect(page.getByText("PulseCode", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Connect to desktop" })).toBeVisible();

  // The primary button's label must stay readable: the glass tint behind it
  // is what made it invisible while the browser build was failing.
  const contrast = await page.evaluate(() => {
    const label = [...document.querySelectorAll("*")].find(
      (node) => node.textContent === "Connect to desktop" && node.children.length === 0,
    );
    const surface = label?.parentElement?.firstElementChild ?? null;
    const parse = (value: string) => value.match(/[\d.]+/g)?.slice(0, 3).map(Number) ?? [];
    const luminance = (rgb: number[]) => {
      const [r, g, b] = rgb.map((channel) => {
        const c = channel / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const text = parse(label ? getComputedStyle(label).color : "");
    const behind = parse(surface ? getComputedStyle(surface).backgroundColor : "");
    if (text.length < 3 || behind.length < 3) return 0;
    const [light, dark] = [luminance(text), luminance(behind)].sort((a, b) => b - a);
    return (light + 0.05) / (dark + 0.05);
  });
  expect(contrast).toBeGreaterThanOrEqual(4.5);

  // Pasting a link is the browser's way in: no camera, so the sheet is the
  // only path and it must be usable.
  await page.getByRole("button", { name: "Paste a pairing link" }).click();
  const input = page.getByLabel("Pairing link", { exact: true });
  await expect(input).toBeVisible();
  await input.fill("pulsecode://pair?secret=test");
  await expect(page.getByRole("button", { name: "Connect", exact: true })).toBeEnabled();

  expect(errors).toEqual([]);
});

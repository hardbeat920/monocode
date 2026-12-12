import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const root = `${dirname(fileURLToPath(import.meta.url))}/`;

export default defineConfig({
  root,
  server: { fs: { allow: [".."] } },
  // Metro supplies this React Native global when bundling the app.
  define: { __DEV__: false },
  resolve: {
    alias: {
      "@": `${root}src`,
      react: `${root}node_modules/react`,
      "react-dom": `${root}node_modules/react-dom`,
    },
  },
  esbuild: { jsx: "automatic" },
  test: {
    environment: "happy-dom",
    // Protocol round trips need both the desktop and mobile dependency trees.
    include: [
      "tests/**/*.test.ts",
      "tests/**/*.test.tsx",
      "../tests/mobile/**/*.test.ts",
    ],
    maxWorkers: 1,
    minWorkers: 1,
  },
});

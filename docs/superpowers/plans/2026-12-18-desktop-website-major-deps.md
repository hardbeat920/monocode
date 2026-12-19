# Desktop & Website Major Dependency Upgrade Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Upgrade the desktop app and website to TypeScript 7, Vite 8, Vitest 5, happy-dom 21, Shiki 4, `@streamdown/code` 2, and `emojibase-data` 18, then remove the temporary pins on `streamdown`, `rehype-harden`, and `@codemirror/view` without regressing markdown or editor tests.

**Architecture:** Land one independently testable upgrade per commit: Vite/plugin-react, Vitest/happy-dom, TypeScript 7 (root + website together), Shiki/streamdown-code/emoji data, then the three pinned-at-2.5/1.1.8/6.43.8 packages. Every task ends with `npm run check:web` green; website changes also run its `tsc` and production build.

**Tech Stack:** Vite 8 (Rolldown), `@vitejs/plugin-react` 6, Vitest 5, happy-dom 21, TypeScript 7, Next.js 16 website, Shiki 4, Streamdown, npm + bun lockfiles.

**Spec:** Outdated dependency audit run on 2026-12-18 (`npm outdated --json` in root/website/mobile; `cargo outdated --workspace --root-deps-only`); current manifests `package.json`, `website/package.json`.

## Global Constraints

- Do not mix any of these major upgrades into the existing safe-batch dependency commit; make one commit per task.
- Root and website `typescript` must move together to `~7.1.2` in the same task.
- Keep `happy-dom` exact-pinned at `21.0.4` (`--save-exact`) because its DOM event behavior affects CodeMirror tests.
- Keep `streamdown` behavior-gated: every markdown/editor test must pass before and after changing a pin; never rewrite a test solely to accept clearly broken UI behavior.
- Website public copy rules apply to any touched website file: no legacy branding, internal repo URLs, or rebrand wording.
- Do not use `--no-verify`; `.githooks/pre-push` must run unchanged.

## File Structure

- Modify `package.json`, `package-lock.json` — root desktop dependency versions and the temporary `@codemirror/view` override.
- Modify `vite.config.ts` — Vite 8 / plugin-react 6 build and plugin options.
- Modify `vitest.config.ts` — Vitest 5 configuration and happy-dom environment.
- Modify `tsconfig.json`, `tsconfig.node.json`, `host/tsconfig.json` — TypeScript 7 compiler flags.
- Modify `website/package.json`, `website/bun.lock`, `website/tsconfig.json` — website TypeScript 7 and `@types/node` 26.
- Modify `src/features/files/editor/codeHighlightEngine.ts`, `codeHighlightPlugin.ts`, `codeHighlight.worker.ts`, `src/features/files/ui/FilePreview.tsx`, `src/features/mobile/model/mobileHighlight.ts` — Shiki 4 / `@streamdown/code` 2 API compatibility.
- Modify `src/shared/lib/emojiData.ts` — `emojibase-data` 18 imports/types.
- Modify `src/features/sessions/ui/streamingMarkdown.ts`, `src/features/sessions/ui/AgentMarkdown.tsx` — streamdown/rehype-harden compatibility if required.
- Test: `src/features/files/editor/codeHighlightPlugin.test.ts`, `codeHighlightWorker.test.ts`, `src/features/files/ui/FilePaneNavigation.test.ts`, `src/features/files/ui/FilePaneLineEndings.test.ts`, `src/features/sessions/ui/streamingMarkdown.test.ts`, `src/features/sessions/ui/AgentMarkdownPresentation.test.ts`, `src/features/sessions/ui/MarkdownDocumentPreview.test.ts`.

---

### Task 1: Vite 8 and `@vitejs/plugin-react` 6

**Files:**
- Modify: `package.json`, `package-lock.json`, `vite.config.ts`
- Test: `npm run build`, `npm run host:build`, `npm run check:web`

**Interfaces:**
- Consumes: existing `vite.config.ts` `defineConfig(async ({ mode }) => ...)` and React plugin.
- Produces: Vite 8-compatible build config using the existing `index.html`, `quick-composer.html`, and `mono-chat.html` inputs.

- [ ] **Step 1: Confirm the baseline**

Run:
```bash
npm run check:web
```
Expected: 582 test files / 5901 tests passing, `tsc --noEmit` exit 0.

- [ ] **Step 2: Install Vite 8 and plugin-react 6**

```bash
npm install -D vite@^8.4.4 @vitejs/plugin-react@^6.3.1
npm ls vite @vitejs/plugin-react @tailwindcss/vite
```

Expected: one `vite` version; `@vitejs/plugin-react` 6.x and `@tailwindcss/vite` peer-compatible. If `@tailwindcss/vite` rejects Vite 8, run `npm view @tailwindcss/vite peerDependencies` and update `@tailwindcss/vite` to the release supporting Vite 8 in the same commit.

- [ ] **Step 3: Update `vite.config.ts` if Vite 8 rejects Rollup options**

Run:
```bash
npm run build
```

If Vite 8 reports `build.rollupOptions` deprecation/error, rename the `build.rollupOptions` key at `vite.config.ts:29` to the Vite 8 option (for example `rolldownOptions`) while keeping the same inputs: `main`, `quickComposer`, `monoChat`, and benchmark `workspaceBenchmark`.

- [ ] **Step 4: Verify build and host build**

```bash
npm run build
npm run host:build
```

Expected: both exit 0 and `dist/index.html`, `dist/quick-composer.html`, `dist/mono-chat.html` are emitted.

- [ ] **Step 5: Verify tests and commit**

```bash
npm run check:web
git add package.json package-lock.json vite.config.ts
git commit -m "chore(deps): upgrade Vite to 8 and plugin-react to 6"
```

---

### Task 2: Vitest 5, happy-dom 21, and CodeMirror override decision

**Files:**
- Modify: `package.json`, `package-lock.json`, `vitest.config.ts`
- Test: `src/features/files/ui/FilePaneNavigation.test.ts`, `src/features/files/ui/FilePaneLineEndings.test.ts`, full `npm run check:web`

**Interfaces:**
- Consumes: Vitest config and happy-dom environment from Task 1.
- Produces: Vitest 5 test runner, happy-dom 21.0.4, and either removal of the `@codemirror/view` override or a documented retained pin.

- [ ] **Step 1: Install Vitest 5 and happy-dom 21**

```bash
npm install -D vitest@^5.1.2
npm install -D --save-exact happy-dom@21.0.4
npm ls vitest happy-dom @codemirror/view
```

- [ ] **Step 2: Run the CodeMirror regression tests on the pinned view version**

```bash
npx vitest run src/features/files/ui/FilePaneNavigation.test.ts src/features/files/ui/FilePaneLineEndings.test.ts
```

Expected: PASS on `@codemirror/view` 6.43.8.

- [ ] **Step 3: Check whether happy-dom 21 allows dropping the CodeMirror override**

Temporarily remove the `"@codemirror/view": "6.43.8"` entry from the root `package.json` `overrides` object and run:
```bash
npm install
npx vitest run src/features/files/ui/FilePaneNavigation.test.ts src/features/files/ui/FilePaneLineEndings.test.ts
```

If both files pass on `@codemirror/view` 6.44.3, keep the override removed. If `Selection.#associateRange` / `Calls to EditorView.update are not allowed` failures remain, restore `"overrides": { "@codemirror/view": "6.43.8" }` in `package.json`, run `npm install`, and commit the override with the note in the commit message.

- [ ] **Step 4: Fix Vitest 5 config breakage**

Run:
```bash
npx vitest run src/features/files/ui/FilePaneNavigation.test.ts
```
If Vitest 5 rejects an option in `vitest.config.ts`, update only that option to the Vitest 5 equivalent (keep `environment: "happy-dom"`, setup files, and aliases unchanged).

- [ ] **Step 5: Run full web verification and commit**

```bash
npm run check:web
git add package.json package-lock.json vitest.config.ts
git commit -m "chore(deps): upgrade Vitest 5 and happy-dom 21"
```

---

### Task 3: TypeScript 7 for root and website, website `@types/node` 26

**Files:**
- Modify: `package.json`, `package-lock.json`, `tsconfig.json`, `tsconfig.node.json`, `host/tsconfig.json`
- Modify: `website/package.json`, `website/bun.lock`, `website/tsconfig.json`
- Test: `npx tsc --noEmit`, `npx tsc --noEmit -p host/tsconfig.json`, `npm run build`, `cd website && bunx tsc --noEmit && bun run build`

**Interfaces:**
- Consumes: root TypeScript 5.8.3 and website TypeScript 5.9.3 configurations.
- Produces: both packages on `typescript@~7.1.2`; website dev types on `@types/node@26.6.12`.

- [ ] **Step 1: Record baseline typecheck**

```bash
npx tsc --noEmit
npx tsc --noEmit -p host/tsconfig.json
cd website && bunx tsc --noEmit
```

- [ ] **Step 2: Install TypeScript 7 in both packages**

```bash
npm install -D typescript@~7.1.2
cd website
bun add -d typescript@~7.1.2 @types/node@26.6.12
```

- [ ] **Step 3: Fix compiler config/API errors from TS 7**

Run:
```bash
cd /c/Users/Acer/Desktop/monocode
npx tsc --noEmit
npx tsc --noEmit -p host/tsconfig.json
cd website && bunx tsc --noEmit
```

For any removed compiler option reported in `tsconfig.json`, `tsconfig.node.json`, `host/tsconfig.json`, or `website/tsconfig.json`, remove/replace only that option while preserving `strict: true`, `noEmit: true`, `moduleResolution: "bundler"`, and the existing `include`/`exclude` lists. For any new type error, fix the source type annotation at the reported `file:line`; do not weaken `strict` or add `@ts-expect-error` to new errors.

- [ ] **Step 4: Verify builds and commit**

```bash
npm run build
npm run host:build
cd website && bun run build
cd ..
git add package.json package-lock.json tsconfig.json tsconfig.node.json host/tsconfig.json website/package.json website/bun.lock website/tsconfig.json
git commit -m "chore(deps): upgrade TypeScript to 7 across desktop and website"
```

---

### Task 4: Shiki 4, `@streamdown/code` 2, and `emojibase-data` 18

**Files:**
- Modify: `package.json`, `package-lock.json`
- Modify: `src/features/files/editor/codeHighlightEngine.ts`, `src/features/files/editor/codeHighlightPlugin.ts`, `src/features/files/editor/codeHighlight.worker.ts`
- Modify: `src/features/files/ui/FilePreview.tsx`, `src/features/mobile/model/mobileHighlight.ts`, `src/shared/lib/emojiData.ts`
- Test: `src/features/files/editor/codeHighlightPlugin.test.ts`, `src/features/files/editor/codeHighlightWorker.test.ts`, `src/features/files/editor/editorDoc.test.ts`, plus any `emojiData` tests matched by `rg -l emojiData src --glob '*.test.*'`

**Interfaces:**
- Consumes: `HighlightOptions`, `HighlightResult`, `BundledLanguage`, `createJavaScriptRegexEngine`, `bundledLanguagesInfo`.
- Produces: Shiki 4-compatible highlighter creation/token types and emoji data v18 imports.

- [ ] **Step 1: Install the three upgrades**

```bash
npm install shiki@^4.6.1 @streamdown/code@^2.0.1 emojibase-data@^18.0.0
npm ls shiki @streamdown/code emojibase-data
```

- [ ] **Step 2: Run the code highlighting tests**

```bash
npx vitest run src/features/files/editor/codeHighlightPlugin.test.ts src/features/files/editor/codeHighlightWorker.test.ts src/features/files/editor/editorDoc.test.ts
```

If Shiki 4 changes `createHighlighter`, `codeToTokensBase`, token styles, or engine options, update `codeHighlightEngine.ts` / `codeHighlightPlugin.ts` and their mocks at the reported API lines; keep the existing token contract (`color`, `bgColor`, `darkColor`, `fontStyle`).

- [ ] **Step 3: Check emoji data behavior**

```bash
rg -n "emojibase-data|emojiData" src --glob '*.test.*'
npm run check:web
```

If `emojibase-data` 18 changes message/data keys used in `src/shared/lib/emojiData.ts:33-34`, update the adapter at that file to the new JSON shape while keeping the exported lookup API stable.

- [ ] **Step 4: Commit**

```bash
git add package.json package-lock.json src/features/files/editor src/features/files/ui/FilePreview.tsx src/features/mobile/model/mobileHighlight.ts src/shared/lib/emojiData.ts
git commit -m "chore(deps): upgrade Shiki 4, streamdown code 2, and emojibase 18"
```

---

### Task 5: Revisit held-back `streamdown`, `rehype-harden`, and `@codemirror/view`

**Files:**
- Modify: `package.json`, `package-lock.json`
- Modify: `src/features/sessions/ui/streamingMarkdown.ts`, `src/features/sessions/ui/AgentMarkdown.tsx`, `src/features/sessions/ui/documentImageSources.ts` if required
- Test: `src/features/sessions/ui/streamingMarkdown.test.ts`, `src/features/sessions/ui/AgentMarkdownPresentation.test.ts`, `src/features/sessions/ui/MarkdownDocumentPreview.test.ts`
- Test: `src/features/files/ui/FilePaneNavigation.test.ts`, `src/features/files/ui/FilePaneLineEndings.test.ts`

**Interfaces:**
- Consumes: pinned `streamdown` 2.5.0, `rehype-harden` 1.1.8, `@codemirror/view` 6.43.8.
- Produces: either all three on latest (`2.8.3`, `1.1.12`, `6.44.3`) with tests green, or explicitly retained pins with documented failing upstream behavior.

- [ ] **Step 1: Upgrade `streamdown` only**

```bash
npm install streamdown@^2.8.3
npx vitest run src/features/sessions/ui/streamingMarkdown.test.ts src/features/sessions/ui/AgentMarkdownPresentation.test.ts src/features/sessions/ui/MarkdownDocumentPreview.test.ts
```

If the failures are only in `streamingMarkdown.ts` block splitting / incomplete emphasis handling, inspect the rendered blocks with:
```bash
node --input-type=module -e 'import { parseMarkdownIntoBlocks } from "streamdown"; console.log(parseMarkdownIntoBlocks("First **unfinished\n\nSecond paragraph."))'
```
Update `streamingMarkdown.ts` to match the new block contract while preserving the existing streaming UI behavior; keep `MarkdownDocumentPreview` image behavior intact. If the test encodes an obsolete grouping and the rendered UI is correct, update the test expectation in `streamingMarkdown.test.ts:9` with the exact new expected blocks.

- [ ] **Step 2: Upgrade `rehype-harden` only**

```bash
npm install rehype-harden@^1.1.12
npx vitest run src/features/sessions/ui/MarkdownDocumentPreview.test.ts
```

If document images lose their restored path (`data-document-image` missing), restore the image-source restoration contract in `src/features/sessions/ui/AgentMarkdown.tsx` / `documentImageSources.ts` at the reported rehype plugin stage; verify all 14 tests in `MarkdownDocumentPreview.test.ts` pass before keeping the bump.

- [ ] **Step 3: Revisit `@codemirror/view` override**

If Task 2 kept the `6.43.8` override, remove it from `package.json` `overrides`, run `npm install`, and run:
```bash
npx vitest run src/features/files/ui/FilePaneNavigation.test.ts src/features/files/ui/FilePaneLineEndings.test.ts
```
Keep the override removed only if both files pass; otherwise restore it and record the failure in the commit message.

- [ ] **Step 4: Final verification and commit**

```bash
npm run check:web
cd website && bunx tsc --noEmit && bun run build && cd ..
git add package.json package-lock.json src/features/sessions/ui src/features/files/ui
git commit -m "chore(deps): refresh markdown and CodeMirror compatibility pins"
```

If no pin changed, skip the commit and record the retained pins and exact failing test names in the final task summary.

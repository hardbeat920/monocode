# Project 2C: Local `@codebase` Semantic / AST Index — Implementation Plan

1. **Rust Backend (`src-tauri/src/codebase_index.rs` & `src-tauri/src/lib.rs`)**
   - Implement SQLite FTS5 schema, incremental mtime/size/SHA-256 sync, language-aware symbol chunker, BM25 search with camelCase/snake_case tokenization, and Tauri commands (`index_codebase`, `search_codebase`, `codebase_index_status`, `clear_codebase_index`).
   - Register module & commands in `src-tauri/src/lib.rs`.
   - Add Rust unit tests for chunking, incremental updates, and search ranking; verify with `cargo test` & `cargo check`.

2. **Frontend Platform & `@codebase` Context (`src/platform/tauri/codebaseIndex.ts`, `src/features/codebase/codebaseMentions.ts`, `src/features/sessions/model/promptPreparation.ts`)**
   - Add typed Tauri wrappers for the 4 codebase index commands.
   - Implement `@codebase` virtual mention helpers, query extraction, and `applyCodebaseIndexToTurn` prompt injection.
   - Wire `applyCodebaseIndexToTurn` into `preparePrompt`.
   - Add Vitest tests in `src/features/codebase/codebaseMentions.test.ts` and verify `promptPreparation.test.ts`.

3. **Composer & Search UI (`src/features/sessions/ui/Composer.tsx`, `src/features/sessions/ui/FileMentionPicker.tsx`, `src/features/search/ui/SearchView.tsx`, `src/features/search/model/appSearch.ts`)**
   - Surface `@codebase` in `FileMentionPicker` and `Composer` `MentionRuns`, and warm the index for local projects.
   - Add `Symbols` scope in `SearchView` to search indexed symbols/chunks and jump to `startLine`.

4. **Verification**
   - Run `cargo fmt --check`, `cargo check --workspace`, `cargo test` (codebase_index tests), `npx tsc --noEmit`, and `npx vitest run`.

# Project 2C: Local `@codebase` Semantic / AST Index — Design Spec

**Date:** 2026-12-15
**Status:** Approved (Option A)

## Goal
Provide fast, zero-config, 100% offline codebase-wide symbol and semantic chunk retrieval via `@codebase` in the chat composer and a `Symbols` scope in Project Search—without external embedding models, API keys, or files written inside the user's repository.

## Architecture

### 1. Rust Indexer & SQLite FTS5 Store (`src-tauri/src/codebase_index.rs`)
- **Storage location:** `<app_data_dir>/codebase-index/<sha256(normalized_cwd)>.db` using `rusqlite` (already bundled with FTS5 enabled).
- **Schema:**
  - `files(relative TEXT PRIMARY KEY, mtime_ms INTEGER NOT NULL, size INTEGER NOT NULL, sha256 TEXT NOT NULL)`
  - `chunks(id INTEGER PRIMARY KEY, relative TEXT NOT NULL, symbol TEXT NOT NULL, kind TEXT NOT NULL, start_line INTEGER NOT NULL, end_line INTEGER NOT NULL, content TEXT NOT NULL)`
  - `chunks_fts USING fts5(relative, symbol, kind, content, content='chunks', content_rowid='id', tokenize='porter unicode61')` with insert/update/delete triggers.
- **Incremental Indexing:**
  - Reuses `list_project_files_sync_cancellable` from `crate::fs` so `.gitignore`, `node_modules`, `target`, etc. are respected consistently.
  - Skips binary files, lockfiles, and files > 256 KiB.
  - Compares `(mtime_ms, size)` against `files`; if unchanged, skips reading. If changed, computes SHA-256; only re-chunks files whose hash actually changed, and prunes deleted files.
- **Language-Aware Symbol & Block Chunking:**
  - Detects top-level and member declarations (`function`, `class`, `struct`, `enum`, `trait`, `impl`, `interface`, `type`, `const`, `method`, `section`) across TS/JS, Rust, Python, Go, Java/Kotlin/C#, C/C++, Ruby, PHP, Swift, CSS, SQL, and Markdown headings.
  - Tracks brace/indentation depth to keep each symbol's implementation together (splitting oversized blocks > 80 lines with 10-line overlap, and using 60-line sliding windows for unstructured files).
- **Search & Ranking:**
  - Tokenizes the natural-language query into lowercase terms plus `camelCase` / `snake_case` sub-tokens, builds a safe FTS5 `OR` query, and ranks with `bm25(chunks_fts, 2.0, 4.0, 0.5, 1.0)` (boosting `symbol` 4x and `relative` path 2x).
- **Tauri Commands:** `index_codebase`, `search_codebase`, `codebase_index_status`, `clear_codebase_index`.

### 2. Frontend `@codebase` Mention & Prompt Context (`src/features/codebase/`)
- Virtual mention `CODEBASE_MENTION_PATH = "pulsecode://codebase"` (`@codebase`) integrated into `sharedMentionIndex`, `FileMentionPicker`, and `Composer` (`MentionRuns`) with a dedicated icon and subtitle.
- `applyCodebaseIndexToTurn(text, cwd)` runs inside `preparePrompt` (`src/features/sessions/model/promptPreparation.ts`): when `@codebase` is present, it extracts the query, invokes `search_codebase(cwd, query, 8)`, and appends a bounded (~8,000 char) `Relevant codebase context (@codebase):` block with `relative:startLine-endLine (kind symbol)` headers.
- Background warmup triggers `indexCodebase(executionCwd)` when a local project is active in the composer.

### 3. Project Search `Symbols` Scope (`src/features/search/`)
- Adds a `Symbols` scope to `SearchView` backed by `searchCodebase(cwd, query, 20)`, allowing instant jump-to-symbol at `startLine`.

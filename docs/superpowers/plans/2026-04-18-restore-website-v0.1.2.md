# Restore Website to v0.1.2 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the working-tree contents of `website/` match tag `v0.1.2` exactly.

**Architecture:** Restore tracked website files from the tag, remove only website-local untracked files absent from that tag, then verify both tracked and untracked state. Do not alter files outside `website/`.

**Tech Stack:** Git; existing website project tooling only if needed for validation.

**Spec:** `docs/superpowers/specs/2026-04-18-restore-website-v0.1.2-design.md`

## Global Constraints

- Target ref: `v0.1.2`.
- Scope: `website/` only.
- Preserve root `pnpm-lock.yaml` and `pnpm-workspace.yaml`.
- Do not commit or publish.

## Review Focus

- Dirty website edits must be replaced by tag contents; verify tracked diff against tag is empty.
- Website untracked files must not survive unless present in tag; inspect `git status --short -- website/`.
- Root pnpm files must remain untouched; inspect their status after restore.
- Do not run broad cleanup or modify other paths.
- Restore must not be claimed complete if the tag is unavailable or checks fail.

---

### Task 1: Restore and verify website snapshot

**Files:**
- Modify: `website/**` from Git tag `v0.1.2`
- Remove: website-local untracked files absent from tag (currently `website/src/components/ShapeWavesFallback.tsx`)
- Preserve: root `pnpm-lock.yaml`, `pnpm-workspace.yaml`

**Interfaces:**
- Source snapshot: `v0.1.2:website/`
- Output condition: no tracked diff from `v0.1.2` under `website/`, and no unexpected website-local untracked files.

- [x] **Step 1: Confirm exact scope before changing files**

Run from repository root: `git -C .. status --short -- website/ pnpm-lock.yaml pnpm-workspace.yaml` and `git -C .. ls-tree -r --name-only v0.1.2 -- website/`
Expected: enumerate all dirty/untracked website paths and confirm tag exists; stop if additional untracked paths need user decision or root pnpm paths would be affected.

- [x] **Step 2: Restore tracked website files from tag**

Run from website directory: `git -C .. restore --source=v0.1.2 --worktree -- website/`
Expected: tracked files under `website/` match `v0.1.2`; index remains unchanged.

- [x] **Step 3: Remove identified untracked website-only addition**

From website directory, remove `src/components/ShapeWavesFallback.tsx` if still present and absent from `v0.1.2`. Do not use broad `git clean`.
Expected: no untracked website additions from current fallback work remain.

- [x] **Step 4: Verify restore and preserved files**

Run: `git -C .. diff --exit-code v0.1.2 -- website/`; `git -C .. status --short -- website/`; `git -C .. status --short -- pnpm-lock.yaml pnpm-workspace.yaml`
Expected: first command exits 0; no unexpected website-local status; root pnpm files retain their pre-restore state.

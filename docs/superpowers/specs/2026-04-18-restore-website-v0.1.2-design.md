# Restore Website to v0.1.2 — Design

- **Intent:** Make `website/` match Git tag `v0.1.2` exactly.
- **Goals:** Restore tracked website files to tag contents; remove website-only untracked additions absent from the tag; verify resulting website diff is empty against the tag.
- **Non-goals:** Change application code outside `website/`; remove root `pnpm-lock.yaml` or `pnpm-workspace.yaml`; commit or publish changes.
- **Approaches:** (1) Restore the entire `website/` tree from `v0.1.2`—recommended because it gives an exact, verifiable snapshot. (2) Selectively revert identified files—less destructive, but not an exact replacement and risks leaving newer website changes behind.
- **Chosen approach:** Whole `website/` snapshot restore to `v0.1.2`, keeping root pnpm files untouched. The user explicitly requested replacing the website with the tagged version.
- **Safety constraint:** Before applying, capture/inspect the exact affected paths; restore only `website/`. Afterward verify `git diff v0.1.2 -- website/` is empty and confirm root pnpm files remain untouched.
- **Implementation:** No code changes before approval of this design and its plan.

import { useSyncExternalStore } from "react";
import { Shield } from "../../../shared/ui/icons";
import { prettyCwd } from "../../../shared/lib/paths";
import { Modal } from "../../../shared/ui/Modal";
import {
  getWorktreeHookState,
  resolvePendingWorktreeHookTrust,
  subscribeWorktreeHookState,
} from "../model/worktreeHooks";

export function WorktreeHookTrustDialog() {
  const { pendingTrust } = useSyncExternalStore(
    subscribeWorktreeHookState,
    getWorktreeHookState,
  );
  if (!pendingTrust) return null;

  const { inspection } = pendingTrust;
  const shortHash = inspection.sha256.slice(0, 12);

  return (
    <Modal
      title="Trust repository worktree hooks?"
      description={prettyCwd(inspection.repoRoot)}
      size="md"
      fitViewport
      onClose={() => resolvePendingWorktreeHookTrust(false)}
    >
      <div className="flex flex-col gap-3 p-4 text-[13px] text-content/85">
        <div className="flex items-start gap-2.5 rounded-lg border border-amber-500/25 bg-amber-500/8 p-3 text-[12px] text-content/80">
          <Shield className="mt-0.5 size-4 shrink-0 text-amber-500" />
          <p className="leading-relaxed">
            This repository defines automated worktree hooks under{" "}
            <code className="font-mono text-content">.pulsecode/</code>. Review
            the commands below before trusting them on your machine. Editing
            these files later will require re-approval.
          </p>
        </div>

        <div className="flex flex-col gap-1.5 text-[12px]">
          <span className="font-medium text-content/70">Hook files</span>
          <div className="flex flex-wrap gap-1.5">
            {inspection.files.map((file) => (
              <code
                key={file}
                className="rounded border border-content/10 bg-content/5 px-2 py-0.5 font-mono text-[11px] text-content"
              >
                {file}
              </code>
            ))}
          </div>
        </div>

        {inspection.copyFiles.length > 0 ? (
          <div className="flex flex-col gap-1 text-[12px]">
            <span className="font-medium text-content/70">Copy files</span>
            <code className="rounded border border-content/10 bg-background-base px-2.5 py-1.5 font-mono text-[11px] text-content/85">
              {inspection.copyFiles.join(", ")}
            </code>
          </div>
        ) : null}

        {inspection.symlinkDirs.length > 0 ? (
          <div className="flex flex-col gap-1 text-[12px]">
            <span className="font-medium text-content/70">Link directories</span>
            <code className="rounded border border-content/10 bg-background-base px-2.5 py-1.5 font-mono text-[11px] text-content/85">
              {inspection.symlinkDirs.join(", ")}
            </code>
          </div>
        ) : null}

        {inspection.setupCommand ? (
          <div className="flex flex-col gap-1 text-[12px]">
            <span className="font-medium text-content/70">Setup command</span>
            <pre className="max-h-28 overflow-auto rounded border border-content/10 bg-background-base px-2.5 py-1.5 font-mono text-[11px] text-content">
              {inspection.setupCommand}
            </pre>
          </div>
        ) : null}

        {inspection.teardownCommand ? (
          <div className="flex flex-col gap-1 text-[12px]">
            <span className="font-medium text-content/70">Teardown command</span>
            <pre className="max-h-28 overflow-auto rounded border border-content/10 bg-background-base px-2.5 py-1.5 font-mono text-[11px] text-content">
              {inspection.teardownCommand}
            </pre>
          </div>
        ) : null}

        <div className="flex items-center justify-between pt-1 text-[11px] text-content/45">
          <span>SHA-256: {shortHash}</span>
          <div className="flex items-center gap-2 text-[12px]">
            <button
              type="button"
              onClick={() => resolvePendingWorktreeHookTrust(false)}
              className="rounded-md px-3 py-1.5 text-content/70 hover:bg-content/8 hover:text-content"
            >
              Skip setup
            </button>
            <button
              type="button"
              onClick={() => resolvePendingWorktreeHookTrust(true)}
              className="rounded-md bg-content px-3 py-1.5 font-medium text-background-base hover:opacity-90"
            >
              Trust &amp; Run Setup
            </button>
          </div>
        </div>
      </div>
    </Modal>
  );
}

import { useCallback, useEffect, useMemo, useState } from "react";
import { SecondaryButton } from "../../../shared/ui/SecondaryButton";
import {
  Check,
  FileScript,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
} from "../../../shared/ui/icons";
import {
  addProjectMemoryEntry,
  isProjectMemoryAutoInject,
  loadProjectMemory,
  removeProjectMemoryEntry,
  setProjectMemoryAutoInject,
  type ProjectMemoryEntry,
} from "../model/projectMemory";
import {
  loadProjectRuleFiles,
  saveProjectRuleFile,
  syncCanonicalRules,
  type ProjectRuleFile,
  type RuleSyncStatus,
  type RuleTargetId,
} from "../model/projectRules";

type Props = {
  cwd: string;
};

const STATUS_LABEL: Record<RuleSyncStatus, string> = {
  canonical: "Canonical",
  "in-sync": "In sync",
  "out-of-sync": "Out of sync",
  missing: "Missing",
};

const STATUS_CLASS: Record<RuleSyncStatus, string> = {
  canonical: "bg-accent/15 text-accent border-accent/30",
  "in-sync": "bg-emerald-500/15 text-emerald-400 border-emerald-500/30",
  "out-of-sync": "bg-amber-500/15 text-amber-400 border-amber-500/30",
  missing: "bg-content/5 text-content/50 border-stroke",
};

export function RulesPage({ cwd }: Props) {
  const [ruleFiles, setRuleFiles] = useState<ProjectRuleFile[]>([]);
  const [activeId, setActiveId] = useState<RuleTargetId>("agents");
  const [drafts, setDrafts] = useState<Partial<Record<RuleTargetId, string>>>({});
  const [syncTargets, setSyncTargets] = useState<RuleTargetId[]>([
    "claude",
    "cursor",
    "copilot",
  ]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [memoryEntries, setMemoryEntries] = useState<ProjectMemoryEntry[]>([]);
  const [autoInject, setAutoInject] = useState<boolean>(() =>
    isProjectMemoryAutoInject(cwd),
  );
  const [newTopic, setNewTopic] = useState("");
  const [newFact, setNewFact] = useState("");

  const refresh = useCallback(async () => {
    if (!cwd.trim()) {
      setRuleFiles([]);
      setMemoryEntries([]);
      return;
    }
    setLoading(true);
    try {
      const [rules, memory] = await Promise.all([
        loadProjectRuleFiles(cwd),
        loadProjectMemory(cwd, true),
      ]);
      setRuleFiles(rules);
      setDrafts((prev) => {
        const next: Partial<Record<RuleTargetId, string>> = {};
        for (const file of rules) {
          next[file.id] = prev[file.id] !== undefined && prev[file.id] !== file.content
            ? prev[file.id]
            : file.content;
        }
        return next;
      });
      setMemoryEntries(memory);
      setAutoInject(isProjectMemoryAutoInject(cwd));
    } finally {
      setLoading(false);
    }
  }, [cwd]);

  useEffect(() => {
    setDrafts({});
    void refresh();
  }, [refresh]);

  const activeFile = useMemo(
    () => ruleFiles.find((file) => file.id === activeId) ?? ruleFiles[0] ?? null,
    [ruleFiles, activeId],
  );

  const activeDraft = activeFile ? drafts[activeFile.id] ?? activeFile.content : "";
  const isDirty = activeFile ? activeDraft !== activeFile.content : false;

  const agentsFile = ruleFiles.find((f) => f.id === "agents");
  const canonicalDraft = agentsFile
    ? drafts.agents ?? agentsFile.content
    : "";

  const handleSaveActive = async () => {
    if (!activeFile || !cwd.trim()) return;
    setSaving(true);
    setFeedback(null);
    try {
      await saveProjectRuleFile(cwd, activeFile.relativePath, activeDraft);
      await refresh();
      setFeedback(`Saved ${activeFile.label}`);
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  };

  const handleSyncAll = async () => {
    if (!cwd.trim() || syncTargets.length === 0) return;
    setSyncing(true);
    setFeedback(null);
    try {
      const synced = await syncCanonicalRules(cwd, canonicalDraft, syncTargets);
      await refresh();
      setFeedback(
        synced.length > 0
          ? `Synced AGENTS.md to ${synced.length} target${synced.length === 1 ? "" : "s"}.`
          : "Saved AGENTS.md.",
      );
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : String(error));
    } finally {
      setSyncing(false);
    }
  };

  const toggleSyncTarget = (id: RuleTargetId) => {
    setSyncTargets((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  const handleToggleAutoInject = () => {
    const next = !autoInject;
    setAutoInject(next);
    setProjectMemoryAutoInject(cwd, next);
  };

  const handleAddMemory = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!newFact.trim() || !cwd.trim()) return;
    const updated = await addProjectMemoryEntry(cwd, newFact, newTopic);
    setMemoryEntries(updated);
    setNewFact("");
    setNewTopic("");
  };

  const handleRemoveMemory = async (id: string) => {
    if (!cwd.trim()) return;
    const updated = await removeProjectMemoryEntry(cwd, id);
    setMemoryEntries(updated);
  };

  if (!cwd.trim()) {
    return (
      <div className="rounded-xl border border-stroke bg-surface/40 p-6 text-sm text-content/60">
        Open a project folder to manage its unified CLI rules and project memory.
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-8">
      {/* Cross-CLI Rules Sync Card */}
      <section className="flex flex-col gap-4 rounded-xl border border-stroke bg-surface/40 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="flex items-center gap-2 text-sm font-semibold text-content">
              <FileScript className="h-4 w-4 text-accent" />
              Cross-CLI Rule Files
            </h3>
            <p className="mt-0.5 text-xs text-content/55">
              Keep <code className="text-content/80">AGENTS.md</code> as your canonical project rules and mirror it to Claude Code, Cursor, and Copilot.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <SecondaryButton
              type="button"
              onClick={() => void refresh()}
              disabled={loading}
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Refresh
            </SecondaryButton>
            <button
              type="button"
              onClick={() => void handleSyncAll()}
              disabled={syncing || syncTargets.length === 0}
              className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-3 py-1.5 text-xs font-medium text-white transition hover:opacity-90 disabled:opacity-50"
            >
              <Check className="h-3.5 w-3.5" />
              {syncing ? "Syncing..." : "Sync AGENTS.md → Selected"}
            </button>
          </div>
        </div>

        {/* Sync target checkboxes + status pills */}
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {ruleFiles.map((file) => {
            const isSelectedTarget = syncTargets.includes(file.id);
            return (
              <div
                key={file.id}
                onClick={() => setActiveId(file.id)}
                className={`flex cursor-pointer items-center justify-between gap-2 rounded-lg border px-3 py-2 transition ${
                  activeFile?.id === file.id
                    ? "border-accent/50 bg-accent/5"
                    : "border-stroke bg-surface/60 hover:border-content/20"
                }`}
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  {!file.canonical ? (
                    <input
                      type="checkbox"
                      aria-label={`Sync ${file.label}`}
                      checked={isSelectedTarget}
                      onChange={() => toggleSyncTarget(file.id)}
                      onClick={(e) => e.stopPropagation()}
                      className="h-3.5 w-3.5 accent-accent"
                    />
                  ) : null}
                  <div className="min-w-0">
                    <div className="truncate text-xs font-medium text-content">
                      {file.label}
                    </div>
                    <div className="truncate text-[11px] text-content/50">
                      {file.cliHint}
                    </div>
                  </div>
                </div>
                <span
                  className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-medium ${STATUS_CLASS[file.status]}`}
                >
                  {STATUS_LABEL[file.status]}
                </span>
              </div>
            );
          })}
        </div>

        {/* Active rule file editor */}
        {activeFile ? (
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between text-xs text-content/60">
              <span>
                Editing <strong className="text-content">{activeFile.relativePath}</strong>
                {isDirty ? " · unsaved changes" : ""}
              </span>
              <div className="flex items-center gap-2">
                {isDirty ? (
                  <button
                    type="button"
                    onClick={() =>
                      setDrafts((prev) => ({
                        ...prev,
                        [activeFile.id]: activeFile.content,
                      }))
                    }
                    className="text-xs text-content/60 hover:text-content"
                  >
                    Revert
                  </button>
                ) : null}
                <SecondaryButton
                  type="button"
                  onClick={() => void handleSaveActive()}
                  disabled={saving || (!isDirty && activeFile.exists)}
                >
                  {saving ? "Saving..." : activeFile.exists ? "Save file" : "Create file"}
                </SecondaryButton>
              </div>
            </div>
            <textarea
              aria-label={`Editor for ${activeFile.label}`}
              value={activeDraft}
              onChange={(e) =>
                setDrafts((prev) => ({
                  ...prev,
                  [activeFile.id]: e.target.value,
                }))
              }
              rows={10}
              placeholder={`# ${activeFile.label}\nWrite instructions shared across your coding agents...`}
              className="w-full rounded-lg border border-stroke bg-canvas/70 p-3 font-mono text-xs leading-relaxed text-content outline-none focus:border-accent/60"
            />
          </div>
        ) : null}

        {feedback ? (
          <div className="text-xs text-content/75">{feedback}</div>
        ) : null}
      </section>

      {/* Shared Project Memory Card */}
      <section className="flex flex-col gap-4 rounded-xl border border-stroke bg-surface/40 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="flex items-center gap-2 text-sm font-semibold text-content">
              <Sparkles className="h-4 w-4 text-accent" />
              Shared Project Memory
            </h3>
            <p className="mt-0.5 text-xs text-content/55">
              Stored in <code className="text-content/80">.pulsecode/memory.md</code> and automatically injected into prompts across every CLI.
            </p>
          </div>
          <label className="flex cursor-pointer items-center gap-2 text-xs text-content/80">
            <input
              type="checkbox"
              checked={autoInject}
              onChange={handleToggleAutoInject}
              className="h-3.5 w-3.5 accent-accent"
            />
            Auto-inject into prompts
          </label>
        </div>

        <form onSubmit={(e) => void handleAddMemory(e)} className="flex flex-wrap gap-2">
          <input
            type="text"
            value={newTopic}
            onChange={(e) => setNewTopic(e.target.value)}
            placeholder="Topic (optional, e.g. Build)"
            className="w-44 rounded-lg border border-stroke bg-canvas/70 px-3 py-1.5 text-xs text-content outline-none focus:border-accent/60"
          />
          <input
            type="text"
            value={newFact}
            onChange={(e) => setNewFact(e.target.value)}
            placeholder="Add a durable project fact (e.g. Always run pnpm test:unit before commit)"
            className="min-w-[240px] flex-1 rounded-lg border border-stroke bg-canvas/70 px-3 py-1.5 text-xs text-content outline-none focus:border-accent/60"
          />
          <SecondaryButton type="submit" disabled={!newFact.trim()}>
            <Plus className="h-3.5 w-3.5" />
            Add fact
          </SecondaryButton>
        </form>

        {memoryEntries.length === 0 ? (
          <div className="rounded-lg border border-dashed border-stroke px-4 py-5 text-center text-xs text-content/50">
            No project memory facts yet. Add conventions, test commands, or architecture gotchas above.
          </div>
        ) : (
          <ul className="flex flex-col gap-1.5">
            {memoryEntries.map((entry) => (
              <li
                key={entry.id}
                className="flex items-center justify-between gap-3 rounded-lg border border-stroke bg-surface/60 px-3 py-2 text-xs"
              >
                <div className="flex min-w-0 items-center gap-2">
                  {entry.topic ? (
                    <span className="shrink-0 rounded bg-accent/15 px-1.5 py-0.5 text-[10px] font-medium text-accent">
                      {entry.topic}
                    </span>
                  ) : null}
                  <span className="text-content/90">{entry.fact}</span>
                </div>
                <button
                  type="button"
                  aria-label={`Remove fact: ${entry.fact}`}
                  onClick={() => void handleRemoveMemory(entry.id)}
                  className="shrink-0 rounded p-1 text-content/45 transition hover:bg-content/10 hover:text-content"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

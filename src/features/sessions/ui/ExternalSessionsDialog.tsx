import {
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import type {
  ExternalSessionSummary,
  ExternalSessionTranscript,
} from "../../../integrations/harness";
import { supportsAcpDiscovery } from "../../../integrations/harness";
import { Modal } from "../../../shared/ui/Modal";
import {
  Check,
  CircleAlert,
  Copy,
  FolderOpen,
  Loader,
  MessageMultiple,
  Play,
  RefreshCw,
  Search,
  Terminal,
} from "../../../shared/ui/icons";
import { formatRelativeTime } from "../../inbox/model/githubTasks";
import type { SessionSummary } from "../data/sessionStore";
import {
  capabilityLabel,
  findExistingPulseCodeSession,
  harnessExternalCapability,
  importExternalSession,
  importManualExternalSession,
  listAllDiskExternalSessions,
  loadExternalTranscript,
  mergeExternalSessions,
  nativeResumeCommand,
  probeHarnessAcpSessions,
} from "../external/externalSessions";
import {
  HARNESSES,
  HARNESS_TITLE,
  type HarnessId,
  type Session,
} from "../model/session";

const ALL_HARNESSES: HarnessId[] = [...HARNESSES, "custom"];
import { HarnessIcon } from "./HarnessIcon";

type ScopeMode = "project" | "all";

type Props = {
  projectCwd: string;
  activeWorktreeCwd?: string;
  activeBranch?: string;
  existingSessions: readonly Pick<
    SessionSummary,
    "id" | "harness" | "providerSessionId" | "cwd"
  >[];
  recentProjects?: readonly { path: string; name?: string }[];
  onClose: () => void;
  onOpenExistingSession: (sessionId: string) => void;
  onSessionImported: (session: Session) => void;
};

function shortPath(path: string): string {
  const clean = path.trim().replace(/\\/g, "/").replace(/\/+$/, "");
  if (!clean) return "Unknown folder";
  const parts = clean.split("/");
  return parts.length <= 2 ? clean : `.../${parts.slice(-2).join("/")}`;
}

export function ExternalSessionsDialog({
  projectCwd,
  activeWorktreeCwd,
  activeBranch,
  existingSessions,
  recentProjects = [],
  onClose,
  onOpenExistingSession,
  onSessionImported,
}: Props) {
  const hasProject = Boolean(projectCwd && projectCwd !== "~");
  const [scope, setScope] = useState<ScopeMode>(hasProject ? "project" : "all");
  const [query, setQuery] = useState("");
  const [selectedHarnessFilter, setSelectedHarnessFilter] = useState<
    HarnessId | "all"
  >("all");
  const [diskSessions, setDiskSessions] = useState<ExternalSessionSummary[]>(
    [],
  );
  const [acpSessions, setAcpSessions] = useState<ExternalSessionSummary[]>([]);
  const [loadingList, setLoadingList] = useState(true);
  const [probingAcp, setProbingAcp] = useState(false);
  const [listError, setListError] = useState<string | null>(null);

  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [transcript, setTranscript] = useState<ExternalSessionTranscript | null>(
    null,
  );
  const [loadingTranscript, setLoadingTranscript] = useState(false);
  const [transcriptError, setTranscriptError] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const [manualOpen, setManualOpen] = useState(false);
  const [manualHarness, setManualHarness] = useState<HarnessId>("claude");
  const [manualId, setManualId] = useState("");
  const [manualTitle, setManualTitle] = useState("");
  const [targetFolder, setTargetFolder] = useState<string>(
    activeWorktreeCwd || (hasProject ? projectCwd : ""),
  );

  const folderOptions = useMemo(() => {
    const map = new Map<string, string>();
    if (hasProject) {
      map.set(projectCwd, shortPath(projectCwd));
    }
    if (activeWorktreeCwd && activeWorktreeCwd !== projectCwd) {
      map.set(activeWorktreeCwd, `Worktree: ${shortPath(activeWorktreeCwd)}`);
    }
    for (const p of recentProjects) {
      if (p.path && p.path !== "~" && !map.has(p.path)) {
        map.set(p.path, p.name || shortPath(p.path));
      }
    }
    return [...map.entries()].map(([path, label]) => ({ path, label }));
  }, [activeWorktreeCwd, hasProject, projectCwd, recentProjects]);

  const effectiveTargetCwd = useMemo(() => {
    if (hasProject) {
      const picked = targetFolder || projectCwd;
      if (
        picked === activeWorktreeCwd &&
        activeWorktreeCwd &&
        activeWorktreeCwd !== projectCwd
      ) {
        return { cwd: projectCwd, worktreeCwd: activeWorktreeCwd, branch: activeBranch };
      }
      return { cwd: picked, worktreeCwd: undefined, branch: undefined };
    }
    const first = targetFolder || folderOptions[0]?.path || "";
    return { cwd: first, worktreeCwd: undefined, branch: undefined };
  }, [activeBranch, activeWorktreeCwd, folderOptions, hasProject, projectCwd, targetFolder]);

  const fetchDiskSessions = useCallback(async () => {
    setLoadingList(true);
    setListError(null);
    try {
      const items = await listAllDiskExternalSessions({
        projectCwd: scope === "project" && hasProject ? projectCwd : undefined,
        limit: 300,
      });
      setDiskSessions(items);
    } catch (error) {
      setListError(error instanceof Error ? error.message : String(error));
    } finally {
      setLoadingList(false);
    }
  }, [hasProject, projectCwd, scope]);

  useEffect(() => {
    void fetchDiskSessions();
  }, [fetchDiskSessions]);

  const runAcpProbe = useCallback(
    async (harness: HarnessId) => {
      if (!supportsAcpDiscovery(harness)) return;
      setProbingAcp(true);
      try {
        const probeCwd = effectiveTargetCwd.worktreeCwd ?? effectiveTargetCwd.cwd;
        const found = await probeHarnessAcpSessions(harness, probeCwd);
        setAcpSessions((prev) =>
          mergeExternalSessions(
            prev.filter((item) => item.harness !== harness),
            found,
          ),
        );
      } finally {
        setProbingAcp(false);
      }
    },
    [effectiveTargetCwd.cwd, effectiveTargetCwd.worktreeCwd],
  );

  const mergedSessions = useMemo(
    () => mergeExternalSessions(diskSessions, acpSessions),
    [diskSessions, acpSessions],
  );

  const countsByHarness = useMemo(() => {
    const counts = new Map<HarnessId, number>();
    for (const s of mergedSessions) {
      counts.set(s.harness, (counts.get(s.harness) ?? 0) + 1);
    }
    return counts;
  }, [mergedSessions]);

  const visibleSessions = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return mergedSessions.filter((s) => {
      if (
        selectedHarnessFilter !== "all" &&
        s.harness !== selectedHarnessFilter
      ) {
        return false;
      }
      if (!needle) return true;
      return (
        s.title.toLowerCase().includes(needle) ||
        s.preview.toLowerCase().includes(needle) ||
        s.cwd.toLowerCase().includes(needle) ||
        s.providerSessionId.toLowerCase().includes(needle) ||
        HARNESS_TITLE[s.harness].toLowerCase().includes(needle)
      );
    });
  }, [mergedSessions, query, selectedHarnessFilter]);

  const selectedSummary = useMemo(() => {
    if (visibleSessions.length === 0) return null;
    if (selectedKey) {
      const exact = visibleSessions.find(
        (s) => `${s.harness}:${s.providerSessionId}` === selectedKey,
      );
      if (exact) return exact;
    }
    return visibleSessions[0] ?? null;
  }, [selectedKey, visibleSessions]);

  const selectableFolders = useMemo(() => {
    if (
      selectedSummary?.cwd &&
      selectedSummary.cwdExists &&
      !folderOptions.some((opt) => opt.path === selectedSummary.cwd)
    ) {
      return [
        ...folderOptions,
        {
          path: selectedSummary.cwd,
          label: `Origin: ${shortPath(selectedSummary.cwd)}`,
        },
      ];
    }
    return folderOptions;
  }, [folderOptions, selectedSummary]);

  useEffect(() => {
    if (!selectedSummary) {
      setTranscript(null);
      setTranscriptError(null);
      return;
    }
    let cancelled = false;
    setLoadingTranscript(true);
    setTranscriptError(null);
    void loadExternalTranscript(
      selectedSummary,
      effectiveTargetCwd.worktreeCwd ?? effectiveTargetCwd.cwd,
    )
      .then((loaded) => {
        if (!cancelled) setTranscript(loaded);
      })
      .catch((error) => {
        if (!cancelled) {
          setTranscript({ summary: selectedSummary, messages: [] });
          setTranscriptError(
            error instanceof Error ? error.message : String(error),
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingTranscript(false);
      });
    return () => {
      cancelled = true;
    };
  }, [
    effectiveTargetCwd.cwd,
    effectiveTargetCwd.worktreeCwd,
    selectedSummary,
  ]);

  const existingMatch = useMemo(
    () =>
      selectedSummary
        ? findExistingPulseCodeSession(existingSessions, selectedSummary)
        : null,
    [existingSessions, selectedSummary],
  );

  const handleCopy = useCallback((key: string, text: string) => {
    void navigator.clipboard?.writeText(text).then(() => {
      setCopiedKey(key);
      setTimeout(() => {
        setCopiedKey((curr) => (curr === key ? null : curr));
      }, 1500);
    });
  }, []);

  const handleImportSelected = useCallback(async () => {
    if (!selectedSummary) return;
    if (!effectiveTargetCwd.cwd) {
      setImportError("Open or choose a target folder before importing.");
      return;
    }
    setImporting(true);
    setImportError(null);
    try {
      const session = await importExternalSession({
        summary: selectedSummary,
        transcript,
        targetCwd: effectiveTargetCwd.cwd,
        targetWorktreeCwd: effectiveTargetCwd.worktreeCwd,
        targetBranch: effectiveTargetCwd.branch,
      });
      onSessionImported(session);
      onClose();
    } catch (error) {
      setImportError(error instanceof Error ? error.message : String(error));
    } finally {
      setImporting(false);
    }
  }, [
    effectiveTargetCwd.branch,
    effectiveTargetCwd.cwd,
    effectiveTargetCwd.worktreeCwd,
    onClose,
    onSessionImported,
    selectedSummary,
    transcript,
  ]);

  const handleManualImport = useCallback(
    async (event: React.FormEvent) => {
      event.preventDefault();
      if (!effectiveTargetCwd.cwd) {
        setImportError("Choose a target folder first.");
        return;
      }
      setImporting(true);
      setImportError(null);
      try {
        const session = await importManualExternalSession({
          harness: manualHarness,
          providerSessionId: manualId,
          targetCwd: effectiveTargetCwd.cwd,
          targetWorktreeCwd: effectiveTargetCwd.worktreeCwd,
          targetBranch: effectiveTargetCwd.branch,
          title: manualTitle,
        });
        onSessionImported(session);
        onClose();
      } catch (error) {
        setImportError(error instanceof Error ? error.message : String(error));
      } finally {
        setImporting(false);
      }
    },
    [
      effectiveTargetCwd.branch,
      effectiveTargetCwd.cwd,
      effectiveTargetCwd.worktreeCwd,
      manualHarness,
      manualId,
      manualTitle,
      onClose,
      onSessionImported,
    ],
  );

  const filterHarnesses = useMemo(() => {
    const withCounts = ALL_HARNESSES.filter(
      (id) => (countsByHarness.get(id) ?? 0) > 0,
    );
    const acpWithNoHits = ALL_HARNESSES.filter(
      (id) =>
        (countsByHarness.get(id) ?? 0) === 0 &&
        harnessExternalCapability(id) !== "stateless",
    );
    return [...withCounts, ...acpWithNoHits];
  }, [countsByHarness]);

  return (
    <Modal
      onClose={onClose}
      title="Import External CLI Session"
      description="Scan, preview, and resume sessions started outside PulseCode across all harnesses."
      size="lg"
      fitViewport
      solidSurface
      className="h-[min(680px,calc(100dvh-48px))] w-[min(960px,calc(100vw-24px))]"
    >
      <div className="flex h-full min-h-0 flex-col">
        {/* Toolbar */}
        <div className="flex flex-wrap items-center gap-2 border-b border-stroke px-4 py-2.5">
          <div className="relative min-w-[200px] flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-content/45" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search title, prompt, session ID, or folder…"
              className="h-8 w-full rounded-lg border border-stroke bg-content/[0.04] pr-3 pl-8 text-[12.5px] text-content placeholder:text-content/40 focus:border-accent/60 focus:outline-none"
            />
          </div>

          {hasProject ? (
            <div
              role="group"
              aria-label="Folder scope"
              className="flex rounded-lg border border-stroke bg-content/[0.03] p-0.5 text-[11.5px]"
            >
              <button
                type="button"
                onClick={() => setScope("project")}
                className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                  scope === "project"
                    ? "bg-selection text-content"
                    : "text-content/60 hover:text-content"
                }`}
              >
                Current project
              </button>
              <button
                type="button"
                onClick={() => setScope("all")}
                className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                  scope === "all"
                    ? "bg-selection text-content"
                    : "text-content/60 hover:text-content"
                }`}
              >
                All folders
              </button>
            </div>
          ) : null}

          <button
            type="button"
            onClick={() => {
              void fetchDiskSessions();
              if (
                selectedHarnessFilter !== "all" &&
                supportsAcpDiscovery(selectedHarnessFilter)
              ) {
                void runAcpProbe(selectedHarnessFilter);
              }
            }}
            disabled={loadingList || probingAcp}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-stroke bg-content/[0.04] px-2.5 text-[12px] font-medium text-content/80 hover:bg-content/[0.08] disabled:opacity-50"
          >
            <RefreshCw
              className={`size-3.5 ${loadingList || probingAcp ? "animate-spin" : ""}`}
            />
            Refresh
          </button>

          <button
            type="button"
            onClick={() => {
              setManualOpen((v) => !v);
              setImportError(null);
            }}
            className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-[12px] font-medium transition-colors ${
              manualOpen
                ? "border-accent/50 bg-accent/15 text-accent"
                : "border-stroke bg-content/[0.04] text-content/80 hover:bg-content/[0.08]"
            }`}
          >
            <Terminal className="size-3.5" />
            Resume by ID
          </button>
        </div>

        {/* Harness Filter Pills */}
        <div className="flex items-center gap-1.5 overflow-x-auto border-b border-stroke px-4 py-2">
          <button
            type="button"
            onClick={() => setSelectedHarnessFilter("all")}
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11.5px] font-medium transition-colors ${
              selectedHarnessFilter === "all"
                ? "border-accent/45 bg-accent/15 text-content"
                : "border-stroke bg-transparent text-content/65 hover:bg-content/[0.05] hover:text-content"
            }`}
          >
            All
            <span className="text-[10.5px] text-content/50 tabular-nums">
              {mergedSessions.length}
            </span>
          </button>
          {filterHarnesses.map((id) => {
            const count = countsByHarness.get(id) ?? 0;
            const active = selectedHarnessFilter === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setSelectedHarnessFilter(id)}
                className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11.5px] font-medium transition-colors ${
                  active
                    ? "border-accent/45 bg-accent/15 text-content"
                    : "border-stroke bg-transparent text-content/65 hover:bg-content/[0.05] hover:text-content"
                }`}
              >
                <HarnessIcon harness={id} className="size-3.5" />
                <span>{HARNESS_TITLE[id]}</span>
                {count > 0 ? (
                  <span className="text-[10.5px] text-content/55 tabular-nums">
                    {count}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>

        {/* Manual ID panel */}
        {manualOpen ? (
          <form
            onSubmit={(e) => void handleManualImport(e)}
            className="flex flex-wrap items-end gap-2.5 border-b border-stroke bg-content/[0.03] px-4 py-3"
          >
            <label className="flex flex-col gap-1 text-[11px] font-medium text-content/65">
              Harness
              <select
                value={manualHarness}
                onChange={(e) => setManualHarness(e.target.value as HarnessId)}
                className="h-8 rounded-lg border border-stroke bg-background-base px-2 text-[12px] text-content focus:border-accent/60 focus:outline-none"
              >
                {ALL_HARNESSES.map((id) => {
                  const cap = harnessExternalCapability(id);
                  return (
                    <option
                      key={id}
                      value={id}
                      disabled={cap === "stateless"}
                    >
                      {HARNESS_TITLE[id]} ({capabilityLabel(cap)})
                    </option>
                  );
                })}
              </select>
            </label>

            <label className="flex min-w-[220px] flex-1 flex-col gap-1 text-[11px] font-medium text-content/65">
              External Session ID
              <input
                type="text"
                value={manualId}
                onChange={(e) => setManualId(e.target.value)}
                placeholder="Paste UUID or provider session ID…"
                className="h-8 rounded-lg border border-stroke bg-background-base px-2.5 font-mono text-[12px] text-content placeholder:text-content/35 focus:border-accent/60 focus:outline-none"
              />
            </label>

            <label className="flex min-w-[160px] flex-col gap-1 text-[11px] font-medium text-content/65">
              Title (optional)
              <input
                type="text"
                value={manualTitle}
                onChange={(e) => setManualTitle(e.target.value)}
                placeholder="Custom tab title"
                className="h-8 rounded-lg border border-stroke bg-background-base px-2.5 text-[12px] text-content placeholder:text-content/35 focus:border-accent/60 focus:outline-none"
              />
            </label>

            <button
              type="submit"
              disabled={importing || !manualId.trim()}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent px-3 text-[12px] font-semibold text-white hover:opacity-95 disabled:opacity-50"
            >
              <Play className="size-3.5" />
              Bind & Resume
            </button>
          </form>
        ) : null}

        {importError ? (
          <div className="flex items-center gap-2 border-b border-red-500/25 bg-red-500/10 px-4 py-2 text-[12px] text-red-400">
            <CircleAlert className="size-4 shrink-0" />
            <span className="truncate">{importError}</span>
          </div>
        ) : null}

        {/* Split body */}
        <div className="grid min-h-0 flex-1 grid-cols-1 md:grid-cols-[360px_1fr]">
          {/* Left session list */}
          <div className="min-h-0 overflow-y-auto border-b border-stroke md:border-r md:border-b-0">
            {listError ? (
              <div className="p-4 text-[12.5px] text-red-400">
                Failed to scan sessions: {listError}
              </div>
            ) : loadingList && visibleSessions.length === 0 ? (
              <div className="flex items-center gap-2 p-6 text-[12.5px] text-content/55">
                <Loader className="size-4 animate-spin" />
                Scanning local harness session stores…
              </div>
            ) : visibleSessions.length === 0 ? (
              <div className="flex flex-col items-start gap-2.5 p-5 text-[12.5px] text-content/60">
                <p>
                  {selectedHarnessFilter !== "all"
                    ? `No external ${HARNESS_TITLE[selectedHarnessFilter]} sessions found${scope === "project" ? " for this folder" : ""}.`
                    : "No external CLI sessions matched your filter."}
                </p>
                {selectedHarnessFilter !== "all" &&
                supportsAcpDiscovery(selectedHarnessFilter) ? (
                  <button
                    type="button"
                    onClick={() => void runAcpProbe(selectedHarnessFilter)}
                    disabled={probingAcp}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-stroke bg-content/[0.05] px-3 py-1.5 text-[12px] font-medium text-content hover:bg-content/[0.09] disabled:opacity-50"
                  >
                    <RefreshCw
                      className={`size-3.5 ${probingAcp ? "animate-spin" : ""}`}
                    />
                    Query live via ACP session/list
                  </button>
                ) : null}
                {scope === "project" && hasProject ? (
                  <button
                    type="button"
                    onClick={() => setScope("all")}
                    className="text-[12px] font-medium text-accent hover:underline"
                  >
                    Show sessions across all folders
                  </button>
                ) : null}
              </div>
            ) : (
              <ul className="divide-y divide-stroke/70">
                {visibleSessions.map((item) => {
                  const key = `${item.harness}:${item.providerSessionId}`;
                  const active =
                    selectedSummary &&
                    `${selectedSummary.harness}:${selectedSummary.providerSessionId}` ===
                      key;
                  const linked = findExistingPulseCodeSession(
                    existingSessions,
                    item,
                  );
                  return (
                    <li key={key}>
                      <button
                        type="button"
                        onClick={() => setSelectedKey(key)}
                        className={`flex w-full flex-col gap-1 px-3.5 py-2.5 text-left transition-colors ${
                          active
                            ? "bg-selection text-content"
                            : "hover:bg-content/[0.04]"
                        }`}
                      >
                        <div className="flex items-center gap-2">
                          <HarnessIcon
                            harness={item.harness}
                            className="size-3.5 shrink-0"
                          />
                          <span className="min-w-0 flex-1 truncate text-[12.5px] font-semibold text-content">
                            {item.title}
                          </span>
                          <span className="shrink-0 text-[11px] text-content/45">
                            {item.updatedAt
                              ? formatRelativeTime(new Date(item.updatedAt).toISOString())
                              : ""}
                          </span>
                        </div>
                        {item.preview && item.preview !== item.title ? (
                          <p className="line-clamp-1 text-[11.5px] text-content/60">
                            {item.preview}
                          </p>
                        ) : null}
                        <div className="flex flex-wrap items-center gap-1.5 text-[10.5px] text-content/50">
                          <span className="inline-flex items-center gap-1 truncate">
                            <FolderOpen className="size-3 shrink-0" />
                            {shortPath(item.cwd)}
                          </span>
                          {!item.cwdExists && item.cwd ? (
                            <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-amber-400">
                              Moved/deleted
                            </span>
                          ) : null}
                          {item.messageCount > 0 ? (
                            <span>· {item.messageCount} msgs</span>
                          ) : null}
                          {linked ? (
                            <span className="ml-auto rounded bg-accent/15 px-1.5 py-0.5 font-medium text-accent">
                              In PulseCode
                            </span>
                          ) : null}
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {/* Right transcript preview & import pane */}
          <div className="flex min-h-0 flex-col">
            {!selectedSummary ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-2 p-8 text-center text-[13px] text-content/50">
                <MessageMultiple className="size-7 opacity-40" />
                <p>Select an external session to preview and resume it in PulseCode.</p>
              </div>
            ) : (
              <>
                <div className="flex flex-col gap-2 border-b border-stroke px-4 py-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <HarnessIcon
                        harness={selectedSummary.harness}
                        className="size-4 shrink-0"
                      />
                      <h3 className="truncate text-[13.5px] font-semibold text-content">
                        {selectedSummary.title}
                      </h3>
                    </div>
                    <span className="shrink-0 rounded-full border border-stroke px-2 py-0.5 text-[10.5px] text-content/65">
                      {HARNESS_TITLE[selectedSummary.harness]}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-content/55">
                    <span className="inline-flex items-center gap-1 font-mono">
                      ID: {selectedSummary.providerSessionId}
                      <button
                        type="button"
                        onClick={() =>
                          handleCopy("id", selectedSummary.providerSessionId)
                        }
                        title="Copy provider session ID"
                        className="rounded p-0.5 hover:bg-content/10 hover:text-content"
                      >
                        {copiedKey === "id" ? (
                          <Check className="size-3 text-accent" />
                        ) : (
                          <Copy className="size-3" />
                        )}
                      </button>
                    </span>
                    {selectedSummary.model ? (
                      <span>Model: {selectedSummary.model}</span>
                    ) : null}
                    {selectedSummary.cwd ? (
                      <span className="truncate">
                        Origin: {selectedSummary.cwd}
                      </span>
                    ) : null}
                  </div>

                  {selectableFolders.length > 0 ? (
                    <div className="flex items-center gap-2 pt-0.5 text-[11.5px]">
                      <span className="text-content/55">Target folder:</span>
                      <select
                        value={
                          selectableFolders.some((o) => o.path === targetFolder)
                            ? targetFolder
                            : (selectableFolders[0]?.path ?? "")
                        }
                        onChange={(e) => setTargetFolder(e.target.value)}
                        className="h-7 min-w-0 flex-1 rounded-md border border-stroke bg-content/[0.04] px-2 text-[11.5px] text-content focus:border-accent/60 focus:outline-none"
                      >
                        {selectableFolders.map((opt) => (
                          <option key={opt.path} value={opt.path}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  ) : null}
                </div>

                {/* Messages preview */}
                <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
                  {loadingTranscript ? (
                    <div className="flex items-center gap-2 text-[12.5px] text-content/55">
                      <Loader className="size-4 animate-spin" />
                      Loading conversation transcript…
                    </div>
                  ) : transcriptError ? (
                    <p className="text-[12px] text-amber-400">
                      Preview unavailable ({transcriptError}). You can still bind and resume this session ID directly.
                    </p>
                  ) : !transcript || transcript.messages.length === 0 ? (
                    <p className="text-[12.5px] text-content/55">
                      No pre-loaded messages found on disk. Importing will bind session ID{" "}
                      <span className="font-mono">{selectedSummary.providerSessionId}</span> so your next turn resumes it.
                    </p>
                  ) : (
                    <div className="flex flex-col gap-2.5">
                      {transcript.messages.slice(0, 60).map((msg) => (
                        <div
                          key={msg.id}
                          className={`rounded-xl border px-3 py-2 text-[12.5px] leading-relaxed ${
                            msg.role === "user"
                              ? "border-accent/25 bg-accent/[0.07] text-content"
                              : "border-stroke bg-content/[0.025] text-content/90"
                          }`}
                        >
                          <div className="mb-1 flex items-center justify-between text-[10.5px] font-semibold uppercase tracking-wide text-content/50">
                            <span>{msg.role === "user" ? "User" : "Assistant"}</span>
                            {msg.toolCalls?.length ? (
                              <span>{msg.toolCalls.length} tool call(s)</span>
                            ) : null}
                          </div>
                          {msg.reasoning ? (
                            <p className="mb-1.5 line-clamp-2 text-[11px] italic text-content/50">
                              Thinking: {msg.reasoning}
                            </p>
                          ) : null}
                          {msg.text ? (
                            <p className="whitespace-pre-wrap break-words line-clamp-6">
                              {msg.text}
                            </p>
                          ) : null}
                        </div>
                      ))}
                      {transcript.messages.length > 60 ? (
                        <p className="text-center text-[11px] text-content/45">
                          Showing first 60 of {transcript.messages.length} messages (all messages import).
                        </p>
                      ) : null}
                    </div>
                  )}
                </div>

                {/* Footer actions */}
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-stroke px-4 py-2.5">
                  <div>
                    {(() => {
                      const cliCmd = nativeResumeCommand(
                        selectedSummary.harness,
                        selectedSummary.providerSessionId,
                      );
                      if (!cliCmd) return null;
                      return (
                        <button
                          type="button"
                          onClick={() => handleCopy("cli", cliCmd)}
                          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-stroke bg-content/[0.03] px-2.5 text-[11.5px] text-content/75 hover:bg-content/[0.07]"
                        >
                          {copiedKey === "cli" ? (
                            <Check className="size-3.5 text-accent" />
                          ) : (
                            <Terminal className="size-3.5" />
                          )}
                          Copy `{cliCmd}`
                        </button>
                      );
                    })()}
                  </div>

                  <div className="flex items-center gap-2">
                    {existingMatch ? (
                      <>
                        <button
                          type="button"
                          onClick={() => void handleImportSelected()}
                          disabled={importing}
                          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-stroke px-3 text-[12px] font-medium text-content/75 hover:bg-content/[0.06] disabled:opacity-50"
                        >
                          Import Fresh Copy
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            onOpenExistingSession(existingMatch.id);
                            onClose();
                          }}
                          className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent px-3.5 text-[12px] font-semibold text-white hover:opacity-95"
                        >
                          Open in PulseCode
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void handleImportSelected()}
                        disabled={importing}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent px-3.5 text-[12px] font-semibold text-white hover:opacity-95 disabled:opacity-50"
                      >
                        <Play className="size-3.5" />
                        {importing ? "Importing…" : "Import & Resume"}
                      </button>
                    )}
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </Modal>
  );
}

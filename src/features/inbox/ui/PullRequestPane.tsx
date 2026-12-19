import { openUrl } from "@tauri-apps/plugin-opener";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  CircleX,
  ExternalLink,
  LoaderCircle,
  RefreshCw,
} from "../../../shared/ui/icons";
import { IconButton } from "../../../app/shell/TitleBar";
import type { PullRequestTabSource } from "../../workspace/model/layout";
import type { CiRepairRequest } from "../model/ciRepair";
import type { SessionSummary } from "../../sessions/data/sessionStore";
import {
  githubRepo,
  githubWorkItem,
  inboxItemKey,
  peekGithubWorkItem,
  type GithubTaskKind,
  type GithubWorkItem,
  type InboxItem,
} from "../model/githubTasks";
import { InboxDetail } from "./InboxView";

export type PullRequestRepairHandler = (
  item: InboxItem,
  request: CiRepairRequest,
  sessionId?: string,
) => Promise<void>;

type Props = {
  fileId: string;
  cwd: string;
  source: PullRequestTabSource;
  visible?: boolean;
  repairSessions?: readonly SessionSummary[];
  onRepairChecks?: PullRequestRepairHandler;
  onOpenSession?: (sessionId: string) => void | Promise<void>;
  onUpdateTab?: (fileId: string, patch: Partial<PullRequestTabSource>) => void;
};

async function resolveGithubWorkItem(
  cwd: string,
  repo: string,
  preferredKind: GithubTaskKind | undefined,
  number: number,
  force: boolean,
): Promise<GithubWorkItem> {
  const first: GithubTaskKind = preferredKind ?? "pr";
  try {
    return await githubWorkItem(cwd, repo, first, number, { force });
  } catch (firstError) {
    if (preferredKind) throw firstError;
    try {
      return await githubWorkItem(cwd, repo, "issue", number, { force });
    } catch {
      throw firstError;
    }
  }
}

function peekResolvedItem(
  cwd: string,
  source: PullRequestTabSource,
): InboxItem | null {
  const repo = source.repo?.trim();
  if (!repo) return null;
  const cached = source.kind
    ? peekGithubWorkItem(repo, source.kind, source.number)
    : (peekGithubWorkItem(repo, "pr", source.number) ??
      peekGithubWorkItem(repo, "issue", source.number));
  return cached ? { ...cached, projectPath: cwd, provider: "github" } : null;
}

export function PullRequestPane({
  fileId,
  cwd,
  source,
  visible = true,
  repairSessions,
  onRepairChecks,
  onOpenSession,
  onUpdateTab,
}: Props) {
  const onUpdateTabRef = useRef(onUpdateTab);
  onUpdateTabRef.current = onUpdateTab;

  const [item, setItem] = useState<InboxItem | null>(() =>
    peekResolvedItem(cwd, source),
  );
  const [resolvedRepo, setResolvedRepo] = useState<string>(
    source.repo?.trim() ?? "",
  );
  const [loading, setLoading] = useState<boolean>(
    () => peekResolvedItem(cwd, source) == null,
  );
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const requestIdRef = useRef(0);
  const loadedTargetRef = useRef<string | null>(null);

  const load = useCallback(
    async (force: boolean) => {
      const requestId = ++requestIdRef.current;
      if (force) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      setError(null);
      try {
        let repo = source.repo?.trim() ?? "";
        if (!repo) {
          repo = (await githubRepo(cwd)).trim();
          if (requestIdRef.current !== requestId) return;
          if (!repo) {
            throw new Error(
              "Could not determine a GitHub repository for this project.",
            );
          }
          setResolvedRepo(repo);
        }
        const fetched = await resolveGithubWorkItem(
          cwd,
          repo,
          source.kind,
          source.number,
          force,
        );
        if (requestIdRef.current !== requestId) return;
        const inboxItem: InboxItem = {
          ...fetched,
          repo: fetched.repo || repo,
          projectPath: cwd,
          provider: "github",
        };
        loadedTargetRef.current = `${cwd}:${inboxItem.repo.toLowerCase()}:${fetched.kind}:${source.number}`;
        setItem(inboxItem);
        setResolvedRepo(inboxItem.repo);
        onUpdateTabRef.current?.(fileId, {
          repo: inboxItem.repo,
          kind: fetched.kind,
          title: inboxItem.title,
          url: inboxItem.url,
        });
        if (force) setRevision((prev) => prev + 1);
      } catch (reason: unknown) {
        if (requestIdRef.current !== requestId) return;
        setError(reason instanceof Error ? reason.message : String(reason));
      } finally {
        if (requestIdRef.current === requestId) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [cwd, fileId, source.kind, source.number, source.repo],
  );

  useEffect(() => {
    const repoKey = source.repo?.trim().toLowerCase() ?? "";
    const targetKey =
      repoKey && source.kind
        ? `${cwd}:${repoKey}:${source.kind}:${source.number}`
        : null;
    if (targetKey && loadedTargetRef.current === targetKey) {
      return;
    }
    const cached = peekResolvedItem(cwd, source);
    if (cached) {
      loadedTargetRef.current = `${cwd}:${cached.repo.toLowerCase()}:${cached.kind === "issue" ? "issue" : "pr"}:${source.number}`;
      setItem(cached);
      setResolvedRepo(cached.repo);
      setLoading(false);
      onUpdateTabRef.current?.(fileId, {
        repo: cached.repo,
        kind: cached.kind === "issue" ? "issue" : "pr",
        title: cached.title,
        url: cached.url,
      });
    } else {
      loadedTargetRef.current = null;
      setItem(null);
      setResolvedRepo(source.repo?.trim() ?? "");
    }
    void load(false);
  }, [cwd, fileId, load, source.kind, source.number, source.repo]);

  const fallbackUrl =
    source.url?.trim() ||
    (resolvedRepo
      ? `https://github.com/${resolvedRepo}/${source.kind === "issue" ? "issues" : "pull"}/${source.number}`
      : null);

  return (
    <div
      data-pr-pane
      aria-busy={loading || refreshing}
      className="@container/linked relative flex h-full min-h-0 min-w-0 flex-col bg-background-base text-content"
    >
      {item ? (
        <>
          <div className="absolute top-[5px] right-2 z-30">
            <IconButton
              label="Refresh pull request"
              onClick={() => void load(true)}
              disabled={refreshing}
            >
              <RefreshCw
                className={`size-3.5 ${refreshing ? "animate-spin" : ""}`}
                strokeWidth={1.75}
              />
            </IconButton>
          </div>
          <InboxDetail
            key={inboxItemKey(item)}
            item={item}
            cwd={cwd}
            projects={[]}
            revision={revision}
            relatedSessions={[]}
            mode="panel"
            visible={visible}
            repairSessions={repairSessions}
            onRepairChecks={onRepairChecks}
            onOpenSession={onOpenSession}
            onItemChange={(next) => {
              setItem(next);
              onUpdateTabRef.current?.(fileId, {
                repo: next.repo,
                kind: next.kind === "issue" ? "issue" : "pr",
                title: next.title,
                url: next.url,
              });
            }}
          />
        </>
      ) : error ? (
        <div className="flex h-full flex-col items-center justify-center gap-3 px-8 text-center">
          <CircleX className="size-5 text-rose-400/90" strokeWidth={1.75} />
          <p className="text-[13px] font-medium text-content/85">
            Could not load #{source.number}
          </p>
          <p role="alert" className="max-w-sm text-[12px] text-content/55">
            {error}
          </p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void load(true)}
              className="inline-flex h-7 items-center gap-1.5 rounded-md border border-content/15 px-3 text-[12px] text-content/80 hover:bg-content/5"
            >
              <RefreshCw className="size-3.5" strokeWidth={1.75} />
              Retry
            </button>
            {fallbackUrl ? (
              <button
                type="button"
                onClick={() => void openUrl(fallbackUrl)}
                className="inline-flex h-7 items-center gap-1.5 rounded-md border border-content/15 px-3 text-[12px] text-content/80 hover:bg-content/5"
              >
                <ExternalLink className="size-3.5" strokeWidth={1.75} />
                Open on GitHub
              </button>
            ) : null}
          </div>
        </div>
      ) : (
        <div className="flex h-full flex-col items-center justify-center gap-2 text-content/45">
          <LoaderCircle className="size-4 animate-spin" strokeWidth={1.75} />
          <span className="text-[12px] tabular-nums">
            Loading #{source.number}…
          </span>
        </div>
      )}
    </div>
  );
}

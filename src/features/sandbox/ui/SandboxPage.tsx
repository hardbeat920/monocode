import { useCallback, useEffect, useState } from "react";
import {
  DEFAULT_SANDBOX_CONFIG,
  RECOMMENDED_SANDBOX_IMAGES,
  fetchDockerStatus,
  killSandboxContainer,
  loadSandboxConfig,
  saveSandboxConfig,
  testSandboxImage,
  type DockerStatus,
  type SandboxConfig,
  type SandboxMountMode,
  type SandboxNetworkMode,
} from "../model/sandbox";
import { Shield } from "../../../shared/ui/icons";

export function SandboxPage() {
  const [config, setConfig] = useState<SandboxConfig>(() => loadSandboxConfig());
  const [extraEnvDraft, setExtraEnvDraft] = useState(() =>
    loadSandboxConfig().extraEnvKeys.join(", "),
  );
  const [status, setStatus] = useState<DockerStatus | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(false);
  const [testingImage, setTestingImage] = useState(false);
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);
  const [killingId, setKillingId] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);
  const [memoryDraft, setMemoryDraft] = useState(() =>
    config.memoryMb == null ? "" : String(config.memoryMb),
  );
  const [cpusDraft, setCpusDraft] = useState(() =>
    config.cpus == null ? "" : String(config.cpus),
  );

  const refreshStatus = useCallback(async () => {
    setLoadingStatus(true);
    try {
      const next = await fetchDockerStatus();
      setStatus(
        next && typeof next === "object"
          ? {
              available: Boolean(next.available),
              daemonRunning: Boolean(next.daemonRunning),
              version: next.version,
              error: next.error,
              containers: Array.isArray(next.containers) ? next.containers : [],
            }
          : {
              available: false,
              daemonRunning: false,
              containers: [],
            },
      );
    } catch (err) {
      setStatus({
        available: false,
        daemonRunning: false,
        error: err instanceof Error ? err.message : String(err),
        containers: [],
      });
    } finally {
      setLoadingStatus(false);
    }
  }, []);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  const updateConfig = useCallback((patch: Partial<SandboxConfig>) => {
    setConfig((prev) => {
      const next = saveSandboxConfig({ ...prev, ...patch });
      return next;
    });
    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 1800);
  }, []);

  const handleExtraEnvBlur = () => {
    const keys = extraEnvDraft
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    updateConfig({ extraEnvKeys: keys });
  };

  const handleTestImage = async () => {
    setTestingImage(true);
    setTestResult(null);
    try {
      const out = await testSandboxImage(config.image);
      setTestResult({
        ok: true,
        message: out ? `Passed: ${out}` : "Container smoke test passed.",
      });
    } catch (err) {
      setTestResult({
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setTestingImage(false);
    }
  };

  const handleKillContainer = async (containerId: string) => {
    setKillingId(containerId);
    try {
      await killSandboxContainer(containerId);
      await refreshStatus();
    } finally {
      setKillingId(null);
    }
  };

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 pb-10">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <Shield className="size-4 text-accent" />
            <h2 className="text-lg font-semibold text-content">
              Docker Sandbox
            </h2>
            {savedNotice ? (
              <span className="rounded bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-400">
                Saved
              </span>
            ) : null}
          </div>
          <p className="mt-1 text-xs text-content/60">
            Isolate agent CLI turns inside ephemeral Docker containers with
            controlled workspace mounts, network policy, and CPU/memory caps.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void refreshStatus()}
          disabled={loadingStatus}
          className="rounded-lg border border-border bg-panel px-3 py-1.5 text-xs font-medium text-content transition hover:bg-content/5 disabled:opacity-50"
        >
          {loadingStatus ? "Checking..." : "Refresh Docker"}
        </button>
      </div>

      {/* Docker Daemon Status */}
      <div className="rounded-xl border border-border bg-panel p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span
              className={`size-2.5 rounded-full ${
                status?.daemonRunning
                  ? "bg-emerald-400"
                  : status?.available
                    ? "bg-amber-400"
                    : "bg-rose-400"
              }`}
            />
            <div>
              <div className="text-sm font-medium text-content">
                {status === null
                  ? "Checking Docker Engine..."
                  : status?.daemonRunning
                    ? `Docker Engine running${status.version ? ` (v${status.version})` : ""}`
                    : status?.available
                      ? "Docker CLI installed, daemon not running"
                      : "Docker CLI not detected"}
              </div>
              {status?.error ? (
                <p className="mt-0.5 text-xs text-rose-400/90">{status.error}</p>
              ) : (
                <p className="mt-0.5 text-xs text-content/55">
                  Containers mount the session workspace at{" "}
                  <code className="rounded bg-content/10 px-1">/workspace</code>{" "}
                  and invoke the agent CLI by command name inside the image.
                </p>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={() => updateConfig({ enabled: !config.enabled })}
            className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
              config.enabled
                ? "bg-accent text-white"
                : "border border-border bg-content/5 text-content/80 hover:bg-content/10"
            }`}
          >
            {config.enabled ? "Default: Sandboxed" : "Default: Host"}
          </button>
        </div>
      </div>

      {/* Default Sandbox Profile */}
      <div className="rounded-xl border border-border bg-panel p-4">
        <h3 className="text-sm font-semibold text-content">
          Container Profile
        </h3>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <label className="block text-xs font-medium text-content/75">
              Docker Image
            </label>
            <div className="mt-1.5 flex gap-2">
              <input
                type="text"
                value={config.image}
                onChange={(e) => updateConfig({ image: e.target.value })}
                placeholder={DEFAULT_SANDBOX_CONFIG.image}
                className="flex-1 rounded-lg border border-border bg-surface px-3 py-1.5 text-xs text-content outline-none focus:border-accent"
              />
              <button
                type="button"
                onClick={() => void handleTestImage()}
                disabled={testingImage || !status?.daemonRunning}
                className="rounded-lg border border-border bg-content/5 px-3 py-1.5 text-xs font-medium text-content transition hover:bg-content/10 disabled:opacity-50"
              >
                {testingImage ? "Testing..." : "Test Image"}
              </button>
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {RECOMMENDED_SANDBOX_IMAGES.map((img) => (
                <button
                  key={img}
                  type="button"
                  onClick={() => updateConfig({ image: img })}
                  className={`rounded-md border px-2 py-0.5 text-[11px] transition ${
                    config.image === img
                      ? "border-accent/60 bg-accent/15 text-accent"
                      : "border-border bg-surface text-content/65 hover:text-content"
                  }`}
                >
                  {img}
                </button>
              ))}
            </div>
            {testResult ? (
              <p
                className={`mt-2 text-xs ${
                  testResult.ok ? "text-emerald-400" : "text-rose-400"
                }`}
              >
                {testResult.message}
              </p>
            ) : null}
          </div>

          <div>
            <label className="block text-xs font-medium text-content/75">
              Network Policy
            </label>
            <select
              value={config.networkMode}
              onChange={(e) =>
                updateConfig({
                  networkMode: e.target.value as SandboxNetworkMode,
                })
              }
              className="mt-1.5 w-full rounded-lg border border-border bg-surface px-3 py-1.5 text-xs text-content outline-none focus:border-accent"
            >
              <option value="bridge">Bridge (API &amp; package access)</option>
              <option value="none">None (Offline / local models only)</option>
              <option value="host">Host (Shared host network)</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-content/75">
              Workspace Mount
            </label>
            <select
              value={config.mountMode}
              onChange={(e) =>
                updateConfig({
                  mountMode: e.target.value as SandboxMountMode,
                })
              }
              className="mt-1.5 w-full rounded-lg border border-border bg-surface px-3 py-1.5 text-xs text-content outline-none focus:border-accent"
            >
              <option value="rw">Read-Write (/workspace:rw)</option>
              <option value="ro">Read-Only (/workspace:ro)</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-content/75">
              Memory Limit (MB)
            </label>
            <input
              type="number"
              min={128}
              step={256}
              value={memoryDraft}
              onChange={(e) => setMemoryDraft(e.target.value)}
              onBlur={() => {
                const raw = memoryDraft.trim();
                if (!raw) {
                  updateConfig({ memoryMb: null });
                  return;
                }
                const parsed = Number(raw);
                if (!Number.isFinite(parsed)) {
                  setMemoryDraft(config.memoryMb == null ? "" : String(config.memoryMb));
                  return;
                }
                const clamped = Math.max(128, Math.round(parsed));
                setMemoryDraft(String(clamped));
                updateConfig({ memoryMb: clamped });
              }}
              placeholder="4096"
              className="mt-1.5 w-full rounded-lg border border-border bg-surface px-3 py-1.5 text-xs text-content outline-none focus:border-accent"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-content/75">
              CPU Limit (Cores)
            </label>
            <input
              type="number"
              min={0.5}
              step={0.5}
              value={cpusDraft}
              onChange={(e) => setCpusDraft(e.target.value)}
              onBlur={() => {
                const raw = cpusDraft.trim();
                if (!raw) {
                  updateConfig({ cpus: null });
                  return;
                }
                const parsed = Number(raw);
                if (!Number.isFinite(parsed)) {
                  setCpusDraft(config.cpus == null ? "" : String(config.cpus));
                  return;
                }
                const clamped = Math.max(0.5, parsed);
                setCpusDraft(String(clamped));
                updateConfig({ cpus: clamped });
              }}
              placeholder="2"
              className="mt-1.5 w-full rounded-lg border border-border bg-surface px-3 py-1.5 text-xs text-content outline-none focus:border-accent"
            />
          </div>

          <div className="sm:col-span-2">
            <label className="block text-xs font-medium text-content/75">
              Extra Forwarded Env Var Names (comma-separated)
            </label>
            <input
              type="text"
              value={extraEnvDraft}
              onChange={(e) => setExtraEnvDraft(e.target.value)}
              onBlur={handleExtraEnvBlur}
              placeholder="AWS_PROFILE, NPM_TOKEN, CUSTOM_API_KEY"
              className="mt-1.5 w-full rounded-lg border border-border bg-surface px-3 py-1.5 text-xs text-content outline-none focus:border-accent"
            />
            <p className="mt-1 text-[11px] text-content/50">
              Standard provider keys (ANTHROPIC_API_KEY, OPENAI_API_KEY,
              GEMINI_API_KEY, etc.) are forwarded automatically without exposing
              values in CLI arguments.
            </p>
          </div>
        </div>
      </div>

      {/* Active Sandbox Containers */}
      <div className="rounded-xl border border-border bg-panel p-4">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-content">
            Active Sandbox Containers ({status?.containers.length ?? 0})
          </h3>
        </div>
        {status?.containers.length ? (
          <div className="mt-3 divide-y divide-border">
            {status.containers.map((c) => (
              <div
                key={c.id}
                className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs"
              >
                <div>
                  <div className="font-medium text-content">
                    {c.name}{" "}
                    <span className="font-normal text-content/50">
                      ({c.image})
                    </span>
                  </div>
                  <div className="text-[11px] text-content/55">
                    {c.status}
                    {c.sessionId ? ` · Session ${c.sessionId}` : ""}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void handleKillContainer(c.id)}
                  disabled={killingId === c.id}
                  className="rounded-md border border-rose-500/40 bg-rose-500/10 px-2.5 py-1 text-[11px] font-medium text-rose-400 transition hover:bg-rose-500/20 disabled:opacity-50"
                >
                  {killingId === c.id ? "Stopping..." : "Stop"}
                </button>
              </div>
            ))}
          </div>
        ) : (
          <p className="mt-2 text-xs text-content/50">
            No PulseCode sandbox containers are currently running.
          </p>
        )}
      </div>
    </div>
  );
}

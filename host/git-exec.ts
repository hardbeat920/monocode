import { execFile, execFileSync, spawn } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { delimiter, join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const MACOS_DIRECT_GIT_PATHS = [
  "/Library/Developer/CommandLineTools/usr/bin/git",
  "/Applications/Xcode.app/Contents/Developer/usr/bin/git",
];

let cachedGitBinary: string | null = null;

function isExecutable(filePath: string): boolean {
  try {
    accessSync(
      filePath,
      process.platform === "win32" ? constants.F_OK : constants.X_OK,
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolve the native `git` binary once, avoiding macOS `/usr/bin/git` xcrun
 * shim overhead when Xcode or Command Line Tools git is installed directly.
 */
export function resolveGitBinary(
  platform: NodeJS.Platform = process.platform,
  envPath: string | undefined = process.env.PATH,
  exists: (candidate: string) => boolean = isExecutable,
): string {
  if (platform === "darwin") {
    for (const candidate of MACOS_DIRECT_GIT_PATHS) {
      if (exists(candidate)) return candidate;
    }
  }
  const names = platform === "win32" ? ["git.exe", "git.cmd", "git"] : ["git"];
  for (const dir of (envPath ?? "").split(delimiter).filter(Boolean)) {
    for (const name of names) {
      const candidate = join(dir, name);
      if (platform === "darwin" && candidate === "/usr/bin/git") continue;
      if (exists(candidate)) return candidate;
    }
  }
  return "git";
}

export function gitBinary(): string {
  if (!cachedGitBinary) cachedGitBinary = resolveGitBinary();
  return cachedGitBinary;
}

export type GitExecOptions = {
  readOnly?: boolean;
  maxBuffer?: number;
  timeout?: number;
  env?: NodeJS.ProcessEnv;
};

function buildGitArgs(args: string[], readOnly: boolean): string[] {
  const prefix = readOnly
    ? ["--no-optional-locks", "-c", "core.pager=cat"]
    : ["-c", "core.pager=cat"];
  return [...prefix, ...args];
}

function buildGitEnv(
  readOnly: boolean,
  extra?: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  return {
    ...process.env,
    LC_ALL: "C",
    GIT_TERMINAL_PROMPT: "0",
    ...(readOnly ? { GIT_OPTIONAL_LOCKS: "0" } : {}),
    ...extra,
  };
}

export async function gitExec(
  cwd: string,
  args: string[],
  options: GitExecOptions = {},
): Promise<string> {
  const readOnly = options.readOnly ?? false;
  const { stdout } = await execFileAsync(
    gitBinary(),
    buildGitArgs(args, readOnly),
    {
      cwd,
      timeout: options.timeout ?? 10_000,
      maxBuffer: options.maxBuffer ?? 4 * 1024 * 1024,
      encoding: "utf8",
      env: buildGitEnv(readOnly, options.env),
    },
  );
  return stdout;
}

export function gitExecSync(
  cwd: string,
  args: string[],
  options: GitExecOptions = {},
): string {
  const readOnly = options.readOnly ?? false;
  return execFileSync(gitBinary(), buildGitArgs(args, readOnly), {
    cwd,
    timeout: options.timeout ?? 10_000,
    maxBuffer: options.maxBuffer ?? 4 * 1024 * 1024,
    encoding: "utf8",
    env: buildGitEnv(readOnly, options.env),
  });
}

export function gitExecWithInput(
  cwd: string,
  args: string[],
  input: string,
  options: GitExecOptions = {},
): Promise<string> {
  const readOnly = options.readOnly ?? false;
  return new Promise((resolve, reject) => {
    const child = spawn(gitBinary(), buildGitArgs(args, readOnly), {
      cwd,
      stdio: ["pipe", "pipe", "pipe"],
      env: buildGitEnv(readOnly, options.env),
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    const timer = setTimeout(() => child.kill(), options.timeout ?? 10_000);
    child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
    child.stdin.on("error", reject);
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(Buffer.concat(stdout).toString("utf8"));
      else
        reject(
          new Error(
            Buffer.concat(stderr).toString("utf8") || `git exited ${code}`,
          ),
        );
    });
    child.stdin.end(input);
  });
}

export type SingleflightRunner<T> = {
  run: (key: string, load: () => Promise<T>) => Promise<T>;
  invalidate: (key?: string) => void;
};

/**
 * Coalesce concurrent read-only git calls for the same key into a single
 * in-flight subprocess without serving stale data after an invalidation.
 */
export function createSingleflight<T>(): SingleflightRunner<T> {
  const inFlight = new Map<string, Promise<T>>();
  return {
    run(key: string, load: () => Promise<T>): Promise<T> {
      const existing = inFlight.get(key);
      if (existing) return existing;
      const promise = load().finally(() => {
        if (inFlight.get(key) === promise) inFlight.delete(key);
      });
      inFlight.set(key, promise);
      return promise;
    },
    invalidate(key?: string): void {
      if (key === undefined) inFlight.clear();
      else inFlight.delete(key);
    },
  };
}

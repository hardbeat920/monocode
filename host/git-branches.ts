import { createSingleflight, gitExec } from "./git-exec";

const branchesSingleflight = createSingleflight<HostBranches>();

export type HostBranches = {
  current: string | null;
  branches: string[];
  remotes: { remote: string; name: string }[];
};

async function loadHostBranches(cwd: string): Promise<HostBranches> {
  const [names, remoteNames, current] = await Promise.all([
    gitExec(cwd, ["for-each-ref", "--format=%(refname:short)", "refs/heads"], {
      readOnly: true,
      maxBuffer: 1024 * 1024,
    }),
    gitExec(
      cwd,
      ["for-each-ref", "--format=%(refname:short)%00%(symref)", "refs/remotes"],
      { readOnly: true, maxBuffer: 1024 * 1024 },
    ),
    gitExec(cwd, ["symbolic-ref", "--quiet", "--short", "HEAD"], {
      readOnly: true,
      maxBuffer: 1024 * 1024,
    })
      .then((stdout) => stdout.trim())
      .catch(() => null),
  ]);
  const remotes = remoteNames
    .split("\n")
    .filter(Boolean)
    .flatMap((line) => {
      const [ref, symref] = line.split("\0");
      const slash = ref.indexOf("/");
      return slash > 0 && !symref
        ? [{ remote: ref.slice(0, slash), name: ref.slice(slash + 1) }]
        : [];
    });
  return { current, branches: names.split("\n").filter(Boolean), remotes };
}

export function hostBranches(cwd: string): Promise<HostBranches> {
  return branchesSingleflight.run(cwd, () => loadHostBranches(cwd));
}

export async function switchHostBranch(
  cwd: string,
  branch: unknown,
  remote?: unknown,
): Promise<HostBranches> {
  if (
    typeof branch !== "string" ||
    branch.length > 255 ||
    !branch ||
    branch.startsWith("-")
  )
    throw new Error("Invalid branch");
  const state = await hostBranches(cwd);
  const remoteRef =
    typeof remote === "string" &&
    state.remotes.some(
      (entry) => entry.remote === remote && entry.name === branch,
    )
      ? `refs/remotes/${remote}/${branch}`
      : null;
  if (remote != null && !remoteRef)
    throw new Error("Choose an available remote branch");
  if (!state.branches.includes(branch) && !remoteRef)
    throw new Error("Choose an existing local branch");
  if (state.current === branch) return state;
  const changes = await gitExec(
    cwd,
    ["status", "--porcelain", "--untracked-files=all"],
    { readOnly: true, maxBuffer: 1024 * 1024 },
  );
  if (changes)
    throw new Error(
      "Commit or stash changes on the host before switching branches",
    );
  branchesSingleflight.invalidate(cwd);
  if (remoteRef && !state.branches.includes(branch))
    await gitExec(cwd, ["switch", "--track", "-c", branch, remoteRef], {
      maxBuffer: 1024 * 1024,
    });
  else await gitExec(cwd, ["switch", branch], { maxBuffer: 1024 * 1024 });
  return hostBranches(cwd);
}

export async function createHostBranch(
  cwd: string,
  branch: unknown,
): Promise<HostBranches> {
  if (
    typeof branch !== "string" ||
    !branch ||
    branch.length > 255 ||
    branch.startsWith("-") ||
    branch.startsWith("@")
  )
    throw new Error("Enter a valid branch name");
  await gitExec(cwd, ["check-ref-format", "--branch", branch], {
    readOnly: true,
    maxBuffer: 1024 * 1024,
  });
  const state = await hostBranches(cwd);
  if (state.branches.includes(branch)) throw new Error("Branch already exists");
  const changes = await gitExec(
    cwd,
    ["status", "--porcelain", "--untracked-files=all"],
    { readOnly: true, maxBuffer: 1024 * 1024 },
  );
  if (changes)
    throw new Error(
      "Commit or stash changes on the host before switching branches",
    );
  branchesSingleflight.invalidate(cwd);
  await gitExec(cwd, ["switch", "-c", branch], { maxBuffer: 1024 * 1024 });
  return hostBranches(cwd);
}

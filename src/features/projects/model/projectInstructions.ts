import {
  createPath,
  readTextFile,
  statFiles,
  writeTextFile,
} from "../../../platform/tauri/fs";
import { joinPath } from "../../../shared/lib/paths";

/**
 * Projects that start as a plain folder: a name, a place under the projects
 * folder, and the instructions every agent reads there. The text lives in
 * AGENTS.md, which most harnesses read; CLAUDE.md only imports it, so Claude
 * Code reads the same text.
 */
export const AGENTS_FILE = "AGENTS.md";
export const CLAUDE_FILE = "CLAUDE.md";
export const CLAUDE_IMPORT = "@AGENTS.md\n";

/** Opens the New project dialog. */
export const OPEN_NEW_PROJECT_EVENT = "monocode:open-new-project";

const ROOT_KEY = "monocode.projectsRoot";
export const DEFAULT_PROJECTS_ROOT = "~/Projects";
const MAX_NAME = 120;

export function loadProjectsRoot(): string {
  try {
    const value = localStorage.getItem(ROOT_KEY)?.trim();
    return value || DEFAULT_PROJECTS_ROOT;
  } catch {
    return DEFAULT_PROJECTS_ROOT;
  }
}

export function saveProjectsRoot(root: string): void {
  try {
    const value = root.trim();
    if (value) localStorage.setItem(ROOT_KEY, value);
    else localStorage.removeItem(ROOT_KEY);
  } catch {
    // private mode / quota
  }
}

/** Why a folder name can't be used, or null when it can. */
export function projectNameError(name: string): string | null {
  const value = name.trim();
  if (!value) return "Enter a name.";
  if (value.length > MAX_NAME) return `Use at most ${MAX_NAME} characters.`;
  if (value === "." || value === "..") return "Choose another name.";
  if (/[/\\:*?"<>|]/.test(value)) {
    return 'A name can\'t contain / \\ : * ? " < > |';
  }
  if (value.startsWith(".")) return "A name can't start with a dot.";
  return null;
}

/** True when CLAUDE.md does nothing but import AGENTS.md. */
export function isAgentsImport(text: string): boolean {
  return text.trim() === CLAUDE_IMPORT.trim();
}

/** Which file holds a project's instructions, from what is on disk. */
export type InstructionsTarget = {
  /** File whose text the dialog shows and saves. */
  file: typeof AGENTS_FILE | typeof CLAUDE_FILE;
  /** Write the CLAUDE.md import on save, because it isn't there yet. */
  addClaudeImport: boolean;
};

export function instructionsTarget(found: {
  agents: boolean;
  /** CLAUDE.md's text, or null when there is none. */
  claude: string | null;
}): InstructionsTarget {
  if (found.agents) {
    return { file: AGENTS_FILE, addClaudeImport: found.claude == null };
  }
  // A CLAUDE.md of its own stays the place to edit; it is left as it is.
  if (found.claude != null && !isAgentsImport(found.claude)) {
    return { file: CLAUDE_FILE, addClaudeImport: false };
  }
  return { file: AGENTS_FILE, addClaudeImport: found.claude == null };
}

/** Files to write for a project's instructions, relative to its folder. */
export function instructionFiles(
  target: InstructionsTarget,
  text: string,
): { name: string; content: string }[] {
  const content = text.endsWith("\n") || !text ? text : `${text}\n`;
  const files = [{ name: target.file, content }];
  if (target.addClaudeImport) {
    files.push({ name: CLAUDE_FILE, content: CLAUDE_IMPORT });
  }
  return files;
}

export type LoadedInstructions = {
  target: InstructionsTarget;
  text: string;
};

export async function loadProjectInstructions(
  cwd: string,
): Promise<LoadedInstructions> {
  const agentsPath = joinPath(cwd, AGENTS_FILE);
  const claudePath = joinPath(cwd, CLAUDE_FILE);
  const [agents, claude] = await statFiles([agentsPath, claudePath]);
  const claudeText =
    claude?.mtimeMs != null ? await readTextFile(claudePath) : null;
  const target = instructionsTarget({
    agents: agents?.mtimeMs != null,
    claude: claudeText,
  });
  const text =
    target.file === CLAUDE_FILE
      ? (claudeText ?? "")
      : agents?.mtimeMs != null
        ? await readTextFile(agentsPath)
        : "";
  return { target, text };
}

export async function saveProjectInstructions(
  cwd: string,
  target: InstructionsTarget,
  text: string,
): Promise<void> {
  for (const file of instructionFiles(target, text)) {
    const path = joinPath(cwd, file.name);
    if (file.name !== target.file) {
      // The import was only wanted because CLAUDE.md was missing at load time.
      const [existing] = await statFiles([path]);
      if (existing?.mtimeMs != null) continue;
    }
    await writeTextFile(path, file.content);
  }
}

/**
 * Creates the project's folder under `root` and, when there are any, its
 * instructions. Returns the new folder's path. Fails if the folder exists.
 */
export async function createProjectFolder(
  root: string,
  name: string,
  instructions: string,
): Promise<string> {
  const path = await createPath(root, name.trim(), true);
  if (instructions.trim()) {
    await saveProjectInstructions(
      path,
      { file: AGENTS_FILE, addClaudeImport: true },
      instructions,
    );
  }
  return path;
}

import { useEffect, useRef, useState } from "react";
import { pickFolders } from "../../../platform/tauri/fs";
import { prettyCwd } from "../../../shared/lib/paths";
import { Modal } from "../../../shared/ui/Modal";
import {
  CLAUDE_FILE,
  createProjectFolder,
  loadProjectInstructions,
  loadProjectsRoot,
  projectNameError,
  saveProjectInstructions,
  saveProjectsRoot,
  type InstructionsTarget,
} from "../model/projectInstructions";

const FIELD =
  "rounded-md border border-content/10 bg-content/3 px-2.5 text-[12px] text-content outline-none focus:border-content/25";
const LABEL = "text-[12px] font-medium text-content/70";
const SECONDARY =
  "rounded-md px-3 py-1.5 text-[12px] text-content/70 hover:bg-content/8 hover:text-content";
const PRIMARY =
  "rounded-md bg-selection px-3 py-1.5 text-[12px] font-medium hover:bg-selection-hover disabled:opacity-40";

const PLACEHOLDER =
  "What this project is about, who it's for, and how agents should work here.";

function message(reason: unknown): string {
  return String(reason instanceof Error ? reason.message : reason).replace(
    /^Error: /,
    "",
  );
}

function InstructionsField({
  value,
  onChange,
  hint,
  disabled,
}: {
  value: string;
  onChange: (value: string) => void;
  hint: string;
  disabled?: boolean;
}) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className={LABEL}>Instructions</span>
      <textarea
        aria-label="Project instructions"
        className={`${FIELD} min-h-48 resize-y py-2 font-mono leading-relaxed`}
        placeholder={PLACEHOLDER}
        value={value}
        disabled={disabled}
        spellCheck={false}
        onChange={(event) => onChange(event.target.value)}
      />
      <span className="text-[11px] leading-snug text-content/45">{hint}</span>
    </label>
  );
}

/**
 * A project that starts as an empty folder, with or without code: named,
 * created under the projects folder, and opened. Instructions are optional.
 */
export function NewProjectDialog({
  onCancel,
  onCreated,
}: {
  onCancel: () => void;
  /** Receives the new folder's path. */
  onCreated: (path: string) => void;
}) {
  const [name, setName] = useState("");
  const [root, setRoot] = useState(loadProjectsRoot);
  const [instructions, setInstructions] = useState("");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState("");
  const nameInput = useRef<HTMLInputElement>(null);

  const alive = useRef(true);

  useEffect(() => {
    nameInput.current?.focus();
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const nameError = name.trim() ? projectNameError(name) : null;

  const chooseRoot = async () => {
    const [picked] = await pickFolders("Projects folder");
    if (picked) setRoot(picked);
  };

  const create = async () => {
    const invalid = projectNameError(name);
    if (invalid) {
      setError(invalid);
      return;
    }
    if (creating) return;
    setCreating(true);
    setError("");
    try {
      const path = await createProjectFolder(root, name, instructions);
      if (!alive.current) return;
      saveProjectsRoot(root);
      onCreated(path);
    } catch (reason) {
      if (!alive.current) return;
      setError(message(reason));
      setCreating(false);
    }
  };

  return (
    <Modal
      title="New project"
      description="A folder for the project, with instructions every agent reads."
      onClose={onCancel}
      fitViewport
    >
      <form
        className="flex flex-col gap-4 p-4"
        onSubmit={(event) => {
          event.preventDefault();
          void create();
        }}
      >
        <label className="flex flex-col gap-1.5">
          <span className={LABEL}>Name</span>
          <input
            ref={nameInput}
            aria-label="Project name"
            className={`${FIELD} h-8`}
            placeholder="my-project"
            value={name}
            spellCheck={false}
            autoCorrect="off"
            autoCapitalize="off"
            autoComplete="off"
            onChange={(event) => setName(event.target.value)}
          />
          {nameError ? (
            <span className="text-[11px] text-red-400/90">{nameError}</span>
          ) : null}
        </label>
        <div className="flex flex-col gap-1.5">
          <span className={LABEL}>Location</span>
          <div className="flex items-center gap-2">
            <span
              className={`${FIELD} flex h-8 min-w-0 flex-1 items-center truncate font-mono`}
              title={root}
            >
              {prettyCwd(root)}/{name.trim() || "…"}
            </span>
            <button
              type="button"
              onClick={() => void chooseRoot()}
              className={SECONDARY}
            >
              Change…
            </button>
          </div>
        </div>
        <InstructionsField
          value={instructions}
          onChange={setInstructions}
          hint="Saved to AGENTS.md, with a CLAUDE.md that imports it. Leave empty to add them later from the project menu."
        />
        {error ? (
          <p
            role="alert"
            className="whitespace-pre-wrap break-words text-[12px] leading-snug text-red-400/90"
          >
            {error}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onCancel} className={SECONDARY}>
            Cancel
          </button>
          <button
            type="submit"
            disabled={creating || !name.trim() || Boolean(nameError)}
            className={PRIMARY}
          >
            {creating ? "Creating…" : "Create project"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

/** Edits the instructions of a project already on this computer. */
export function ProjectInstructionsDialog({
  path,
  name,
  onClose,
}: {
  path: string;
  name: string;
  onClose: () => void;
}) {
  const [target, setTarget] = useState<InstructionsTarget>();
  const [text, setText] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    loadProjectInstructions(path)
      .then((loaded) => {
        if (!active) return;
        setTarget(loaded.target);
        setText(loaded.text);
      })
      .catch((reason: unknown) => {
        if (active) setError(message(reason));
      });
    return () => {
      active = false;
    };
  }, [path]);

  const save = async () => {
    if (!target || saving) return;
    setSaving(true);
    setError("");
    try {
      await saveProjectInstructions(path, target, text);
      if (alive.current) onClose();
    } catch (reason) {
      if (!alive.current) return;
      setError(message(reason));
      setSaving(false);
    }
  };

  const hint = !target
    ? "Loading…"
    : target.file === CLAUDE_FILE
      ? "Saved to CLAUDE.md in the project folder."
      : target.addClaudeImport
        ? "Saved to AGENTS.md, with a CLAUDE.md that imports it."
        : "Saved to AGENTS.md in the project folder.";

  return (
    <Modal
      title="Project instructions"
      description={name}
      onClose={onClose}
      fitViewport
    >
      <form
        className="flex flex-col gap-4 p-4"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <InstructionsField
          value={text}
          onChange={setText}
          hint={hint}
          disabled={!target || saving}
        />
        {error ? (
          <p
            role="alert"
            className="whitespace-pre-wrap break-words text-[12px] leading-snug text-red-400/90"
          >
            {error}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className={SECONDARY}>
            Cancel
          </button>
          <button
            type="submit"
            disabled={!target || saving}
            className={PRIMARY}
          >
            {saving ? "Saving…" : "Save"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

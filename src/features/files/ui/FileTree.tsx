import {
  ChevronDown,
  ChevronRight,
  FilePlus,
  FolderPlus,
  FoldVertical,
  Search,
} from "../../../shared/ui/icons";
import {
  createContext,
  memo,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import {
  leafName,
  validateFileName,
  wellFormedFileName,
  type NameIssue,
} from "../model/fileName";
import { useLockOverscroll } from "../../../shared/hooks/useLockOverscroll";
import {
  loadShowExcludedFiles,
  subscribeShowExcludedFiles,
} from "../../settings/model/appearance";
import {
  createParentOf,
  dirsTouchedByCreate,
  dirsTouchedByMove,
  forgetDir,
  isMissingFolderError,
  listCachedDir,
  loadExpanded,
  loadSelected,
  notifyDirsChanged,
  peekDir,
  refreshDir,
  saveExpanded,
  saveSelected,
  subscribeDirsChanged,
} from "../model/fileTree";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { REMOTE_PATH_PREFIX } from "../../../shared/lib/remotePaths";
import { dragPointToClient } from "../../../shared/lib/dragPoint";
import {
  basename,
  clipboardFilePaths,
  copyPath,
  createPath,
  deletePath,
  movePath,
  renamePath,
  revealPath,
  type FsEntry,
} from "../../../platform/tauri/fs";
import { displayPath, parentPath, rebasePath } from "../../../shared/lib/paths";
import { IS_MAC, IS_WIN, MOD, SHIFT } from "../../../platform/tauri/platform";
import type { OpenFileFn } from "../../search/model/search";
import type { GitStatusMap } from "../../source-control/hooks/useGitFileStatuses";
import {
  emitExplorerFilePointerDrag,
  setGrabbing,
  suppressTextSelection,
} from "../../../shared/lib/drag";
import { ExplorerMenu, type ExplorerMenuItem } from "./ExplorerMenu";
import { FileTypeIcon } from "./FileTypeIcon";
import { PaneHeader } from "../../../shared/ui/PaneHeader";

const GIT_STATUS_COLOR: Record<string, string> = {
  modified: "text-amber-400",
  added: "text-diff-add-fg",
  untracked: "text-diff-add-fg",
  deleted: "text-diff-del-fg",
};

type Props = {
  cwd: string;
  compactHeader?: boolean;
  /** Display identity for the root when it differs from the physical folder. */
  rootLabel?: string;
  onOpenFile: OpenFileFn;
  onOpenTerminal?: (cwd: string) => void;
  onFileMoved?: (from: string, to: string) => void;
  onFileDeleted?: (path: string) => void;
  onSearch?: () => void;
  onRelinkProject?: () => void;
  gitStatuses?: GitStatusMap;
};

type Creating = { id: number; parent: string; isDir: boolean };
type Clip = { mode: "copy" | "cut"; path: string; isDir: boolean };
type MenuTarget = { path: string; isDir: boolean; isRoot: boolean };
type MenuState = { x: number; y: number; target: MenuTarget };

const REVEAL_LABEL = IS_MAC
  ? "Reveal in Finder"
  : IS_WIN
    ? "Reveal in File Explorer"
    : "Open Containing Folder";

type TreeCtxValue = {
  expanded: Set<string>;
  selectedPath: string | null;
  creating: Creating | null;
  renaming: string | null;
  cutPath: string | null;
  dragOverPath: string | null;
  epoch: number;
  showExcludedFiles: boolean;
  gitStatuses?: GitStatusMap;
  onToggle: (path: string) => void;
  onSelect: (path: string) => void;
  onFilePointerDown: (
    path: string,
    event: ReactPointerEvent<HTMLButtonElement>,
  ) => void;
  consumeFileClick: () => boolean;
  onOpenFile: OpenFileFn;
  onCreateCommit: (id: number, raw: string) => Promise<void>;
  onCreateCancel: (id: number) => void;
  onRenameCommit: (path: string, raw: string) => Promise<void>;
  onRenameCancel: () => void;
  onItemContextMenu: (
    entry: { path: string; isDir: boolean },
    e: ReactMouseEvent,
  ) => void;
};

const TreeCtx = createContext<TreeCtxValue | null>(null);

function useTree(): TreeCtxValue {
  const ctx = useContext(TreeCtx);
  if (!ctx) throw new Error("TreeCtx missing");
  return ctx;
}

function isDirAt(cwd: string, path: string): boolean {
  if (path === cwd) return true;
  return (
    peekDir(parentPath(path))?.find((entry) => entry.path === path)?.isDir ??
    peekDir(path) != null
  );
}

async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const el = document.createElement("textarea");
    el.value = text;
    el.style.position = "fixed";
    el.style.left = "-9999px";
    document.body.appendChild(el);
    el.select();
    document.execCommand("copy");
    el.remove();
  }
}

/** Non-Latin layouts put the local letter in `key`, so fall back to the physical key. */
function shortcutLetter(e: ReactKeyboardEvent): string {
  const key = e.key.toLowerCase();
  if (/^[a-z]$/.test(key)) return key;
  return /^Key[A-Z]$/.test(e.code) ? e.code.slice(3).toLowerCase() : key;
}

function explorerItems(
  target: MenuTarget,
  clip: Clip | null,
  canOpenTerminal: boolean,
): ExplorerMenuItem[] {
  const pasteParent = target.isDir ? target.path : parentPath(target.path);
  const pasteBlocked =
    !!clip?.isDir &&
    (pasteParent === clip.path || pasteParent.startsWith(`${clip.path}/`));
  return [
    { kind: "item", id: "new-file", label: "New File" },
    { kind: "item", id: "new-folder", label: "New Folder" },
    { kind: "sep" },
    {
      kind: "item",
      id: "cut",
      label: "Cut",
      shortcut: `${MOD}X`,
      disabled: target.isRoot,
    },
    {
      kind: "item",
      id: "copy",
      label: "Copy",
      shortcut: `${MOD}C`,
      disabled: target.isRoot,
    },
    {
      kind: "item",
      id: "paste",
      label: "Paste",
      shortcut: `${MOD}V`,
      disabled: pasteBlocked,
    },
    {
      kind: "item",
      id: "duplicate",
      label: "Duplicate",
      disabled: target.isRoot,
    },
    { kind: "sep" },
    {
      kind: "item",
      id: "copy-path",
      label: "Copy Path",
      shortcut: `${MOD}${SHIFT}C`,
    },
    { kind: "item", id: "copy-relative-path", label: "Copy Relative Path" },
    { kind: "sep" },
    {
      kind: "item",
      id: "rename",
      label: "Rename",
      shortcut: "F2",
      disabled: target.isRoot,
    },
    {
      kind: "item",
      id: "delete",
      label: "Delete",
      shortcut: "⌫",
      disabled: target.isRoot,
      danger: true,
    },
    { kind: "sep" },
    ...(canOpenTerminal
      ? [
          {
            kind: "item" as const,
            id: "open-terminal",
            label: "Open in Terminal",
          },
        ]
      : []),
    { kind: "item", id: "reveal", label: REVEAL_LABEL },
  ];
}

// Chat updates rerender the sidebar even when Files is hidden. Keep its tree
// intact unless file-tree props, local state, or subscriptions actually change.
export const FileTree = memo(function FileTree({
  cwd,
  compactHeader = false,
  rootLabel,
  onOpenFile,
  onOpenTerminal,
  onFileMoved,
  onFileDeleted,
  onSearch,
  onRelinkProject,
  gitStatuses,
}: Props) {
  const [expanded, setExpanded] = useState(() => loadExpanded(cwd));
  const [selectedPath, setSelectedPath] = useState(() => loadSelected(cwd));
  const [children, setChildren] = useState<FsEntry[] | null>(() =>
    peekDir(cwd),
  );
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState<Creating | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [clip, setClip] = useState<Clip | null>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [dragOverPath, setDragOverPath] = useState<string | null>(null);
  const [opError, setOpError] = useState<string | null>(null);
  const [epoch, setEpoch] = useState(0);
  const showExcludedFiles = useSyncExternalStore(
    subscribeShowExcludedFiles,
    loadShowExcludedFiles,
    loadShowExcludedFiles,
  );
  const creatingRef = useRef(creating);
  creatingRef.current = creating;
  const fileDragCleanup = useRef<(() => void) | null>(null);
  const suppressFileClickUntil = useRef(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const lockOverscroll = useLockOverscroll<HTMLDivElement>();
  const name = rootLabel?.trim() || basename(cwd);
  const rootOpen = expanded.has(cwd);

  const toggle = (path: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      saveExpanded(cwd, next);
      return next;
    });
  };

  const onSelect = (path: string) => {
    setSelectedPath(path);
    saveSelected(cwd, path);
  };

  const onFilePointerDown = (
    path: string,
    event: ReactPointerEvent<HTMLButtonElement>,
  ) => {
    if (event.button !== 0 || fileDragCleanup.current) return;
    const handle = event.currentTarget;
    const pointerId = event.pointerId;
    const startX = event.clientX;
    const startY = event.clientY;
    let lastX = startX;
    let lastY = startY;
    let active = false;
    let restoreSelection: (() => void) | undefined;
    let preview: HTMLDivElement | null = null;

    const movePreview = () => {
      if (!preview) return;
      const edge = 8;
      const grabX = 12;
      const grabY = 13;
      const width = preview.offsetWidth;
      const height = preview.offsetHeight;
      const x = Math.min(
        Math.max(edge, lastX - grabX),
        Math.max(edge, window.innerWidth - width - edge),
      );
      const y = Math.min(
        Math.max(edge, lastY - grabY),
        Math.max(edge, window.innerHeight - height - edge),
      );
      preview.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(
        y,
      )}px, 0)`;
    };

    const createPreview = () => {
      preview = document.createElement("div");
      preview.setAttribute("aria-hidden", "true");
      preview.classList.add("explorer-file-drag-preview");

      // Keep the useful identity of the row without dragging its full-width
      // layout, indentation spacer, selection state, or button behavior.
      const icon = handle.children.item(1)?.cloneNode(true);
      const label = handle.children.item(2)?.cloneNode(true);
      if (icon) preview.append(icon);
      if (label) preview.append(label);

      document.body.append(preview);
      movePreview();
    };

    const release = () => {
      delete handle.dataset.explorerDragging;
      preview?.remove();
      preview = null;
      document.documentElement.classList.remove("is-explorer-file-dragging");
      if (restoreSelection) {
        restoreSelection();
        restoreSelection = undefined;
        setGrabbing(false);
      }
      try {
        if (handle.hasPointerCapture(pointerId))
          handle.releasePointerCapture(pointerId);
      } catch {
        /* already released */
      }
    };

    const reset = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", onCancel);
      release();
      if (active) emitExplorerFilePointerDrag({ type: "end", path });
      fileDragCleanup.current = null;
    };

    const activate = () => {
      active = true;
      onSelect(path);
      restoreSelection = suppressTextSelection();
      setGrabbing(true);
      createPreview();
      document.documentElement.classList.add("is-explorer-file-dragging");
      handle.dataset.explorerDragging = "true";
      try {
        handle.setPointerCapture(pointerId);
      } catch {
        /* window listeners still track the gesture */
      }
    };

    function onMove(moveEvent: PointerEvent) {
      if (moveEvent.pointerId !== pointerId) return;
      lastX = moveEvent.clientX;
      lastY = moveEvent.clientY;
      if (!active) {
        if (Math.hypot(lastX - startX, lastY - startY) < 5) return;
        activate();
      }
      moveEvent.preventDefault();
      movePreview();
      emitExplorerFilePointerDrag({ type: "move", path, x: lastX, y: lastY });
    }

    function finish(commit: boolean, upEvent?: PointerEvent) {
      if (commit && upEvent) onMove(upEvent);
      if (active) {
        suppressFileClickUntil.current = performance.now() + 400;
        if (commit) {
          emitExplorerFilePointerDrag({
            type: "drop",
            path,
            x: lastX,
            y: lastY,
          });
        }
      }
      reset();
    }

    function onUp(upEvent: PointerEvent) {
      if (upEvent.pointerId === pointerId) finish(true, upEvent);
    }
    function onCancel() {
      finish(false);
    }
    function onKey(keyEvent: KeyboardEvent) {
      if (keyEvent.key !== "Escape") return;
      keyEvent.preventDefault();
      finish(false);
    }

    fileDragCleanup.current = onCancel;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("keydown", onKey);
    window.addEventListener("blur", onCancel);
  };

  const consumeFileClick = () =>
    performance.now() < suppressFileClickUntil.current;

  useEffect(() => () => fileDragCleanup.current?.(), []);

  const expandDirs = (dirs: string[]) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      for (const dir of dirs) next.add(dir);
      saveExpanded(cwd, next);
      return next;
    });
  };

  const refreshTouched = async (touched: string[], forget: string[] = []) => {
    for (const path of forget) forgetDir(path);
    await Promise.all([...new Set(touched)].map((path) => refreshDir(path)));
    setEpoch((n) => n + 1);
  };

  const remapTreePaths = (from: string, to: string) => {
    setExpanded((prev) => {
      const next = new Set<string>();
      for (const path of prev) next.add(rebasePath(path, from, to));
      saveExpanded(cwd, next);
      return next;
    });
    setSelectedPath((prev) => {
      const next = prev ? rebasePath(prev, from, to) : prev;
      saveSelected(cwd, next);
      return next;
    });
    setClip((cur) =>
      cur && (cur.path === from || cur.path.startsWith(`${from}/`))
        ? { ...cur, path: rebasePath(cur.path, from, to) }
        : cur,
    );
  };

  const startCreate = (
    isDir: boolean,
    atPath: string | null = selectedPath,
  ) => {
    const parent = createParentOf(cwd, atPath);
    setRenaming(null);
    expandDirs([cwd, parent]);
    setCreating({ id: Date.now(), parent, isDir });
  };

  const startRename = (path: string) => {
    if (path === cwd) return;
    setCreating(null);
    setMenu(null);
    onSelect(path);
    setRenaming(path);
  };

  const onCreateCancel = (id: number) => {
    setCreating((cur) => (cur?.id === id ? null : cur));
  };

  const onCreateCommit = async (id: number, raw: string) => {
    const session = creatingRef.current;
    if (!session || session.id !== id) return;
    const asFolder = session.isDir || /[/\\]$/.test(raw);
    const fileName = wellFormedFileName(raw);
    const created = await createPath(session.parent, fileName, asFolder);
    const touched = dirsTouchedByCreate(session.parent, fileName);
    await refreshTouched(touched);
    setCreating((cur) => (cur?.id === id ? null : cur));
    expandDirs(touched);
    setSelectedPath(created);
    saveSelected(cwd, created);
    if (!asFolder) onOpenFile(created, undefined, { exact: true });
  };

  const onRenameCancel = () => setRenaming(null);

  const onRenameCommit = async (path: string, raw: string) => {
    const fileName = wellFormedFileName(raw);
    if (!fileName || (fileName === basename(path) && !/[/\\]/.test(raw))) {
      setRenaming(null);
      return;
    }
    const next = await renamePath(path, fileName);
    const wasDir = isDirAt(cwd, path);
    const parent = parentPath(path);
    await refreshTouched(
      [...dirsTouchedByCreate(parent, fileName), parent],
      wasDir ? [path] : [],
    );
    setRenaming(null);
    expandDirs(dirsTouchedByCreate(parent, fileName));
    remapTreePaths(path, next);
    onFileMoved?.(path, next);
  };

  const removeEntry = async (path: string) => {
    if (path === cwd) return;
    const isDir = isDirAt(cwd, path);
    const label = basename(path);
    const ok = window.confirm(
      isDir
        ? `Delete folder “${label}” and everything inside it?`
        : `Delete “${label}”?`,
    );
    if (!ok) return;
    await deletePath(path);
    await refreshTouched([parentPath(path)], isDir ? [path] : []);
    setSelectedPath((prev) => {
      if (!prev || prev === path || prev.startsWith(`${path}/`)) {
        const parent = parentPath(path);
        saveSelected(cwd, parent);
        return parent;
      }
      return prev;
    });
    setClip((cur) =>
      cur && (cur.path === path || cur.path.startsWith(`${path}/`))
        ? null
        : cur,
    );
    onFileDeleted?.(path);
  };

  const copyExternalFiles = async (paths: string[], destParent: string) => {
    let created: string | null = null;
    try {
      for (const from of paths) created = await copyPath(from, destParent);
    } finally {
      if (created) {
        await refreshTouched([destParent]);
        expandDirs([destParent]);
        setSelectedPath(created);
        saveSelected(cwd, created);
      }
    }
  };

  const pasteAt = async (targetPath: string) => {
    const destParent = createParentOf(cwd, targetPath);
    if (!clip) {
      await copyExternalFiles(await clipboardFilePaths(), destParent);
      return;
    }
    if (
      clip.isDir &&
      (destParent === clip.path || destParent.startsWith(`${clip.path}/`))
    ) {
      throw new Error("Cannot paste a folder into itself.");
    }
    const from = clip.path;
    const mode = clip.mode;
    const isDir = clip.isDir;
    const created =
      mode === "cut"
        ? await movePath(from, destParent)
        : await copyPath(from, destParent);
    if (mode === "cut") {
      await refreshTouched(
        dirsTouchedByMove(from, created),
        isDir ? [from] : [],
      );
      remapTreePaths(from, created);
      onFileMoved?.(from, created);
      setClip(null);
    } else {
      await refreshTouched([destParent]);
    }
    expandDirs([destParent]);
    setSelectedPath(created);
    saveSelected(cwd, created);
  };

  const duplicateAt = async (path: string) => {
    if (path === cwd) return;
    const destParent = parentPath(path);
    const created = await copyPath(path, destParent);
    await refreshTouched([destParent]);
    setSelectedPath(created);
    saveSelected(cwd, created);
  };

  const run = async (work: () => Promise<void>) => {
    setOpError(null);
    try {
      await work();
    } catch (err: unknown) {
      setOpError(err instanceof Error ? err.message : String(err));
    }
  };

  const dropFiles = (paths: string[], targetPath: string) =>
    run(() => copyExternalFiles(paths, createParentOf(cwd, targetPath)));
  const dropFilesRef = useRef(dropFiles);
  dropFilesRef.current = dropFiles;

  const openMenu = (target: MenuTarget, x: number, y: number) => {
    setCreating(null);
    setRenaming(null);
    onSelect(target.path);
    setMenu({ x, y, target });
  };

  const runAction = async (id: string, target: MenuTarget) => {
    switch (id) {
      case "new-file":
        startCreate(false, target.path);
        return;
      case "new-folder":
        startCreate(true, target.path);
        return;
      case "cut":
        if (target.isRoot) return;
        setClip({ mode: "cut", path: target.path, isDir: target.isDir });
        return;
      case "copy":
        if (target.isRoot) return;
        setClip({ mode: "copy", path: target.path, isDir: target.isDir });
        return;
      case "paste":
        await run(() => pasteAt(target.path));
        return;
      case "duplicate":
        await run(() => duplicateAt(target.path));
        return;
      case "copy-path":
        await copyText(target.path);
        return;
      case "copy-relative-path":
        await copyText(displayPath(target.path, cwd));
        return;
      case "rename":
        startRename(target.path);
        return;
      case "delete":
        await run(() => removeEntry(target.path));
        return;
      case "reveal":
        await run(() => revealPath(target.path));
        return;
      case "open-terminal":
        onOpenTerminal?.(target.isDir ? target.path : parentPath(target.path));
        return;
    }
  };

  const onItemContextMenu = (
    entry: { path: string; isDir: boolean },
    e: ReactMouseEvent,
  ) => {
    e.preventDefault();
    e.stopPropagation();
    openMenu(
      { path: entry.path, isDir: entry.isDir, isRoot: false },
      e.clientX,
      e.clientY,
    );
  };

  const onBackgroundMenu = (e: ReactMouseEvent) => {
    if ((e.target as HTMLElement).closest("input")) return;
    e.preventDefault();
    openMenu({ path: cwd, isDir: true, isRoot: true }, e.clientX, e.clientY);
  };

  const visibleRows = () =>
    Array.from(
      rootRef.current?.querySelectorAll<HTMLElement>(
        "[data-explorer-root], [role='treeitem']",
      ) ?? [],
    );

  const focusRow = (row: HTMLElement | undefined) => {
    if (!row) return;
    onSelect(row.title);
    row.focus({ preventScroll: true });
    row.scrollIntoView?.({ block: "nearest" });
  };

  const typeahead = useRef({ text: "", at: 0 });

  // VS Code-style list navigation. Rows are read from the DOM so the order
  // always matches what's rendered (folders first, excluded files hidden).
  const onNavigationKey = (
    e: ReactKeyboardEvent<HTMLDivElement>,
    path: string,
    isDir: boolean,
  ): boolean => {
    if (e.altKey || e.ctrlKey || (e.metaKey && e.key !== "ArrowDown")) {
      return false;
    }
    const rows = visibleRows();
    const index = rows.findIndex((row) => row.title === path);
    const open = path === cwd ? rootOpen : expanded.has(path);
    const pageSize = () => {
      const scroller = rootRef.current?.querySelector(".overflow-y-auto");
      const rowHeight = rows[rows.length - 1]?.offsetHeight || 30;
      return Math.max(
        1,
        Math.floor((scroller?.clientHeight ?? 0) / rowHeight) - 1,
      );
    };
    const step = (delta: number) =>
      focusRow(
        rows[
          index < 0
            ? delta > 0
              ? 0
              : rows.length - 1
            : Math.min(rows.length - 1, Math.max(0, index + delta))
        ],
      );
    const activate = (keepFocus: boolean) => {
      if (isDir) {
        toggle(path);
        return;
      }
      onOpenFile(path, undefined, { exact: true });
      if (keepFocus) {
        const row = rows[index];
        requestAnimationFrame(() => row?.focus({ preventScroll: true }));
      }
    };

    switch (e.key) {
      case "ArrowDown":
        // Cmd+Down opens, as in VS Code on macOS.
        if (e.metaKey) activate(false);
        else step(1);
        return true;
      case "ArrowUp":
        step(-1);
        return true;
      case "PageDown":
        step(pageSize());
        return true;
      case "PageUp":
        step(-pageSize());
        return true;
      case "Home":
        focusRow(rows[0]);
        return true;
      case "End":
        focusRow(rows[rows.length - 1]);
        return true;
      case "ArrowRight":
        if (!isDir) return true;
        if (!open) toggle(path);
        else if (rows[index + 1] && parentPath(rows[index + 1].title) === path)
          focusRow(rows[index + 1]);
        return true;
      case "ArrowLeft":
        if (isDir && open) toggle(path);
        else if (path !== cwd)
          focusRow(rows.find((row) => row.title === parentPath(path)));
        return true;
      case "Enter":
        activate(false);
        return true;
      case " ":
        activate(true);
        return true;
    }

    // Type a name prefix to jump to the next matching row.
    if (e.metaKey || e.key.length !== 1 || e.key === " ") return false;
    const now = performance.now();
    const buffer = typeahead.current;
    buffer.text = now - buffer.at > 700 ? e.key : buffer.text + e.key;
    buffer.at = now;
    // Repeating one letter cycles through its matches instead of narrowing.
    const lower = buffer.text.toLowerCase();
    const cycling = [...lower].every((ch) => ch === lower[0]);
    const needle = cycling ? lower[0] : lower;
    const start = cycling ? index + 1 : Math.max(index, 0);
    const ordered = [...rows.slice(start), ...rows.slice(0, start)];
    const match = ordered.find(
      (row) =>
        row.title !== cwd &&
        basename(row.title).toLowerCase().startsWith(needle),
    );
    if (match) focusRow(match);
    return true;
  };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest("input")) return;
    if (
      (e.target as HTMLElement).closest("button") &&
      !(e.target as HTMLElement).closest(
        "[role='treeitem'], [data-explorer-root]",
      )
    ) {
      return;
    }
    const path = selectedPath ?? cwd;
    const isRoot = path === cwd;
    const isDir = isDirAt(cwd, path);
    if (onNavigationKey(e, path, isDir)) {
      e.preventDefault();
      return;
    }
    const mod = e.metaKey || e.ctrlKey;
    const key = shortcutLetter(e);
    if (mod && !e.altKey && e.shiftKey && key === "c") {
      e.preventDefault();
      void copyText(path);
      return;
    }
    if (mod && !e.altKey && !e.shiftKey && key === "c") {
      if (isRoot) return;
      e.preventDefault();
      setClip({ mode: "copy", path, isDir });
      return;
    }
    if (mod && !e.altKey && !e.shiftKey && key === "x") {
      if (isRoot) return;
      e.preventDefault();
      setClip({ mode: "cut", path, isDir });
      return;
    }
    if (mod && !e.altKey && !e.shiftKey && key === "v") {
      e.preventDefault();
      void run(() => pasteAt(path));
      return;
    }
    if (e.key === "F2") {
      e.preventDefault();
      startRename(path);
      return;
    }
    if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      void run(() => removeEntry(path));
      return;
    }
    if (e.key === "Escape" && clip?.mode === "cut") {
      e.preventDefault();
      setClip(null);
    }
  };

  useEffect(() => {
    if (!menu) return;
    const onScroll = () => setMenu(null);
    const scrollParent = rootRef.current?.closest(".overflow-y-auto") ?? window;
    scrollParent.addEventListener("scroll", onScroll, true);
    return () => scrollParent.removeEventListener("scroll", onScroll, true);
  }, [menu]);

  useEffect(() => {
    const treePathAt = (x: number, y: number): string | null => {
      const root = rootRef.current;
      if (!root) return null;
      const point = dragPointToClient(x, y);
      const el = document.elementFromPoint(point.x, point.y);
      if (!el || !root.contains(el)) return null;
      return el.closest<HTMLElement>("[role='treeitem']")?.title ?? cwd;
    };

    let cancelled = false;
    let unlisten: (() => void) | undefined;
    void getCurrentWebview()
      .onDragDropEvent((event) => {
        if (event.payload.type === "leave") {
          setDragOverPath(null);
          return;
        }
        const { x, y } = event.payload.position;
        const target = treePathAt(x, y);
        if (event.payload.type !== "drop") {
          setDragOverPath(target ? createParentOf(cwd, target) : null);
          return;
        }
        setDragOverPath(null);
        if (target) void dropFilesRef.current(event.payload.paths, target);
      })
      .then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [cwd]);

  useEffect(() => {
    const unsub = subscribeDirsChanged(() => setEpoch((n) => n + 1), cwd);
    const onResume = () => {
      if (!document.hidden) notifyDirsChanged(cwd);
    };
    window.addEventListener("focus", onResume);
    document.addEventListener("visibilitychange", onResume);
    return () => {
      unsub();
      window.removeEventListener("focus", onResume);
      document.removeEventListener("visibilitychange", onResume);
    };
  }, [cwd]);

  useEffect(() => {
    if (!cwd.startsWith(REMOTE_PATH_PREFIX)) return;
    const timer = window.setInterval(() => {
      if (!document.hidden) notifyDirsChanged(cwd);
    }, 5000);
    return () => window.clearInterval(timer);
  }, [cwd]);

  useEffect(() => {
    const hit = peekDir(cwd);
    if (hit) {
      setChildren(hit);
      setError(null);
      return;
    }
    let cancelled = false;
    setChildren(null);
    setError(null);
    void listCachedDir(cwd)
      .then((entries) => {
        if (!cancelled) setChildren(entries);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
          setChildren([]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [cwd, epoch]);

  return (
    <TreeCtx.Provider
      value={{
        expanded,
        selectedPath,
        creating,
        renaming,
        cutPath: clip?.mode === "cut" ? clip.path : null,
        dragOverPath,
        epoch,
        showExcludedFiles,
        gitStatuses,
        onToggle: toggle,
        onSelect,
        onFilePointerDown,
        consumeFileClick,
        onOpenFile,
        onCreateCommit,
        onCreateCancel,
        onRenameCommit,
        onRenameCancel,
        onItemContextMenu,
      }}
    >
      <div
        ref={rootRef}
        tabIndex={-1}
        className="flex h-full min-h-0 flex-col outline-none"
        onKeyDown={onKeyDown}
        onContextMenu={onBackgroundMenu}
      >
        <PaneHeader
          compact={compactHeader}
          role="toolbar"
          aria-label="Explorer"
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
        >
          <HeaderIcon label="New File" onClick={() => startCreate(false)}>
            <FilePlus className="size-3.5" strokeWidth={1.75} />
          </HeaderIcon>
          <HeaderIcon label="New Folder" onClick={() => startCreate(true)}>
            <FolderPlus className="size-3.5" strokeWidth={1.75} />
          </HeaderIcon>
          <HeaderIcon
            label="Collapse All"
            onClick={() => {
              setCreating(null);
              setRenaming(null);
              const next = new Set([cwd]);
              saveExpanded(cwd, next);
              setExpanded(next);
            }}
          >
            <FoldVertical className="size-3.5" strokeWidth={1.75} />
          </HeaderIcon>
          {onSearch ? (
            <HeaderIcon
              label={`Search in files (${MOD}Shift+F)`}
              onClick={onSearch}
            >
              <Search className="size-3.5" strokeWidth={1.75} />
            </HeaderIcon>
          ) : null}
        </PaneHeader>
        <div className="flex h-8 shrink-0 items-center">
          <button
            type="button"
            data-explorer-root
            aria-expanded={rootOpen}
            title={cwd}
            onClick={() => {
              onSelect(cwd);
              toggle(cwd);
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              openMenu(
                { path: cwd, isDir: true, isRoot: true },
                e.clientX,
                e.clientY,
              );
            }}
            className={`flex min-w-0 flex-1 items-center gap-1 h-full pl-2 text-left outline-none focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-accent/40 ${
              dragOverPath === cwd ? "bg-selection" : ""
            }`}
          >
            <span className="grid size-4 shrink-0 place-items-center text-content/50">
              {rootOpen ? (
                <ChevronDown className="size-3.5" strokeWidth={1.75} />
              ) : (
                <ChevronRight className="size-3.5" strokeWidth={1.75} />
              )}
            </span>
            <span className="min-w-0 truncate text-[11px] font-semibold tracking-[0.08em] text-content/50 uppercase">
              {name}
            </span>
          </button>
        </div>
        <div
          ref={lockOverscroll}
          className="min-h-0 flex-1 overflow-y-auto overscroll-none"
        >
          {opError ? (
            <p className="px-3 py-1 text-[12px] leading-4 text-red-400">
              {opError}
            </p>
          ) : null}
          {rootOpen ? (
            error && isMissingFolderError(error) && onRelinkProject ? (
              <div className="mx-2 my-2 rounded-lg border border-content/10 bg-content/[0.03] p-3">
                <p className="text-[12px] font-medium text-content/85">
                  Project folder not found
                </p>
                <p className="mt-1 break-all font-mono text-[11px] text-content/45">
                  {cwd}
                </p>
                <p className="mt-1.5 text-[11px] text-content/55">
                  This folder may have been moved or renamed.
                </p>
                <button
                  type="button"
                  onClick={onRelinkProject}
                  className="mt-2.5 inline-flex h-7 items-center rounded-md border border-content/15 bg-content/[0.06] px-2.5 text-[12px] font-medium text-content transition-colors hover:bg-content/[0.12]"
                >
                  Choose new folder…
                </button>
              </div>
            ) : (
              <div role="tree" aria-label={`${name} files`}>
                <TreeChildren
                  parent={cwd}
                  depth={0}
                  entries={children}
                  loading={children === null && !error}
                  error={error}
                />
              </div>
            )
          ) : null}
        </div>
      </div>
      {menu ? (
        <ExplorerMenu
          x={menu.x}
          y={menu.y}
          items={explorerItems(menu.target, clip, !!onOpenTerminal)}
          onPick={(id) => {
            const target = menu.target;
            setMenu(null);
            void runAction(id, target);
          }}
          onClose={() => setMenu(null)}
        />
      ) : null}
    </TreeCtx.Provider>
  );
});

function HeaderIcon({
  label,
  onClick,
  active = false,
  children,
}: {
  label: string;
  onClick?: () => void;
  active?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active || undefined}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      className={`flex h-6 min-w-0 flex-1 items-center justify-center self-center rounded-md ${
        active
          ? "bg-selection text-content"
          : "text-content/50 hover:bg-content/5 hover:text-content"
      }`}
    >
      {children}
    </button>
  );
}

function TreeChildren({
  parent,
  depth,
  entries,
  loading,
  error,
}: {
  parent: string;
  depth: number;
  entries: FsEntry[] | null;
  loading: boolean;
  error: string | null;
}) {
  const ctx = useTree();
  const creating = ctx.creating;
  const show = creating?.parent === parent;
  const row =
    show && creating ? (
      <NameRow
        key={creating.id}
        depth={depth}
        isDir={creating.isDir}
        siblings={(entries ?? []).map((entry) => entry.name)}
        onCommit={(raw) => ctx.onCreateCommit(creating.id, raw)}
        onCancel={() => ctx.onCreateCancel(creating.id)}
      />
    ) : null;
  const visible = ctx.showExcludedFiles
    ? entries
    : entries?.filter((e) => !e.ignored);
  const folders = visible?.filter((e) => e.isDir) ?? [];
  const files = visible?.filter((e) => !e.isDir) ?? [];
  const pad = { paddingLeft: 28 + depth * 12 };

  return (
    <>
      {error ? (
        <p className="truncate pr-2 text-[12px] text-content/50" style={pad}>
          {error}
        </p>
      ) : null}
      {show && ctx.creating?.isDir ? row : null}
      {loading && !error ? (
        <p className="pr-2 text-[12px] text-content/50" style={pad}>
          …
        </p>
      ) : null}
      {folders.map((child) => (
        <TreeNode key={child.path} entry={child} depth={depth} />
      ))}
      {show && ctx.creating && !ctx.creating.isDir ? row : null}
      {files.map((child) => (
        <TreeNode key={child.path} entry={child} depth={depth} />
      ))}
    </>
  );
}

function TreeNode({ entry, depth }: { entry: FsEntry; depth: number }) {
  const {
    expanded,
    selectedPath,
    renaming,
    cutPath,
    dragOverPath,
    epoch,
    gitStatuses,
    onToggle,
    onSelect,
    onFilePointerDown,
    consumeFileClick,
    onOpenFile,
    onRenameCommit,
    onRenameCancel,
    onItemContextMenu,
  } = useTree();
  const open = expanded.has(entry.path);
  const [children, setChildren] = useState<FsEntry[] | null>(() =>
    entry.isDir ? peekDir(entry.path) : null,
  );
  const [error, setError] = useState<string | null>(null);
  const selected = selectedPath === entry.path;
  const editing = renaming === entry.path;
  const gitStatus = entry.isDir
    ? gitStatuses?.dirs.get(entry.path)
    : gitStatuses?.files.get(entry.path);
  const gitColor = gitStatus ? GIT_STATUS_COLOR[gitStatus] : undefined;

  useEffect(() => {
    if (!entry.isDir || !open) return;
    const hit = peekDir(entry.path);
    if (hit) {
      setChildren(hit);
      setError(null);
      return;
    }
    let cancelled = false;
    void listCachedDir(entry.path)
      .then((entries) => {
        if (!cancelled) {
          setChildren(entries);
          setError(null);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
          setChildren([]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [entry.isDir, entry.path, open, epoch]);

  const onClick = () => {
    if (consumeFileClick()) return;
    onSelect(entry.path);
    if (entry.isDir) onToggle(entry.path);
    else onOpenFile(entry.path, undefined, { exact: true });
  };

  const siblings = (peekDir(parentPath(entry.path)) ?? [])
    .map((child) => child.name)
    .filter((name) => name !== entry.name);

  return (
    <div>
      {editing ? (
        <NameRow
          depth={depth}
          isDir={entry.isDir}
          initial={entry.name}
          selectStem={!entry.isDir}
          siblings={siblings}
          onCommit={(raw) => onRenameCommit(entry.path, raw)}
          onCancel={onRenameCancel}
        />
      ) : (
        <button
          type="button"
          role="treeitem"
          title={entry.path}
          aria-expanded={entry.isDir ? open : undefined}
          onClick={onClick}
          onDoubleClick={() => {
            if (!entry.isDir) {
              onOpenFile(entry.path, undefined, { exact: true, pin: true });
            }
          }}
          onPointerDown={(event) => {
            onFilePointerDown(entry.path, event);
          }}
          onContextMenu={(e) => onItemContextMenu(entry, e)}
          style={{ paddingLeft: 8 + depth * 12 }}
          className={`flex h-7.5 w-full cursor-default items-center gap-1 pr-2 text-left text-[14px] outline-none focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-accent/40 leading-none data-[explorer-dragging]:opacity-50 ${
            selected
              ? "bg-selection text-content"
              : "text-content hover:bg-content/5"
          } ${cutPath === entry.path ? "opacity-50" : ""} ${
            dragOverPath === entry.path ? "bg-selection" : ""
          }`}
        >
          <span className="grid size-4 shrink-0 place-items-center text-content/50">
            {entry.isDir ? (
              open ? (
                <ChevronDown className="size-3.5" strokeWidth={1.75} />
              ) : (
                <ChevronRight className="size-3.5" strokeWidth={1.75} />
              )
            ) : null}
          </span>
          <span className="shrink-0">
            <FileTypeIcon name={entry.name} isDir={entry.isDir} isOpen={open} />
          </span>
          <span
            className={`min-w-0 truncate leading-label ${
              entry.ignored ? "italic text-content/50" : (gitColor ?? "")
            }`}
          >
            {entry.name}
          </span>
        </button>
      )}
      {entry.isDir && open ? (
        <TreeChildren
          parent={entry.path}
          depth={depth + 1}
          entries={children}
          loading={children === null && !error}
          error={error}
        />
      ) : null}
    </div>
  );
}

export function NameRow({
  depth,
  isDir,
  initial = "",
  selectStem = false,
  siblings,
  onCommit,
  onCancel,
}: {
  depth: number;
  isDir: boolean;
  initial?: string;
  selectStem?: boolean;
  siblings: string[];
  onCommit: (raw: string) => Promise<void>;
  onCancel: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const finished = useRef(false);
  const [value, setValue] = useState(initial);
  const [attempted, setAttempted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const issue = validateFileName(value, siblings);
  const leaf = leafName(value);

  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.focus();
    input.scrollIntoView({ block: "nearest" });
    if (!selectStem) return;
    const dot = initial.lastIndexOf(".");
    if (dot > 0) input.setSelectionRange(0, dot);
    else input.select();
  }, [initial, selectStem]);

  const finish = (success: boolean) => {
    if (finished.current) return;
    if (success) {
      const current = validateFileName(value, siblings);
      if (current && current.severity === "error") {
        setAttempted(true);
        return;
      }
      finished.current = true;
      setBusy(true);
      setSubmitError(null);
      void onCommit(value).catch((err: unknown) => {
        finished.current = false;
        setBusy(false);
        setSubmitError(err instanceof Error ? err.message : String(err));
      });
      return;
    }
    finished.current = true;
    onCancel();
  };

  const showIssue =
    submitError ||
    (issue &&
      (issue.severity === "warning" ||
        (issue.kind !== "empty" && value.length > 0) ||
        (issue.kind === "empty" && attempted)));

  return (
    <div>
      <div
        style={{ paddingLeft: 8 + depth * 12 }}
        className="flex h-7.5 w-full items-center gap-1 bg-content/10 pr-2"
      >
        <span className="grid size-4 shrink-0 place-items-center text-content/50">
          {isDir ? (
            <ChevronRight className="size-3.5" strokeWidth={1.75} />
          ) : null}
        </span>
        <span className="shrink-0">
          <FileTypeIcon name={leaf} isDir={isDir} />
        </span>
        <input
          ref={inputRef}
          value={value}
          disabled={busy}
          spellCheck={false}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          aria-label="Type file name. Press Enter to confirm or Escape to cancel."
          onChange={(e) => {
            setValue(e.target.value);
            setSubmitError(null);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Enter") {
              e.preventDefault();
              e.stopPropagation();
              finish(true);
            } else if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              finish(false);
            }
          }}
          onBlur={() => finish(issue === null || issue.severity !== "error")}
          className="h-5 min-w-0 flex-1 rounded-sm bg-content/10 px-1 text-[14px] leading-none text-content outline-none ring-1 ring-accent"
        />
      </div>
      {showIssue ? (
        <NameIssueView depth={depth} issue={issue} fallback={submitError} />
      ) : null}
    </div>
  );
}

function NameIssueView({
  depth,
  issue,
  fallback,
}: {
  depth: number;
  issue: NameIssue | null;
  fallback: string | null;
}) {
  let body: ReactNode = null;
  if (fallback) {
    body = fallback;
  } else if (issue) {
    switch (issue.kind) {
      case "empty":
        body = "A file or folder name must be provided.";
        break;
      case "slash":
        body = "A file or folder name cannot start with a slash.";
        break;
      case "exists":
        body = (
          <>
            A file or folder <span className="font-semibold">{issue.name}</span>{" "}
            already exists at this location. Please choose a different name.
          </>
        );
        break;
      case "invalid":
        body = (
          <>
            The name <span className="font-semibold">{issue.name}</span> is not
            valid as a file or folder name. Please choose a different name.
          </>
        );
        break;
      case "whitespace":
        body =
          "Leading or trailing whitespace detected in file or folder name.";
        break;
    }
  }
  if (!body) return null;
  const error = Boolean(fallback) || !issue || issue.severity === "error";
  return (
    <p
      className={`pr-2 pb-1 text-[12px] leading-4 ${
        error ? "text-red-400" : "text-amber-400"
      }`}
      style={{ paddingLeft: 28 + depth * 12 }}
    >
      {body}
    </p>
  );
}

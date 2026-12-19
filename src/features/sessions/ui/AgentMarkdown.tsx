import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  createContext,
  isValidElement,
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { harden } from "rehype-harden";
import {
  Block,
  CodeBlock,
  Streamdown,
  defaultRehypePlugins,
  defaultRemarkPlugins,
  useIsCodeFenceIncomplete,
  type BlockProps,
  type Components,
} from "streamdown";
import type { Pluggable, PluggableList } from "unified";
import {
  ExplorerMenu,
  type ExplorerMenuItem,
} from "../../files/ui/ExplorerMenu";
import { FileActionError } from "../../files/ui/FileActionError";
import { FileTypeIcon } from "../../files/ui/FileTypeIcon";
import { boundedCode } from "../../files/editor/codeHighlightPlugin";
import { createLazyMermaidPlugin } from "../../files/editor/mermaidPlugin";
import {
  displayPath,
  isExtensionlessFileName,
  resolveDocumentImage,
  resolveWorkspaceFileReference,
} from "../../../shared/lib/paths";
import type { EditorNavigation, OpenFileFn } from "../../search/model/search";
import { remarkWorkspaceFileLinks } from "../../files/model/markdownFileLinks";
import {
  parseGithubWorkItemUrl,
  parseMonocodePrHref,
  remarkPrReferences,
} from "../../files/model/prReferences";
import { isAtxHeadingLine } from "../../files/model/markdownSource";
import { useColorScheme } from "../../../shared/hooks/useColorScheme";
import { useLockOverscroll } from "../../../shared/hooks/useLockOverscroll";
import { copyText } from "../../../platform/tauri/clipboard";
import { openPathWithDefaultApp, revealPath } from "../../../platform/tauri/fs";
import {
  INBOX_MEDIA_PREFIXES,
  isInboxMediaUrl,
} from "../../inbox/model/inboxMedia";
import {
  useOpenWorkItem,
  type OpenWorkItemRequest,
} from "../../inbox/model/openWorkItemContext";
import { isNoteImagePath } from "../../notes";
import { IS_MAC, IS_WIN } from "../../../platform/tauri/platform";
import { InboxMedia } from "../../inbox/ui/InboxMedia";
import { DocumentImage, ImageAltText } from "./DocumentImage";
import { isLocalMediaPath, LocalMedia } from "./LocalMedia";
import {
  rehypeHoldImageSources,
  rehypeRestoreImageSources,
} from "./documentImageSources";
import { rehypeHardBreaks } from "./hardBreaks";
import {
  pacedRevealPreferred,
  rehypeWordFade,
  useCadenceFade,
  usePacedText,
  useStreamedText,
  useWordFading,
  WORD_FADE_MS,
} from "./wordFade";
import { parseStreamingMarkdown } from "./streamingMarkdown";
import { HighlightedCodeBlock } from "./HighlightedCodeBlock";
import { TranscriptPacing, TranscriptVisibility } from "./transcriptVisibility";
import { usePacedReveal } from "../../settings/model/displayPrefs";
import {
  useStreamPresentation,
  type StreamMeasurement,
} from "../model/streamingPerformance";

const MERMAID_BASE_CONFIG = {
  startOnLoad: false,
  securityLevel: "strict",
  suppressErrorRendering: true,
} as const;

const mermaid = createLazyMermaidPlugin({
  config: {
    ...MERMAID_BASE_CONFIG,
    theme: "dark",
  },
});

const MARKDOWN_PLUGINS = { code: boundedCode, mermaid };

const MARKDOWN_HARDEN: Pluggable = [
  harden,
  {
    // MarkdownImage remains the final allowlist. The wildcard lets app-owned
    // relative note URLs reach that component without changing link parsing.
    allowedImagePrefixes: ["*"],
    allowedLinkPrefixes: ["*"],
    allowDataImages: true,
    imageBlockPolicy: "remove" as const,
  },
];

const MARKDOWN_REHYPE_PLUGINS: PluggableList = [
  defaultRehypePlugins.raw,
  defaultRehypePlugins.sanitize,
  MARKDOWN_HARDEN,
];

// A project document keeps its image paths as written for MarkdownImage, which
// resolves them and keeps them inside the project.
const DOCUMENT_REHYPE_PLUGINS: PluggableList = [
  defaultRehypePlugins.raw,
  defaultRehypePlugins.sanitize,
  rehypeHoldImageSources,
  MARKDOWN_HARDEN,
  rehypeRestoreImageSources,
];

const INBOX_MEDIA_REHYPE_PLUGINS: PluggableList = [
  defaultRehypePlugins.raw,
  defaultRehypePlugins.sanitize,
  [
    harden,
    {
      defaultOrigin: "https://inbox.invalid",
      allowedImagePrefixes: INBOX_MEDIA_PREFIXES,
      allowedLinkPrefixes: ["*"],
      allowDataImages: true,
      imageBlockPolicy: "remove" as const,
    },
  ],
];

// A reply that streams renders its words as spans that fade in as they land.
const FADING_MARKDOWN_REHYPE_PLUGINS: PluggableList = [
  ...MARKDOWN_REHYPE_PLUGINS,
  rehypeWordFade,
];

const FADING_INBOX_MEDIA_REHYPE_PLUGINS: PluggableList = [
  ...INBOX_MEDIA_REHYPE_PLUGINS,
  rehypeWordFade,
];

const FADING_DOCUMENT_REHYPE_PLUGINS: PluggableList = [
  ...DOCUMENT_REHYPE_PLUGINS,
  rehypeWordFade,
];

type FileLinkMenu = {
  x: number;
  y: number;
  path: string;
  navigation?: EditorNavigation;
};

type WorkItemLinkMenu = {
  x: number;
  y: number;
  request: OpenWorkItemRequest;
};

const FileOpenContext = createContext<{
  cwd?: string;
  onOpenFile?: OpenFileFn;
  onFileContextMenu?: (
    event: ReactMouseEvent,
    path: string,
    navigation?: EditorNavigation,
  ) => void;
  onWorkItemContextMenu?: (
    event: ReactMouseEvent,
    request: OpenWorkItemRequest,
  ) => void;
  /**
   * The Markdown file a preview shows and the project it may load images
   * from. Unset in chat, where images keep their own rules.
   */
  documentImages?: { documentPath: string; root: string };
}>({});

const RemoteMediaContext = createContext(false);
/** Show local images and videos a reply links to, rather than the links. */
const LocalMediaContext = createContext(false);

const REVEAL_LABEL = IS_MAC
  ? "Reveal in Finder"
  : IS_WIN
    ? "Reveal in File Explorer"
    : "Open Containing Folder";

function fileLinkMenuItems(
  canOpenInMonoCode: boolean,
  canCopyRelativePath: boolean,
): ExplorerMenuItem[] {
  return [
    {
      kind: "item",
      id: "open-monocode",
      label: "Open in MonoCode",
      disabled: !canOpenInMonoCode,
    },
    { kind: "item", id: "open-default", label: "Open in Default App" },
    { kind: "item", id: "reveal", label: REVEAL_LABEL },
    { kind: "sep" },
    { kind: "item", id: "copy-path", label: "Copy Path" },
    ...(canCopyRelativePath
      ? [
          {
            kind: "item" as const,
            id: "copy-relative-path",
            label: "Copy Relative Path",
          },
        ]
      : []),
  ];
}

function workItemLinkMenuItems(
  request: OpenWorkItemRequest,
  canOpenInMonoCode: boolean,
): ExplorerMenuItem[] {
  const hasUrl = !!(request.url || request.repo);
  return [
    {
      kind: "item",
      id: "open-monocode",
      label: "Open in MonoCode",
      disabled: !canOpenInMonoCode,
    },
    {
      kind: "item",
      id: "open-github",
      label: "Open on GitHub",
      disabled: !canOpenInMonoCode && !hasUrl,
    },
    { kind: "sep" },
    { kind: "item", id: "copy-number", label: `Copy #${request.number}` },
    ...(hasUrl
      ? [
          {
            kind: "item" as const,
            id: "copy-url",
            label: "Copy Link Address",
          },
        ]
      : []),
  ];
}

const LANGUAGE_FROM_EXT: Record<string, string> = {
  sh: "bash",
  zsh: "bash",
  py: "python",
  rb: "ruby",
  rs: "rust",
  ts: "typescript",
  js: "javascript",
  md: "markdown",
  yml: "yaml",
  cs: "csharp",
  cpp: "cpp",
  cc: "cpp",
  cxx: "cpp",
};

const LANGUAGE_FILE_NAMES: Record<string, string> = {
  bash: "code.sh",
  c: "code.c",
  cpp: "code.cpp",
  "c++": "code.cpp",
  csharp: "code.cs",
  css: "code.css",
  go: "code.go",
  html: "code.html",
  java: "code.java",
  javascript: "code.js",
  js: "code.js",
  jsx: "code.jsx",
  json: "code.json",
  markdown: "code.md",
  md: "code.md",
  php: "code.php",
  python: "code.py",
  py: "code.py",
  ruby: "code.rb",
  rust: "code.rs",
  rs: "code.rs",
  shell: "code.sh",
  sh: "code.sh",
  sql: "code.sql",
  swift: "code.swift",
  toml: "code.toml",
  ts: "code.ts",
  tsx: "code.tsx",
  typescript: "code.ts",
  xml: "code.xml",
  yaml: "code.yaml",
  yml: "code.yaml",
  zsh: "code.sh",
};

// Prose and command output must not enter a programming-language grammar:
// slashes and apostrophes can otherwise carry regex/string colors across lines.
const PLAINTEXT_FENCE_LANGUAGES = new Set(["text", "plaintext", "txt", ""]);

function highlightLanguageFor(language: string): string {
  return PLAINTEXT_FENCE_LANGUAGES.has(language.toLowerCase())
    ? "text"
    : language;
}

type MarkdownLinkProps = ComponentProps<"a"> & { node?: unknown };

function MarkdownLink({
  href,
  children,
  className,
  node: _node,
  onClick,
  onContextMenu,
  dir,
  ...props
}: MarkdownLinkProps) {
  const allowRemoteMedia = useContext(RemoteMediaContext);
  const { cwd, onOpenFile, onFileContextMenu, onWorkItemContextMenu } =
    useContext(FileOpenContext);
  const openWorkItem = useOpenWorkItem();
  const prRef = href ? parseMonocodePrHref(href) : null;
  const ghWork = !prRef && href ? parseGithubWorkItemUrl(href) : null;
  const workItemRequest: OpenWorkItemRequest | null = prRef
    ? {
        repo: prRef.repo,
        number: prRef.number,
        cwd,
      }
    : ghWork
      ? {
          repo: ghWork.repo,
          kind: ghWork.kind,
          number: ghWork.number,
          url: href,
          cwd,
        }
      : null;
  const file =
    href && !workItemRequest
      ? resolveWorkspaceFileReference(href, cwd)
      : undefined;
  const label = textContent(children);
  const localMedia = useContext(LocalMediaContext);
  if (allowRemoteMedia && href && isInboxMediaUrl(href)) {
    return <InboxMedia src={href} alt={label} />;
  }

  const link = (
    <a
      href={prRef ? undefined : href}
      className={`text-sky-400/90 hover:text-sky-300 hover:underline ${prRef ? "cursor-pointer" : ""} ${className ?? ""}`}
      {...props}
      dir={dir ?? "auto"}
      onClick={(event) => {
        onClick?.(event);
        if (event.defaultPrevented) return;
        if (workItemRequest) {
          event.preventDefault();
          const external = event.metaKey || event.ctrlKey;
          if (openWorkItem) {
            openWorkItem({ ...workItemRequest, external });
            return;
          }
          if (ghWork && href) {
            void openUrl(href).catch((error) => {
              console.error("Failed to open web link:", error);
            });
          }
          return;
        }
        if (file && onOpenFile) {
          event.preventDefault();
          onOpenFile(file.path, file.navigation);
          return;
        }
        event.preventDefault();
        if (href && /^https?:\/\//i.test(href)) {
          void openUrl(href).catch((error) => {
            console.error("Failed to open web link:", error);
          });
        }
      }}
      onContextMenu={(event) => {
        onContextMenu?.(event);
        if (event.defaultPrevented) return;
        if (workItemRequest && onWorkItemContextMenu) {
          onWorkItemContextMenu(event, workItemRequest);
          return;
        }
        if (!file || !onFileContextMenu) return;
        onFileContextMenu(event, file.path, file.navigation);
      }}
    >
      {children}
    </a>
  );
  if (localMedia && file && isLocalMediaPath(file.path)) {
    return (
      <LocalMedia
        path={file.path}
        label={label}
        onOpen={onOpenFile ? () => onOpenFile(file.path) : undefined}
        fallback={link}
      />
    );
  }
  return link;
}

type MarkdownCodeProps = ComponentProps<"code"> & { node?: unknown };

function MarkdownCode({
  children,
  className,
  node,
  onContextMenu,
  ...props
}: MarkdownCodeProps) {
  const incomplete = useIsCodeFenceIncomplete();
  const block = Object.prototype.hasOwnProperty.call(props, "data-block");
  if (!block) {
    const text = textContent(children);
    const fileName = inlineFileName(text);
    const { cwd, onOpenFile, onFileContextMenu } = useContext(FileOpenContext);
    const file = fileName
      ? resolveWorkspaceFileReference(text, cwd)
      : undefined;
    const open =
      file && onOpenFile
        ? () => onOpenFile(file.path, file.navigation)
        : undefined;
    return (
      <code
        {...props}
        dir="ltr"
        className={`inline-flex items-center gap-1 rounded-md bg-content/8 px-1.5 min-h-6 max-w-full [overflow-wrap:anywhere] align-baseline font-mono text-[0.8em] text-content ${
          open ? "cursor-pointer hover:text-sky-300 hover:underline" : ""
        } ${className ?? ""}`}
        role={open ? "link" : undefined}
        tabIndex={open ? 0 : undefined}
        onClick={open}
        onContextMenu={(event) => {
          onContextMenu?.(event);
          if (event.defaultPrevented || !file || !onFileContextMenu) return;
          onFileContextMenu(event, file.path, file.navigation);
        }}
        onKeyDown={
          open
            ? (event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  open();
                }
              }
            : undefined
        }
      >
        {fileName ? (
          <span aria-hidden="true">
            <FileTypeIcon name={fileName} isDir={false} size={14} />
          </span>
        ) : null}
        {children}
      </code>
    );
  }

  const meta = codeMeta(node);
  const fence = parseCodeFence(className, meta);
  if (fence.language.toLowerCase() === "mermaid") {
    return (
      <MermaidBlock code={textContent(children)} incomplete={incomplete} />
    );
  }
  const iconName =
    fence.fileName ??
    (fence.language ? fileNameForLanguage(fence.language) : "");
  const lineNumbers = !/\bnoLineNumbers\b/.test(meta);
  const code = textContent(children);
  // Keep the original label when plaintext aliases normalize to "text",
  // including the empty label of an untagged fence.
  const isPlaintextFallback = PLAINTEXT_FENCE_LANGUAGES.has(
    fence.language.toLowerCase(),
  );

  return (
    <div className="markdown-code-shell" dir="ltr">
      {iconName ? (
        <span className="markdown-code-icon" aria-hidden="true">
          <FileTypeIcon name={iconName} isDir={false} />
        </span>
      ) : null}
      {fence.filePath ? (
        <MarkdownCodePath path={fence.filePath} startLine={fence.startLine} />
      ) : isPlaintextFallback ? (
        <span className="markdown-code-fallback-label">{fence.language}</span>
      ) : null}
      <CodeCopyButton code={code} />
      <HighlightedCodeBlock
        code={code}
        isIncomplete={incomplete}
        language={highlightLanguageFor(fence.language)}
        lineNumbers={lineNumbers}
        startLine={fence.startLine}
      />
    </div>
  );
}

function CodeCopyButton({ code }: { code: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | null>(null);

  useEffect(() => {
    setCopied(false);
    return () => {
      if (timer.current != null) window.clearTimeout(timer.current);
    };
  }, [code]);

  return (
    <button
      type="button"
      title={copied ? "Copied" : "Copy code"}
      aria-label={copied ? "Copied" : "Copy code"}
      className={`markdown-code-copy ${copied ? "is-copied" : ""}`}
      onClick={() => {
        void copyText(code.replace(/\r?\n$/, "")).then(
          () => {
            setCopied(true);
            if (timer.current != null) window.clearTimeout(timer.current);
            timer.current = window.setTimeout(() => setCopied(false), 1500);
          },
          () => {},
        );
      }}
    >
      <svg viewBox="0 0 20 20" aria-hidden="true">
        <g className="markdown-code-copy-pages">
          <path d="M12 4H6a2 2 0 0 0-2 2v6" />
          <rect x="7" y="7" width="9" height="9" rx="1.5" />
        </g>
        <path
          className="markdown-code-copy-check"
          d="M4.5 10.5 8.2 14 15.5 6.5"
        />
      </svg>
    </button>
  );
}

type MarkdownImageProps = ComponentProps<"img"> & { node?: unknown };

const noteImageSrcCache = new Map<string, string>();

function NoteAssetImage({
  asset,
  alt,
  ...props
}: Omit<MarkdownImageProps, "src" | "node"> & { asset: string }) {
  const [src, setSrc] = useState(() => noteImageSrcCache.get(asset));

  useEffect(() => {
    if (src) return;
    let cancelled = false;
    void invoke<string>("notes_image_path", { asset })
      .then((path) => {
        const next = convertFileSrc(path);
        noteImageSrcCache.set(asset, next);
        if (!cancelled) setSrc(next);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [asset, src]);

  return (
    <img
      {...props}
      src={src}
      alt={alt ?? ""}
      data-note-image={asset}
      draggable={false}
      loading="lazy"
    />
  );
}

function MarkdownImage({
  src,
  alt,
  node: _node,
  ...props
}: MarkdownImageProps) {
  const allowRemoteMedia = useContext(RemoteMediaContext);
  const localMedia = useContext(LocalMediaContext);
  const { cwd, onOpenFile, documentImages } = useContext(FileOpenContext);
  const url = typeof src === "string" ? src.trim() : "";
  if (url.startsWith("data:image/")) {
    return <img {...props} src={url} alt={alt ?? ""} />;
  }
  if (isNoteImagePath(url)) {
    return <NoteAssetImage {...props} asset={url} alt={alt} />;
  }
  if (documentImages) {
    const image = resolveDocumentImage(
      url,
      documentImages.documentPath,
      documentImages.root,
    );
    if (!image) return <ImageAltText alt={alt} title={url || undefined} />;
    return (
      <DocumentImage
        path={image.path}
        root={documentImages.root}
        relative={image.relative}
        alt={alt}
        title={props.title}
        width={props.width}
        height={props.height}
        align={(props as { align?: string }).align}
      />
    );
  }
  const file =
    localMedia && url && !/^[a-z][a-z0-9+.-]*:\/\//i.test(url)
      ? resolveWorkspaceFileReference(url, cwd)
      : undefined;
  if (file && isLocalMediaPath(file.path)) {
    return (
      <LocalMedia
        path={file.path}
        label={alt ?? ""}
        onOpen={onOpenFile ? () => onOpenFile(file.path) : undefined}
        fallback={null}
      />
    );
  }
  if (!allowRemoteMedia || !url || !isInboxMediaUrl(url)) return null;
  return <InboxMedia src={url} alt={alt} />;
}

/**
 * A document's `<picture>` shows its `<img>`, which loads through
 * MarkdownImage. A `<source>` would make the webview fetch its own URL
 * instead, so documents drop them.
 */
function MarkdownPictureSource({
  node: _node,
  ...props
}: ComponentProps<"source"> & { node?: unknown }) {
  const { documentImages } = useContext(FileOpenContext);
  return documentImages ? null : <source {...props} />;
}

const MARKDOWN_COMPONENTS = {
  a: MarkdownLink,
  code: MarkdownCode,
  img: MarkdownImage,
  source: MarkdownPictureSource,
} satisfies Components;

/**
 * With dir="auto" Streamdown wraps each block in
 * `<div dir="..." style="display: contents">`. WebKit's triple-click then runs
 * past the block to the end of the reply, because a contents box gives the
 * selection no block boundary to stop at (#496). Keep the per-block direction
 * but put it on a real block box; index.css zeroes its margins so spacing still
 * comes from the block inside it.
 */
const MarkdownCommit = createContext<
  ((index: number, content: string) => void) | null
>(null);

function DirectionalBlock({ dir, ...props }: BlockProps) {
  const committed = useContext(MarkdownCommit);
  useLayoutEffect(() => {
    committed?.(props.index, props.content);
  }, [committed, props.index, props.content]);
  // The word-fade plugin marks changed ancestors for Streamdown's memoized
  // elements, so removing its spans can reconcile the existing block.
  // A fade-end key change also tears down nested code/media in lists and can
  // briefly collapse the reply, clamping the transcript's scroll position.
  const block = <Block {...props} />;
  return dir ? (
    <div dir={dir} className="agent-markdown-block">
      {block}
    </div>
  ) : (
    block
  );
}

export const AgentMarkdown = memo(function AgentMarkdown({
  text,
  measurement,
  streaming,
  revealOnMount,
  className,
  cwd,
  onOpenFile,
  allowRemoteMedia,
  localMedia,
  hardBreaks,
  documentPath,
}: {
  text: string;
  measurement?: StreamMeasurement;
  streaming?: boolean;
  /** Pace newly arrived output even if it finished before its first paint. */
  revealOnMount?: boolean;
  className?: string;
  cwd?: string;
  onOpenFile?: OpenFileFn;
  allowRemoteMedia?: boolean;
  /** Show local images and videos the text links to, in place of the links. */
  localMedia?: boolean;
  /** Show a newline inside a block as a line break, as a document does (#591). */
  hardBreaks?: boolean;
  /**
   * The Markdown file this text is, which shows the images it refers to in its
   * project, `cwd`.
   */
  documentPath?: string;
}) {
  const openWorkItem = useOpenWorkItem();
  const [fileMenu, setFileMenu] = useState<FileLinkMenu | null>(null);
  const [workItemMenu, setWorkItemMenu] = useState<WorkItemLinkMenu | null>(
    null,
  );
  const [fileActionError, setFileActionError] = useState<string | null>(null);
  const onFileContextMenu = useCallback(
    (event: ReactMouseEvent, path: string, navigation?: EditorNavigation) => {
      event.preventDefault();
      event.stopPropagation();
      setWorkItemMenu(null);
      setFileMenu({ x: event.clientX, y: event.clientY, path, navigation });
    },
    [],
  );
  const onWorkItemContextMenu = useCallback(
    (event: ReactMouseEvent, request: OpenWorkItemRequest) => {
      event.preventDefault();
      event.stopPropagation();
      setFileMenu(null);
      setWorkItemMenu({ x: event.clientX, y: event.clientY, request });
    },
    [],
  );
  const fileOpen = useMemo(
    () => ({
      cwd,
      onOpenFile,
      onFileContextMenu,
      onWorkItemContextMenu,
      documentImages:
        documentPath && cwd ? { documentPath, root: cwd } : undefined,
    }),
    [cwd, onOpenFile, onFileContextMenu, onWorkItemContextMenu, documentPath],
  );
  const remarkPlugins = useMemo<PluggableList>(
    () => [
      ...Object.values(defaultRemarkPlugins),
      [remarkWorkspaceFileLinks, { cwd }],
      remarkPrReferences,
    ],
    [cwd],
  );
  const remoteMedia = !!allowRemoteMedia;
  const visible = useContext(TranscriptVisibility);
  const pace = useContext(TranscriptPacing);
  const pacingEnabled = usePacedReveal();
  const pacedReveal = pace && pacingEnabled && pacedRevealPreferred();
  // Both hooks keep their identity when the preference changes during a reply.
  const smooth = usePacedText(
    text,
    !!streaming,
    revealOnMount,
    visible && pacedReveal,
  );
  const immediate = useStreamedText(
    text,
    !!streaming,
    revealOnMount,
    visible && !pacedReveal,
  );
  const paced = pacedReveal ? smooth : immediate;
  const presented = useStreamPresentation(measurement, text.length, visible);
  // Only instrumentation needs the expected block list outside Streamdown.
  // Feed that same list to its parser so measuring never doubles the parsing.
  const measuredBlocks = useMemo(
    () => (measurement ? parseStreamingMarkdown(paced.text) : undefined),
    [measurement, paced.text],
  );
  const parseBlocks = useCallback(
    (source: string) => measuredBlocks ?? parseStreamingMarkdown(source),
    [measuredBlocks],
  );
  const blockCommitted = useMemo(() => {
    if (!measuredBlocks) return null;
    const committed = new Set<number>();
    return (index: number, content: string) => {
      if (measuredBlocks[index] !== content) return;
      committed.add(index);
      if (committed.size === measuredBlocks.length)
        presented(paced.text.length);
    };
  }, [measuredBlocks, paced.text.length, presented]);
  const cadence = useCadenceFade(paced.text);
  const fadeMs = pacedReveal ? WORD_FADE_MS : cadence.durationMs;
  const fading = useWordFading(!!streaming || paced.revealing, fadeMs);
  const fadeStyle = pacedReveal
    ? undefined
    : ({
        "--word-fade-ms": `${fadeMs}ms`,
        "--word-fade-ease": cadence.easing,
      } as CSSProperties);
  // Spans stay while words are fading so a word already on screen keeps its
  // element. Dropping one mid-fade would remount it and fade it again. Once
  // the fade is over they come off, or a finished reply would keep a span per
  // word for as long as this transcript stays mounted.
  const isDocument = !!fileOpen.documentImages;
  const baseRehypePlugins = fading
    ? remoteMedia
      ? FADING_INBOX_MEDIA_REHYPE_PLUGINS
      : isDocument
        ? FADING_DOCUMENT_REHYPE_PLUGINS
        : FADING_MARKDOWN_REHYPE_PLUGINS
    : remoteMedia
      ? INBOX_MEDIA_REHYPE_PLUGINS
      : isDocument
        ? DOCUMENT_REHYPE_PLUGINS
        : MARKDOWN_REHYPE_PLUGINS;
  // Hard breaks go last, so nothing after them undoes them, and after the word
  // fade, whose word spans would otherwise hide the newlines from them.
  const rehypePlugins = useMemo(
    () =>
      hardBreaks ? [...baseRehypePlugins, rehypeHardBreaks] : baseRehypePlugins,
    [baseRehypePlugins, hardBreaks],
  );

  const onFileMenuPick = (id: string) => {
    if (!fileMenu) return;
    const path = fileMenu.path;
    setFileMenu(null);
    setFileActionError(null);

    if (id === "open-monocode") {
      if (fileMenu.navigation) onOpenFile?.(path, fileMenu.navigation);
      else onOpenFile?.(path);
      return;
    }

    let action: Promise<void>;
    switch (id) {
      case "open-default":
        action = openPathWithDefaultApp(path);
        break;
      case "reveal":
        action = revealPath(path);
        break;
      case "copy-path":
        action = copyText(path);
        break;
      case "copy-relative-path":
        action = copyText(displayPath(path, cwd));
        break;
      default:
        return;
    }
    void action.catch((error) => {
      console.error(`Failed to run file-link action ${id}:`, error);
      setFileActionError(
        `Could not ${id === "open-default" ? "open the file in its default app" : "complete the file action"}: ${String(error)}`,
      );
    });
  };

  const onWorkItemMenuPick = (id: string) => {
    if (!workItemMenu) return;
    const { request } = workItemMenu;
    setWorkItemMenu(null);
    const resolvedUrl =
      request.url ??
      (request.repo
        ? `https://github.com/${request.repo}/${request.kind === "issue" ? "issues" : "pull"}/${request.number}`
        : undefined);
    if (id === "open-monocode") {
      openWorkItem?.({ ...request, external: false });
      return;
    }
    if (id === "open-github") {
      if (openWorkItem) {
        openWorkItem({ ...request, external: true });
      } else if (resolvedUrl) {
        void openUrl(resolvedUrl).catch(() => {});
      }
      return;
    }
    if (id === "copy-number") {
      void copyText(`#${request.number}`).catch(() => {});
      return;
    }
    if (id === "copy-url" && resolvedUrl) {
      void copyText(resolvedUrl).catch(() => {});
    }
  };

  return (
    <RemoteMediaContext.Provider value={remoteMedia}>
      <LocalMediaContext.Provider value={!!localMedia}>
        <FileOpenContext.Provider value={fileOpen}>
          <>
            {/* Streamdown takes no style; a contents box passes the fade timing down. */}
            <div className="contents" style={fadeStyle}>
              <MarkdownCommit.Provider value={blockCommitted}>
                <Streamdown
                  BlockComponent={DirectionalBlock}
                  className={`agent-markdown min-w-0 font-sans text-sm leading-6 ${fading ? "word-fading" : ""} ${className ?? ""}`}
                  components={MARKDOWN_COMPONENTS}
                  controls={false}
                  dir="auto"
                  isAnimating={!!streaming || paced.revealing}
                  parseIncompleteMarkdown={false}
                  parseMarkdownIntoBlocksFn={parseBlocks}
                  plugins={MARKDOWN_PLUGINS}
                  remarkPlugins={remarkPlugins}
                  rehypePlugins={rehypePlugins}
                >
                  {paced.text}
                </Streamdown>
              </MarkdownCommit.Provider>
            </div>
            {fileMenu ? (
              <ExplorerMenu
                x={fileMenu.x}
                y={fileMenu.y}
                items={fileLinkMenuItems(!!onOpenFile, !!cwd)}
                ariaLabel="File link actions"
                onPick={onFileMenuPick}
                onClose={() => setFileMenu(null)}
              />
            ) : null}
            {workItemMenu ? (
              <ExplorerMenu
                x={workItemMenu.x}
                y={workItemMenu.y}
                items={workItemLinkMenuItems(
                  workItemMenu.request,
                  !!openWorkItem,
                )}
                ariaLabel="Pull request link actions"
                onPick={onWorkItemMenuPick}
                onClose={() => setWorkItemMenu(null)}
              />
            ) : null}
            {fileActionError ? (
              <FileActionError
                message={fileActionError}
                onDismiss={() => setFileActionError(null)}
              />
            ) : null}
          </>
        </FileOpenContext.Provider>
      </LocalMediaContext.Provider>
    </RemoteMediaContext.Provider>
  );
});

export const MarkdownPreview = memo(function MarkdownPreview({
  text,
  streaming,
  cwd,
  onOpenFile,
  header,
  hardBreaks,
  documentPath,
}: {
  text: string;
  streaming?: boolean;
  cwd?: string;
  onOpenFile?: OpenFileFn;
  header?: ReactNode;
  hardBreaks?: boolean;
  /** The Markdown file shown, whose images load from the project, `cwd`. */
  documentPath?: string;
}) {
  const lockOverscroll = useLockOverscroll<HTMLDivElement>();

  return (
    <div
      ref={lockOverscroll}
      tabIndex={0}
      role="region"
      aria-label="Markdown preview"
      className="markdown-preview h-full overflow-y-auto overscroll-none [overflow-anchor:none]"
    >
      <div className="px-6 py-8">
        {header}
        <AgentMarkdown
          text={text}
          streaming={streaming}
          cwd={cwd}
          onOpenFile={onOpenFile}
          hardBreaks={hardBreaks}
          documentPath={documentPath}
        />
      </div>
    </div>
  );
});

export const MarkdownSource = memo(function MarkdownSource({
  text,
}: {
  text: string;
}) {
  const lockOverscroll = useLockOverscroll<HTMLDivElement>();

  return (
    <div
      ref={lockOverscroll}
      tabIndex={0}
      role="region"
      aria-label="Markdown source"
      className="markdown-preview h-full overflow-y-auto overscroll-none [overflow-anchor:none]"
    >
      <pre className="min-h-full min-w-0 whitespace-pre-wrap wrap-break-word px-4 py-3 font-mono text-[13px] leading-5 text-content/85">
        <MarkdownSourceHighlight text={text} />
      </pre>
    </div>
  );
});

export function MarkdownSourceHighlight({ text }: { text: string }) {
  if (!text) return null;
  return (
    <>
      {text.split(/(\n)/).map((part, index) =>
        part === "\n" ? (
          "\n"
        ) : isAtxHeadingLine(part) ? (
          <span key={index} className="markdown-source-heading">
            {part}
          </span>
        ) : (
          <span key={index}>{part}</span>
        ),
      )}
    </>
  );
}

function MermaidBlock({
  code,
  incomplete,
}: {
  code: string;
  incomplete: boolean;
}) {
  const [svg, setSvg] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const colorScheme = useColorScheme();

  useEffect(() => {
    if (incomplete) {
      setSvg(null);
      setFailed(false);
      return;
    }
    let cancelled = false;
    setSvg(null);
    setFailed(false);
    const id = `mermaid-${Math.abs(hashCode(code)).toString(36)}-${Date.now().toString(36)}`;
    void mermaid
      .getMermaid({
        ...MERMAID_BASE_CONFIG,
        theme: colorScheme === "light" ? "default" : "dark",
      })
      .render(id, code)
      .then((result) => {
        if (cancelled) return;
        setSvg(result.svg);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [code, incomplete, colorScheme]);

  if (incomplete || failed) {
    return (
      <div className="markdown-code-shell" dir="ltr">
        <span className="markdown-code-icon" aria-hidden="true">
          <FileTypeIcon name="diagram.mmd" isDir={false} />
        </span>
        <CodeCopyButton code={code} />
        <CodeBlock
          code={code}
          isIncomplete={incomplete}
          language="mermaid"
          lineNumbers={false}
        />
      </div>
    );
  }

  if (!svg) {
    return (
      <div className="h-32 animate-pulse rounded-[10px] border border-content/10 bg-content/6" />
    );
  }

  return (
    <div
      className="mermaid-block overflow-x-auto rounded-[10px] border border-content/10 bg-content/6 p-3"
      data-streamdown="mermaid-block"
      dir="ltr"
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}

function hashCode(value: string): number {
  let hash = 0;
  for (let i = 0; i < value.length; i++) {
    hash = (hash << 5) - hash + value.charCodeAt(i);
    hash |= 0;
  }
  return hash;
}

function codeMeta(node: unknown): string {
  if (!node || typeof node !== "object" || !("properties" in node)) return "";
  const properties = node.properties;
  if (
    !properties ||
    typeof properties !== "object" ||
    !("metastring" in properties)
  ) {
    return "";
  }
  return typeof properties.metastring === "string" ? properties.metastring : "";
}

function textContent(value: ReactNode): string {
  if (typeof value === "string" || typeof value === "number")
    return String(value);
  if (Array.isArray(value)) return value.map(textContent).join("");
  if (isValidElement<{ children?: ReactNode }>(value)) {
    return textContent(value.props.children);
  }
  return "";
}

function parseCodeFence(
  className: string | undefined,
  meta: string,
): {
  language: string;
  startLine?: number;
  fileName?: string;
  filePath?: string;
} {
  const raw = className?.match(/\blanguage-([^\s]+)/)?.[1] ?? "";
  const metaStart = meta.match(/\bstartLine=(\d+)/);
  const metaStartLine = metaStart ? Number(metaStart[1]) : undefined;

  const citation = raw.match(/^(\d+):(\d+):(.+)$/);
  if (citation) {
    const filePath = citation[3];
    const fileName = filePath.split(/[/\\]/).filter(Boolean).pop() ?? filePath;
    return {
      language: languageFromFileName(fileName),
      startLine: Number(citation[1]),
      fileName,
      filePath,
    };
  }

  if (/[/\\]/.test(raw)) {
    const fileName = raw.split(/[/\\]/).filter(Boolean).pop() ?? raw;
    return {
      language: languageFromFileName(fileName),
      startLine: metaStartLine,
      fileName,
      filePath: raw,
    };
  }

  return { language: raw, startLine: metaStartLine };
}

function MarkdownCodePath({
  path,
  startLine,
}: {
  path: string;
  startLine?: number;
}) {
  const { cwd, onOpenFile, onFileContextMenu } = useContext(FileOpenContext);
  const file = resolveWorkspaceFileReference(path, cwd);
  if (!file || !onOpenFile) {
    return <span className="markdown-code-path">{path}</span>;
  }
  const navigation =
    file.navigation ??
    (startLine && startLine > 0 ? { line: startLine } : undefined);
  return (
    <button
      type="button"
      className="markdown-code-path markdown-code-path-link"
      title={file.path}
      onClick={() => onOpenFile(file.path, navigation)}
      onContextMenu={(event) =>
        onFileContextMenu?.(event, file.path, navigation)
      }
    >
      {path}
    </button>
  );
}

function languageFromFileName(fileName: string): string {
  const lower = fileName.toLowerCase();
  if (lower === "dockerfile") return "dockerfile";
  if (lower === "makefile") return "makefile";
  const ext = lower.includes(".")
    ? lower.slice(lower.lastIndexOf(".") + 1)
    : lower;
  return LANGUAGE_FROM_EXT[ext] ?? ext;
}

function fileNameForLanguage(language: string): string {
  const key = language.toLowerCase();
  return LANGUAGE_FILE_NAMES[key] ?? `code.${key}`;
}

function inlineFileName(value: string): string | undefined {
  const text = value.trim();
  if (!text || text.length > 240 || /\s/.test(text)) return undefined;

  const withoutLocation = text.replace(
    /(?::\d+(?::\d+)?|#L\d+(?:-L\d+)?)$/,
    "",
  );
  const fileName = withoutLocation.split(/[/\\]/).filter(Boolean).pop();
  if (!fileName || !/^[\w%@+().-]+$/.test(fileName)) return undefined;

  if (isExtensionlessFileName(fileName)) {
    return fileName;
  }

  const extension = fileName.includes(".")
    ? fileName.split(".").pop()
    : undefined;
  return extension && /^[a-z][a-z0-9+-]{0,11}$/i.test(extension)
    ? fileName
    : undefined;
}

import { useEffect, useMemo, useState, type CSSProperties } from "react";
import type { BundledLanguage } from "shiki";
import type { HighlightResult } from "@streamdown/code";
import { CircleDashed, X } from "../../../shared/ui/icons";
import { MAX_PREVIEW_LINES } from "../../../integrations/harness/core/preview";
import { formatInteger } from "../../../shared/lib/numbers";
import { displayPath, resolveWorkspacePath } from "../../../shared/lib/paths";
import type { ToolPreview, ToolPreviewLine } from "../../sessions/model/session";
import {
  boundedCode,
  requestCodeHighlight,
} from "../editor/codeHighlightPlugin";
import { cachedLanguageForPath, languageForPath } from "../editor/editorLanguage";
import {
  highlightPreviewLinesWithLanguage,
  type SyntaxToken,
} from "../editor/syntaxTokens";
import { FileTypeIcon } from "./FileTypeIcon";

type Status = "pending" | "accepted" | "rejected";

type PreviewToken =
  | SyntaxToken
  | { text: string; lightColor?: string; darkColor?: string };

const SHIKI_BY_NAME: Record<string, string> = {
  makefile: "makefile",
  gnumakefile: "makefile",
  justfile: "just",
  caddyfile: "caddy",
  jenkinsfile: "groovy",
  vagrantfile: "ruby",
};

const SHIKI_BY_EXT: Record<string, string> = {
  bat: "bat",
  cmd: "bat",
  ex: "elixir",
  exs: "elixir",
  fish: "fish",
  gql: "graphql",
  graphql: "graphql",
  hcl: "hcl",
  mk: "makefile",
  nix: "nix",
  prisma: "prisma",
  sol: "solidity",
  tf: "terraform",
  tfvars: "terraform",
  zig: "zig",
};

type Props = {
  preview: ToolPreview;
  status: Status;
  cwd?: string;
  onOpenFile?: (path: string) => void;
  variant?: "card" | "popover";
};

export function FilePreview({
  preview,
  status,
  cwd,
  onOpenFile,
  variant = "card",
}: Props) {
  const path = preview.path;
  const filePath = path ? (resolveWorkspacePath(path, cwd) ?? path) : undefined;
  const fileName = preview.fileName || fileNameOf(path);
  const lines = useMemo(
    () =>
      (preview.lines ?? [])
        .filter(
          (line) =>
            line.kind === "add" ||
            line.kind === "del" ||
            line.kind === "context",
        )
        .slice(0, MAX_PREVIEW_LINES),
    [preview.lines],
  );
  const hasDiffChanges = lines.some(
    (line) => line.kind === "add" || line.kind === "del",
  );
  const showDiff = preview.contentOnly || hasDiffChanges;
  const added = preview.additions ?? 0;
  const deleted = preview.deletions ?? 0;
  const label = path
    ? displayPath(path, cwd)
    : fileName || preview.title || "File";
  const tokensByLine = usePreviewTokens(
    showDiff ? path || fileName : undefined,
    lines,
  );

  return (
    <div
      className={
        variant === "card"
          ? "overflow-hidden rounded-[10px] border border-content/10 bg-content/6"
          : "min-w-0"
      }
    >
      <div className="flex items-center gap-2 px-2.5 py-2">
        <FileTypeIcon name={fileName || "file"} isDir={false} />
        {filePath && onOpenFile ? (
          <button
            type="button"
            className="min-w-0 flex-1 truncate text-left font-mono text-[12px] font-medium text-content/85 hover:text-sky-300 hover:underline"
            title={path}
            onClick={() => onOpenFile(filePath)}
          >
            {label}
          </button>
        ) : (
          <span
            className="min-w-0 flex-1 truncate font-mono text-[12px] font-medium text-content/85"
            title={path}
          >
            {label}
          </span>
        )}
        {added > 0 || deleted > 0 ? (
          <span className="shrink-0 font-sans text-[11px] font-semibold tabular-nums">
            {added > 0 ? (
              <span className="text-diff-add-fg">+{formatInteger(added)}</span>
            ) : null}
            {added > 0 && deleted > 0 ? " " : null}
            {deleted > 0 ? (
              <span className="text-diff-del-fg">-{formatInteger(deleted)}</span>
            ) : null}
          </span>
        ) : (
          <StatusIcon status={status} />
        )}
      </div>
      {showDiff ? (
        <>
          <div className="h-px bg-content/10" />
          <div
            className={
              variant === "popover"
                ? "max-h-45 select-text overflow-auto overscroll-contain"
                : undefined
            }
            tabIndex={variant === "popover" ? 0 : undefined}
            aria-label={variant === "popover" ? "Preview lines" : undefined}
          >
            {preview.contentOnly && !lines.length ? (
              <p className="px-3 py-2 font-mono text-xs text-content/50">
                Empty file
              </p>
            ) : null}
            {lines.map((line, index) => (
              <PreviewLine
                key={`${line.number ?? index}-${line.kind}-${index}`}
                line={line}
                tokens={tokensByLine?.get(line)}
                dimmed={!preview.contentOnly && line.kind === "context"}
                showGutter
                scrollable={variant === "popover"}
              />
            ))}
          </div>
        </>
      ) : null}
    </div>
  );
}

function PreviewLine({
  line,
  tokens,
  dimmed,
  showGutter,
  scrollable = false,
}: {
  line: ToolPreviewLine;
  tokens?: readonly PreviewToken[];
  dimmed: boolean;
  showGutter: boolean;
  scrollable?: boolean;
}) {
  const bg =
    line.kind === "add"
      ? "bg-diff-add-bg"
      : line.kind === "del"
        ? "bg-diff-del-bg"
        : "";
  const bar =
    line.kind === "add"
      ? "bg-diff-add"
      : line.kind === "del"
        ? "bg-diff-del"
        : "bg-transparent";
  const mark = line.kind === "add" ? "+" : line.kind === "del" ? "−" : " ";
  const markColor =
    line.kind === "add"
      ? "text-diff-add-fg"
      : line.kind === "del"
        ? "text-diff-del-fg"
        : "text-transparent";

  return (
    <div
      className={`relative flex items-baseline ${scrollable ? "w-max min-w-full" : ""} ${bg}`}
    >
      <span className={`absolute inset-y-0 left-0 w-0.5 ${bar}`} />
      <span className="w-7 shrink-0 pr-1 text-right font-mono text-[10px] text-content/35">
        {line.number ?? " "}
      </span>
      {showGutter ? (
        <span
          className={`w-3 shrink-0 text-center font-mono text-[10px] font-bold ${markColor}`}
        >
          {mark}
        </span>
      ) : null}
      <span
        className={`min-w-0 flex-1 pr-2 font-mono text-[11px] leading-4.5 text-content/85 ${dimmed ? "opacity-70" : ""} ${scrollable ? "whitespace-pre" : "truncate"}`}
      >
        {tokens ? renderTokens(tokens) : line.text}
      </span>
    </div>
  );
}

function StatusIcon({ status }: { status: Status }) {
  if (status === "rejected") {
    return <X className="size-3.5 shrink-0 text-red-400" strokeWidth={2} />;
  }
  if (status === "pending") {
    return (
      <CircleDashed
        className="size-3.5 shrink-0 text-content/40"
        strokeWidth={1.75}
      />
    );
  }
  return null;
}

function renderTokens(tokens: readonly PreviewToken[]) {
  return tokens.map((token, index) => {
    if ("color" in token) {
      return token.color ? (
        <span key={index} style={{ color: token.color }}>
          {token.text}
        </span>
      ) : (
        <span key={index}>{token.text}</span>
      );
    }
    if ("lightColor" in token || "darkColor" in token) {
      const style: Record<string, string> = {};
      if (token.lightColor) style["--sdm-c"] = token.lightColor;
      if (token.darkColor) style["--shiki-dark"] = token.darkColor;
      return (
        <span
          key={index}
          className="markdown-code-token"
          style={style as CSSProperties}
        >
          {token.text}
        </span>
      );
    }
    return <span key={index}>{token.text}</span>;
  });
}

function usePreviewTokens(
  targetPath: string | undefined,
  lines: readonly ToolPreviewLine[],
): Map<ToolPreviewLine, PreviewToken[]> | null {
  const cachedLanguage = useMemo(
    () => (targetPath ? cachedLanguageForPath(targetPath) : undefined),
    [targetPath],
  );
  const syncTokens = useMemo(
    () =>
      cachedLanguage
        ? highlightPreviewLinesWithLanguage(cachedLanguage, lines)
        : null,
    [cachedLanguage, lines],
  );
  const highlightKey = useMemo(
    () =>
      targetPath && lines.length
        ? `${targetPath}\u0000${lines.map((l) => `${l.kind}:${l.text}`).join("\n")}`
        : "",
    [targetPath, lines],
  );
  const [asyncTokens, setAsyncTokens] = useState<{
    key: string;
    tokens: Map<ToolPreviewLine, PreviewToken[]>;
  } | null>(null);

  useEffect(() => {
    if (!targetPath || !lines.length || cachedLanguage) return;
    let cancelled = false;
    const cleanups: (() => void)[] = [];

    const runShikiFallback = (path: string) => {
      const shikiLang = shikiLanguageForPath(path);
      if (!shikiLang) return;
      const themes = boundedCode.getThemes();
      const map = new Map<ToolPreviewLine, PreviewToken[]>();
      const original = lines.filter((line) => line.kind !== "add");
      const current = lines.filter((line) => line.kind !== "del");

      const applySide = (
        sideLines: readonly ToolPreviewLine[],
        result: HighlightResult,
        take: (line: ToolPreviewLine) => boolean,
      ) => {
        if (cancelled) return;
        for (let i = 0; i < sideLines.length; i += 1) {
          const line = sideLines[i];
          if (!take(line)) continue;
          const rawTokens = result.tokens[i];
          const converted: PreviewToken[] | undefined = rawTokens?.map((t) => ({
            text: t.content,
            lightColor: t.color ?? t.htmlStyle?.color,
            darkColor: t.htmlStyle?.["--shiki-dark"],
          }));
          const text = converted?.map((t) => t.text).join("");
          map.set(
            line,
            converted && text === line.text
              ? converted
              : [{ text: line.text }],
          );
        }
        setAsyncTokens({ key: highlightKey, tokens: new Map(map) });
      };

      if (original.some((line) => line.kind === "del")) {
        cleanups.push(
          requestCodeHighlight(
            {
              code: original.map((l) => l.text).join("\n"),
              language: shikiLang,
              themes,
            },
            (res) => applySide(original, res, (line) => line.kind === "del"),
          ),
        );
      }
      if (current.length) {
        cleanups.push(
          requestCodeHighlight(
            {
              code: current.map((l) => l.text).join("\n"),
              language: shikiLang,
              themes,
            },
            (res) => applySide(current, res, (line) => line.kind !== "del"),
          ),
        );
      }
    };

    if (cachedLanguage === null) {
      runShikiFallback(targetPath);
    } else {
      void languageForPath(targetPath).then((language) => {
        if (cancelled) return;
        if (language) {
          setAsyncTokens({
            key: highlightKey,
            tokens: highlightPreviewLinesWithLanguage(language, lines),
          });
          return;
        }
        runShikiFallback(targetPath);
      });
    }

    return () => {
      cancelled = true;
      for (const cleanup of cleanups) cleanup();
    };
  }, [targetPath, lines, cachedLanguage, highlightKey]);

  return (
    syncTokens ?? (asyncTokens?.key === highlightKey ? asyncTokens.tokens : null)
  );
}

function shikiLanguageForPath(path: string): BundledLanguage | undefined {
  const name = fileNameOf(path)?.toLowerCase();
  if (!name) return undefined;
  const dot = name.lastIndexOf(".");
  const ext = dot > 0 ? name.slice(dot + 1) : "";
  const candidate = SHIKI_BY_NAME[name] ?? (ext ? (SHIKI_BY_EXT[ext] ?? ext) : "");
  return candidate && boundedCode.supportsLanguage(candidate as BundledLanguage)
    ? (candidate as BundledLanguage)
    : undefined;
}

function fileNameOf(path?: string): string | undefined {
  if (!path) return undefined;
  const parts = path.split(/[/\\]/).filter(Boolean);
  return parts[parts.length - 1];
}

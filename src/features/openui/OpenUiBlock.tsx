import {
  Component,
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { CodeBlock } from "streamdown";
import { copyText } from "../../platform/tauri/clipboard";
import { Check, Copy, DashboardSquare, Eye } from "../../shared/ui/icons";
import { OpenUiNode } from "./openuiCatalog";
import { parseOpenUi } from "./openuiParser";

class OpenUiErrorBoundary extends Component<
  { fallback: ReactNode; children: ReactNode; resetKey: string },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  componentDidUpdate(prevProps: { resetKey: string }) {
    if (prevProps.resetKey !== this.props.resetKey && this.state.failed) {
      this.setState({ failed: false });
    }
  }

  componentDidCatch() {
    // Fallback code view handles malformed runtime blocks silently.
  }

  render() {
    if (this.state.failed) return this.props.fallback;
    return this.props.children;
  }
}

export const OpenUiBlock = memo(function OpenUiBlock({
  code,
  incomplete,
}: {
  code: string;
  incomplete: boolean;
}) {
  const [view, setView] = useState<"preview" | "code">("preview");
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef<number | null>(null);

  useEffect(() => {
    setCopied(false);
    return () => {
      if (copyTimer.current != null) window.clearTimeout(copyTimer.current);
    };
  }, [code]);

  const parsed = useMemo(
    () => parseOpenUi(code, { incomplete }),
    [code, incomplete],
  );

  // While streaming, wait until at least one valid root element resolves
  // before swapping out of the raw streaming code block.
  if (!parsed.root) {
    return (
      <div className="markdown-code-shell" dir="ltr">
        <span className="markdown-code-fallback-label">openui</span>
        <CodeBlock
          code={code}
          isIncomplete={incomplete}
          language="openui"
          lineNumbers={false}
        />
      </div>
    );
  }

  const rawFallback = (
    <div className="p-2">
      <CodeBlock
        code={code}
        isIncomplete={incomplete}
        language="openui"
        lineNumbers={false}
      />
    </div>
  );

  return (
    <div
      className="openui-block my-2 overflow-hidden rounded-[10px] border border-content/10 bg-content/[0.04]"
      data-openui-block=""
      dir="ltr"
    >
      <div className="flex items-center justify-between gap-2 border-b border-content/8 bg-content/[0.03] px-3 py-1.5">
        <div className="flex items-center gap-2 text-[11px] font-medium text-content/75">
          <DashboardSquare className="size-3.5 text-sky-400" strokeWidth={1.75} />
          <span>OpenUI</span>
          {incomplete ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-sky-400/12 px-1.5 py-0.5 text-[10px] text-sky-300">
              <span className="size-1.5 animate-pulse rounded-full bg-sky-400" />
              Streaming
            </span>
          ) : null}
        </div>
        <div className="flex items-center gap-1">
          <div className="inline-flex rounded-md border border-content/10 bg-content/[0.03] p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => setView("preview")}
              className={`inline-flex items-center gap-1 rounded px-2 py-0.5 transition-colors ${
                view === "preview"
                  ? "bg-content/12 text-content"
                  : "text-content/55 hover:text-content/85"
              }`}
            >
              <Eye className="size-3" strokeWidth={1.75} />
              UI
            </button>
            <button
              type="button"
              onClick={() => setView("code")}
              className={`rounded px-2 py-0.5 transition-colors ${
                view === "code"
                  ? "bg-content/12 text-content"
                  : "text-content/55 hover:text-content/85"
              }`}
            >
              Code
            </button>
          </div>
          <button
            type="button"
            title={copied ? "Copied" : "Copy OpenUI source"}
            aria-label={copied ? "Copied" : "Copy OpenUI source"}
            onClick={() => {
              void copyText(code.replace(/\r?\n$/, "")).then(
                () => {
                  setCopied(true);
                  if (copyTimer.current != null) window.clearTimeout(copyTimer.current);
                  copyTimer.current = window.setTimeout(() => setCopied(false), 1500);
                },
                () => undefined,
              );
            }}
            className="grid size-6 place-items-center rounded-md text-content/45 hover:bg-content/10 hover:text-content"
          >
            {copied ? (
              <Check className="size-3.5 text-emerald-400" strokeWidth={1.75} />
            ) : (
              <Copy className="size-3.5" strokeWidth={1.75} />
            )}
          </button>
        </div>
      </div>
      {view === "code" ? (
        rawFallback
      ) : (
        <OpenUiErrorBoundary resetKey={code} fallback={rawFallback}>
          <div className="p-3">
            <OpenUiNode node={parsed.root} />
          </div>
        </OpenUiErrorBoundary>
      )}
    </div>
  );
});

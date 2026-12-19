import { openUrl } from "@tauri-apps/plugin-opener";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { resolveWorkspaceFileReference } from "../../shared/lib/paths";
import { Check, ChevronRight, ExternalLink } from "../../shared/ui/icons";
import {
  useOpenUiHost,
  type OpenUiActionDispatchResult,
} from "./openuiContext";
import {
  isOpenUiElement,
  type OpenUiElementNode,
  type OpenUiValue,
} from "./openuiParser";

type Tone = "neutral" | "info" | "success" | "warning" | "danger" | "accent";

const TONE_BADGE: Record<Tone, string> = {
  neutral: "border-content/12 bg-content/8 text-content/80",
  info: "border-sky-400/25 bg-sky-400/12 text-sky-300",
  success: "border-emerald-400/25 bg-emerald-400/12 text-emerald-300",
  warning: "border-amber-400/25 bg-amber-400/12 text-amber-300",
  danger: "border-rose-400/25 bg-rose-400/12 text-rose-300",
  accent: "border-accent/35 bg-accent/15 text-accent",
};

const TONE_CALLOUT: Record<Tone, string> = {
  neutral: "border-content/15 bg-content/6 text-content",
  info: "border-sky-400/30 bg-sky-500/10 text-sky-100",
  success: "border-emerald-400/30 bg-emerald-500/10 text-emerald-100",
  warning: "border-amber-400/30 bg-amber-500/10 text-amber-100",
  danger: "border-rose-400/30 bg-rose-500/10 text-rose-100",
  accent: "border-accent/35 bg-accent/10 text-content",
};

const TONE_BAR: Record<Tone, string> = {
  neutral: "bg-content/65",
  info: "bg-sky-400",
  success: "bg-emerald-400",
  warning: "bg-amber-400",
  danger: "bg-rose-400",
  accent: "bg-accent",
};

type FormBindingContextValue = {
  values: Record<string, string | boolean>;
  setValue: (name: string, value: string | boolean) => void;
  registerDefault: (name: string, value: string | boolean) => void;
};

const FormBindingContext = createContext<FormBindingContextValue | null>(null);

function normalizeTone(raw: unknown, fallback: Tone = "neutral"): Tone {
  const s = typeof raw === "string" ? raw.toLowerCase().trim() : "";
  if (s === "info" || s === "blue") return "info";
  if (s === "success" || s === "green" || s === "up" || s === "ok" || s === "pass")
    return "success";
  if (s === "warning" || s === "warn" || s === "amber" || s === "yellow")
    return "warning";
  if (s === "danger" || s === "error" || s === "red" || s === "down" || s === "fail")
    return "danger";
  if (s === "accent" || s === "primary" || s === "purple") return "accent";
  return s === "neutral" ? "neutral" : fallback;
}

function asRecord(value: OpenUiValue | undefined): Record<string, OpenUiValue> | null {
  if (
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    !isOpenUiElement(value)
  ) {
    return value;
  }
  return null;
}

function pickProp(
  node: OpenUiElementNode,
  key: string,
  argIndex?: number,
): OpenUiValue | undefined {
  if (key in node.namedArgs) return node.namedArgs[key];
  if (argIndex !== undefined && argIndex < node.args.length) {
    return node.args[argIndex];
  }
  return undefined;
}

function pickString(
  node: OpenUiElementNode,
  key: string,
  argIndex?: number,
): string | undefined {
  const value = pickProp(node, key, argIndex);
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return undefined;
}

function pickNumber(
  node: OpenUiElementNode,
  key: string,
  argIndex?: number,
): number | undefined {
  const value = pickProp(node, key, argIndex);
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

function pickBool(
  node: OpenUiElementNode,
  key: string,
  argIndex?: number,
): boolean | undefined {
  const value = pickProp(node, key, argIndex);
  return typeof value === "boolean" ? value : undefined;
}

function flattenElements(value: OpenUiValue | undefined): OpenUiValue[] {
  if (value === undefined || value === null) return [];
  if (Array.isArray(value)) return value.flatMap(flattenElements);
  return [value];
}

function pickChildren(node: OpenUiElementNode, defaultArgIndex = 0): OpenUiValue[] {
  if ("children" in node.namedArgs) return flattenElements(node.namedArgs.children);
  if ("items" in node.namedArgs) return flattenElements(node.namedArgs.items);
  if ("content" in node.namedArgs && Array.isArray(node.namedArgs.content)) {
    return flattenElements(node.namedArgs.content);
  }
  if (defaultArgIndex < node.args.length) {
    return flattenElements(node.args[defaultArgIndex]);
  }
  return [];
}

function renderChild(value: OpenUiValue, key: string | number): ReactNode {
  if (value === null || value === undefined) return null;
  if (isOpenUiElement(value)) return <OpenUiNode key={key} node={value} />;
  if (Array.isArray(value)) {
    return value.map((item, idx) => renderChild(item, `${key}-${idx}`));
  }
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return (
      <span key={key} className="text-[13px] leading-5 text-content/85">
        {String(value)}
      </span>
    );
  }
  return null;
}

function formatDispatchLabel(result: OpenUiActionDispatchResult): string {
  if (result === "sent") return "Sent";
  if (result === "drafted") return "Added to composer";
  return "Preview only";
}

function StackView({ node, defaultDir }: { node: OpenUiElementNode; defaultDir: "col" | "row" }) {
  const dirRaw = (pickString(node, "direction", 1) ?? defaultDir).toLowerCase();
  const horizontal = dirRaw === "row" || dirRaw === "horizontal" || dirRaw === "h";
  const wrap = pickBool(node, "wrap") ?? horizontal;
  const gapNum = pickNumber(node, "gap", 2) ?? 3;
  const children = pickChildren(node, 0);

  return (
    <div
      className={`flex ${horizontal ? "flex-row items-center" : "flex-col items-stretch"} ${wrap && horizontal ? "flex-wrap" : ""} min-w-0`}
      style={{ gap: `${Math.max(4, Math.min(24, gapNum * 4))}px` }}
    >
      {children.map((child, i) => renderChild(child, i))}
    </div>
  );
}

function GridView({ node }: { node: OpenUiElementNode }) {
  const cols = Math.max(1, Math.min(4, Math.round(pickNumber(node, "cols", 1) ?? pickNumber(node, "columns", 1) ?? 2)));
  const gapNum = pickNumber(node, "gap", 2) ?? 3;
  const children = pickChildren(node, 0);
  const colClass =
    cols === 1
      ? "grid-cols-1"
      : cols === 2
        ? "grid-cols-1 sm:grid-cols-2"
        : cols === 3
          ? "grid-cols-1 sm:grid-cols-2 lg:grid-cols-3"
          : "grid-cols-1 sm:grid-cols-2 lg:grid-cols-4";

  return (
    <div
      className={`grid ${colClass} min-w-0`}
      style={{ gap: `${Math.max(6, Math.min(24, gapNum * 4))}px` }}
    >
      {children.map((child, i) => renderChild(child, i))}
    </div>
  );
}

function CardView({ node }: { node: OpenUiElementNode }) {
  const first = node.args[0];
  const hasPositionalChildrenFirst =
    Array.isArray(first) || isOpenUiElement(first);
  const title =
    pickString(node, "title") ??
    (!hasPositionalChildrenFirst ? pickString(node, "title", 0) : undefined);
  const subtitle =
    pickString(node, "subtitle") ??
    (!hasPositionalChildrenFirst && typeof node.args[1] === "string"
      ? node.args[1]
      : undefined);

  const children =
    "children" in node.namedArgs
      ? flattenElements(node.namedArgs.children)
      : hasPositionalChildrenFirst
        ? flattenElements(first)
        : typeof node.args[2] !== "undefined"
          ? flattenElements(node.args[2])
          : Array.isArray(node.args[1]) || isOpenUiElement(node.args[1])
            ? flattenElements(node.args[1])
            : [];

  return (
    <div className="min-w-0 rounded-xl border border-content/10 bg-content/[0.04] p-3.5">
      {title || subtitle ? (
        <div className="mb-2.5 flex flex-col gap-0.5">
          {title ? (
            <div className="text-[13px] font-semibold leading-5 text-content">
              {title}
            </div>
          ) : null}
          {subtitle ? (
            <div className="text-[12px] leading-4 text-content/55">{subtitle}</div>
          ) : null}
        </div>
      ) : null}
      <div className="flex min-w-0 flex-col gap-2.5">
        {children.map((child, i) => renderChild(child, i))}
      </div>
    </div>
  );
}

function HeadingView({ node }: { node: OpenUiElementNode }) {
  const text = pickString(node, "text", 0) ?? pickString(node, "title", 0) ?? "";
  const level = Math.max(1, Math.min(4, Math.round(pickNumber(node, "level", 1) ?? 2)));
  const sizeClass =
    level === 1
      ? "text-base font-semibold tracking-[-0.01em]"
      : level === 2
        ? "text-[14px] font-semibold"
        : "text-[13px] font-medium text-content/90";
  return <div className={`${sizeClass} text-content`}>{text}</div>;
}

function TextView({ node }: { node: OpenUiElementNode }) {
  const text = pickString(node, "content", 0) ?? pickString(node, "text", 0) ?? "";
  const variant = (pickString(node, "variant", 1) ?? "body").toLowerCase();
  const cls =
    variant === "muted" || variant === "caption"
      ? "text-[12px] leading-4 text-content/55"
      : variant === "mono" || variant === "code"
        ? "font-mono text-[12px] leading-5 text-content/85"
        : "text-[13px] leading-5 text-content/85";
  return <p className={`${cls} whitespace-pre-wrap break-words`}>{text}</p>;
}

function BadgeView({ node }: { node: OpenUiElementNode }) {
  const label = pickString(node, "label", 0) ?? pickString(node, "text", 0) ?? "";
  const tone = normalizeTone(pickString(node, "tone", 1) ?? pickString(node, "variant", 1));
  return (
    <span
      className={`inline-flex w-fit items-center rounded-full border px-2 py-0.5 text-[11px] font-medium leading-4 ${TONE_BADGE[tone]}`}
    >
      {label}
    </span>
  );
}

function MetricView({ node }: { node: OpenUiElementNode }) {
  const label = pickString(node, "label", 0) ?? pickString(node, "title", 0) ?? "";
  const value = pickString(node, "value", 1) ?? "—";
  const delta = pickString(node, "delta", 2) ?? pickString(node, "change", 2);
  const trendRaw = (pickString(node, "trend", 3) ?? pickString(node, "tone", 3) ?? "").toLowerCase();
  const inferredTrend: Tone = trendRaw
    ? normalizeTone(trendRaw)
    : delta?.startsWith("+")
      ? "success"
      : delta?.startsWith("-")
        ? "danger"
        : "neutral";

  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-lg border border-content/10 bg-content/[0.03] px-3 py-2.5">
      <span className="truncate text-[11px] font-medium text-content/55">
        {label}
      </span>
      <div className="flex items-baseline justify-between gap-2">
        <span className="truncate text-lg font-semibold tracking-tight text-content">
          {value}
        </span>
        {delta ? (
          <span
            className={`shrink-0 rounded-full border px-1.5 py-0.5 text-[10px] font-medium leading-3.5 ${TONE_BADGE[inferredTrend]}`}
          >
            {delta}
          </span>
        ) : null}
      </div>
    </div>
  );
}

function ProgressView({ node }: { node: OpenUiElementNode }) {
  const label = pickString(node, "label", 0) ?? "";
  const value = pickNumber(node, "value", 1) ?? 0;
  const max = Math.max(1, pickNumber(node, "max", 2) ?? 100);
  const tone = normalizeTone(pickString(node, "tone", 3), "accent");
  const pct = Math.max(0, Math.min(100, Math.round((value / max) * 100)));

  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2 text-[12px]">
        <span className="truncate text-content/80">{label}</span>
        <span className="shrink-0 font-mono text-[11px] text-content/55">
          {pct}%
        </span>
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-content/10">
        <div
          className={`h-full rounded-full transition-[width] duration-300 ${TONE_BAR[tone]}`}
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}

function CalloutView({ node }: { node: OpenUiElementNode }) {
  const title = pickString(node, "title", 0) ?? "";
  const content = pickString(node, "content", 1) ?? pickString(node, "text", 1) ?? "";
  const tone = normalizeTone(pickString(node, "tone", 2) ?? pickString(node, "variant", 2), "info");

  return (
    <div className={`rounded-lg border px-3 py-2.5 text-[13px] ${TONE_CALLOUT[tone]}`}>
      {title ? <div className="font-semibold leading-5">{title}</div> : null}
      {content ? (
        <div className={`${title ? "mt-0.5 " : ""}leading-5 opacity-85 whitespace-pre-wrap`}>
          {content}
        </div>
      ) : null}
    </div>
  );
}

function DividerView({ node }: { node: OpenUiElementNode }) {
  const label = pickString(node, "label", 0);
  if (!label) return <hr className="my-1 border-content/10" />;
  return (
    <div className="my-1 flex items-center gap-2 text-[11px] text-content/45">
      <span className="h-px flex-1 bg-content/10" />
      <span>{label}</span>
      <span className="h-px flex-1 bg-content/10" />
    </div>
  );
}

function TabsView({ node }: { node: OpenUiElementNode }) {
  const rawTabs = pickChildren(node, 0);
  const parsedTabs = rawTabs
    .map((item, idx) => {
      if (isOpenUiElement(item)) {
        const label = pickString(item, "label", 0) ?? pickString(item, "title", 0) ?? `Tab ${idx + 1}`;
        const children =
          "children" in item.namedArgs
            ? flattenElements(item.namedArgs.children)
            : flattenElements(item.args[1]);
        return { label, children };
      }
      const rec = asRecord(item);
      if (rec) {
        const label = typeof rec.label === "string" ? rec.label : `Tab ${idx + 1}`;
        return { label, children: flattenElements(rec.children ?? rec.content) };
      }
      return null;
    })
    .filter((t): t is { label: string; children: OpenUiValue[] } => t !== null);

  const [active, setActive] = useState(0);
  if (parsedTabs.length === 0) return null;
  const current = parsedTabs[Math.min(active, parsedTabs.length - 1)];

  return (
    <div className="flex min-w-0 flex-col gap-2.5">
      <div className="flex flex-wrap gap-1 border-b border-content/10 pb-1.5" role="tablist">
        {parsedTabs.map((tab, idx) => {
          const selected = idx === active;
          return (
            <button
              key={`${tab.label}-${idx}`}
              type="button"
              role="tab"
              aria-selected={selected}
              onClick={() => setActive(idx)}
              className={`rounded-md px-2.5 py-1 text-[12px] font-medium transition-colors ${
                selected
                  ? "bg-content/12 text-content"
                  : "text-content/55 hover:bg-content/6 hover:text-content/85"
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>
      <div className="flex min-w-0 flex-col gap-2" role="tabpanel">
        {current.children.map((child, idx) => renderChild(child, idx))}
      </div>
    </div>
  );
}

function TableView({ node }: { node: OpenUiElementNode }) {
  const rawCols = pickProp(node, "columns", 0) ?? pickProp(node, "headers", 0);
  const rawRows = pickProp(node, "rows", 1) ?? pickProp(node, "data", 1);

  const columns: string[] = Array.isArray(rawCols)
    ? rawCols.map((c) => {
        if (typeof c === "string" || typeof c === "number") return String(c);
        const rec = asRecord(c);
        return rec ? String(rec.label ?? rec.title ?? rec.key ?? "") : "";
      })
    : [];

  const rows: OpenUiValue[][] = Array.isArray(rawRows)
    ? rawRows.map((row) => {
        if (Array.isArray(row)) return row;
        const rec = asRecord(row);
        if (rec && columns.length > 0) {
          return columns.map((col) => rec[col] ?? rec[col.toLowerCase()] ?? "");
        }
        return [row];
      })
    : [];

  const [sortCol, setSortCol] = useState<number | null>(null);
  const [sortAsc, setSortAsc] = useState(true);

  const sortedRows = useMemo(() => {
    if (sortCol === null) return rows;
    const copy = [...rows];
    copy.sort((a, b) => {
      const av = a[sortCol];
      const bv = b[sortCol];
      const an = typeof av === "number" ? av : Number(av);
      const bn = typeof bv === "number" ? bv : Number(bv);
      if (Number.isFinite(an) && Number.isFinite(bn)) {
        return sortAsc ? an - bn : bn - an;
      }
      return sortAsc
        ? String(av ?? "").localeCompare(String(bv ?? ""))
        : String(bv ?? "").localeCompare(String(av ?? ""));
    });
    return copy;
  }, [rows, sortCol, sortAsc]);

  if (columns.length === 0 && rows.length === 0) return null;

  return (
    <div className="min-w-0 overflow-x-auto rounded-lg border border-content/10 bg-content/[0.02]">
      <table className="w-full border-collapse text-left text-[12px]">
        {columns.length > 0 ? (
          <thead>
            <tr className="border-b border-content/10 bg-content/[0.04]">
              {columns.map((col, idx) => (
                <th key={`${col}-${idx}`} className="px-3 py-2 font-medium text-content/70">
                  <button
                    type="button"
                    onClick={() => {
                      if (sortCol === idx) setSortAsc((v) => !v);
                      else {
                        setSortCol(idx);
                        setSortAsc(true);
                      }
                    }}
                    className="inline-flex items-center gap-1 hover:text-content"
                  >
                    <span>{col}</span>
                    {sortCol === idx ? (
                      <span className="text-[10px] text-accent">
                        {sortAsc ? "↑" : "↓"}
                      </span>
                    ) : null}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
        ) : null}
        <tbody>
          {sortedRows.map((row, rIdx) => (
            <tr
              key={rIdx}
              className="border-b border-content/6 last:border-b-0 hover:bg-content/[0.03]"
            >
              {row.map((cell, cIdx) => (
                <td key={cIdx} className="px-3 py-2 text-content/85 align-top">
                  {isOpenUiElement(cell)
                    ? renderChild(cell, `${rIdx}-${cIdx}`)
                    : cell === null || cell === undefined
                      ? "—"
                      : String(cell)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

type ChartDatum = { label: string; value: number };

function extractChartData(raw: OpenUiValue | undefined): ChartDatum[] {
  if (!Array.isArray(raw)) return [];
  const out: ChartDatum[] = [];
  for (const entry of raw) {
    if (Array.isArray(entry) && entry.length >= 2) {
      const val = Number(entry[1]);
      if (Number.isFinite(val)) out.push({ label: String(entry[0]), value: val });
      continue;
    }
    const rec = asRecord(entry);
    if (rec) {
      const label = String(rec.label ?? rec.name ?? rec.x ?? "");
      const val = Number(rec.value ?? rec.y ?? rec.count);
      if (label && Number.isFinite(val)) out.push({ label, value: val });
    }
  }
  return out;
}

function BarChartView({ node }: { node: OpenUiElementNode }) {
  const firstIsData = Array.isArray(node.args[0]);
  const title = pickString(node, "title") ?? (!firstIsData ? pickString(node, "title", 0) : undefined);
  const rawData =
    pickProp(node, "data") ?? (firstIsData ? node.args[0] : node.args[1]);
  const data = extractChartData(rawData);
  const [hovered, setHovered] = useState<number | null>(null);
  if (data.length === 0) return null;

  const maxVal = Math.max(1, ...data.map((d) => d.value));

  return (
    <div className="flex min-w-0 flex-col gap-2 rounded-lg border border-content/10 bg-content/[0.03] p-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[12px] font-medium text-content/80">
          {title ?? "Bar Chart"}
        </span>
        {hovered !== null && data[hovered] ? (
          <span className="font-mono text-[11px] text-accent">
            {data[hovered].label}: {data[hovered].value}
          </span>
        ) : null}
      </div>
      <div className="flex flex-col gap-1.5">
        {data.map((d, idx) => {
          const pct = Math.max(2, Math.round((d.value / maxVal) * 100));
          return (
            <div
              key={`${d.label}-${idx}`}
              onMouseEnter={() => setHovered(idx)}
              onMouseLeave={() => setHovered(null)}
              className="grid grid-cols-[minmax(60px,110px)_1fr_auto] items-center gap-2 text-[11px]"
            >
              <span className="truncate text-content/70" title={d.label}>
                {d.label}
              </span>
              <div className="h-2.5 overflow-hidden rounded-full bg-content/8">
                <div
                  className={`h-full rounded-full transition-all duration-200 ${
                    hovered === idx ? "bg-accent" : "bg-sky-400/80"
                  }`}
                  style={{ width: `${pct}%` }}
                />
              </div>
              <span className="font-mono text-content/70">{d.value}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function LineChartView({ node }: { node: OpenUiElementNode }) {
  const firstIsData = Array.isArray(node.args[0]);
  const title = pickString(node, "title") ?? (!firstIsData ? pickString(node, "title", 0) : undefined);
  const rawData =
    pickProp(node, "data") ?? (firstIsData ? node.args[0] : node.args[1]);
  const data = extractChartData(rawData);
  const [hovered, setHovered] = useState<number | null>(null);
  const uid = useId();
  if (data.length === 0) return null;

  const w = 420;
  const h = 140;
  const padX = 14;
  const padY = 14;
  const minVal = Math.min(...data.map((d) => d.value));
  const maxVal = Math.max(...data.map((d) => d.value));
  const span = Math.max(1e-6, maxVal - minVal);

  const points = data.map((d, idx) => {
    const x =
      data.length === 1
        ? w / 2
        : padX + (idx / (data.length - 1)) * (w - padX * 2);
    const y = h - padY - ((d.value - minVal) / span) * (h - padY * 2);
    return { x, y, ...d };
  });

  const linePath = points
    .map((p, idx) => `${idx === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`)
    .join(" ");
  const areaPath = `${linePath} L${points[points.length - 1].x.toFixed(1)},${(h - padY).toFixed(1)} L${points[0].x.toFixed(1)},${(h - padY).toFixed(1)} Z`;

  return (
    <div className="flex min-w-0 flex-col gap-2 rounded-lg border border-content/10 bg-content/[0.03] p-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[12px] font-medium text-content/80">
          {title ?? "Trend"}
        </span>
        {hovered !== null && points[hovered] ? (
          <span className="font-mono text-[11px] text-accent">
            {points[hovered].label}: {points[hovered].value}
          </span>
        ) : (
          <span className="font-mono text-[11px] text-content/45">
            {minVal} – {maxVal}
          </span>
        )}
      </div>
      <svg
        viewBox={`0 0 ${w} ${h}`}
        className="h-32 w-full overflow-visible"
        role="img"
        aria-label={title ?? "Line chart"}
      >
        <defs>
          <linearGradient id={`grad-${uid}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="currentColor" stopOpacity="0.22" />
            <stop offset="100%" stopColor="currentColor" stopOpacity="0.01" />
          </linearGradient>
        </defs>
        <path d={areaPath} fill={`url(#grad-${uid})`} className="text-sky-400" />
        <path
          d={linePath}
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
          className="text-sky-400"
        />
        {points.map((p, idx) => (
          <circle
            key={`${p.label}-${idx}`}
            cx={p.x}
            cy={p.y}
            r={hovered === idx ? 5 : 3}
            onMouseEnter={() => setHovered(idx)}
            onMouseLeave={() => setHovered(null)}
            className={`cursor-pointer transition-all ${
              hovered === idx ? "fill-accent stroke-background-base stroke-2" : "fill-sky-300"
            }`}
          />
        ))}
      </svg>
      <div className="flex justify-between gap-2 text-[10px] text-content/45">
        <span className="truncate">{points[0].label}</span>
        {points.length > 2 ? (
          <span className="truncate">{points[Math.floor(points.length / 2)].label}</span>
        ) : null}
        <span className="truncate">{points[points.length - 1].label}</span>
      </div>
    </div>
  );
}

function ListView({ node }: { node: OpenUiElementNode }) {
  const items = pickChildren(node, 0);
  if (items.length === 0) return null;

  return (
    <div className="flex min-w-0 flex-col divide-y divide-content/8 rounded-lg border border-content/10 bg-content/[0.02]">
      {items.map((item, idx) => {
        if (isOpenUiElement(item)) {
          return (
            <div key={idx} className="px-3 py-2">
              <OpenUiNode node={item} />
            </div>
          );
        }
        const rec = asRecord(item);
        if (rec) {
          return (
            <div key={idx} className="flex items-center justify-between gap-3 px-3 py-2">
              <div className="min-w-0">
                <div className="truncate text-[13px] font-medium text-content">
                  {String(rec.title ?? rec.label ?? "")}
                </div>
                {rec.subtitle ? (
                  <div className="truncate text-[11px] text-content/55">
                    {String(rec.subtitle)}
                  </div>
                ) : null}
              </div>
              {rec.meta ? (
                <span className="shrink-0 font-mono text-[11px] text-content/60">
                  {String(rec.meta)}
                </span>
              ) : null}
            </div>
          );
        }
        return (
          <div key={idx} className="flex items-center gap-2 px-3 py-2 text-[13px] text-content/85">
            <ChevronRight className="size-3 shrink-0 text-content/40" />
            <span>{String(item)}</span>
          </div>
        );
      })}
    </div>
  );
}

function ListItemView({ node }: { node: OpenUiElementNode }) {
  const title = pickString(node, "title", 0) ?? pickString(node, "label", 0) ?? "";
  const subtitle = pickString(node, "subtitle", 1);
  const meta = pickString(node, "meta", 2);

  return (
    <div className="flex items-center justify-between gap-3">
      <div className="min-w-0">
        <div className="truncate text-[13px] font-medium text-content">{title}</div>
        {subtitle ? (
          <div className="truncate text-[11px] text-content/55">{subtitle}</div>
        ) : null}
      </div>
      {meta ? (
        <span className="shrink-0 font-mono text-[11px] text-content/60">{meta}</span>
      ) : null}
    </div>
  );
}

function KeyValueView({ node }: { node: OpenUiElementNode }) {
  const rawItems = pickProp(node, "items", 0) ?? pickProp(node, "entries", 0);
  const pairs: [string, string][] = [];

  if (Array.isArray(rawItems)) {
    for (const item of rawItems) {
      if (Array.isArray(item) && item.length >= 2) {
        pairs.push([String(item[0]), String(item[1])]);
      } else {
        const rec = asRecord(item);
        if (rec) pairs.push([String(rec.key ?? rec.label ?? ""), String(rec.value ?? "")]);
      }
    }
  } else {
    const rec = asRecord(rawItems);
    if (rec) {
      for (const [k, v] of Object.entries(rec)) pairs.push([k, String(v ?? "")]);
    }
  }
  if (pairs.length === 0) return null;

  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 rounded-lg border border-content/10 bg-content/[0.02] px-3 py-2.5 text-[12px]">
      {pairs.map(([k, v], idx) => (
        <div key={`${k}-${idx}`} className="contents">
          <dt className="text-content/55">{k}</dt>
          <dd className="min-w-0 break-words font-mono text-content/90">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function LinkView({ node }: { node: OpenUiElementNode }) {
  const label = pickString(node, "label", 0) ?? pickString(node, "text", 0) ?? "Open link";
  const href = pickString(node, "href", 1) ?? pickString(node, "url", 1) ?? "";
  const { cwd, onOpenFile } = useOpenUiHost();
  const file = href ? resolveWorkspaceFileReference(href, cwd) : undefined;
  const external = /^https?:\/\//i.test(href);

  return (
    <button
      type="button"
      disabled={!file && !external}
      onClick={() => {
        if (file && onOpenFile) {
          onOpenFile(file.path, file.navigation);
          return;
        }
        if (external) {
          void openUrl(href).catch(() => undefined);
        }
      }}
      className="inline-flex w-fit items-center gap-1.5 text-[13px] text-sky-400 hover:text-sky-300 hover:underline disabled:cursor-not-allowed disabled:opacity-50"
    >
      <span>{label}</span>
      <ExternalLink className="size-3.5" />
    </button>
  );
}

function CodeInlineBlockView({ node }: { node: OpenUiElementNode }) {
  const content = pickString(node, "content", 0) ?? pickString(node, "code", 0) ?? "";
  const language = pickString(node, "language", 1);
  return (
    <pre className="overflow-x-auto rounded-lg border border-content/10 bg-content/[0.05] px-3 py-2 font-mono text-[12px] leading-5 text-content/90">
      {language ? (
        <div className="mb-1 text-[10px] uppercase tracking-wider text-content/45">
          {language}
        </div>
      ) : null}
      <code>{content}</code>
    </pre>
  );
}

function resolveActionPrompt(rawAction: OpenUiValue | undefined, fallbackLabel: string): string {
  if (typeof rawAction === "string" && rawAction.trim()) return rawAction.trim();
  if (isOpenUiElement(rawAction)) {
    const payload =
      pickString(rawAction, "prompt", 1) ??
      pickString(rawAction, "message", 1) ??
      pickString(rawAction, "payload", 1) ??
      pickString(rawAction, "prompt", 0) ??
      pickString(rawAction, "message", 0);
    if (payload?.trim()) return payload.trim();
  }
  const rec = asRecord(rawAction);
  if (rec) {
    const payload = rec.prompt ?? rec.message ?? rec.payload;
    if (typeof payload === "string" && payload.trim()) return payload.trim();
  }
  return fallbackLabel;
}

function ButtonView({ node }: { node: OpenUiElementNode }) {
  const label = pickString(node, "label", 0) ?? pickString(node, "text", 0) ?? "Run";
  const rawAction = pickProp(node, "action", 1) ?? pickProp(node, "prompt", 1);
  const tone = normalizeTone(pickString(node, "tone", 2) ?? pickString(node, "variant", 2), "accent");
  const { onAction } = useOpenUiHost();
  const [feedback, setFeedback] = useState<string | null>(null);

  const btnCls =
    tone === "accent"
      ? "primary-action"
      : tone === "danger"
        ? "border border-rose-400/35 bg-rose-500/15 text-rose-200 hover:bg-rose-500/25"
        : "border border-content/15 bg-content/8 text-content hover:bg-content/14";

  return (
    <div className="inline-flex items-center gap-2">
      <button
        type="button"
        disabled={!onAction}
        title={onAction ? undefined : "Actions are available inside an active chat session"}
        onClick={() => {
          if (!onAction) return;
          const prompt = resolveActionPrompt(rawAction, label);
          const status = onAction({ kind: "prompt", label, prompt });
          setFeedback(formatDispatchLabel(status));
        }}
        className={`inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-[12px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${btnCls}`}
      >
        {label}
      </button>
      {feedback ? (
        <span className="inline-flex items-center gap-1 text-[11px] text-content/55">
          <Check className="size-3 text-emerald-400" />
          {feedback}
        </span>
      ) : null}
    </div>
  );
}

function FormView({ node }: { node: OpenUiElementNode }) {
  const firstIsChildren = Array.isArray(node.args[0]) || isOpenUiElement(node.args[0]);
  const title = pickString(node, "title") ?? (!firstIsChildren ? pickString(node, "title", 0) : undefined);
  const submitLabel =
    pickString(node, "submitLabel", firstIsChildren ? 1 : 2) ?? "Submit";
  const children =
    "children" in node.namedArgs
      ? flattenElements(node.namedArgs.children)
      : firstIsChildren
        ? flattenElements(node.args[0])
        : flattenElements(node.args[1]);

  const [values, setValues] = useState<Record<string, string | boolean>>({});
  const defaultsRef = useRef<Record<string, string | boolean>>({});
  const [feedback, setFeedback] = useState<string | null>(null);
  const { onAction } = useOpenUiHost();

  const setValue = useCallback((name: string, val: string | boolean) => {
    setValues((prev) => ({ ...prev, [name]: val }));
  }, []);

  const registerDefault = useCallback((name: string, val: string | boolean) => {
    defaultsRef.current[name] = val;
  }, []);

  const ctx = useMemo(
    () => ({ values, setValue, registerDefault }),
    [values, setValue, registerDefault],
  );

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!onAction) return;
    const merged: Record<string, string | boolean> = {
      ...defaultsRef.current,
      ...values,
    };
    const summaryLines = Object.entries(merged).map(
      ([k, v]) => `- ${k}: ${String(v)}`,
    );
    const prompt = [
      title ? `Submitted "${title}":` : "Submitted form:",
      ...(summaryLines.length ? summaryLines : ["(no values entered)"]),
    ].join("\n");
    const status = onAction({
      kind: "form",
      label: title ?? submitLabel,
      prompt,
      values: merged,
    });
    setFeedback(formatDispatchLabel(status));
  };

  return (
    <FormBindingContext.Provider value={ctx}>
      <form
        onSubmit={handleSubmit}
        className="flex min-w-0 flex-col gap-3 rounded-xl border border-content/10 bg-content/[0.04] p-3.5"
      >
        {title ? (
          <div className="text-[13px] font-semibold text-content">{title}</div>
        ) : null}
        <div className="flex min-w-0 flex-col gap-2.5">
          {children.map((child, i) => renderChild(child, i))}
        </div>
        <div className="flex items-center gap-2.5 pt-1">
          <button
            type="submit"
            disabled={!onAction}
            title={onAction ? undefined : "Forms are interactive inside an active chat session"}
            className="primary-action inline-flex h-7 items-center rounded-md px-3 text-[12px] font-medium disabled:cursor-not-allowed disabled:opacity-50"
          >
            {submitLabel}
          </button>
          {feedback ? (
            <span className="inline-flex items-center gap-1 text-[11px] text-content/55">
              <Check className="size-3 text-emerald-400" />
              {feedback}
            </span>
          ) : null}
        </div>
      </form>
    </FormBindingContext.Provider>
  );
}

function InputView({ node }: { node: OpenUiElementNode }) {
  const name = pickString(node, "name", 0) ?? "field";
  const label = pickString(node, "label", 1) ?? name;
  const placeholder = pickString(node, "placeholder", 2) ?? "";
  const defaultValue = pickString(node, "defaultValue", 3) ?? "";
  const type = pickString(node, "type", 4) ?? "text";
  const form = useContext(FormBindingContext);
  const [local, setLocal] = useState(defaultValue);
  const current = form
    ? typeof form.values[name] === "string"
      ? (form.values[name] as string)
      : defaultValue
    : local;

  useEffect(() => {
    form?.registerDefault(name, defaultValue);
  }, [form, name, defaultValue]);

  return (
    <label className="flex min-w-0 flex-col gap-1">
      <span className="text-[11px] font-medium text-content/70">{label}</span>
      <input
        type={type}
        value={current}
        placeholder={placeholder}
        onChange={(e) => {
          setLocal(e.target.value);
          form?.setValue(name, e.target.value);
        }}
        className="h-8 w-full rounded-md border border-content/15 bg-content/[0.04] px-2.5 text-[12px] text-content placeholder:text-content/35 focus:border-accent/60 focus:outline-none"
      />
    </label>
  );
}

function SelectView({ node }: { node: OpenUiElementNode }) {
  const name = pickString(node, "name", 0) ?? "choice";
  const label = pickString(node, "label", 1) ?? name;
  const rawOpts = pickProp(node, "options", 2);
  const options: { label: string; value: string }[] = Array.isArray(rawOpts)
    ? rawOpts.map((o) => {
        const rec = asRecord(o);
        if (rec) {
          const val = String(rec.value ?? rec.label ?? "");
          const lbl = String(rec.label ?? rec.value ?? "");
          return { label: lbl, value: val };
        }
        const s = String(o);
        return { label: s, value: s };
      })
    : [];
  const defaultValue = pickString(node, "defaultValue", 3) ?? options[0]?.value ?? "";
  const form = useContext(FormBindingContext);
  const [local, setLocal] = useState(defaultValue);
  const current = form
    ? typeof form.values[name] === "string"
      ? (form.values[name] as string)
      : defaultValue
    : local;

  useEffect(() => {
    form?.registerDefault(name, defaultValue);
  }, [form, name, defaultValue]);

  return (
    <label className="flex min-w-0 flex-col gap-1">
      <span className="text-[11px] font-medium text-content/70">{label}</span>
      <select
        value={current}
        onChange={(e) => {
          setLocal(e.target.value);
          form?.setValue(name, e.target.value);
        }}
        className="h-8 w-full rounded-md border border-content/15 bg-background-base px-2.5 text-[12px] text-content focus:border-accent/60 focus:outline-none"
      >
        {options.map((opt) => (
          <option key={opt.value} value={opt.value}>
            {opt.label}
          </option>
        ))}
      </select>
    </label>
  );
}

function CheckboxView({ node }: { node: OpenUiElementNode }) {
  const name = pickString(node, "name", 0) ?? "checked";
  const label = pickString(node, "label", 1) ?? name;
  const defaultChecked = pickBool(node, "defaultChecked", 2) ?? false;
  const form = useContext(FormBindingContext);
  const [local, setLocal] = useState(defaultChecked);
  const checked = form
    ? typeof form.values[name] === "boolean"
      ? (form.values[name] as boolean)
      : defaultChecked
    : local;

  useEffect(() => {
    form?.registerDefault(name, defaultChecked);
  }, [form, name, defaultChecked]);

  return (
    <label className="inline-flex cursor-pointer items-center gap-2 text-[12px] text-content/85">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => {
          setLocal(e.target.checked);
          form?.setValue(name, e.target.checked);
        }}
        className="size-3.5 rounded border-content/25 accent-accent"
      />
      <span>{label}</span>
    </label>
  );
}

export function OpenUiNode({ node }: { node: OpenUiElementNode }) {
  switch (node.type.toLowerCase()) {
    case "stack":
    case "vstack":
    case "col":
    case "column":
      return <StackView node={node} defaultDir="col" />;
    case "hstack":
    case "row":
      return <StackView node={node} defaultDir="row" />;
    case "grid":
      return <GridView node={node} />;
    case "card":
    case "section":
    case "panel":
      return <CardView node={node} />;
    case "heading":
    case "title":
      return <HeadingView node={node} />;
    case "text":
    case "paragraph":
      return <TextView node={node} />;
    case "badge":
    case "tag":
    case "pill":
      return <BadgeView node={node} />;
    case "metric":
    case "stat":
    case "kpi":
      return <MetricView node={node} />;
    case "progress":
      return <ProgressView node={node} />;
    case "callout":
    case "alert":
      return <CalloutView node={node} />;
    case "divider":
    case "separator":
      return <DividerView node={node} />;
    case "tabs":
      return <TabsView node={node} />;
    case "table":
      return <TableView node={node} />;
    case "barchart":
    case "bar_chart":
      return <BarChartView node={node} />;
    case "linechart":
    case "line_chart":
    case "areachart":
      return <LineChartView node={node} />;
    case "list":
      return <ListView node={node} />;
    case "listitem":
    case "list_item":
      return <ListItemView node={node} />;
    case "keyvalue":
    case "kvlist":
    case "kv":
      return <KeyValueView node={node} />;
    case "link":
      return <LinkView node={node} />;
    case "code":
      return <CodeInlineBlockView node={node} />;
    case "button":
      return <ButtonView node={node} />;
    case "form":
      return <FormView node={node} />;
    case "input":
      return <InputView node={node} />;
    case "select":
      return <SelectView node={node} />;
    case "checkbox":
      return <CheckboxView node={node} />;
    default: {
      const children = pickChildren(node, 0);
      return (
        <div className="rounded-lg border border-dashed border-content/15 bg-content/[0.02] p-2.5 text-[12px]">
          <div className="font-mono text-[11px] text-content/50">{node.type}</div>
          {children.length > 0 ? (
            <div className="mt-1.5 flex flex-col gap-1.5">
              {children.map((child, idx) => renderChild(child, idx))}
            </div>
          ) : null}
        </div>
      );
    }
  }
}

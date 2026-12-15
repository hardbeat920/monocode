import {
  StateEffect,
  StateField,
  type Extension,
} from "@codemirror/state";
import {
  Decoration,
  EditorView,
  WidgetType,
  type DecorationSet,
} from "@codemirror/view";

export type InlineEditPreview = {
  from: number;
  to: number;
  originalText: string;
  proposedText: string;
};

export type DiffPreviewLine = {
  kind: "context" | "add" | "remove";
  text: string;
};

export const setInlineEditPreviewEffect =
  StateEffect.define<InlineEditPreview>();
export const clearInlineEditPreviewEffect = StateEffect.define<void>();

export function computeInlineDiffLines(
  originalText: string,
  proposedText: string,
): DiffPreviewLine[] {
  const oldLines = originalText === "" ? [] : originalText.split("\n");
  const newLines = proposedText === "" ? [] : proposedText.split("\n");
  const m = oldLines.length;
  const n = newLines.length;

  // Guard against quadratic DP on very large selections.
  if (m * n > 25_000) {
    return [
      ...oldLines.map((text): DiffPreviewLine => ({ kind: "remove", text })),
      ...newLines.map((text): DiffPreviewLine => ({ kind: "add", text })),
    ];
  }

  const dp: number[][] = Array.from({ length: m + 1 }, () =>
    new Array<number>(n + 1).fill(0),
  );
  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      dp[i][j] =
        oldLines[i] === newLines[j]
          ? 1 + dp[i + 1][j + 1]
          : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  const result: DiffPreviewLine[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (oldLines[i] === newLines[j]) {
      result.push({ kind: "context", text: oldLines[i] });
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      result.push({ kind: "remove", text: oldLines[i] });
      i += 1;
    } else {
      result.push({ kind: "add", text: newLines[j] });
      j += 1;
    }
  }
  while (i < m) {
    result.push({ kind: "remove", text: oldLines[i] });
    i += 1;
  }
  while (j < n) {
    result.push({ kind: "add", text: newLines[j] });
    j += 1;
  }
  return result;
}

class InlineDiffWidget extends WidgetType {
  constructor(readonly preview: InlineEditPreview) {
    super();
  }

  eq(other: InlineDiffWidget): boolean {
    return (
      other.preview.from === this.preview.from &&
      other.preview.to === this.preview.to &&
      other.preview.originalText === this.preview.originalText &&
      other.preview.proposedText === this.preview.proposedText
    );
  }

  toDOM(): HTMLElement {
    const container = document.createElement("div");
    container.className = "cm-inline-ai-diff";

    const lines = computeInlineDiffLines(
      this.preview.originalText,
      this.preview.proposedText,
    );
    for (const line of lines) {
      const row = document.createElement("div");
      row.className = `cm-inline-ai-diff-line cm-inline-ai-diff-${line.kind}`;

      const prefix = document.createElement("span");
      prefix.className = "cm-inline-ai-diff-prefix";
      prefix.textContent =
        line.kind === "add" ? "+" : line.kind === "remove" ? "-" : " ";

      const code = document.createElement("span");
      code.className = "cm-inline-ai-diff-code";
      code.textContent = line.text || " ";

      row.append(prefix, code);
      container.appendChild(row);
    }

    return container;
  }

  ignoreEvent(): boolean {
    return false;
  }
}

export const inlineEditPreviewField =
  StateField.define<InlineEditPreview | null>({
    create() {
      return null;
    },
    update(value, tr) {
      for (const effect of tr.effects) {
        if (effect.is(clearInlineEditPreviewEffect)) {
          return null;
        }
        if (effect.is(setInlineEditPreviewEffect)) {
          const next = effect.value;
          const docLen = tr.newDoc.length;
          if (next.from < 0 || next.to < next.from || next.to > docLen) {
            return null;
          }
          return next;
        }
      }
      if (tr.docChanged) return null;
      return value;
    },
    provide: (field) =>
      EditorView.decorations.from(field, (preview): DecorationSet => {
        if (!preview) return Decoration.none;
        const ranges = [];
        if (preview.from < preview.to) {
          ranges.push(
            Decoration.mark({ class: "cm-inline-ai-original" }).range(
              preview.from,
              preview.to,
            ),
          );
        }
        ranges.push(
          Decoration.widget({
            widget: new InlineDiffWidget(preview),
            side: 1,
            block: true,
          }).range(preview.to),
        );
        return Decoration.set(ranges, true);
      }),
  });

export function setInlineEditPreview(
  view: EditorView,
  preview: InlineEditPreview | null,
): void {
  if (!preview) {
    if (view.state.field(inlineEditPreviewField, false)) {
      view.dispatch({ effects: clearInlineEditPreviewEffect.of() });
    }
    return;
  }
  view.dispatch({ effects: setInlineEditPreviewEffect.of(preview) });
}

export function applyInlineEditPreview(view: EditorView): boolean {
  const preview = view.state.field(inlineEditPreviewField, false);
  if (!preview) return false;
  view.dispatch({
    changes: {
      from: preview.from,
      to: preview.to,
      insert: preview.proposedText,
    },
    selection: {
      anchor: preview.from,
      head: preview.from + preview.proposedText.length,
    },
    effects: clearInlineEditPreviewEffect.of(),
    userEvent: "input",
  });
  return true;
}

const inlineAiTheme = EditorView.baseTheme({
  ".cm-inline-ai-original": {
    backgroundColor: "rgba(239, 68, 68, 0.14)",
    textDecoration: "line-through",
    textDecorationColor: "rgba(239, 68, 68, 0.55)",
  },
  ".cm-inline-ai-diff": {
    margin: "4px 0",
    borderRadius: "6px",
    border: "1px solid var(--border, rgba(128, 128, 128, 0.25))",
    overflow: "hidden",
    fontFamily: "var(--font-mono, monospace)",
    fontSize: "12px",
    lineHeight: "1.45",
  },
  ".cm-inline-ai-diff-line": {
    display: "flex",
    padding: "1px 8px",
    whiteSpace: "pre",
  },
  ".cm-inline-ai-diff-add": {
    backgroundColor: "rgba(34, 197, 94, 0.14)",
  },
  ".cm-inline-ai-diff-remove": {
    backgroundColor: "rgba(239, 68, 68, 0.14)",
    opacity: "0.82",
  },
  ".cm-inline-ai-diff-context": {
    opacity: "0.7",
  },
  ".cm-inline-ai-diff-prefix": {
    width: "16px",
    flexShrink: "0",
    userSelect: "none",
    opacity: "0.75",
  },
  ".cm-inline-ai-diff-code": {
    flex: "1",
    minWidth: "0",
  },
});

export function editorInlineAi(): Extension {
  return [inlineEditPreviewField, inlineAiTheme];
}

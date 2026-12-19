import {
  Prec,
  StateEffect,
  StateField,
  type Extension,
} from "@codemirror/state";
import {
  Decoration,
  EditorView,
  WidgetType,
  keymap,
  type DecorationSet,
} from "@codemirror/view";

export type GhostSuggestion = {
  pos: number;
  text: string;
};

export const setGhostSuggestionEffect = StateEffect.define<GhostSuggestion>();
export const clearGhostSuggestionEffect = StateEffect.define<void>();

class GhostTextWidget extends WidgetType {
  constructor(readonly text: string) {
    super();
  }

  eq(other: GhostTextWidget): boolean {
    return other.text === this.text;
  }

  toDOM(): HTMLElement {
    const span = document.createElement("span");
    span.className = "cm-ghost-text";
    span.setAttribute("aria-hidden", "true");
    span.textContent = this.text;
    return span;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

function advanceSuggestionOnInsert(
  value: GhostSuggestion,
  changes: {
    iterChanges: (
      cb: (
        fromA: number,
        toA: number,
        fromB: number,
        toB: number,
        inserted: { toString(): string },
      ) => void,
    ) => void;
  },
): GhostSuggestion | null {
  let count = 0;
  let matchedNext: GhostSuggestion | null = null;
  let incompatible = false;

  changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
    count += 1;
    if (count > 1 || fromA !== toA || fromA !== value.pos) {
      incompatible = true;
      return;
    }
    const text = inserted.toString();
    if (!text || !value.text.startsWith(text)) {
      incompatible = true;
      return;
    }
    const remaining = value.text.slice(text.length);
    matchedNext = remaining
      ? { pos: value.pos + text.length, text: remaining }
      : null;
  });

  if (incompatible || count === 0) return null;
  return matchedNext;
}

export const ghostSuggestionField = StateField.define<GhostSuggestion | null>({
  create() {
    return null;
  },
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(clearGhostSuggestionEffect)) {
        return null;
      }
      if (effect.is(setGhostSuggestionEffect)) {
        const next = effect.value;
        if (
          !next.text ||
          next.pos < 0 ||
          next.pos > tr.newDoc.length
        ) {
          return null;
        }
        return next;
      }
    }

    if (!value) return null;

    let nextValue: GhostSuggestion | null = value;
    if (tr.docChanged) {
      nextValue = advanceSuggestionOnInsert(value, tr.changes);
      if (!nextValue) return null;
    }

    if (tr.selection) {
      const sel = tr.newSelection.main;
      if (!sel.empty || sel.head !== nextValue.pos) {
        return null;
      }
    }

    return nextValue;
  },
  provide: (field) =>
    EditorView.decorations.from(field, (value): DecorationSet => {
      if (!value || !value.text) return Decoration.none;
      return Decoration.set([
        Decoration.widget({
          widget: new GhostTextWidget(value.text),
          side: 1,
        }).range(value.pos),
      ]);
    }),
});

export function acceptGhostSuggestion(view: EditorView): boolean {
  const suggestion = view.state.field(ghostSuggestionField, false);
  if (!suggestion || !suggestion.text) return false;
  const sel = view.state.selection.main;
  if (!sel.empty || sel.head !== suggestion.pos) return false;

  view.dispatch({
    changes: { from: suggestion.pos, insert: suggestion.text },
    selection: { anchor: suggestion.pos + suggestion.text.length },
    effects: clearGhostSuggestionEffect.of(),
    userEvent: "input.complete",
  });
  return true;
}

export function dismissGhostSuggestion(view: EditorView): boolean {
  const suggestion = view.state.field(ghostSuggestionField, false);
  if (!suggestion) return false;
  view.dispatch({ effects: clearGhostSuggestionEffect.of() });
  return true;
}

export function setGhostSuggestion(
  view: EditorView,
  suggestion: GhostSuggestion | null,
): void {
  if (!suggestion || !suggestion.text) {
    if (view.state.field(ghostSuggestionField, false)) {
      view.dispatch({ effects: clearGhostSuggestionEffect.of() });
    }
    return;
  }
  view.dispatch({ effects: setGhostSuggestionEffect.of(suggestion) });
}

const ghostTextTheme = EditorView.baseTheme({
  ".cm-ghost-text": {
    opacity: "0.45",
    fontStyle: "italic",
    whiteSpace: "pre",
    pointerEvents: "none",
    userSelect: "none",
  },
});

export function editorGhostText(options?: {
  onManualTrigger?: (view: EditorView) => void;
}): Extension {
  return [
    ghostSuggestionField,
    ghostTextTheme,
    Prec.highest(
      keymap.of([
        {
          key: "Tab",
          run: acceptGhostSuggestion,
        },
        {
          key: "Escape",
          run: dismissGhostSuggestion,
        },
        {
          key: "Alt-\\",
          run: (view) => {
            options?.onManualTrigger?.(view);
            return true;
          },
          preventDefault: true,
        },
      ]),
    ),
  ];
}

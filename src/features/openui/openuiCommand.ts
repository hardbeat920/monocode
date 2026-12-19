import type { Block } from "../sessions/model/session";
import type { BuiltinSkill } from "../skills/model/skills";

export const UI_COMMAND: BuiltinSkill = {
  kind: "builtin",
  name: "ui",
  invocation: "ui",
  description: "Ask the agent to reply with interactive OpenUI blocks.",
  scope: "builtin",
  source: "pulsecode",
};

const LEADING_UI_COMMAND = /^\s*\/ui(?=\s|$)\s*/i;

/** Strip a leading `/ui` command when present at the start of a prompt. */
export function consumeUiCommand(text: string): {
  text: string;
  matched: boolean;
} {
  const match = text.match(LEADING_UI_COMMAND);
  if (!match) return { text, matched: false };
  return { text: text.slice(match[0].length), matched: true };
}

export function isUiUserTurn(block: Block): boolean {
  return (
    block.role === "user" &&
    !block.draft &&
    !block.internal &&
    (block.openUi === true || LEADING_UI_COMMAND.test(block.text))
  );
}

export function uiUserPrompt(block: Block): string {
  const match = block.text.match(LEADING_UI_COMMAND);
  if (!match) return block.text;
  return block.text.slice(match[0].length).trim();
}

/**
 * Compact schema hint injected into `<pulsecode_openui>` only on `/ui` turns or
 * interactive OpenUI follow-ups so models emit valid fenced `openui` blocks.
 */
export function openUiPromptContext(): string {
  return [
    "<pulsecode_openui>",
    "Render rich interactive UI inline using a fenced ```openui code block alongside brief explanation prose.",
    "Syntax: define `root = Component(...)` and bind child nodes line by line (`id = Component(...)`). Never emit raw HTML or scripts.",
    "Supported components:",
    '- Layout: `Stack(children, direction?: "col"|"row", gap?)`, `Grid(children, cols?, gap?)`, `Card(title?, subtitle?, children)`, `Tabs([Tab(label, children)])`, `Divider(label?)`',
    '- Display: `Heading(text, level?)`, `Text(content, variant?: "body"|"muted"|"mono")`, `Badge(label, tone?: "neutral"|"info"|"success"|"warning"|"danger"|"accent")`, `Callout(title, content, tone?)`, `Metric(label, value, delta?, trend?)`, `Progress(label, value, max?, tone?)`, `List([ListItem(title, subtitle?, meta?)])`, `KeyValue([[key, value]])`, `Link(label, href)`, `Code(content, language?)`',
    "- Data: `Table(columns, rows)`, `BarChart(title?, [{ label, value }])`, `LineChart(title?, [{ label, value }])`",
    "- Interactive: `Form(title?, children, submitLabel?)`, `Input(name, label?, placeholder?, defaultValue?)`, `Select(name, label?, options, defaultValue?)`, `Checkbox(name, label?, defaultChecked?)`, `Button(label, actionPrompt, tone?)`",
    "</pulsecode_openui>",
  ].join("\n");
}

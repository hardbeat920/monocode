export type OpenUiValue =
  | string
  | number
  | boolean
  | null
  | OpenUiElementNode
  | OpenUiValue[]
  | { [key: string]: OpenUiValue };

export type OpenUiElementNode = {
  kind: "element";
  type: string;
  args: OpenUiValue[];
  namedArgs: Record<string, OpenUiValue>;
  refName?: string;
};

export type OpenUiParseResult = {
  root: OpenUiElementNode | null;
  errors: string[];
  partial: boolean;
};

type Token =
  | { kind: "ident"; value: string; pos: number }
  | { kind: "string"; value: string; pos: number }
  | { kind: "number"; value: number; pos: number }
  | { kind: "punct"; value: "(" | ")" | "[" | "]" | "{" | "}" | "," | ":" | "=" | ";"; pos: number };

const MAX_EXPAND_DEPTH = 48;

export function isOpenUiElement(value: OpenUiValue | undefined): value is OpenUiElementNode {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    "kind" in value &&
    value.kind === "element"
  );
}

/**
 * Parse OpenUI Lang (`id = Component(...)`, bare calls, or component JSON)
 * into a dereferenced element tree while tolerating incomplete streaming tails.
 */
export function parseOpenUi(
  source: string,
  options?: { incomplete?: boolean },
): OpenUiParseResult {
  const trimmed = source.trim();
  if (!trimmed) {
    return { root: null, errors: ["Empty OpenUI block"], partial: !!options?.incomplete };
  }

  if (trimmed.startsWith("{")) {
    const jsonRoot = parseJsonFallback(trimmed);
    if (jsonRoot) {
      return { root: jsonRoot, errors: [], partial: false };
    }
  }

  const incomplete = !!options?.incomplete;
  const statements = splitStatements(trimmed, incomplete);
  if (statements.length === 0) {
    return {
      root: null,
      errors: ["No complete OpenUI statements yet"],
      partial: incomplete,
    };
  }

  const bindings = new Map<string, AstExpr>();
  const order: string[] = [];
  let bareExpr: AstExpr | null = null;
  const errors: string[] = [];

  for (const stmt of statements) {
    try {
      const tokens = tokenize(stmt);
      if (tokens.length === 0) continue;
      const parsed = parseStatement(tokens);
      if (parsed.kind === "assign") {
        bindings.set(parsed.name, parsed.expr);
        order.push(parsed.name);
      } else {
        bareExpr = parsed.expr;
      }
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error);
      errors.push(msg);
    }
  }

  const rootExpr: AstExpr | undefined =
    bindings.get("root") ??
    (order.length > 0 ? bindings.get(order[0]) : undefined) ??
    bareExpr ??
    undefined;

  if (!rootExpr) {
    return {
      root: null,
      errors: errors.length ? errors : ["Missing root expression"],
      partial: incomplete,
    };
  }

  const resolved = resolveExpr(rootExpr, bindings, new Set(), 0, incomplete);
  if (!isOpenUiElement(resolved)) {
    return {
      root: null,
      errors: errors.length ? errors : ["Root expression did not resolve to a component"],
      partial: incomplete,
    };
  }

  return {
    root: resolved,
    errors,
    partial: incomplete,
  };
}

function parseJsonFallback(trimmed: string): OpenUiElementNode | null {
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return coerceJsonElement(parsed);
  } catch {
    return null;
  }
}

const RAW_DATA_KEYS = new Set(["data", "rows", "entries", "columns", "headers", "options", "series", "points"]);

function coerceJsonElement(value: unknown): OpenUiElementNode | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const rec = value as Record<string, unknown>;
  const rawType = typeof rec.type === "string" ? rec.type : typeof rec.component === "string" ? rec.component : "";
  if (!rawType) return null;

  const namedArgs: Record<string, OpenUiValue> = {};
  const propsSource =
    rec.props && typeof rec.props === "object" && !Array.isArray(rec.props)
      ? (rec.props as Record<string, unknown>)
      : rec;

  for (const [key, val] of Object.entries(propsSource)) {
    if (propsSource === rec && (key === "type" || key === "component" || key === "args")) {
      continue;
    }
    namedArgs[key] = RAW_DATA_KEYS.has(key)
      ? coercePlainJsonValue(val)
      : coerceJsonValue(val);
  }

  const args: OpenUiValue[] = Array.isArray(rec.args)
    ? rec.args.map(coerceJsonValue)
    : [];

  return {
    kind: "element",
    type: rawType,
    args,
    namedArgs,
  };
}

function coercePlainJsonValue(value: unknown): OpenUiValue {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return value;
  }
  if (Array.isArray(value)) return value.map(coercePlainJsonValue);
  if (typeof value === "object") {
    const out: Record<string, OpenUiValue> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      out[key] = coercePlainJsonValue(val);
    }
    return out;
  }
  return String(value);
}

function coerceJsonValue(value: unknown): OpenUiValue {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(coerceJsonValue);
  }
  if (typeof value === "object") {
    const element = coerceJsonElement(value);
    if (element) return element;
    const out: Record<string, OpenUiValue> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      out[key] = coerceJsonValue(val);
    }
    return out;
  }
  return String(value);
}

/**
 * Split source into top-level statements by respecting nesting (`()`, `[]`, `{}`),
 * string literals, and line comments. Under streaming (`incomplete`), an unclosed
 * trailing statement is dropped instead of failing the whole block.
 */
function splitStatements(source: string, incomplete: boolean): string[] {
  const statements: string[] = [];
  let start = 0;
  let depth = 0;
  let quote: '"' | "'" | null = null;
  let escaped = false;

  const pushSlice = (end: number) => {
    const raw = source.slice(start, end).trim();
    if (raw) statements.push(raw);
    start = end;
  };

  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (quote) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }

    // Line comments (`//` or `#` outside strings)
    if ((ch === "/" && source[i + 1] === "/") || ch === "#") {
      const nl = source.indexOf("\n", i);
      if (depth === 0 && start === i) {
        start = nl === -1 ? source.length : nl + 1;
      }
      i = nl === -1 ? source.length - 1 : nl - 1;
      continue;
    }

    if (ch === "(" || ch === "[" || ch === "{") {
      depth += 1;
      continue;
    }
    if (ch === ")" || ch === "]" || ch === "}") {
      depth = Math.max(0, depth - 1);
      continue;
    }

    if (depth === 0 && (ch === "\n" || ch === ";")) {
      pushSlice(i);
      start = i + 1;
    }
  }

  if (start < source.length) {
    const tail = source.slice(start).trim();
    if (tail && !(incomplete && (quote !== null || depth > 0))) {
      statements.push(tail);
    }
  }

  return statements;
}

function tokenize(input: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;

  while (i < input.length) {
    const ch = input[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }

    if ((ch === "/" && input[i + 1] === "/") || ch === "#") {
      const nl = input.indexOf("\n", i);
      if (nl === -1) break;
      i = nl + 1;
      continue;
    }

    if (
      ch === "(" ||
      ch === ")" ||
      ch === "[" ||
      ch === "]" ||
      ch === "{" ||
      ch === "}" ||
      ch === "," ||
      ch === ":" ||
      ch === "=" ||
      ch === ";"
    ) {
      tokens.push({ kind: "punct", value: ch, pos: i });
      i += 1;
      continue;
    }

    if (ch === '"' || ch === "'") {
      const pos = i;
      const quoteChar = ch;
      i += 1;
      let out = "";
      let closed = false;
      while (i < input.length) {
        const cur = input[i];
        if (cur === "\\") {
          const next = input[i + 1];
          if (next === "n") out += "\n";
          else if (next === "t") out += "\t";
          else if (next === "r") out += "\r";
          else if (next !== undefined) out += next;
          i += 2;
          continue;
        }
        if (cur === quoteChar) {
          closed = true;
          i += 1;
          break;
        }
        out += cur;
        i += 1;
      }
      if (!closed) {
        throw new Error(`Unterminated string literal at position ${pos}`);
      }
      tokens.push({ kind: "string", value: out, pos });
      continue;
    }

    if (/[0-9]/.test(ch) || (ch === "-" && /[0-9]/.test(input[i + 1] ?? ""))) {
      const pos = i;
      const match = input.slice(i).match(/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/);
      if (!match) {
        throw new Error(`Invalid number at position ${pos}`);
      }
      tokens.push({ kind: "number", value: Number(match[0]), pos });
      i += match[0].length;
      continue;
    }

    if (/[A-Za-z_$]/.test(ch)) {
      const pos = i;
      let end = i + 1;
      while (end < input.length && /[A-Za-z0-9_$-]/.test(input[end])) {
        end += 1;
      }
      tokens.push({ kind: "ident", value: input.slice(pos, end), pos });
      i = end;
      continue;
    }

    throw new Error(`Unexpected character '${ch}' at position ${i}`);
  }

  return tokens;
}

type AstExpr =
  | { kind: "literal"; value: string | number | boolean | null }
  | { kind: "ref"; name: string }
  | { kind: "array"; items: AstExpr[] }
  | { kind: "object"; entries: [string, AstExpr][] }
  | {
      kind: "call";
      name: string;
      args: AstExpr[];
      namedArgs: [string, AstExpr][];
    };

type AstStatement =
  | { kind: "assign"; name: string; expr: AstExpr }
  | { kind: "expr"; expr: AstExpr };

function parseStatement(tokens: Token[]): AstStatement {
  let cursor = 0;

  const peek = (offset = 0) => tokens[cursor + offset];
  const consume = () => tokens[cursor++];

  const expectPunct = (ch: string) => {
    const tok = consume();
    if (!tok || tok.kind !== "punct" || tok.value !== ch) {
      throw new Error(`Expected '${ch}'`);
    }
  };

  const parseExpr = (): AstExpr => {
    const tok = peek();
    if (!tok) throw new Error("Unexpected end of expression");

    if (tok.kind === "string" || tok.kind === "number") {
      consume();
      return { kind: "literal", value: tok.value };
    }

    if (tok.kind === "ident") {
      consume();
      if (tok.value === "true") return { kind: "literal", value: true };
      if (tok.value === "false") return { kind: "literal", value: false };
      if (tok.value === "null") return { kind: "literal", value: null };

      const next = peek();
      if (next && next.kind === "punct" && next.value === "(") {
        consume();
        const args: AstExpr[] = [];
        const namedArgs: [string, AstExpr][] = [];
        while (peek() && !(peek()!.kind === "punct" && peek()!.value === ")")) {
          const maybeKey = peek();
          const maybeColon = peek(1);
          if (
            (maybeKey?.kind === "ident" || maybeKey?.kind === "string") &&
            maybeColon?.kind === "punct" &&
            maybeColon.value === ":"
          ) {
            consume();
            consume();
            namedArgs.push([String(maybeKey.value), parseExpr()]);
          } else {
            args.push(parseExpr());
          }
          if (peek()?.kind === "punct" && peek()!.value === ",") {
            consume();
          } else {
            break;
          }
        }
        expectPunct(")");
        return { kind: "call", name: tok.value, args, namedArgs };
      }
      return { kind: "ref", name: tok.value };
    }

    if (tok.kind === "punct" && tok.value === "[") {
      consume();
      const items: AstExpr[] = [];
      while (peek() && !(peek()!.kind === "punct" && peek()!.value === "]")) {
        items.push(parseExpr());
        if (peek()?.kind === "punct" && peek()!.value === ",") {
          consume();
        } else {
          break;
        }
      }
      expectPunct("]");
      return { kind: "array", items };
    }

    if (tok.kind === "punct" && tok.value === "{") {
      consume();
      const entries: [string, AstExpr][] = [];
      while (peek() && !(peek()!.kind === "punct" && peek()!.value === "}")) {
        const keyTok = consume();
        if (!keyTok || (keyTok.kind !== "ident" && keyTok.kind !== "string")) {
          throw new Error("Expected object property name");
        }
        expectPunct(":");
        entries.push([String(keyTok.value), parseExpr()]);
        if (peek()?.kind === "punct" && peek()!.value === ",") {
          consume();
        } else {
          break;
        }
      }
      expectPunct("}");
      return { kind: "object", entries };
    }

    throw new Error(`Unexpected token in expression`);
  };

  if (
    peek(0)?.kind === "ident" &&
    peek(1)?.kind === "punct" &&
    peek(1)!.value === "="
  ) {
    const nameTok = consume() as Extract<Token, { kind: "ident" }>;
    consume(); // =
    const expr = parseExpr();
    while (peek()?.kind === "punct" && peek()!.value === ";") consume();
    if (cursor < tokens.length) {
      throw new Error(`Unexpected trailing tokens in assignment '${nameTok.value}'`);
    }
    return { kind: "assign", name: nameTok.value, expr };
  }

  const expr = parseExpr();
  while (peek()?.kind === "punct" && peek()!.value === ";") consume();
  if (cursor < tokens.length) {
    throw new Error("Unexpected trailing tokens in expression");
  }
  return { kind: "expr", expr };
}

function resolveExpr(
  expr: AstExpr,
  bindings: Map<string, AstExpr>,
  seen: Set<string>,
  depth: number,
  incomplete: boolean,
): OpenUiValue {
  if (depth > MAX_EXPAND_DEPTH) return null;

  switch (expr.kind) {
    case "literal":
      return expr.value;
    case "ref": {
      if (seen.has(expr.name)) return null;
      const target = bindings.get(expr.name);
      if (!target) {
        return incomplete ? null : expr.name;
      }
      const nextSeen = new Set(seen);
      nextSeen.add(expr.name);
      const value = resolveExpr(target, bindings, nextSeen, depth + 1, incomplete);
      if (isOpenUiElement(value) && !value.refName) {
        return { ...value, refName: expr.name };
      }
      return value;
    }
    case "array":
      return expr.items
        .map((item) => resolveExpr(item, bindings, seen, depth + 1, incomplete))
        .filter((item) => !(incomplete && item === null));
    case "object": {
      const out: Record<string, OpenUiValue> = {};
      for (const [k, v] of expr.entries) {
        out[k] = resolveExpr(v, bindings, seen, depth + 1, incomplete);
      }
      return out;
    }
    case "call": {
      const args = expr.args.map((arg) =>
        resolveExpr(arg, bindings, seen, depth + 1, incomplete),
      );
      const namedArgs: Record<string, OpenUiValue> = {};
      for (const [k, v] of expr.namedArgs) {
        namedArgs[k] = resolveExpr(v, bindings, seen, depth + 1, incomplete);
      }
      return {
        kind: "element",
        type: expr.name,
        args,
        namedArgs,
      };
    }
  }
}

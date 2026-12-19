import {
  HighlightStyle,
  LanguageSupport,
  StreamLanguage,
  type StreamParser,
} from "@codemirror/language";
import type { Extension } from "@codemirror/state";
import {
  tagHighlighter,
  tags,
  type Highlighter,
  type Tag,
} from "@lezer/highlight";
import { basename } from "../../../platform/tauri/fs";

const HIGHLIGHT_TAGS = {
  keyword: [
    tags.keyword,
    tags.controlKeyword,
    tags.definitionKeyword,
    tags.moduleKeyword,
    tags.operatorKeyword,
    tags.modifier,
    tags.self,
    tags.bool,
    tags.null,
    tags.atom,
    tags.unit,
  ],
  callable: [
    tags.function(tags.variableName),
    tags.function(tags.propertyName),
    tags.labelName,
    tags.macroName,
  ],
  string: [
    tags.string,
    tags.docString,
    tags.character,
    tags.attributeValue,
    tags.special(tags.string),
    tags.regexp,
    tags.escape,
  ],
  type: [
    tags.typeName,
    tags.className,
    tags.namespace,
    tags.standard(tags.typeName),
  ],
  tag: [tags.tagName],
  number: [tags.number, tags.integer, tags.float],
  comment: [tags.comment, tags.lineComment, tags.blockComment, tags.docComment],
  property: [tags.propertyName, tags.attributeName],
  meta: [tags.meta, tags.processingInstruction, tags.annotation],
  heading: [
    tags.heading,
    tags.heading1,
    tags.heading2,
    tags.heading3,
    tags.heading4,
    tags.heading5,
    tags.heading6,
  ],
};

type HighlightPalette = Record<keyof typeof HIGHLIGHT_TAGS | "invalid", string>;

// Every colour is a `--syntax-*` variable (index.css), so a scheme flip or a
// workspace theme recolours code without highlighting it again.
const HIGHLIGHT_PALETTE: HighlightPalette = {
  keyword: "var(--syntax-keyword)",
  heading: "var(--color-markdown-heading)",
  callable: "var(--syntax-callable)",
  string: "var(--syntax-string)",
  type: "var(--syntax-type)",
  tag: "var(--syntax-tag)",
  number: "var(--syntax-number)",
  comment: "var(--syntax-comment)",
  property: "var(--syntax-property)",
  meta: "var(--syntax-meta)",
  invalid: "var(--syntax-invalid)",
};

const HIGHLIGHT_GROUPS = Object.entries(HIGHLIGHT_TAGS) as [
  keyof typeof HIGHLIGHT_TAGS,
  Tag[],
][];

export const editorHighlightStyle = HighlightStyle.define([
  ...HIGHLIGHT_GROUPS.map(([group, tag]) => ({
    tag,
    color: HIGHLIGHT_PALETTE[group],
  })),
  {
    tag: tags.invalid,
    color: HIGHLIGHT_PALETTE.invalid,
    textDecoration: "underline",
  },
]);

/** Same tag → color map as the editor, for highlighting outside CodeMirror. */
export const syntaxTagHighlighter: Highlighter = tagHighlighter([
  ...HIGHLIGHT_GROUPS.map(([group, tag]) => ({
    tag,
    class: HIGHLIGHT_PALETTE[group],
  })),
  { tag: tags.invalid, class: HIGHLIGHT_PALETTE.invalid },
]);

function legacyLanguage(parser: StreamParser<unknown>): Extension {
  return StreamLanguage.define(parser);
}

type LegacyLoader = () => Promise<StreamParser<unknown>>;

const LEGACY_EXTENSION_LOADERS: Record<string, LegacyLoader> = {
  ".c": () => import("@codemirror/legacy-modes/mode/clike").then((m) => m.c),
  ".cs": () =>
    import("@codemirror/legacy-modes/mode/clike").then((m) => m.csharp),
  ".go": () => import("@codemirror/legacy-modes/mode/go").then((m) => m.go),
  ".dart": () =>
    import("@codemirror/legacy-modes/mode/clike").then((m) => m.dart),
  ".swift": () =>
    import("@codemirror/legacy-modes/mode/swift").then((m) => m.swift),
  ".kt": () =>
    import("@codemirror/legacy-modes/mode/clike").then((m) => m.kotlin),
  ".kts": () =>
    import("@codemirror/legacy-modes/mode/clike").then((m) => m.kotlin),
  ".rb": () => import("@codemirror/legacy-modes/mode/ruby").then((m) => m.ruby),
  ".rake": () =>
    import("@codemirror/legacy-modes/mode/ruby").then((m) => m.ruby),
  ".sh": () =>
    import("@codemirror/legacy-modes/mode/shell").then((m) => m.shell),
  ".bash": () =>
    import("@codemirror/legacy-modes/mode/shell").then((m) => m.shell),
  ".zsh": () =>
    import("@codemirror/legacy-modes/mode/shell").then((m) => m.shell),
  ".toml": () =>
    import("@codemirror/legacy-modes/mode/toml").then((m) => m.toml),
  ".scala": () =>
    import("@codemirror/legacy-modes/mode/clike").then((m) => m.scala),
  ".sc": () =>
    import("@codemirror/legacy-modes/mode/clike").then((m) => m.scala),
  ".lua": () => import("@codemirror/legacy-modes/mode/lua").then((m) => m.lua),
  ".r": () => import("@codemirror/legacy-modes/mode/r").then((m) => m.r),
  ".pl": () => import("@codemirror/legacy-modes/mode/perl").then((m) => m.perl),
  ".pm": () => import("@codemirror/legacy-modes/mode/perl").then((m) => m.perl),
  ".ps1": () =>
    import("@codemirror/legacy-modes/mode/powershell").then((m) => m.powerShell),
  ".psd1": () =>
    import("@codemirror/legacy-modes/mode/powershell").then((m) => m.powerShell),
  ".psm1": () =>
    import("@codemirror/legacy-modes/mode/powershell").then((m) => m.powerShell),
  ".m": () =>
    import("@codemirror/legacy-modes/mode/clike").then((m) => m.objectiveC),
  ".mm": () =>
    import("@codemirror/legacy-modes/mode/clike").then((m) => m.objectiveCpp),
  ".proto": () =>
    import("@codemirror/legacy-modes/mode/protobuf").then((m) => m.protobuf),
  ".ini": () =>
    import("@codemirror/legacy-modes/mode/properties").then((m) => m.properties),
  ".cfg": () =>
    import("@codemirror/legacy-modes/mode/properties").then((m) => m.properties),
  ".conf": () =>
    import("@codemirror/legacy-modes/mode/properties").then((m) => m.properties),
  ".properties": () =>
    import("@codemirror/legacy-modes/mode/properties").then((m) => m.properties),
  ".cmake": () =>
    import("@codemirror/legacy-modes/mode/cmake").then((m) => m.cmake),
  ".diff": () =>
    import("@codemirror/legacy-modes/mode/diff").then((m) => m.diff),
  ".patch": () =>
    import("@codemirror/legacy-modes/mode/diff").then((m) => m.diff),
  ".groovy": () =>
    import("@codemirror/legacy-modes/mode/groovy").then((m) => m.groovy),
  ".gradle": () =>
    import("@codemirror/legacy-modes/mode/groovy").then((m) => m.groovy),
  ".clj": () =>
    import("@codemirror/legacy-modes/mode/clojure").then((m) => m.clojure),
  ".cljs": () =>
    import("@codemirror/legacy-modes/mode/clojure").then((m) => m.clojure),
  ".cljc": () =>
    import("@codemirror/legacy-modes/mode/clojure").then((m) => m.clojure),
  ".edn": () =>
    import("@codemirror/legacy-modes/mode/clojure").then((m) => m.clojure),
  ".hs": () =>
    import("@codemirror/legacy-modes/mode/haskell").then((m) => m.haskell),
  ".lhs": () =>
    import("@codemirror/legacy-modes/mode/haskell").then((m) => m.haskell),
  ".erl": () =>
    import("@codemirror/legacy-modes/mode/erlang").then((m) => m.erlang),
  ".hrl": () =>
    import("@codemirror/legacy-modes/mode/erlang").then((m) => m.erlang),
  ".ml": () =>
    import("@codemirror/legacy-modes/mode/mllike").then((m) => m.oCaml),
  ".mli": () =>
    import("@codemirror/legacy-modes/mode/mllike").then((m) => m.oCaml),
  ".fs": () =>
    import("@codemirror/legacy-modes/mode/mllike").then((m) => m.fSharp),
  ".fsi": () =>
    import("@codemirror/legacy-modes/mode/mllike").then((m) => m.fSharp),
  ".fsx": () =>
    import("@codemirror/legacy-modes/mode/mllike").then((m) => m.fSharp),
  ".jl": () =>
    import("@codemirror/legacy-modes/mode/julia").then((m) => m.julia),
  ".coffee": () =>
    import("@codemirror/legacy-modes/mode/coffeescript").then(
      (m) => m.coffeeScript,
    ),
  ".pug": () => import("@codemirror/legacy-modes/mode/pug").then((m) => m.pug),
  ".jade": () => import("@codemirror/legacy-modes/mode/pug").then((m) => m.pug),
  ".styl": () =>
    import("@codemirror/legacy-modes/mode/stylus").then((m) => m.stylus),
  ".elm": () => import("@codemirror/legacy-modes/mode/elm").then((m) => m.elm),
  ".nginx": () =>
    import("@codemirror/legacy-modes/mode/nginx").then((m) => m.nginx),
  ".tcl": () => import("@codemirror/legacy-modes/mode/tcl").then((m) => m.tcl),
  ".vb": () => import("@codemirror/legacy-modes/mode/vb").then((m) => m.vb),
  ".vbs": () =>
    import("@codemirror/legacy-modes/mode/vbscript").then((m) => m.vbScript),
  ".v": () =>
    import("@codemirror/legacy-modes/mode/verilog").then((m) => m.verilog),
  ".sv": () =>
    import("@codemirror/legacy-modes/mode/verilog").then((m) => m.verilog),
  ".vhd": () =>
    import("@codemirror/legacy-modes/mode/vhdl").then((m) => m.vhdl),
  ".vhdl": () =>
    import("@codemirror/legacy-modes/mode/vhdl").then((m) => m.vhdl),
  ".wat": () =>
    import("@codemirror/legacy-modes/mode/wast").then((m) => m.wast),
  ".wast": () =>
    import("@codemirror/legacy-modes/mode/wast").then((m) => m.wast),
  ".tex": () =>
    import("@codemirror/legacy-modes/mode/stex").then((m) => m.stex),
  ".sty": () =>
    import("@codemirror/legacy-modes/mode/stex").then((m) => m.stex),
  ".f": () =>
    import("@codemirror/legacy-modes/mode/fortran").then((m) => m.fortran),
  ".f90": () =>
    import("@codemirror/legacy-modes/mode/fortran").then((m) => m.fortran),
  ".f95": () =>
    import("@codemirror/legacy-modes/mode/fortran").then((m) => m.fortran),
  ".pas": () =>
    import("@codemirror/legacy-modes/mode/pascal").then((m) => m.pascal),
  ".pp": () =>
    import("@codemirror/legacy-modes/mode/puppet").then((m) => m.puppet),
  ".feature": () =>
    import("@codemirror/legacy-modes/mode/gherkin").then((m) => m.gherkin),
  ".cypher": () =>
    import("@codemirror/legacy-modes/mode/cypher").then((m) => m.cypher),
  ".cql": () =>
    import("@codemirror/legacy-modes/mode/cypher").then((m) => m.cypher),
  ".cr": () =>
    import("@codemirror/legacy-modes/mode/crystal").then((m) => m.crystal),
  ".hx": () =>
    import("@codemirror/legacy-modes/mode/haxe").then((m) => m.haxe),
};

const resolvedCache = new Map<string, Extension | null>();
const inflightCache = new Map<string, Promise<Extension | null>>();

function languageCacheKey(path: string): string {
  const name = basename(path).toLowerCase();
  if (name === ".env" || name.startsWith(".env.")) return "special:.env";
  if (name === "dockerfile" || name.startsWith("dockerfile.")) {
    return "special:dockerfile";
  }
  if (name === "nginx.conf") return "special:nginx";
  if (
    [
      "package-lock.json",
      "gemfile",
      "rakefile",
      "cmakelists.txt",
      ".bashrc",
      ".bash_profile",
      ".zshrc",
      ".zprofile",
    ].includes(name)
  ) {
    return `name:${name}`;
  }
  const extension = name.includes(".") ? name.slice(name.lastIndexOf(".")) : "";
  return extension ? `ext:${extension}` : `name:${name}`;
}

/** Returns a previously loaded language extension without triggering an import. */
export function cachedLanguageForPath(
  path: string,
): Extension | null | undefined {
  return resolvedCache.get(languageCacheKey(path));
}

export async function languageForPath(path: string): Promise<Extension | null> {
  const key = languageCacheKey(path);
  if (resolvedCache.has(key)) return resolvedCache.get(key) ?? null;
  const inflight = inflightCache.get(key);
  if (inflight) return inflight;

  const pending = loadLanguageForPath(path).then(
    (extension) => {
      resolvedCache.set(key, extension);
      inflightCache.delete(key);
      return extension;
    },
    (error) => {
      inflightCache.delete(key);
      throw error;
    },
  );
  inflightCache.set(key, pending);
  return pending;
}

async function loadLanguageForPath(path: string): Promise<Extension | null> {
  const name = basename(path).toLowerCase();
  const extension = name.includes(".") ? name.slice(name.lastIndexOf(".")) : "";

  if ([".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx"].includes(extension)) {
    const { javascript } = await import("@codemirror/lang-javascript");
    return javascript({
      jsx: extension === ".jsx" || extension === ".tsx",
      typescript: extension === ".ts" || extension === ".tsx",
    });
  }
  if (extension === ".json" || name === "package-lock.json") {
    const { json } = await import("@codemirror/lang-json");
    return json();
  }
  if (extension === ".jsonc") {
    // Lezer's JSON grammar rejects comments; the legacy JS-based mode tokenizes them.
    const { json } = await import("@codemirror/legacy-modes/mode/javascript");
    return legacyLanguage(json);
  }
  if (extension === ".css") {
    const { css } = await import("@codemirror/lang-css");
    return css();
  }
  if ([".scss", ".sass"].includes(extension)) {
    const { sass } = await import("@codemirror/lang-sass");
    return sass({ indented: extension === ".sass" });
  }
  if (extension === ".less") {
    const { less } = await import("@codemirror/lang-less");
    return less();
  }
  if ([".html", ".htm"].includes(extension)) {
    const { html } = await import("@codemirror/lang-html");
    return html();
  }
  if (extension === ".vue") {
    const { vue } = await import("@codemirror/lang-vue");
    return vue();
  }
  if (extension === ".svelte") {
    const { svelte } = await import("@replit/codemirror-lang-svelte");
    return svelte();
  }
  if ([".md", ".mdx", ".markdown"].includes(extension)) {
    const { markdown } = await import("@codemirror/lang-markdown");
    return markdown();
  }
  if (extension === ".rs") {
    const { rustLanguage } = await import("@codemirror/lang-rust");
    const { completeFromList } = await import("@codemirror/autocomplete");
    const keywords =
      "as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while"
        .split(" ")
        .map((label) => ({ label, type: "keyword" }));
    return new LanguageSupport(rustLanguage, [
      rustLanguage.data.of({ autocomplete: completeFromList(keywords) }),
    ]);
  }
  if (extension === ".py") {
    const { python } = await import("@codemirror/lang-python");
    return python();
  }
  if (
    [".h", ".cc", ".cpp", ".cxx", ".hh", ".hpp", ".hxx"].includes(extension)
  ) {
    const { cpp } = await import("@codemirror/lang-cpp");
    return cpp();
  }
  if (extension === ".java") {
    const { java } = await import("@codemirror/lang-java");
    return java();
  }
  if ([".php", ".phtml"].includes(extension)) {
    const { php } = await import("@codemirror/lang-php");
    return php();
  }
  if (extension === ".sql") {
    const { sql } = await import("@codemirror/lang-sql");
    return sql();
  }
  if ([".xml", ".svg"].includes(extension)) {
    const { xml } = await import("@codemirror/lang-xml");
    return xml();
  }
  if ([".yaml", ".yml"].includes(extension)) {
    const { yaml } = await import("@codemirror/lang-yaml");
    return yaml();
  }
  if (name === ".env" || name.startsWith(".env.")) {
    const { properties } =
      await import("@codemirror/legacy-modes/mode/properties");
    // Keys come out as "def", which the palette leaves uncolored and the
    // built-in token table won't let us remap; rename them. Values stay plain.
    return legacyLanguage({
      ...properties,
      token: (stream, state) => {
        const style = properties.token(stream, state);
        return style === "def" ? "envKey" : style;
      },
      tokenTable: { envKey: tags.labelName },
    });
  }
  if (name === "dockerfile" || name.startsWith("dockerfile.")) {
    const { dockerFile } =
      await import("@codemirror/legacy-modes/mode/dockerfile");
    return legacyLanguage(dockerFile);
  }
  if (name === "nginx.conf") {
    const { nginx } = await import("@codemirror/legacy-modes/mode/nginx");
    return legacyLanguage(nginx);
  }
  if (name === "cmakelists.txt") {
    const { cmake } = await import("@codemirror/legacy-modes/mode/cmake");
    return legacyLanguage(cmake);
  }
  if (["gemfile", "rakefile"].includes(name)) {
    const { ruby } = await import("@codemirror/legacy-modes/mode/ruby");
    return legacyLanguage(ruby);
  }
  if ([".bashrc", ".bash_profile", ".zshrc", ".zprofile"].includes(name)) {
    const { shell } = await import("@codemirror/legacy-modes/mode/shell");
    return legacyLanguage(shell);
  }
  const loader = LEGACY_EXTENSION_LOADERS[extension];
  return loader ? legacyLanguage(await loader()) : null;
}

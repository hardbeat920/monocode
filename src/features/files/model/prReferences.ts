export const MONOCODE_PR_SCHEME = "monocode-pr://";
const MONOCODE_PR_ORIGIN = "https://monocode-pr.invalid";

export type PrReference = {
  repo?: string;
  number: number;
  start: number;
  end: number;
  raw: string;
};

export type ParsedGithubWorkItemUrl = {
  repo: string;
  kind: "pr" | "issue";
  number: number;
};

function isWordChar(ch: string | undefined): boolean {
  return !!ch && /[A-Za-z0-9_]/.test(ch);
}

function isRepoIdentChar(ch: string | undefined): boolean {
  return !!ch && /[A-Za-z0-9._-]/.test(ch);
}

function isValidRepoSegment(segment: string): boolean {
  if (!segment || segment.length > 100) return false;
  if (!/^[A-Za-z0-9]/.test(segment) || !/[A-Za-z0-9]$/.test(segment)) {
    return false;
  }
  return /^[A-Za-z0-9._-]+$/.test(segment);
}

function isValidRefPrefix(ch: string | undefined): boolean {
  if (!ch) return true;
  if (isWordChar(ch)) return false;
  return !/[/_#&$.=?+%:@]/.test(ch);
}

/**
 * Find GitHub-style `#123` and `owner/repo#123` references in plain prose.
 * Matches `monocode_core::user_links::find_pr_references` rules so native and
 * Tauri builds recognize the exact same tokens.
 */
export function findPrReferences(text: string): PrReference[] {
  const refs: PrReference[] = [];
  let i = 0;
  while (i < text.length) {
    if (text[i] !== "#") {
      i += 1;
      continue;
    }

    const numStart = i + 1;
    let numEnd = numStart;
    while (numEnd < text.length && text[numEnd] >= "0" && text[numEnd] <= "9") {
      numEnd += 1;
    }
    if (numEnd === numStart) {
      i += 1;
      continue;
    }

    // Reject hex colors (#123abc), identifiers (#5foo), and paths (#5/bar).
    const after = text[numEnd];
    if (isWordChar(after) || after === "/") {
      i = numEnd;
      continue;
    }

    const numText = text.slice(numStart, numEnd);
    const number = Number(numText);
    if (
      numText.length > 7 ||
      !Number.isSafeInteger(number) ||
      number < 1 ||
      numText.startsWith("0")
    ) {
      i = numEnd;
      continue;
    }

    // Check for `owner/repo#N` immediately preceding `#`.
    let start = i;
    let repo: string | undefined;
    if (i > 0 && isRepoIdentChar(text[i - 1])) {
      let scan = i;
      while (scan > 0 && (isRepoIdentChar(text[scan - 1]) || text[scan - 1] === "/")) {
        scan -= 1;
      }
      const prefix = text.slice(scan, i);
      const beforePrefix = scan > 0 ? text[scan - 1] : undefined;
      const slash = prefix.indexOf("/");
      if (
        slash > 0 &&
        slash === prefix.lastIndexOf("/") &&
        !isWordChar(beforePrefix) &&
        !(beforePrefix && /[/:.\-@]/.test(beforePrefix))
      ) {
        const owner = prefix.slice(0, slash);
        const name = prefix.slice(slash + 1);
        if (isValidRepoSegment(owner) && isValidRepoSegment(name)) {
          start = scan;
          repo = `${owner}/${name}`;
        }
      }
      if (!repo) {
        // Preceded by an identifier / path / URL fragment without valid owner/repo.
        i = numEnd;
        continue;
      }
    } else if (!isValidRefPrefix(i > 0 ? text[i - 1] : undefined)) {
      i = numEnd;
      continue;
    }

    refs.push({
      ...(repo ? { repo } : {}),
      number,
      start,
      end: numEnd,
      raw: text.slice(start, numEnd),
    });
    i = numEnd;
  }
  return refs;
}

/**
 * Encode a PR reference as an HTTPS link that survives rehype-sanitize while
 * remaining unambiguously internal to MonoCode.
 */
export function monocodePrHref(
  repo: string | undefined,
  number: number,
): string {
  const cleanRepo = repo?.trim();
  if (cleanRepo) {
    const parts = cleanRepo.split("/").map(encodeURIComponent).join("/");
    return `${MONOCODE_PR_ORIGIN}/${parts}/${number}`;
  }
  return `${MONOCODE_PR_ORIGIN}/${number}`;
}

export function parseMonocodePrHref(
  href: string,
): { repo?: string; number: number } | null {
  let rest: string | null = null;
  if (href.startsWith(MONOCODE_PR_SCHEME)) {
    rest = href.slice(MONOCODE_PR_SCHEME.length);
  } else if (href.startsWith(`${MONOCODE_PR_ORIGIN}/`)) {
    rest = href.slice(MONOCODE_PR_ORIGIN.length + 1);
  }
  if (rest == null) return null;
  const trimmed = rest.replace(/^\/+|\/+$/g, "");
  if (!trimmed) return null;
  const parts = trimmed.split("/");
  if (parts.length === 1) {
    if (!/^[1-9]\d*$/.test(parts[0])) return null;
    const number = Number(parts[0]);
    return Number.isSafeInteger(number) ? { number } : null;
  }
  if (parts.length === 3) {
    if (!/^[1-9]\d*$/.test(parts[2])) return null;
    const number = Number(parts[2]);
    if (!Number.isSafeInteger(number)) return null;
    try {
      const owner = decodeURIComponent(parts[0]);
      const name = decodeURIComponent(parts[1]);
      if (!isValidRepoSegment(owner) || !isValidRepoSegment(name)) return null;
      return { repo: `${owner}/${name}`, number };
    } catch {
      return null;
    }
  }
  return null;
}

export function parseGithubWorkItemUrl(
  rawUrl: string,
): ParsedGithubWorkItemUrl | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
  const host = parsed.hostname.replace(/\.$/, "").toLowerCase();
  if (host !== "github.com" && host !== "www.github.com") return null;
  const parts = parsed.pathname.split("/").filter(Boolean);
  if (parts.length < 4) return null;
  const resource = parts[2]?.toLowerCase();
  if (resource !== "pull" && resource !== "issues") return null;
  const numText = parts[3] ?? "";
  if (!/^[1-9]\d*$/.test(numText)) return null;
  const number = Number(numText);
  if (!Number.isSafeInteger(number)) return null;
  try {
    const owner = decodeURIComponent(parts[0] ?? "");
    const name = decodeURIComponent(parts[1] ?? "");
    if (!owner || !name || /[\s/]/.test(owner) || /[\s/]/.test(name)) {
      return null;
    }
    return {
      repo: `${owner}/${name}`,
      kind: resource === "pull" ? "pr" : "issue",
      number,
    };
  } catch {
    return null;
  }
}

type MdastNode = {
  type: string;
  value?: string;
  url?: string;
  children?: MdastNode[];
};

const SKIP_PARENTS = new Set([
  "link",
  "linkReference",
  "code",
  "inlineCode",
  "html",
  "definition",
]);

/** Remark plugin that turns `#N` and `owner/repo#N` in prose into internal links. */
export function remarkPrReferences() {
  function visit(node: MdastNode) {
    if (SKIP_PARENTS.has(node.type) || !Array.isArray(node.children)) return;
    const next: MdastNode[] = [];
    let changed = false;
    for (const child of node.children) {
      if (child.type === "text" && typeof child.value === "string" && child.value.includes("#")) {
        const refs = findPrReferences(child.value);
        if (refs.length > 0) {
          changed = true;
          let cursor = 0;
          for (const ref of refs) {
            if (ref.start > cursor) {
              next.push({ type: "text", value: child.value.slice(cursor, ref.start) });
            }
            next.push({
              type: "link",
              url: monocodePrHref(ref.repo, ref.number),
              children: [{ type: "text", value: ref.raw }],
            });
            cursor = ref.end;
          }
          if (cursor < child.value.length) {
            next.push({ type: "text", value: child.value.slice(cursor) });
          }
          continue;
        }
      }
      visit(child);
      next.push(child);
    }
    if (changed) node.children = next;
  }
  return visit;
}

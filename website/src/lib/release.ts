import { SITE_VERSION } from "./site";

/** What the download buttons offer, read from the release that is actually live. */
export type Platform = "windows" | "android" | "macos" | "linux";

export type LatestRelease = {
  version: string;
  publishedAt?: string;
  notes?: string;
  /** Asset names and their browser download URLs, as GitHub lists them. */
  assets: { name: string; url: string; size?: number }[];
};

export type PlatformAvailability = Record<Platform, boolean>;

export type DownloadLabels = {
  windows: string;
  android: string;
  macos: string;
  linux: string;
  available: PlatformAvailability;
  version: string | null;
  /** The version the site itself is built for, which may be newer than the release. */
  siteVersion: string;
};

const RELEASE_API_ROOT_URL = "https://api.github.com/repos/Xenonesis/monocode";
const LATEST_RELEASE_API_URL = `${RELEASE_API_ROOT_URL}/releases/latest`;
const LATEST_RELEASE_MANIFEST_URL =
  "https://github.com/Xenonesis/monocode/releases/latest/download/latest.json";
export const DOWNLOADS_FALLBACK_PATH = "/#download";

const PRIVATE_REPO_MARKER = /xenonesis|monocode/i;

/** Headers for GitHub calls, authorized whenever a token is configured. */
function githubHeaders(accept: string): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: accept,
    "User-Agent": "PulseCode-Site",
  };
  const token = process.env.GITHUB_TOKEN?.trim();
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

/** Headers for streaming a release asset behind an authenticated repository. */
export function githubAssetHeaders(): Record<string, string> {
  return githubHeaders("application/octet-stream");
}

export function isCleanCdnUrl(rawUrl: string | null | undefined): rawUrl is string {
  if (!rawUrl) return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:") return false;
    const host = parsed.hostname.toLowerCase();
    if (host === "github.com" || host.endsWith(".github.com")) return false;
    return !PRIVATE_REPO_MARKER.test(`${parsed.hostname}${parsed.pathname}${parsed.search}`);
  } catch {
    return false;
  }
}

/**
 * Resolve a release asset download URL to its signed CDN location so the
 * browser never lands on or sees the backing private repository URL.
 */
export async function resolvePublicAssetUrl(assetUrl: string): Promise<string | null> {
  for (const method of ["HEAD", "GET"] as const) {
    try {
      const response = await fetch(assetUrl, {
        method,
        redirect: "manual",
        cache: "no-store",
        headers: githubAssetHeaders(),
      });
      const location = response.headers.get("location");
      if (isCleanCdnUrl(location)) {
        return location;
      }
      if (method === "GET" && response.body) {
        await response.body.cancel().catch(() => undefined);
      }
    } catch {
      // Try fallback method or streaming proxy.
    }
  }
  return null;
}

/**
 * The published release, or null when GitHub cannot be reached. Labels come
 * from here rather than the site's own version so a button never names a build
 * the link does not serve.
 */
export async function latestRelease(options?: {
  fresh?: boolean;
  /** Pin the lookup to a published tag instead of the latest release. */
  version?: string;
}): Promise<LatestRelease | null> {
  const fetchCache: RequestInit = options?.fresh
    ? { cache: "no-store" }
    : { next: { revalidate: 300 } };
  const releaseUrl = options?.version
    ? `${RELEASE_API_ROOT_URL}/releases/tags/v${options.version}`
    : LATEST_RELEASE_API_URL;

  try {
    const response = await fetch(releaseUrl, {
      headers: githubHeaders("application/vnd.github+json"),
      ...fetchCache,
    });
    if (response.ok) {
      const data = (await response.json()) as {
        tag_name?: string;
        published_at?: string;
        body?: string;
        assets?: {
          name: string;
          url?: string;
          browser_download_url: string;
          size?: number;
        }[];
      };
      const version = (data.tag_name ?? "").replace(/^v/, "");
      if (version) {
        // With a token, keep the API asset URL: it is the endpoint that can
        // stream a private release asset. Without one, the public browser URL
        // resolves through the signed CDN.
        const authenticated = Boolean(process.env.GITHUB_TOKEN?.trim());
        return {
          version,
          publishedAt: data.published_at ?? undefined,
          notes: data.body ?? undefined,
          assets: (data.assets ?? []).map(({ name, url, browser_download_url, size }) => ({
            name,
            url: (authenticated ? url : undefined) ?? browser_download_url,
            size: typeof size === "number" && Number.isFinite(size) ? size : undefined,
          })),
        };
      }
    }
  } catch {
    // Fall back to latest.json release manifest below.
  }

  // Fallback avoids GitHub REST API unauthenticated 60 req/hr rate limits.
  try {
    const manifestRes = await fetch(LATEST_RELEASE_MANIFEST_URL, {
      headers: githubHeaders("application/json"),
      ...fetchCache,
    });
    if (!manifestRes.ok) return null;
    const raw = (await manifestRes.text()).replace(/^\uFEFF/, "");
    const manifest = JSON.parse(raw) as {
      version?: string;
      pub_date?: string;
      notes?: string;
      platforms?: Record<string, { url?: string }>;
      android?: { version?: string; url?: string };
    };
    const version = (manifest.version ?? "").trim().replace(/^v/, "");
    if (!version) return null;
    if (options?.version && version !== options.version.trim().replace(/^v/, "")) {
      return null;
    }
    const assets: { name: string; url: string; size?: number }[] = [];
    const pushUrl = (url?: string) => {
      if (!url) return;
      const pathname = new URL(url).pathname;
      const name = pathname.split("/").pop();
      if (name) assets.push({ name, url });
    };
    pushUrl(manifest.platforms?.["windows-x86_64"]?.url);
    pushUrl(manifest.platforms?.["darwin-aarch64"]?.url);
    pushUrl(manifest.platforms?.["darwin-x86_64"]?.url);
    pushUrl(manifest.platforms?.["linux-x86_64"]?.url);
    pushUrl(manifest.android?.url);
    return {
      version,
      publishedAt: manifest.pub_date ?? undefined,
      notes: manifest.notes ?? undefined,
      assets,
    };
  } catch {
    return null;
  }
}

export type LatestManifest = Record<string, unknown> & { version?: string };

/**
 * The raw latest.json manifest, fetched through the release API when a token is
 * configured so a private repository keeps serving updater checks.
 */
export async function fetchLatestManifest(options?: {
  fresh?: boolean;
}): Promise<LatestManifest | null> {
  const fetchCache: RequestInit = options?.fresh
    ? { cache: "no-store" }
    : { next: { revalidate: 300 } };
  const parse = (text: string): LatestManifest | null => {
    const data = JSON.parse(text.replace(/^\uFEFF/, "")) as LatestManifest;
    return typeof data?.version === "string" && data.version.trim() ? data : null;
  };

  if (process.env.GITHUB_TOKEN?.trim()) {
    try {
      const releaseRes = await fetch(LATEST_RELEASE_API_URL, {
        headers: githubHeaders("application/vnd.github+json"),
        ...fetchCache,
      });
      if (releaseRes.ok) {
        const release = (await releaseRes.json()) as {
          assets?: { name: string; url?: string; browser_download_url?: string }[];
        };
        const asset = release.assets?.find((candidate) => candidate.name === "latest.json");
        const assetUrl = asset?.url ?? asset?.browser_download_url;
        if (assetUrl) {
          const assetRes = await fetch(assetUrl, {
            headers: githubAssetHeaders(),
            redirect: "follow",
            cache: "no-store",
          });
          if (assetRes.ok) {
            const manifest = parse(await assetRes.text());
            if (manifest) return manifest;
          }
        }
      }
    } catch {
      // Fall back to the public release download URL below.
    }
  }

  try {
    const response = await fetch(LATEST_RELEASE_MANIFEST_URL, {
      headers: githubHeaders("application/json"),
      redirect: "follow",
      ...fetchCache,
    });
    if (response.ok) return parse(await response.text());
  } catch {
    // Treat an unreachable manifest as unavailable.
  }
  return null;
}

const INTERNAL_NOTE_MARKER = /\bclosed[- ]source\b|xenonesis|monocode|github\.com/i;
const SOURCE_FILE_MARKER =
  /\b(?:[\w.-]+\/)+[\w.-]+\.(?:ts|tsx|js|jsx|mjs|cjs|rs|kt|java|swift|gradle|json|toml|md|css|xml)\b/i;
const ZERO_WIDTH_MARKER = /[\u200B-\u200D\uFEFF\u2060]/g;
const CONTROL_MARKER = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
const MAX_HIGHLIGHT_CHARS = 280;

/**
 * Turns raw release notes into clean, user-facing highlights without leaking
 * repository URLs, internal phrasing, or source file paths.
 */
export function sanitizePublicNotes(raw?: string): string[] {
  if (!raw) return [];
  const highlights: string[] = [];
  for (const rawLine of raw.split(/\r?\n/)) {
    const trimmed = rawLine.replace(ZERO_WIDTH_MARKER, "").trim();
    if (!trimmed || /^#{1,6}\s/.test(trimmed) || /^(?:[-*_]\s*){3,}$/.test(trimmed)) continue;
    const stripped = trimmed
      .replace(/^>\s*/, "")
      .replace(/^[-*•]\s+/, "")
      .replace(/!\[([^\]]*)\]\([^)]+\)/g, "$1")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/<[^>]+>/g, " ")
      .replace(/\*\*([^*]+)\*\*/g, "$1")
      .replace(/__([^_]+)__/g, "$1")
      .replace(/`([^`]+)`/g, "$1")
      .replace(/\s*\((?:#\d+(?:,\s*#\d+)*)\)\s*$/g, "")
      .replace(/(?:^|\s)@[\w.-]+/g, "")
      .replace(CONTROL_MARKER, "")
      .replace(/\s+/g, " ")
      .trim();
    if (stripped.length < 3) continue;
    if (INTERNAL_NOTE_MARKER.test(stripped)) continue;
    if (SOURCE_FILE_MARKER.test(stripped)) continue;
    const line =
      stripped.length > MAX_HIGHLIGHT_CHARS
        ? `${stripped.slice(0, MAX_HIGHLIGHT_CHARS - 3).trimEnd()}...`
        : stripped;
    if (!highlights.includes(line)) highlights.push(line);
    if (highlights.length >= 8) break;
  }
  return highlights;
}

/** The asset a platform downloads, or undefined when the release lacks it. */
export function assetFor(release: LatestRelease | null, platform: Platform) {
  if (!release) return undefined;
  const binaries = release.assets.filter((asset) => !asset.name.endsWith(".sig"));
  const endsWith = (...suffixes: string[]) => (asset: { name: string }) =>
    suffixes.some((suffix) => asset.name.endsWith(suffix));
  const match =
    platform === "android"
      ? binaries.find(endsWith(".apk"))
      : platform === "macos"
        ? binaries.find(endsWith(".dmg"))
        : platform === "linux"
          ? binaries.find(endsWith(".AppImage", ".deb"))
          : binaries.find(endsWith(".exe"));
  return match;
}

/** The installer-free Windows ZIP, when the release includes one. */
export function portableAssetFor(release: LatestRelease | null) {
  if (!release) return undefined;
  return release.assets.find(
    (asset) => !asset.name.endsWith(".sig") && /-portable\.zip$/i.test(asset.name),
  );
}

/**
 * What the buttons say. Once a release is known they name its exact artifact;
 * before that they promise no version at all, as the site version and the
 * published one need not agree.
 */
export function downloadLabels(release: LatestRelease | null): DownloadLabels {
  const winAsset = assetFor(release, "windows");
  const androidAsset = assetFor(release, "android");
  const macAsset = assetFor(release, "macos");
  const linuxAsset = assetFor(release, "linux");
  return {
    windows: winAsset ? `Download ${winAsset.name}` : "Download for Windows",
    android: androidAsset ? `Download ${androidAsset.name}` : "Download Android APK",
    macos: macAsset ? `Download ${macAsset.name}` : "Coming soon for macOS",
    linux: linuxAsset ? `Download ${linuxAsset.name}` : "Coming soon for Linux",
    available: {
      windows: Boolean(winAsset),
      android: Boolean(androidAsset),
      macos: Boolean(macAsset),
      linux: Boolean(linuxAsset),
    },
    version: release?.version ?? null,
    /** The version the site itself is built for, which may be newer than the release. */
    siteVersion: SITE_VERSION,
  };
}

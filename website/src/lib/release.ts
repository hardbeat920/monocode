import { SITE_VERSION } from "./site";

/** What the download buttons offer, read from the release that is actually live. */
export type Platform = "windows" | "android" | "macos" | "linux";

export type LatestRelease = {
  version: string;
  /** Asset names and their browser download URLs, as GitHub lists them. */
  assets: { name: string; url: string }[];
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

const LATEST_RELEASE_API_URL = "https://api.github.com/repos/Xenonesis/monocode/releases/latest";
const LATEST_RELEASE_MANIFEST_URL =
  "https://github.com/Xenonesis/monocode/releases/latest/download/latest.json";
export const DOWNLOADS_FALLBACK_PATH = "/#download";

const PRIVATE_REPO_MARKER = /xenonesis|monocode/i;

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
export async function latestRelease(): Promise<LatestRelease | null> {
  try {
    const headers: Record<string, string> = {
      Accept: "application/vnd.github+json",
      "User-Agent": "PulseCode-Site",
    };
    const token = process.env.GITHUB_TOKEN?.trim();
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    const response = await fetch(LATEST_RELEASE_API_URL, {
      headers,
      next: { revalidate: 3600 },
    });
    if (response.ok) {
      const data = (await response.json()) as {
        tag_name?: string;
        assets?: { name: string; browser_download_url: string }[];
      };
      const version = (data.tag_name ?? "").replace(/^v/, "");
      if (version) {
        return {
          version,
          assets: (data.assets ?? []).map(({ name, browser_download_url }) => ({
            name,
            url: browser_download_url,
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
      headers: { Accept: "application/json", "User-Agent": "PulseCode-Site" },
      next: { revalidate: 3600 },
    });
    if (!manifestRes.ok) return null;
    const raw = (await manifestRes.text()).replace(/^\uFEFF/, "");
    const manifest = JSON.parse(raw) as {
      version?: string;
      platforms?: Record<string, { url?: string }>;
      android?: { version?: string; url?: string };
    };
    const version = (manifest.version ?? "").trim().replace(/^v/, "");
    if (!version) return null;
    const assets: { name: string; url: string }[] = [];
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
    return { version, assets };
  } catch {
    return null;
  }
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

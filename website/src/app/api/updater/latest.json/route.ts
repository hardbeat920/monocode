import { NextResponse, type NextRequest } from "next/server";
import { fetchLatestManifest, type LatestManifest } from "@/lib/release";
import { WEBSITE_URL } from "@/lib/site";

function proxyDownloadUrl(platform: "windows" | "android" | "macos" | "linux", version?: string): string {
  const params = new URLSearchParams({ platform });
  if (version) params.set("version", version);
  return `${WEBSITE_URL}/api/download?${params.toString()}`;
}

function platformKeyToDownloadTarget(key: string): "windows" | "macos" | "linux" | null {
  if (key.startsWith("windows-")) return "windows";
  if (key.startsWith("darwin-")) return "macos";
  if (key.startsWith("linux-")) return "linux";
  return null;
}

/**
 * Rewrite raw repository asset URLs to pulsecode-one.vercel.app so the
 * desktop updater never receives internal repo URLs and works on private repos.
 */
function redactManifestUrls(manifest: LatestManifest): LatestManifest {
  const version = typeof manifest.version === "string" ? manifest.version.trim().replace(/^v/, "") : undefined;
  const next: LatestManifest = { ...manifest };

  if (manifest.platforms && typeof manifest.platforms === "object" && !Array.isArray(manifest.platforms)) {
    const platforms: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(manifest.platforms as Record<string, unknown>)) {
      const target = platformKeyToDownloadTarget(key);
      if (target && entry && typeof entry === "object" && !Array.isArray(entry)) {
        platforms[key] = {
          ...(entry as Record<string, unknown>),
          url: proxyDownloadUrl(target, version),
        };
      } else {
        platforms[key] = entry;
      }
    }
    next.platforms = platforms;
  }

  if (manifest.android && typeof manifest.android === "object" && !Array.isArray(manifest.android)) {
    const androidRecord = manifest.android as Record<string, unknown>;
    const androidVersion =
      typeof androidRecord.version === "string" && androidRecord.version.trim()
        ? androidRecord.version.trim().replace(/^v/, "")
        : version;
    next.android = {
      ...androidRecord,
      url: proxyDownloadUrl("android", androidVersion),
    };
  }

  return next;
}

/**
 * Tauri's updater endpoint. Proxies the release manifest with the server's
 * GitHub credentials so the desktop app never depends on a public repository.
 */
export async function GET(request: NextRequest) {
  const fresh = request.nextUrl.searchParams.get("fresh") === "1";
  const manifest = await fetchLatestManifest({ fresh });

  if (!manifest) {
    return NextResponse.json(
      { error: "Unable to load the update feed right now." },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }

  return NextResponse.json(redactManifestUrls(manifest), {
    status: 200,
    headers: {
      "Cache-Control": fresh
        ? "no-store"
        : "public, s-maxage=300, stale-while-revalidate=600",
    },
  });
}

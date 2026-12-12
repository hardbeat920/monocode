import { NextResponse, type NextRequest } from "next/server";
import {
  assetFor,
  DOWNLOADS_FALLBACK_PATH,
  latestRelease,
  resolvePublicAssetUrl,
  type Platform,
} from "@/lib/release";

const PLATFORMS: Platform[] = ["windows", "android", "macos", "linux"];

const MAX_PROXY_BYTES = 250 * 1024 * 1024;

export async function GET(request: NextRequest) {
  const requested = request.nextUrl.searchParams.get("platform") ?? "windows";
  const platform: Platform = PLATFORMS.includes(requested as Platform)
    ? (requested as Platform)
    : "windows";

  const asset = assetFor(await latestRelease(), platform);
  if (asset) {
    const cdnUrl = await resolvePublicAssetUrl(asset.url);
    if (cdnUrl) {
      return NextResponse.redirect(cdnUrl, {
        status: 302,
        headers: { "Cache-Control": "no-store" },
      });
    }

    // Never expose the backing repository URL in a browser redirect if CDN
    // resolution failed: proxy-stream only when within serverless size limits.
    try {
      const upstream = await fetch(asset.url, { cache: "no-store" });
      if (upstream.ok && upstream.body) {
        const contentLengthHeader = upstream.headers.get("content-length");
        const contentLength = contentLengthHeader ? Number(contentLengthHeader) : NaN;
        if (Number.isFinite(contentLength) && contentLength > MAX_PROXY_BYTES) {
          await upstream.body.cancel().catch(() => undefined);
          return NextResponse.json(
            { error: "Download temporarily unavailable; please try again shortly." },
            { status: 503, headers: { "Cache-Control": "no-store" } },
          );
        }
        const headers = new Headers();
        headers.set(
          "Content-Type",
          upstream.headers.get("content-type") ?? "application/octet-stream",
        );
        if (contentLengthHeader) headers.set("Content-Length", contentLengthHeader);
        headers.set(
          "Content-Disposition",
          `attachment; filename="${asset.name.replace(/["\\]/g, "_")}"`,
        );
        headers.set("Cache-Control", "no-store");
        return new NextResponse(upstream.body, { status: 200, headers });
      }
    } catch {
      return NextResponse.json(
        { error: "Download temporarily unavailable; please try again shortly." },
        { status: 503, headers: { "Cache-Control": "no-store" } },
      );
    }
  }

  return NextResponse.redirect(new URL(DOWNLOADS_FALLBACK_PATH, request.url), 302);
}

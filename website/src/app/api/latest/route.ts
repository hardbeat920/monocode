import { NextResponse, type NextRequest } from "next/server";
import {
  assetFor,
  latestRelease,
  sanitizePublicNotes,
} from "@/lib/release";
import { WEBSITE_URL } from "@/lib/site";

export async function GET(request: NextRequest) {
  const fresh = request.nextUrl.searchParams.get("fresh") === "1";
  const release = await latestRelease({ fresh });

  if (!release) {
    return NextResponse.json(
      { error: "Unable to check for updates right now." },
      {
        status: 503,
        headers: { "Cache-Control": "no-store" },
      },
    );
  }

  const androidAsset = assetFor(release, "android");
  const windowsAsset = assetFor(release, "windows");
  const notes = sanitizePublicNotes(release.notes);

  return NextResponse.json(
    {
      version: release.version,
      publishedAt: release.publishedAt ?? null,
      notes,
      changelogUrl: `${WEBSITE_URL}/changelog`,
      // An unavailable platform names no version and offers no download link.
      android: androidAsset
        ? {
            available: true,
            version: release.version,
            downloadUrl: `${WEBSITE_URL}/api/download?platform=android`,
            size: androidAsset.size ?? null,
          }
        : { available: false, size: null },
      windows: windowsAsset
        ? {
            available: true,
            version: release.version,
            downloadUrl: `${WEBSITE_URL}/api/download?platform=windows`,
            size: windowsAsset.size ?? null,
          }
        : { available: false, size: null },
    },
    {
      status: 200,
      headers: {
        "Cache-Control": fresh
          ? "no-store"
          : "public, s-maxage=300, stale-while-revalidate=600",
      },
    },
  );
}

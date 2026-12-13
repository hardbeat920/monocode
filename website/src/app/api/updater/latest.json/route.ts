import { NextResponse, type NextRequest } from "next/server";
import { fetchLatestManifest } from "@/lib/release";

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

  return NextResponse.json(manifest, {
    status: 200,
    headers: {
      "Cache-Control": fresh
        ? "no-store"
        : "public, s-maxage=300, stale-while-revalidate=600",
    },
  });
}

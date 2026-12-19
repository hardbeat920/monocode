import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);

type Resolution = { type?: string; filePath?: string } | undefined;

/** Metro's resolver as the app configures it, per platform. */
function resolveFor(platform: string, moduleName: string): Resolution {
  const { resolver } = require("../metro.config.js") as {
    resolver: {
      resolveRequest?: (
        context: unknown,
        moduleName: string,
        platform: string,
      ) => Resolution;
    };
  };
  if (!resolver.resolveRequest) return undefined;
  const context = { resolveRequest: () => ({ type: "delegate" }) };
  try {
    return resolver.resolveRequest(context, moduleName, platform);
  } catch {
    // The real resolver needs a Metro context; running at all means the
    // request was delegated rather than answered here.
    return undefined;
  }
}

describe("web companion bundle", () => {
  // The browser companion crashed on load while the iOS-only native views
  // were still resolved into its bundle.
  it("keeps @expo/ui/swift-ui out of the web bundle", () => {
    for (const specifier of [
      "@expo/ui/swift-ui",
      "@expo/ui/swift-ui/modifiers",
    ]) {
      const resolution = resolveFor("web", specifier);
      expect(resolution?.filePath).toMatch(/expoUiWebFallback\.tsx$/);
    }
  }, 20_000);

  it("leaves other platforms and modules alone", () => {
    expect(resolveFor("ios", "@expo/ui/swift-ui")?.filePath).toBeUndefined();
    expect(resolveFor("web", "react")?.filePath).toBeUndefined();
  });

  // Web-only modules such as react-native-screens' TabsHost exist only as
  // .web.js: dropping the platform here makes Metro miss them and the export
  // fail.
  it("keeps the platform when it hands a module on", () => {
    const seen: string[] = [];
    const { resolver } = require("../metro.config.js") as {
      resolver: {
        resolveRequest: (
          context: unknown,
          moduleName: string,
          platform: string,
        ) => Resolution;
      };
    };
    resolver.resolveRequest(
      {
        resolveRequest: (_context: unknown, _module: string, platform: string) => {
          seen.push(platform);
          return { type: "delegate" };
        },
      },
      "react-native-screens",
      "web",
    );
    expect(seen).toEqual(["web"]);
  });
});

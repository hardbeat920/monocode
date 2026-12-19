// Metro resolution for the mobile app.
//
// The web companion ships the same screens as the phone, but not everything
// they import exists there: `@expo/ui/swift-ui` calls `requireNativeViewManager`
// as it loads, which throws on web and leaves the page blank. Those views are
// iOS-only and every caller asks for them behind `Platform.OS === "ios"`, so
// for web the package resolves to a stand-in (src/ui/expoUiWebFallback.tsx).
const path = require("node:path");

const { getDefaultConfig } = require("expo/metro-config");

const config = getDefaultConfig(__dirname);
const webFallback = path.resolve(__dirname, "src/ui/expoUiWebFallback.tsx");
const resolve = config.resolver.resolveRequest;

config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (platform === "web" && moduleName.startsWith("@expo/ui/swift-ui")) {
    return { type: "sourceFile", filePath: webFallback };
  }
  return resolve
    ? resolve(context, moduleName, platform)
    : context.resolveRequest(context, moduleName, platform);
};

module.exports = config;
